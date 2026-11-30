// Tests of the schedule check in worktree-sync.mjs: run as child processes in a throwaway clone of a throwaway origin.
// The task query is replaced by SYNC_MAIN_TASK_STATE and the log by SYNC_MAIN_LOG, so no real scheduled task is read.
// Run with `node --test .claude/hooks/worktree-sync.test.mjs`.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const hookPath = join(
  dirname(fileURLToPath(import.meta.url)),
  "worktree-sync.mjs",
);
const HOUR_MS = 3_600_000;
let dir = "";
let clone = "";
let logPath = "";

/**
 * Runs git in a folder.
 * @param {string} cwd - The folder.
 * @param {string[]} args - The git arguments.
 * @returns {string} The output.
 */
const git = (cwd, args) => exec("git", cwd, args);

/**
 * Runs a command in a folder, like the hook's own run helper (the command is a parameter, not a literal).
 * @param {string} command - The executable.
 * @param {string} cwd - The folder.
 * @param {string[]} args - The arguments.
 * @returns {string} The output.
 */
const exec = (command, cwd, args) =>
  execFileSync(command, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });

/**
 * Builds a sync log line that is the given number of hours old.
 * @param {number} hoursOld - The age of the line.
 * @returns {string} The line.
 */
const logLine = (hoursOld) =>
  `${new Date(Date.now() - hoursOld * HOUR_MS).toISOString()} already at origin/main`;

/**
 * Runs the hook in the clone.
 * @param {{ task: string | null, log: string | null }} setup - The task state (null leaves the real query on) and the log content; null means no log file.
 * @returns {string} The additional context; empty when the hook printed nothing.
 */
const runHook = ({ task, log }) => {
  if (log !== null) writeFileSync(logPath, log);
  const env = {
    ...process.env,
    CLAUDE_PROJECT_DIR: clone,
    SYNC_MAIN_LOG: logPath,
    SYNC_MAIN_TASK_STATE: task,
  };
  if (task === null) delete env.SYNC_MAIN_TASK_STATE;
  delete env.CLAUDE_CODE_REMOTE;
  const out = execFileSync(process.execPath, [hookPath], {
    encoding: "utf8",
    env,
  });
  return out ? JSON.parse(out).hookSpecificOutput.additionalContext : "";
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "worktree-sync-test-"));
  const origin = join(dir, "origin.git");
  clone = join(dir, "clone");
  logPath = join(dir, "sync.log");
  git(dir, ["init", "--bare", "--initial-branch=main", origin]);
  git(dir, ["clone", origin, clone]);
  git(clone, ["switch", "-c", "main"]);
  git(clone, [
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@example.test",
    "commit",
    "--allow-empty",
    "-m",
    "init",
  ]);
  git(clone, ["push", "-u", "origin", "main"]);
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("up-to-date main", () => {
  test("is silent when the task exists and the log is fresh", () => {
    assert.equal(runHook({ task: "registered", log: logLine(0.1) }), "");
  });

  test("is silent when the task query result is unknown and the log is fresh", () => {
    assert.equal(runHook({ task: "unknown", log: logLine(0.1) }), "");
  });

  test("reports a missing task", () => {
    const note = runHook({ task: "missing", log: logLine(0.1) });
    assert.match(
      note,
      /up to date, but the scheduled task 'MyCV sync main checkout' is not registered/,
    );
    assert.match(note, /hooks\.md/);
  });

  test("reports a missing log", () => {
    const note = runHook({ task: "registered", log: null });
    assert.match(
      note,
      /up to date, but the sync script's log was not found or is empty/,
    );
  });

  test("reports an empty log", () => {
    assert.match(
      runHook({ task: "registered", log: "" }),
      /log was not found or is empty/,
    );
  });

  test("reports a stale log once, with the machine-off possibility", () => {
    const note = runHook({ task: "registered", log: logLine(5) });
    assert.match(note, /last line of the sync script's log is 5 h old/);
    assert.match(note, /machine was off/);
    assert.equal(note.split("is 5 h old").length, 2);
  });

  test("gives one reason when both the task and the log are missing", () => {
    const note = runHook({ task: "missing", log: null });
    assert.match(note, /is not registered/);
    assert.doesNotMatch(note, /log was not found/);
  });
});

describe("real task query", () => {
  test(
    "stays silent on a platform without the scheduled task",
    { skip: process.platform === "win32" },
    () => {
      assert.equal(runHook({ task: null, log: null }), "");
    },
  );

  test(
    "reads the real task list on Windows without failing",
    { skip: process.platform !== "win32" },
    () => {
      const note = runHook({ task: null, log: logLine(0.1) });
      assert.match(
        note,
        /^$|up to date, but the scheduled task 'MyCV sync main checkout' is not registered/,
      );
    },
  );
});

describe("main checkout with another problem", () => {
  test("gives the schedule reason once and no separate log line", () => {
    git(clone, ["switch", "-c", "feat/x"]);
    const note = runHook({ task: "registered", log: logLine(5) });
    assert.match(note, /is on branch 'feat\/x', not main/);
    assert.equal(note.split("h old").length, 2);
    assert.doesNotMatch(note, /The last line of the sync script's log:/);
  });

  test("quotes the log line when the schedule looks fine", () => {
    git(clone, ["switch", "-c", "feat/x"]);
    const note = runHook({ task: "registered", log: logLine(0.1) });
    assert.match(note, /The last line of the sync script's log:/);
    assert.doesNotMatch(note, /Sync schedule:/);
  });
});
