// UserPromptSubmit and PostToolUse hook: warns when the conversation context passes warnTokens and
// stops the work at stopTokens, so a long task continues in a new chat through /handoff.
// The size is read from the end of the transcript, so it also works where the status line does not run.
// It never fails: any error means doing nothing. Subagent tool calls are ignored.
// For tests, the CONTEXT_BUDGET_CONFIG environment variable replaces the settings file name (a path
// resolved against this folder), and CONTEXT_BUDGET_STATE_DIR replaces the temp folder that holds the
// per-session state file (a path resolved against the current folder).
import { closeSync, fstatSync, openSync, readFileSync, readSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { contextStopReason, contextWarning, isChildSessionReport, kilo, parseContextLimits } from '../skills/usage-band/hooks/core.mjs';

const TAIL_BYTES = 256 * 1024;
const LARGE_TAIL_BYTES = 4 * 1024 * 1024;
const MERGE_CHECK_TAG = '[merge-check]';
const OLD_MERGE_CHECK_PROMPT = 'Merge check for';

/**
 * Reads context-budget.json; a missing file, bad JSON, a bad value or warnTokens at or above
 * stopTokens falls back to the defaults (parseContextLimits in the usage-band plugin's core.mjs).
 * @returns {{warnTokens: number, stopTokens: number, repeatEveryTokens: number}} The limits.
 */
const loadConfig = () => {
  try {
    const name = process.env.CONTEXT_BUDGET_CONFIG ?? 'context-budget.json';
    return parseContextLimits(JSON.parse(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), name), 'utf8')));
  } catch {
    return parseContextLimits({});
  }
};

/**
 * Reads the whole hook input from stdin.
 * @returns {Promise<string>} The raw JSON text.
 */
const readStdin = async () => {
  let text = '';
  for await (const chunk of process.stdin) text += chunk;
  return text;
};

/**
 * Reads the last bytes of a file as text.
 * @param {string} path The file path.
 * @param {number} bytes The most bytes to read.
 * @returns {{text: string, whole: boolean}} The tail text (its first line may be cut) and whether it is the whole file.
 */
const readTail = (path, bytes) => {
  const fd = openSync(path, 'r');
  try {
    const size = fstatSync(fd).size;
    const length = Math.min(size, bytes);
    const buffer = Buffer.alloc(length);
    readSync(fd, buffer, 0, length, size - length);
    return { text: buffer.toString('utf8'), whole: length === size };
  } finally {
    closeSync(fd);
  }
};

/**
 * Walks the lines of a transcript tail from the end and returns the first result of pick. Lines
 * without the needle are skipped without parsing, and a cut or broken line is skipped.
 * @template T
 * @param {string} text The tail text.
 * @param {string} needle A string a line must contain to be parsed.
 * @param {(entry: any) => T | null} pick Reads the wanted value from a parsed entry, or null for an entry to skip.
 * @returns {T | null} The first non-null result from the end, or null when there is none.
 */
const findInTail = (text, needle, pick) => {
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes(needle)) continue;
    try {
      const found = pick(JSON.parse(lines[i]));
      if (found !== null) return found;
    } catch {
      // A cut or broken line is skipped.
    }
  }
  return null;
};

/**
 * Reads a value from the end of a transcript, retrying once with a larger tail when the small one
 * does not hold it, for example when a very long line hides it.
 * @template T
 * @param {string} path The transcript JSONL path.
 * @param {(text: string) => T | null} find Looks for the value in a tail text.
 * @returns {T | null} The value, or null when none is found.
 */
const findInTranscript = (path, find) => {
  const small = readTail(path, TAIL_BYTES);
  const found = find(small.text);
  if (found !== null || small.whole) return found;
  return find(readTail(path, LARGE_TAIL_BYTES).text);
};

/**
 * Reads the context size of an assistant transcript entry.
 * @param {any} entry The parsed transcript entry.
 * @returns {number | null} Input, cache read and cache creation tokens, or null for an entry to skip.
 */
const contextTokensOf = (entry) => {
  const usage = entry?.message?.usage;
  if (entry?.type !== 'assistant' || entry.isSidechain === true || !usage) return null;
  const total = (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0);
  return Number.isFinite(total) && total > 0 ? total : null;
};

