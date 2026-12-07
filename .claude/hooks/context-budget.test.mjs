// Tests of context-budget.mjs: run as child processes against a temporary transcript.
// Run with `node --test .claude/hooks/context-budget.test.mjs`.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const hookPath = join(dirname(fileURLToPath(import.meta.url)), "context-budget.mjs");
const LIMITS = { warnTokens: 100_000, stopTokens: 200_000, repeatEveryTokens: 25_000 };
const OVER_STOP = LIMITS.stopTokens + 50_000;
const UNDER_STOP = LIMITS.warnTokens + 60_000;
const configPath = () => join(dir, "limits.json");
const hookEnv = () => ({ ...process.env, CONTEXT_BUDGET_CONFIG: configPath(), CONTEXT_BUDGET_STATE_DIR: dir });
let dir = "";
let sessionId = "";

/**
 * Builds a transcript line for a user message.
 * @param {string | object[]} content - A prompt text or content blocks.
 * @param {object} extra - Extra entry fields.
 * @returns {string} One JSONL line.
 */
const userLine = (content, extra = {}) =>
  JSON.stringify({ type: "user", isSidechain: false, message: { role: "user", content }, ...extra });

/**
 * Builds a transcript line for a main-chain assistant message with a context size.
 * @param {number} tokens - The input tokens.
 * @returns {string} One JSONL line.
 */
const assistantLine = (tokens) =>
  JSON.stringify({ type: "assistant", isSidechain: false, message: { role: "assistant", usage: { input_tokens: tokens } } });

/**
 * Runs the hook for an event over a transcript made of the lines.
 * @param {string} event - The hook event name.
 * @param {string[]} lines - The transcript lines.
 * @returns {object | null} The parsed hook output, or null when it printed nothing.
 */
const run = (event, lines) => {
  const transcript = join(dir, "transcript.jsonl");
  writeFileSync(transcript, lines.join("\n") + "\n");
  const out = execFileSync(process.execPath, [hookPath], {
    encoding: "utf8",
    env: hookEnv(),
    input: JSON.stringify({ hook_event_name: event, session_id: sessionId, transcript_path: transcript, prompt: "" }),
  });
  return out ? JSON.parse(out) : null;
};

/**
 * Builds a tool result transcript line.
 * @param {string} content - The result text.
 * @returns {string} One JSONL line.
 */
const toolResultWith = (content) => userLine([{ type: "tool_result", tool_use_id: "t1", content }]);

const toolResult = toolResultWith("ok");

/**
 * Reads the stop hint for Claude from a hook output.
 * @param {object | null} output - The hook output.
 * @returns {string | undefined} The additional context, or undefined when there is none.
 */
const hintOf = (output) => output?.hookSpecificOutput?.additionalContext;

/**
 * Runs the hook for a submitted prompt over a transcript of the given context size.
 * @param {string} prompt - The submitted prompt.
 * @param {number} tokens - The context size.
 * @returns {object | null} The parsed hook output, or null when it printed nothing.
 */
const submit = (prompt, tokens = OVER_STOP) => {
  const transcript = join(dir, "t.jsonl");
  writeFileSync(transcript, assistantLine(tokens) + "\n");
  const out = execFileSync(process.execPath, [hookPath], {
    encoding: "utf8",
    env: hookEnv(),
    input: JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id: sessionId, transcript_path: transcript, prompt }),
  });
  return out ? JSON.parse(out) : null;
};

