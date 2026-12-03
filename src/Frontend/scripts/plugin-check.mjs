import {
  cpSync,
  existsSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { createRequire } from "node:module"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { spawnSync } from "node:child_process"

/**
 * Claude Code version used by the `test` mode. It must equal the version in the header of `.claude/plugin-types/claude-code/index.d.ts` (see `.claude/rules/hooks.md`).
 */
const CLAUDE_CODE_VERSION = "2.1.330"

const repoRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
)
const snapshotDir = join(repoRoot, ".claude", "plugin-types")
const mode = process.argv[2]

/**
 * Fails the run with a message.
 * @param {string} message What went wrong.
 * @returns {never} Never returns.
 */
function fail(message) {
  console.error(message)
  process.exit(1)
}

/**
 * Lists the version-controlled plugin folders under `.claude/skills`: the skills that have a `!.claude/skills/<name>/` exception in the root `.gitignore` and a `.claude-plugin/plugin.json`. Local skills without an exception are never touched. It reads the files instead of running git, so no command is looked up through PATH.
 * @returns {string[]} Absolute plugin folder paths, sorted by skill name.
 */
function findPlugins() {
  const skillsDir = join(repoRoot, ".claude", "skills")
  const exceptions = readFileSync(
    join(repoRoot, ".gitignore"),
    "utf8",
  ).matchAll(/^!\.claude\/skills\/([\w.-]+)\/[ \t]*$/gm)
  return Array.from(exceptions, (match) => match[1])
    .toSorted((a, b) => a.localeCompare(b))
    .map((name) => join(skillsDir, name))
    .filter((dir) => existsSync(join(dir, ".claude-plugin", "plugin.json")))
}

/**
 * Copies the committed type snapshot into the plugin and type-checks it.
 * @param {string} pluginDir Absolute plugin folder.
 * @returns {number | null} Exit status of tsc.
 */
function checkTypes(pluginDir) {
  const typesDir = join(pluginDir, ".claude-plugin", "types")
  rmSync(typesDir, { recursive: true, force: true })
  cpSync(snapshotDir, typesDir, { recursive: true })
  renameSync(
    join(typesDir, "plugin-tsconfig.json"),
    join(typesDir, "tsconfig.json"),
  )
  writeFileSync(join(typesDir, ".gitignore"), "*\n")
  const tsc = createRequire(
    join(repoRoot, "src", "Frontend", "package.json"),
  ).resolve("typescript/bin/tsc")
  return reportSpawnError(
    spawnSync(process.execPath, [tsc, "-p", pluginDir], {
      cwd: repoRoot,
      stdio: "inherit",
    }),
  )
}

/**
 * Prints why a child process could not be started or was killed, then returns its status.
 * @param {import("node:child_process").SpawnSyncReturns<Buffer>} result Result of `spawnSync`.
 * @returns {number | null} Exit status of the child process.
 */
function reportSpawnError(result) {
  if (result.error) {
    console.error(`Could not run the command: ${result.error.message}`)
  } else if (result.status === null) {
    console.error(`The command was stopped by signal ${result.signal}.`)
  }
  return result.status
}

/**
 * Finds the npx script of the running Node.js installation. npx is never looked up through PATH.
 * `npm_execpath`, which `npm run` sets, covers layouts that keep npm away from Node.js.
 * @returns {string} Absolute path of `npx-cli.js`.
 */
function findNpxCli() {
  const nodeDir = dirname(process.execPath)
  const npmDirs = [
    join(nodeDir, "node_modules", "npm", "bin"),
    join(nodeDir, "..", "lib", "node_modules", "npm", "bin"),
  ]
  if (process.env.npm_execpath) {
    npmDirs.push(dirname(process.env.npm_execpath))
  }
  const npxCli = npmDirs
    .map((dir) => join(dir, "npx-cli.js"))
    .find((candidate) => existsSync(candidate))
  return npxCli ?? fail(`npx-cli.js was not found in: ${npmDirs.join(", ")}`)
}

/**
 * Runs the plugin's tests with the pinned Claude Code CLI through npx.
 * @param {string} pluginDir Absolute plugin folder.
 * @returns {number | null} Exit status of the test run.
 */
function runTests(pluginDir) {
  const args = [
    findNpxCli(),
    "--yes",
    `@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}`,
    "plugin",
    "test",
    pluginDir,
  ]
  const result = spawnSync(process.execPath, args, {
    cwd: repoRoot,
    stdio: "inherit",
    env: {
      ...process.env,
      DISABLE_AUTOUPDATER: "1",
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    },
  })
  return reportSpawnError(result)
}

if (mode !== "types" && mode !== "test") {
  console.error("Usage: node scripts/plugin-check.mjs <types|test>")
  process.exit(2)
}

const plugins = findPlugins()
if (plugins.length === 0) {
  fail("No plugins found under .claude/skills.")
}
if (mode === "types" && !existsSync(snapshotDir)) {
  fail(`Type snapshot folder is missing: ${snapshotDir}`)
}

let failed = false
for (const pluginDir of plugins) {
  console.log(`${mode} ${pluginDir}`)
  const status = mode === "types" ? checkTypes(pluginDir) : runTests(pluginDir)
  if (status !== 0) {
    failed = true
  }
}

process.exit(failed ? 1 : 0)
