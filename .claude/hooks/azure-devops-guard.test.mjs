// Tests of azure-devops-guard.mjs: run as child processes with a hook input on stdin.
// Run with `node --test .claude/hooks/azure-devops-guard.test.mjs`.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const hookPath = join(dirname(fileURLToPath(import.meta.url)), "azure-devops-guard.mjs");
const PREFIX = "mcp__azure-devops__";

/**
 * Runs the hook with a raw stdin text.
 * @param {string} stdin - What the hook reads.
 * @returns {object | null} The parsed hook output, or null when it printed nothing.
 */
const runRaw = (stdin) => {
  const out = execFileSync(process.execPath, [hookPath], { encoding: "utf8", input: stdin });
  return out ? JSON.parse(out) : null;
};

/**
 * Runs the hook for a tool call.
 * @param {string} tool - The tool name without the server prefix.
 * @param {object} toolInput - The tool input.
 * @param {object} extra - Extra input fields such as `agent_id`.
 * @returns {object | null} The parsed hook output, or null when it printed nothing.
 */
const call = (tool, toolInput, extra = {}) =>
  runRaw(JSON.stringify({ hook_event_name: "PreToolUse", tool_name: `${PREFIX}${tool}`, tool_input: toolInput, ...extra }));

/**
 * Asserts that the call is denied with the delegation advice.
 * @param {object | null} output - The parsed hook output.
 */
const assertDenied = (output) => {
  assert.equal(output.hookSpecificOutput.hookEventName, "PreToolUse");
  assert.equal(output.hookSpecificOutput.permissionDecision, "deny");
  assert.match(output.hookSpecificOutput.permissionDecisionReason, /`devops` agent.*`general-purpose`/);
};

describe("main session", () => {
  test("a write is denied with the advice to delegate", () => {
    assertDenied(call("wit_work_item_write", { action: "update" }));
    assertDenied(call("wit_work_item_comment_write", { action: "add" }));
    assertDenied(call("repo_pull_request_thread_write", { action: "create" }));
  });

  test("a read outside the exceptions is denied", () => {
    assertDenied(call("wit_query", { action: "wiql" }));
    assertDenied(call("wit_work_item", { action: "get_batch" }));
    assertDenied(call("repo_pull_request", { action: "list" }));
    assertDenied(call("pipelines_build_log", {}));
  });

  test("a call without an action is denied", () => {
    assertDenied(call("wit_work_item", {}));
    assertDenied(call("repo_pull_request_write", undefined));
  });

  test("the three exceptions pass", () => {
    assert.equal(call("wit_work_item", { action: "get", id: 1 }), null);
    assert.equal(call("wit_work_item", { action: "list_comments", id: 1 }), null);
    assert.equal(call("repo_pull_request_write", { action: "create" }), null);
    assert.equal(call("repo_pull_request", { action: "get", pullRequestId: 1 }), null);
  });

  test("the other actions of an excepted tool are denied", () => {
    assertDenied(call("repo_pull_request_write", { action: "update" }));
    assertDenied(call("wit_work_item", { action: "update" }));
  });

  test("an agent_type without an agent_id is still the main session", () => {
    assertDenied(call("wit_work_item_write", { action: "update" }, { agent_type: "devops" }));
  });
});

describe("subagents", () => {
  test("a devops agent passes", () => {
    assert.equal(call("wit_work_item_write", { action: "update" }, { agent_id: "a1", agent_type: "devops" }), null);
  });

  test("a general-purpose agent passes", () => {
    assert.equal(call("repo_pull_request_thread_write", { action: "reply" }, { agent_id: "a2", agent_type: "general-purpose" }), null);
  });

  test("any agent with an agent_id passes", () => {
    assert.equal(call("wit_query", { action: "wiql" }, { agent_id: "a3" }), null);
  });
});

describe("failures of the hook itself", () => {
  test("broken input passes", () => {
    assert.equal(runRaw("not json"), null);
    assert.equal(runRaw(""), null);
    assert.equal(runRaw("null"), null);
  });

  test("a tool of another server passes", () => {
    assert.equal(runRaw(JSON.stringify({ tool_name: "mcp__other__wit_work_item_write", tool_input: {} })), null);
    assert.equal(runRaw(JSON.stringify({ tool_input: {} })), null);
  });
});
