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

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ctx-budget-test-"));
  sessionId = `test-${randomUUID()}`;
  writeFileSync(configPath(), JSON.stringify(LIMITS));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("context-budget PostToolUse over stopTokens", () => {
  test("an ordinary turn gets the handoff hint", () => {
    const output = run("PostToolUse", [userLine("Implement User Story 1"), assistantLine(OVER_STOP), toolResult, assistantLine(OVER_STOP)]);
    assert.match(output.hookSpecificOutput.additionalContext, /run \/handoff/);
  });

  test("a merge check wake-up gets no hint", () => {
    const wake = userLine("[merge-check] Merge check for pull request 226", { isMeta: true, turnOrigin: "scheduled" });
    const output = run("PostToolUse", [wake, assistantLine(OVER_STOP), toolResult, assistantLine(OVER_STOP)]);
    assert.equal(output, null);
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
    assert.equal(run("PostToolUse", [wake, assistantLine(OVER_STOP), skill, side, assistantLine(OVER_STOP)]), null);
  });

  test("a task notification, a companion entry or an odd content shape in the middle of a wake-up does not hide it", () => {
    const wake = userLine("[merge-check] Merge check for pull request 226", { isMeta: true });
    const notification = userLine("<task-notification><task-id>b1</task-id></task-notification>");
    const companion = userLine("companion text", { turnCompanion: true });
    const odd = userLine({ unexpected: true });
    assert.equal(run("PostToolUse", [wake, assistantLine(OVER_STOP), notification, companion, odd, assistantLine(OVER_STOP)]), null);
  });

  test("a wake-up with content blocks is recognised", () => {
    const wake = userLine([{ type: "text", text: "[merge-check] Merge check" }], { isMeta: true });
    assert.equal(run("PostToolUse", [wake, assistantLine(OVER_STOP)]), null);
  });

  test("an untagged wake-up of an older job is recognised", () => {
    const wake = userLine("Merge check for pull request 221 (Task 241)", { isMeta: true });
    assert.equal(run("PostToolUse", [wake, assistantLine(OVER_STOP)]), null);
  });

  test("a wake-up that starts beyond the small tail is found with the larger one", () => {
    const wake = userLine("[merge-check] Merge check", { isMeta: true });
    const padding = toolResultWith("x".repeat(300 * 1024));
    assert.equal(run("PostToolUse", [wake, assistantLine(OVER_STOP), padding, assistantLine(OVER_STOP)]), null);
  });

  test("a message the user typed with the tag is not a wake-up", () => {
    const output = run("PostToolUse", [userLine("[merge-check] please look"), assistantLine(OVER_STOP)]);
    assert.match(output.hookSpecificOutput.additionalContext, /run \/handoff/);
  });

  test("a tag in the middle of a prompt is not a wake-up", () => {
    const output = run("PostToolUse", [userLine("please explain [merge-check]"), assistantLine(OVER_STOP)]);
    assert.match(output.hookSpecificOutput.additionalContext, /run \/handoff/);
  });
});

describe("context-budget over stopTokens, other cases", () => {
  test("a merge check wake-up under the stop limit still gets the warning", () => {
    const wake = userLine("[merge-check] Merge check for pull request 226", { isMeta: true });
    const output = run("PostToolUse", [wake, assistantLine(UNDER_STOP)]);
    assert.match(output.hookSpecificOutput.additionalContext, /plan a safe stopping point/);
  });

  test("a user message is still blocked", () => {
    const transcript = join(dir, "t.jsonl");
    writeFileSync(transcript, assistantLine(OVER_STOP) + "\n");
    const out = execFileSync(process.execPath, [hookPath], {
      encoding: "utf8",
      env: hookEnv(),
      input: JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id: sessionId, transcript_path: transcript, prompt: "[merge-check] hello" }),
    });
    assert.equal(JSON.parse(out).decision, "block");
  });
});

describe("context-budget report of a child session", () => {
  const report = (prompt) => {
    const transcript = join(dir, "t.jsonl");
    writeFileSync(transcript, assistantLine(OVER_STOP) + "\n");
    const out = execFileSync(process.execPath, [hookPath], {
      encoding: "utf8",
      env: hookEnv(),
      input: JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id: sessionId, transcript_path: transcript, prompt }),
    });
    return out ? JSON.parse(out) : null;
  };

  const REPORT = '<system-reminder>\nThe session "US-249: PR" you started (local_083888e5-3d7d-4e98-937f-539bb2e4aba6) finished a turn.';

  test("a turn that a session report started gets no stop hint, a plain user turn does", () => {
    for (const start of [REPORT, "<side-sessions-event>\nfinished"]) {
      for (const extra of [{}, { isMeta: true }]) {
        assert.equal(run("PostToolUse", [userLine(start, extra), assistantLine(OVER_STOP), toolResultWith("ok"), assistantLine(OVER_STOP)]), null);
      }
    }
    assert.notEqual(run("PostToolUse", [userLine("jatka"), assistantLine(OVER_STOP), toolResultWith("ok"), assistantLine(OVER_STOP)]), null);
  });

  test("the side-sessions event is not blocked", () => {
    assert.equal(report("<side-sessions-event>\nfinished"), null);
  });

  test("only a prompt that starts with the reminder and names the session passes", () => {
    const blocked = [
      '<system-reminder>\nSomething else entirely.',
      `<system-reminder>\n${" ".repeat(700)}The session "x" you started (local_1) finished a turn.`,
      `Look at this: ${REPORT}`,
      "<system-reminder>\nThe session you started (local_1) finished a turn.",
    ];
    for (const prompt of blocked) assert.equal(report(prompt).decision, "block", prompt);
    assert.equal(report(`  \n${REPORT}`), null);
  });

  test("the report of a session the chat started is not blocked", () => {
    const prompt = '<system-reminder>\nThe session "US-249: PR" you started (local_083888e5-3d7d-4e98-937f-539bb2e4aba6) finished a turn.';
    assert.equal(report(prompt), null);
  });

  test("a user message that only quotes the words is still blocked", () => {
    assert.equal(report('The session "x" you started (local_1) finished a turn').decision, "block");
  });
});

describe("context-budget test isolation", () => {
  test("the state file goes to CONTEXT_BUDGET_STATE_DIR", () => {
    run("PostToolUse", [assistantLine(UNDER_STOP)]);
    assert.ok(readdirSync(dir).some((name) => name.startsWith("mycv-context-") && name.includes(sessionId)));
  });
});