/**
 * Finds the context size of the latest main-chain assistant message in a transcript tail.
 * @param {string} text The tail text.
 * @returns {number | null} Input, cache read and cache creation tokens, or null when none is found.
 */
const findContextTokens = (text) => findInTail(text, '"usage"', contextTokensOf);

/**
 * Reads the context size from the end of the transcript.
 * @param {string} path The transcript JSONL path.
 * @returns {number | null} The context size, or null when none is found.
 */
const readContextTokens = (path) => findInTranscript(path, findContextTokens);

/**
 * Reads the message of a transcript entry when the entry can start a turn: a main-chain user entry
 * that is not a tool result, a skill body (sourceToolUseID, turnCompanion) or a task notification.
 * @param {any} entry The parsed transcript entry.
 * @returns {{text: string, isMeta: boolean} | null} The message, or null when the entry cannot start a turn.
 */
const turnStartOf = (entry) => {
  const content = entry?.message?.content;
  if (entry?.type !== 'user' || entry.isSidechain === true) return null;
  if (entry.sourceToolUseID !== undefined || entry.turnCompanion !== undefined) return null;
  if (typeof content !== 'string' && !Array.isArray(content)) return null;
  const blocks = Array.isArray(content) ? content : [];
  if (blocks.some((block) => block?.type === 'tool_result')) return null;
  const text = typeof content === 'string' ? content : blocks.map((block) => (block?.type === 'text' ? String(block.text ?? '') : '')).join('');
  if (text.trimStart().startsWith('<task-notification>')) return null;
  return { text, isMeta: entry.isMeta === true };
};

/**
 * Finds the user message that started the current turn in a transcript tail: the latest main-chain
 * user entry that is not a tool result, a skill body (sourceToolUseID, turnCompanion) or a task
 * notification. A scheduled wake-up is such an entry (a meta entry with a plain string).
 * @param {string} text The tail text.
 * @returns {{text: string, isMeta: boolean} | null} The message, or null when the turn start is not in the tail.
 */
const findTurnStart = (text) => findInTail(text, '"type":"user"', turnStartOf);

/**
 * Tells whether the current turn was started by the merge check wake-up: a meta entry whose prompt
 * starts with {@link MERGE_CHECK_TAG}, or with the untagged text of jobs scheduled before the tag.
 * Such a turn must only report and never start a handoff. A message the user typed is never a wake-up,
 * even with the tag.
 * @param {string} path The transcript JSONL path.
 * @returns {boolean} True for a merge check turn; false for any other turn or when it cannot be told.
 */
const isMergeCheckTurn = (path) => {
  const start = findInTranscript(path, findTurnStart);
  if (!start?.isMeta) return false;
  const prompt = start.text.trimStart();
  return prompt.startsWith(MERGE_CHECK_TAG) || prompt.startsWith(OLD_MERGE_CHECK_PROMPT);
};

/**
 * Tells whether the current turn was started by the report of a session this chat started
 * ({@link isChildSessionReport}). Such a turn only reports where the work continues, so it gets no stop
 * hint either. The report may arrive as a meta or a plain user entry, so `isMeta` is not required.
 * @param {string} path The transcript JSONL path.
 * @returns {boolean} True for a child session report turn; false for any other turn or when it cannot be told.
 */
const isChildReportTurn = (path) => {
  const start = findInTranscript(path, findTurnStart);
  return Boolean(start) && isChildSessionReport(start.text);
};

/**
 * Builds the path of the per-session state file in the temp directory, or in the folder of
 * CONTEXT_BUDGET_STATE_DIR when it is set.
 * @param {string} sessionId The session id.
 * @returns {string} The file path.
 */
const statePath = (sessionId) => {
  const dir = process.env.CONTEXT_BUDGET_STATE_DIR ? resolve(process.env.CONTEXT_BUDGET_STATE_DIR) : tmpdir();
  return join(dir, `mycv-context-${sessionId.replaceAll(/[^\w-]/g, '_')}.json`);
};