const REPORT = '<system-reminder>\nThe session "US-249: PR" you started (local_083888e5-3d7d-4e98-937f-539bb2e4aba6) finished a turn.';

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ctx-budget-test-"));
  sessionId = `test-${randomUUID()}`;
  writeFileSync(configPath(), JSON.stringify(LIMITS));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("context-budget PostToolUse stop hint", () => {
  test("an ordinary turn gets the handoff hint, which waits for the running subagents", () => {
    const output = run("PostToolUse", [userLine("Implement User Story 1"), assistantLine(OVER_STOP), toolResult, assistantLine(OVER_STOP)]);
    assert.match(hintOf(output), /Finish the step in progress.*wait for the running subagents and process their reports, then run \/handoff/);
    assert.equal(output.decision, undefined);
    assert.equal(output.continue, undefined);
  });

  test("a merge check wake-up gets no hint", () => {
    const wake = userLine("[merge-check] Merge check for pull request 226", { isMeta: true, turnOrigin: "scheduled" });
    const output = run("PostToolUse", [wake, assistantLine(OVER_STOP), toolResult, assistantLine(OVER_STOP)]);
    assert.equal(hintOf(output), undefined);
  });

  test("the user's message after a wake-up gets the hint again", () => {
    const wake = userLine("[merge-check] Merge check for pull request 226", { isMeta: true });
    const output = run("PostToolUse", [wake, assistantLine(OVER_STOP), userLine("continue"), assistantLine(OVER_STOP), toolResult]);
    assert.match(output.hookSpecificOutput.additionalContext, /run \/handoff/);
  });

  test("a skill body or a sidechain entry in the middle of a wake-up does not hide it", () => {
    const wake = userLine("[merge-check] Merge check for pull request 226", { isMeta: true });
    const skill = userLine([{ type: "text", text: "Base directory for this skill: x" }], { isMeta: true, sourceToolUseID: "t1" });
    const side = userLine("sub prompt", { isSidechain: true });
    assert.equal(hintOf(run("PostToolUse", [wake, assistantLine(OVER_STOP), skill, side, assistantLine(OVER_STOP)])), undefined);
  });

  test("a task notification, a companion entry or an odd content shape in the middle of a wake-up does not hide it", () => {
    const wake = userLine("[merge-check] Merge check for pull request 226", { isMeta: true });
    const notification = userLine("<task-notification><task-id>b1</task-id></task-notification>");
    const companion = userLine("companion text", { turnCompanion: true });
    const odd = userLine({ unexpected: true });
    assert.equal(hintOf(run("PostToolUse", [wake, assistantLine(OVER_STOP), notification, companion, odd, assistantLine(OVER_STOP)])), undefined);
  });

  test("a wake-up with content blocks is recognised", () => {
    const wake = userLine([{ type: "text", text: "[merge-check] Merge check" }], { isMeta: true });
    assert.equal(hintOf(run("PostToolUse", [wake, assistantLine(OVER_STOP)])), undefined);
  });

  test("an untagged wake-up of an older job is recognised", () => {
    const wake = userLine("Merge check for pull request 221 (Task 241)", { isMeta: true });
    assert.equal(hintOf(run("PostToolUse", [wake, assistantLine(OVER_STOP)])), undefined);
  });

  test("a wake-up that starts beyond the small tail is found with the larger one", () => {
    const wake = userLine("[merge-check] Merge check", { isMeta: true });
    const padding = toolResultWith("x".repeat(300 * 1024));
    assert.equal(hintOf(run("PostToolUse", [wake, assistantLine(OVER_STOP), padding, assistantLine(OVER_STOP)])), undefined);
  });

  test("a message the user typed with the tag is not a wake-up", () => {
    const output = run("PostToolUse", [userLine("[merge-check] please look"), assistantLine(OVER_STOP)]);
    assert.match(output.hookSpecificOutput.additionalContext, /run \/handoff/);
  });

  test("a tag in the middle of a prompt is not a wake-up", () => {
    const output = run("PostToolUse", [userLine("please explain [merge-check]"), assistantLine(OVER_STOP)]);
    assert.match(output.hookSpecificOutput.additionalContext, /run \/handoff/);
  });

  test("a merge check wake-up under the stop limit still gets the warning", () => {
    const wake = userLine("[merge-check] Merge check for pull request 226", { isMeta: true });
    const output = run("PostToolUse", [wake, assistantLine(UNDER_STOP)]);
    assert.match(output.hookSpecificOutput.additionalContext, /plan a safe stopping point/);
  });
});

describe("context-budget never blocks a message", () => {
  const prompts = {
    "a user message": "jatka",
    "a subagent report": '<agent-message from="qa">\nAll checks passed.\n</agent-message>',
    "a subagent hand-back": "[Subagent hand-back] All checks passed.",
    "a task notification": "<task-notification><task-id>b1</task-id></task-notification>",
    "the report of a child session": REPORT,
    "the side-sessions event": "<side-sessions-event>\nfinished",
  };

  for (const [name, prompt] of Object.entries(prompts)) {
    test(`${name} passes over stopTokens with only a warning to the user`, () => {
      const output = submit(prompt);
      assert.deepEqual(Object.keys(output), ["systemMessage"]);
      assert.match(output.systemMessage, /Konteksti on 250k tokenia, yli rajan 200k/);
      assert.doesNotMatch(output.systemMessage, /estet|sallitaan/);
    });
  }
});

describe("context-budget warning steps over stopTokens", () => {
  const turn = (tokens) => run("PostToolUse", [userLine("jatka"), assistantLine(tokens)]);

  test("the user is warned at most once per step, and again after the context shrank", () => {
    const first = LIMITS.stopTokens + 1_000;
    const sameStep = LIMITS.stopTokens + LIMITS.repeatEveryTokens - 1;
    const nextStep = LIMITS.stopTokens + LIMITS.repeatEveryTokens;
    assert.ok(submit("jatka", first).systemMessage);
    assert.equal(submit("jatka", first), null);
    assert.equal(submit("[Subagent hand-back] done", sameStep), null);
    assert.ok(submit("jatka", nextStep).systemMessage);
    assert.equal(submit("jatka", nextStep), null);
    submit("jatka", UNDER_STOP);
    assert.ok(submit("jatka", first).systemMessage);
  });

  test("a warning on a submitted message does not use up Claude's hint of the same step", () => {
    assert.ok(submit("jatka").systemMessage);
    const output = turn(OVER_STOP);
    assert.equal(output.systemMessage, undefined);
    assert.match(hintOf(output), /run \/handoff/);
    assert.equal(turn(OVER_STOP), null);
  });

  test("a tool call warns the user and hints Claude together, once per step", () => {
    const output = turn(OVER_STOP);
    assert.ok(output.systemMessage);
    assert.match(hintOf(output), /run \/handoff/);
    assert.equal(turn(OVER_STOP), null);
    assert.equal(submit("jatka"), null);
    const next = turn(OVER_STOP + LIMITS.repeatEveryTokens);
    assert.ok(next.systemMessage);
    assert.ok(hintOf(next));
  });
});

