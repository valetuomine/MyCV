// PreToolUse hook (matcher `mcp__azure-devops__.*`): keeps the main session out of Azure DevOps work, as the
// Delegation section of CLAUDE.md says. A call that carries an `agent_id` comes from a subagent (any type) and passes.
// Main-session calls pass only for the three named exceptions; every other one is denied with the advice to hand the
// work to the `devops` agent (`general-purpose` when it is not in the agent list). `agent_type` is never used: it is
// also set for the main session under `claude --agent`. Any failure of the hook itself lets the call through.
import { readFileSync } from 'node:fs';

const SERVER_PREFIX = 'mcp__azure-devops__';

/**
 * The tools the main session may call, each with the `action` values that stay allowed.
 * @type {Record<string, string[]>}
 */
const MAIN_SESSION_ALLOWED = {
  wit_work_item: ['get', 'list_comments'],
  repo_pull_request_write: ['create'],
  repo_pull_request: ['get'],
};

const DENY_REASON =
  'Blocked by the Delegation rule in CLAUDE.md: the main session does no Azure DevOps work itself. Hand this call to the `devops` agent through the Agent tool, or to `general-purpose` when `devops` is not in the agent list (a cloud session or a fresh clone). The main session may only read the work item it implements (wit_work_item get or list_comments), create the pull request (repo_pull_request_write create) and read a pull request for the merge check (repo_pull_request get).';

/**
 * Tells whether a call of the main session is one of the named exceptions.
 * @param {string} toolName The full tool name.
 * @param {unknown} toolInput The tool input of the call.
 * @returns {boolean} True when the main session may make the call.
 */
const isAllowedForMainSession = (toolName, toolInput) => {
  const actions = MAIN_SESSION_ALLOWED[toolName.slice(SERVER_PREFIX.length)];
  const action = toolInput?.action;
  return actions !== undefined && typeof action === 'string' && actions.includes(action);
};

try {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  const toolName = input?.tool_name;
  const fromSubagent = Boolean(input?.agent_id);
  if (typeof toolName === 'string' && toolName.startsWith(SERVER_PREFIX) && !fromSubagent && !isAllowedForMainSession(toolName, input.tool_input)) {
    process.stdout.write(
      JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: DENY_REASON } }),
    );
  }
} catch {
  // Never block a call on an error of the hook itself.
}