/**
 * Reads the per-session notice state.
 * @param {string} sessionId The session id.
 * @returns {{warned: boolean, lastStopStep: number}} The state; a missing or bad file means no notice was given.
 */
const loadState = (sessionId) => {
  try {
    const raw = JSON.parse(readFileSync(statePath(sessionId), 'utf8'));
    return { warned: raw.warned === true, lastStopStep: Number.isInteger(raw.lastStopStep) ? raw.lastStopStep : -1 };
  } catch {
    return { warned: false, lastStopStep: -1 };
  }
};

/**
 * Stores the per-session notice state; failures are ignored.
 * @param {string} sessionId The session id.
 * @param {{warned: boolean, lastStopStep: number}} state The state.
 * @returns {void}
 */
const saveState = (sessionId, state) => {
  try {
    writeFileSync(statePath(sessionId), JSON.stringify(state));
  } catch {
    // Notices are best effort.
  }
};

/**
 * Builds the hook output for the event and context size and updates the notice state, so a notice
 * is not repeated until the context grows again after it shrank (for example after /compact).
 * @param {string} event The hook event name.
 * @param {string} sessionId The session id.
 * @param {number} tokens The context size.
 * @param {string} prompt The submitted prompt, for UserPromptSubmit.
 * @param {{warnTokens: number, stopTokens: number, repeatEveryTokens: number}} limits The limits.
 * @param {() => boolean} isMergeCheck Tells whether the current turn only reports (the merge check wake-up or the
 * report of a started session): over stopTokens it gets no stop hint, because the handoff waits for a user message. Called
 * only when the hint would otherwise be given.
 * @returns {object | null} The JSON output, or null when there is nothing to say.
 */
const buildOutput = (event, sessionId, tokens, prompt, limits, isMergeCheck) => {
  const { warnTokens, stopTokens, repeatEveryTokens } = limits;
  const state = loadState(sessionId);
  if (tokens < warnTokens) {
    if (state.warned || state.lastStopStep >= 0) saveState(sessionId, { warned: false, lastStopStep: -1 });
    return null;
  }
  if (tokens < stopTokens && state.lastStopStep >= 0) {
    saveState(sessionId, { ...state, lastStopStep: -1 });
    state.lastStopStep = -1;
  }
  if (tokens >= stopTokens && event === 'UserPromptSubmit' && !prompt.trimStart().startsWith('/') && !isChildSessionReport(prompt)) {
    return {
      decision: 'block',
      reason: contextStopReason(tokens, stopTokens),
    };
  }
  if (tokens >= stopTokens) {
    const step = Math.floor((tokens - stopTokens) / repeatEveryTokens);
    if (event !== 'PostToolUse' || step <= state.lastStopStep || isMergeCheck()) return null;
    saveState(sessionId, { warned: true, lastStopStep: step });
    return {
      hookSpecificOutput: {
        hookEventName: event,
        additionalContext: `Context is ${kilo(tokens)} tokens, over the ${kilo(stopTokens)} limit. Stop at the next safe point (not in the middle of a commit or a file edit), run /handoff and end your turn so the work continues in a new chat.`,
      },
    };
  }
  if (state.warned) return null;
  saveState(sessionId, { ...state, warned: true });
  return {
    systemMessage: contextWarning(tokens, stopTokens),
    hookSpecificOutput: {
      hookEventName: event,
      additionalContext: `Context is ${kilo(tokens)} tokens. Past ${kilo(stopTokens)} the work must continue in a new chat through /handoff, so plan a safe stopping point.`,
    },
  };
};

try {
  const input = JSON.parse(await readStdin());
  const event = input?.hook_event_name;
  if (!input?.agent_id && (event === 'UserPromptSubmit' || event === 'PostToolUse') && typeof input.transcript_path === 'string') {
    const tokens = readContextTokens(input.transcript_path);
    if (tokens !== null) {
      const output = buildOutput(event, String(input.session_id ?? 'unknown'), tokens, String(input.prompt ?? ''), loadConfig(), () => isMergeCheckTurn(input.transcript_path) || isChildReportTurn(input.transcript_path));
      if (output) process.stdout.write(JSON.stringify(output));
    }
  }
} catch {
  // Never block or break on an error.
}