describe("context-budget report of a child session", () => {
  test("a turn that a session report started gets no stop hint, a plain user turn does", () => {
    for (const start of [REPORT, `  \n${REPORT}`, "<side-sessions-event>\nfinished"]) {
      for (const extra of [{}, { isMeta: true }]) {
        assert.equal(hintOf(run("PostToolUse", [userLine(start, extra), assistantLine(OVER_STOP), toolResult, assistantLine(OVER_STOP)])), undefined);
      }
    }
    assert.ok(hintOf(run("PostToolUse", [userLine("jatka"), assistantLine(OVER_STOP), toolResult, assistantLine(OVER_STOP)])));
  });

  test("only a prompt that starts with the reminder and names the session counts as a report", () => {
    const ordinary = [
      "<system-reminder>\nSomething else entirely.",
      `<system-reminder>\n${" ".repeat(700)}The session "x" you started (local_1) finished a turn.`,
      `Look at this: ${REPORT}`,
      "<system-reminder>\nThe session you started (local_1) finished a turn.",
      'The session "x" you started (local_1) finished a turn',
    ];
    for (const start of ordinary) {
      sessionId = `test-${randomUUID()}`;
      assert.ok(hintOf(run("PostToolUse", [userLine(start), assistantLine(OVER_STOP)])), start);
    }
  });
});

describe("context-budget subagent report in the middle of a turn", () => {
  const PREAMBLE = "Another Claude session sent a message:\n";
  const HAND_BACK = '<agent-message from="qa">\n[Subagent hand-back] All checks passed.\n</agent-message>';
  const peer = { isMeta: true, origin: { kind: "peer" }, turnOrigin: "peer" };
  const after = (start, report) => run("PostToolUse", [start, assistantLine(OVER_STOP), report, assistantLine(OVER_STOP), toolResult]);

  test("a merge check wake-up and a child report turn stay without the hint", () => {
    const starts = [userLine("[merge-check] Merge check", { isMeta: true }), userLine(REPORT)];
    for (const text of [PREAMBLE + HAND_BACK, HAND_BACK, "[Subagent hand-back] done"]) {
      for (const start of starts) {
        sessionId = `test-${randomUUID()}`;
        assert.equal(hintOf(after(start, userLine(text, peer))), undefined, text);
      }
    }
  });

  test("a normal user turn still gets the hint", () => {
    assert.ok(hintOf(after(userLine("jatka"), userLine(PREAMBLE + HAND_BACK, peer))));
  });

  test("a quoted report and a message of another session start a turn of their own", () => {
    const wake = userLine("[merge-check] Merge check", { isMeta: true });
    const others = [
      userLine(`Look at this: ${PREAMBLE}${HAND_BACK}`),
      userLine("why does it say [Subagent hand-back]?"),
      userLine(`${PREAMBLE}<cross-session-message from="x">\nhi\n</cross-session-message>`, peer),
    ];
    for (const message of others) {
      sessionId = `test-${randomUUID()}`;
      assert.ok(hintOf(after(wake, message)), message);
    }
  });
});

describe("context-budget bad state file", () => {
  for (const content of ['{"warned":true,"lastStopStep":"x"}', "not json"]) {
    test(`${content} still gives the warning and the hint over stopTokens`, () => {
      run("PostToolUse", [assistantLine(UNDER_STOP)]);
      const name = readdirSync(dir).find((file) => file.startsWith("mycv-context-"));
      writeFileSync(join(dir, name), content);
      const output = run("PostToolUse", [userLine("jatka"), assistantLine(OVER_STOP)]);
      assert.match(output.systemMessage, /yli rajan 200k/);
      assert.match(hintOf(output), /run \/handoff/);
    });
  }
});

describe("context-budget test isolation", () => {
  test("the state file goes to CONTEXT_BUDGET_STATE_DIR", () => {
    run("PostToolUse", [assistantLine(UNDER_STOP)]);
    assert.ok(readdirSync(dir).some((name) => name.startsWith("mycv-context-") && name.includes(sessionId)));
  });
});
