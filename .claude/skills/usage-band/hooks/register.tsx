import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionMeasureInput } from 'claude-code'

import type { ContextNotice, LastTurn, ModelHint, Toolbar, UsageLimitState } from '../types'
import {
  advanceUsageLimits,
  budgetWarning,
  checkGitOperation,
  coldSessionWarning,
  computeLimit,
  contextOverWarning,
  contextWarning,
  findGitOperations,
  needsBranch,
  findWorkItem,
  formatEstimate,
  isChildSessionReport,
  isShellTool,
  isSubagentReport,
  kilo,
  operationDirectory,
  parseBudgetConfig,
  parseColdConfig,
  parseContextLimits,
  parseEstimate,
  parseUsageLimits,
  syncStatus,
  usageLimitToast,
} from './core.mjs'

/**
 * The model recommendation bar of the work item that the first message names, drawn on all surfaces,
 * and the usage row and warnings for the surfaces that have no status line
 * (the desktop app and the VS Code panel). The terminal keeps the status line and the settings hooks
 * in .claude/hooks/, so the usage row and warnings are off while a terminal draws the session.
 * The handoff at the usage limits is the exception: it has no counterpart there, so it runs on every surface.
 * The settings files stay in .claude/hooks/ and are read from there, so they remain the only source.
 */

const line = atom({ plugin: 'usage-band', key: 'line' } as const, '')
const notice = atom({ plugin: 'usage-band', key: 'contextNotice' } as const, { warned: false, overStep: -1 } as ContextNotice)

const hint = atom({ plugin: 'usage-band', key: 'modelHint' } as const, { checked: false, text: '', generation: 0 } as ModelHint)

const lastTurn = atom({ plugin: 'usage-band', key: 'lastTurn' } as const, { activeAt: 0, running: false } as LastTurn)

const toolbar = atom({ plugin: 'usage-band', key: 'toolbar' } as const, { available: false } as Toolbar)

const usageLimits = atom({ plugin: 'usage-band', key: 'usageLimits' } as const, { over: [], handoffRan: false, seen: [] } as UsageLimitState)

type Figures = Pick<SessionMeasureInput, 'context' | 'rateLimits'>
type Config = { budget: ReturnType<typeof parseBudgetConfig>; context: ReturnType<typeof parseContextLimits> }

/** `base64(':proxy-injected')`: the placeholder token of the cloud environment, whose network secret the proxy swaps for the real one. */
const PLACEHOLDER_TOKEN = 'OnByb3h5LWluamVjdGVk'

/** Reads a JSON file relative to the plugin folder; undefined when it is missing or bad. */
const readJson = async ($: EngineInterface, relative: string): Promise<unknown> => {
  try {
    return JSON.parse(await $.fs.read(`${$.plugin.root}/${relative}`))
  } catch {
    return undefined
  }
}

/** Reads the budget and context settings that the settings hooks read too. */
const loadConfig = async ($: EngineInterface): Promise<Config> => ({
  budget: parseBudgetConfig(await readJson($, '../../hooks/usage-budget.json')),
  context: parseContextLimits(await readJson($, '../../hooks/context-budget.json')),
})

/** Fetches the work item's `Työmäärä` line and keeps its recommendation for the bar; any failure leaves the bar out. */
const fetchHint = async ($: EngineInterface, label: string, id: string, generation: number) => {
  try {
    const { projectUrl } = (await readJson($, '../../azure-devops.json')) as { projectUrl: string }
    const token = (await $.env.get('AZURE_DEVOPS_MCP')) || PLACEHOLDER_TOKEN
    const response = await $.http.fetch(`${projectUrl}/_apis/wit/workitems/${id}?fields=System.Description&api-version=7.1`, {
      headers: { Authorization: `Basic ${token}` },
    })
    if (response.status !== 200) return
    const html = (JSON.parse(response.text) as { fields?: Record<string, string> }).fields?.['System.Description']
    const estimate = html ? parseEstimate(html) : null
    if (estimate) await update($, hint, s => (s.generation === generation ? { ...s, text: formatEstimate(label, estimate) } : s))
  } catch {
    return
  }
}

/**
 * Looks up the work item that the first message of a chat names, once per chat (a failed lookup is not retried).
 * The lookup runs from a timer, so the message is never held back.
 */
const startHint = async ($: EngineInterface, text: string) => {
  try {
    const { checked, generation } = await read($, hint)
    if (checked) return
    await update($, hint, s => ({ ...s, checked: true, text: '' }))
    const item = findWorkItem(text)
    if (!item) return
    $.clock.after(0, () => {
      fetchHint($, item.label, item.id, generation).catch(() => undefined)
    })
  } catch {
    return
  }
}

/** True when the session draws on a surface and none of them is the terminal. */
const isAppOnly = async ($: EngineInterface) => {
  const surfaces = await $.session.surfaces()
  return surfaces.length > 0 && !surfaces.includes('terminal')
}

const toSeconds = (iso?: string) => (iso ? Date.parse(iso) / 1000 : Number.NaN)

const pad = (n: number) => String(n).padStart(2, '0')

/** ` (nollautuu HH:MM)` in local time, or '' when the time is missing or already past. */
const resetsText = (iso: string | undefined, nowSeconds: number) => {
  const seconds = toSeconds(iso)
  if (!Number.isFinite(seconds) || seconds <= nowSeconds) return ''
  const d = new Date(seconds * 1000)
  return ` (nollautuu ${pad(d.getHours())}:${pad(d.getMinutes())})`
}

/**
 * `Viikko 22 % / 14 % · 5 h 64 % (nollautuu 00:30) · Konteksti 92k / 200k (46 %)`, leaving out what is not known.
 * The context is shown against stopTokens, the limit where the work moves to a new chat, not the model's window.
 */
export const formatLine = ({ context, rateLimits }: Figures, shares: number[], nowSeconds: number, stopTokens: number) => {
  const week = rateLimits.find(r => r.kind === 'seven_day')
  const five = rateLimits.find(r => r.kind === 'five_hour')
  const parts: string[] = []
  if (week) {
    const resetsAt = toSeconds(week.resetsAt)
    const limit =
      Number.isFinite(resetsAt) && resetsAt > nowSeconds
        ? ` / ${Math.round(computeLimit(resetsAt, nowSeconds, shares).limit)} %`
        : ''
    parts.push(`Viikko ${Math.round(week.percentUsed)} %${limit}`)
  }
  if (five) parts.push(`5 h ${Math.round(five.percentUsed)} %${resetsText(five.resetsAt, nowSeconds)}`)
  if (context.tokens !== undefined) {
    parts.push(`Konteksti ${kilo(context.tokens)} / ${kilo(stopTokens)} (${Math.floor((context.tokens / stopTokens) * 100)} %)`)
  }
  return parts.join(' · ')
}

/** Shows a store-marked toast once: the marker outlives the session, so a day's warning shows once. */
const claimOnce = async ($: EngineInterface, key: string) => {
  if ((await $.store.get(key)) === true) return false
  await $.store.set(key, true)
  return true
}

/** The weekly budget warnings of usage-budget.mjs: near and over the day's limit, each once a day. */
const warnBudget = async ($: EngineInterface, figures: Figures, config: Config, nowSeconds: number) => {
  const week = figures.rateLimits.find(r => r.kind === 'seven_day')
  const resetsAt = toSeconds(week?.resetsAt)
  if (!week || !Number.isFinite(resetsAt)) return
  const warning = budgetWarning(week.percentUsed, resetsAt, nowSeconds, config.budget)
  if (!warning) return
  if (warning.level === 'over') {
    const first = await claimOnce($, `budget-${warning.key}-over`)
    await claimOnce($, `budget-${warning.key}-near`)
    if (first) $.ui.toast(warning.text)
    return
  }
  if (await claimOnce($, `budget-${warning.key}-near`)) $.ui.toast(warning.text)
}

/**
 * The context warnings of context-budget.mjs, toasts that hold nothing back: once a session between warnTokens and
 * stopTokens, and over stopTokens once per repeatEveryTokens step. They start again after the context shrank.
 */
const warnContext = async ($: EngineInterface, tokens: number | undefined, config: Config) => {
  if (tokens === undefined) return
  const { warnTokens, stopTokens, repeatEveryTokens } = config.context
  const state = await read($, notice)
  if (tokens < warnTokens) {
    if (state.warned || state.overStep >= 0) await update($, notice, () => ({ warned: false, overStep: -1 }))
    return
  }
  if (tokens < stopTokens) {
    if (!state.warned || state.overStep >= 0) await update($, notice, () => ({ warned: true, overStep: -1 }))
    if (!state.warned) $.ui.toast(contextWarning(tokens, stopTokens))
    return
  }
  const step = Math.floor((tokens - stopTokens) / repeatEveryTokens)
  if (step <= state.overStep) return
  await update($, notice, () => ({ warned: true, overStep: step }))
  $.ui.toast(contextOverWarning(tokens, stopTokens))
}

/**
 * Runs /handoff because a usage window is full. If the command is rejected, the skill is asked for in a prompt
 * instead, and a toast tells when that fails too.
 */
const startHandoff = async ($: EngineInterface) => {
  try {
    await $.command.run({ command: 'handoff', args: 'usage-limit' })
  } catch {
    try {
      await $.prompt.submit({ text: 'Aja /handoff-skilli argumentilla usage-limit.' })
    } catch {
      $.ui.toast('/handoff ei käynnistynyt: kirjoita itse /handoff usage-limit.')
    }
  }
}

/**
 * At the limits of usage-limits.json: a toast when a usage window goes over and one /handoff while any is over, but
 * none for a window that is already over at its first reading in the session.
 * It runs on every surface that draws the session, the terminal included, because no status line or settings hook
 * does this (and the desktop app with Remote Control reports a terminal surface). No message is held back and no
 * session is started; any error is swallowed. The run is decided inside update(), which retries on a concurrent
 * write, so two quick measurements cannot both start it.
 */
const watchUsageLimits = async ($: EngineInterface, rateLimits: Figures['rateLimits'], nowSeconds: number) => {
  try {
    if ((await $.session.surfaces()).length === 0) return
    const limits = parseUsageLimits(await readJson($, '../../hooks/usage-limits.json'))
    let step: ReturnType<typeof advanceUsageLimits> | undefined
    await update($, usageLimits, state => {
      step = advanceUsageLimits(state, rateLimits, limits, nowSeconds)
      return step.state
    })
    if (!step || step.crossed.length === 0) return
    $.ui.toast(usageLimitToast(step.crossed, step.mode))
    if (step.run) {
      $.clock.after(0, () => {
        startHandoff($).catch(() => undefined)
      })
    }
  } catch {
    return
  }
}

/**
 * When the session last ran a turn, as Unix milliseconds: the stored time, or, in a session that has not run
 * a turn since Claude Code started (a restart that resumed it), the time the transcript file was last written.
 * Undefined when neither is known.
 */
const lastActiveAt = async ($: EngineInterface, stored: number): Promise<number | undefined> => {
  if (stored > 0) return stored
  try {
    const { transcriptPath } = await $.session.info()
    return (await $.fs.stat(transcriptPath)).mtimeMs
  } catch {
    return undefined
  }
}

/**
 * The cold-session warning: a toast before a message that goes to a session idle for over an hour, whose
 * prompt cache has expired. It runs on every surface that draws the session (the classic hooks have no
 * such warning, so the terminal shows nothing twice) and never holds the message back.
 */
const warnCold = async ($: EngineInterface) => {
  try {
    if ((await $.session.surfaces()).length === 0) return
    const { activeAt, running } = await read($, lastTurn)
    if (running) return
    const cold = parseColdConfig(await readJson($, '../../hooks/cold-session.json'))
    const { tokens } = (await $.session.usage()).context
    const text = coldSessionWarning(await lastActiveAt($, activeAt), await $.clock.now(), tokens, cold)
    if (text) $.ui.toast(text)
  } catch {
    return
  }
}

/** Removes the trailing `/` and `\` separators of a path, with a loop because a `[/\\]+$` regular expression backtracks super-linearly. */
const trimTrailingSeparators = (path: string): string => {
  let end = path.length
  while (end > 0 && (path[end - 1] === '/' || path[end - 1] === '\\')) end--
  return path.slice(0, end)
}

/** The branch checked out in a directory, read from its `.git` (a folder, or a worktree's `gitdir:` file); undefined when unknown. */
const currentBranch = async ($: EngineInterface, start: string): Promise<string | undefined> => {
  let dir = trimTrailingSeparators(start)
  for (let depth = 0; depth < 8 && dir !== ''; depth++) {
    try {
      let head: string
      try {
        head = await $.fs.read(`${dir}/.git/HEAD`)
      } catch {
        const target = (await $.fs.read(`${dir}/.git`))
          .split(/\r?\n/)
          .find((line) => line.startsWith('gitdir:'))
          ?.slice('gitdir:'.length)
          .trim()
        if (!target) throw new Error('not a git file')
        const gitDir = /^([A-Za-z]:|[/\\])/.test(target) ? target : `${dir}/${target}`
        head = await $.fs.read(`${gitDir}/HEAD`)
      }
      return /^ref:\s*refs\/heads\/(.+)$/m.exec(head)?.[1]?.trim()
    } catch {
      dir = dir.replace(/[/\\][^/\\]*$/, '')
    }
  }
  return undefined
}

/** Whether a directory or one of its parents holds a `.git` folder or file, found with `$.fs` because `$.process` is documented for the CLI only. */
const insideGitFolder = async ($: EngineInterface, start: string): Promise<boolean> => {
  let dir = trimTrailingSeparators(start)
  for (let depth = 0; depth < 8 && dir !== ''; depth++) {
    try {
      await $.fs.read(`${dir}/.git/HEAD`)
      return true
    } catch {
      try {
        await $.fs.read(`${dir}/.git`)
        return true
      } catch {
        dir = dir.replace(/[/\\][^/\\]*$/, '')
      }
    }
  }
  return false
}

/** Tells the toolbar buttons whether they can work: a git folder, and not a cloud session where origin is the public mirror. */
const probeToolbar = async ($: EngineInterface, cwd: string) => {
  let available = false
  try {
    available = (await $.env.get('CLAUDE_CODE_REMOTE')) !== 'true' && (await insideGitFolder($, cwd))
  } catch {
    available = false
  }
  await update($, toolbar, () => ({ available }))
}

/** Reads one git result: its trimmed output, or an error when git failed. A fetch never waits for a credential prompt. */
const gitOutput = async ($: EngineInterface, args: string[]) => {
  const result = await $.process.run(['git', ...args], {
    timeoutMs: 20_000,
    env: { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' },
  })
  if (result.exitCode !== 0) throw new Error(result.stderr.trim() || `git ${args[0]} failed`)
  return result.stdout.trim()
}

let originCheckRunning = false

/**
 * The "Tarkista origin/main" button: fetches origin and tells in a toast whether the branch is behind, up to date or on
 * its own commits. It only fetches (the remote-tracking branches; it never touches HEAD, the index or the working tree)
 * and a second press while a check runs does nothing.
 */
const checkOriginMain = async ($: EngineInterface) => {
  if (originCheckRunning) return
  originCheckRunning = true
  try {
    $.ui.toast('Haetaan origin/mainia...')
    await gitOutput($, ['fetch', '--quiet', '--prune', 'origin'])
    const [ahead, behind] = (await gitOutput($, ['rev-list', '--left-right', '--count', 'HEAD...origin/main'])).split(/\s+/).map(Number)
    if (ahead === undefined || behind === undefined || Number.isNaN(ahead) || Number.isNaN(behind)) throw new Error('bad count')
    const branch = await gitOutput($, ['branch', '--show-current'])
    $.ui.toast(syncStatus(ahead, behind, branch))
  } catch {
    $.ui.toast('origin/mainin tarkistus epäonnistui: haku ei onnistunut tai origin/main puuttuu.')
  } finally {
    originCheckRunning = false
  }
}

/**
 * The "Siivoa haarat" button: starts the /clean-branches skill, which still asks for the person's approval from its
 * table before it deletes anything. If the command is rejected, the skill is asked for in a prompt instead, and a toast
 * tells when that fails too.
 */
const startCleanBranches = async ($: EngineInterface) => {
  try {
    await $.command.run({ command: 'clean-branches' })
  } catch {
    try {
      await $.prompt.submit({ text: 'Aja /clean-branches-skilli.' })
    } catch {
      $.ui.toast('/clean-branches ei käynnistynyt painikkeesta: kirjoita komento itse.')
    }
  }
}

/** The Never guard of CLAUDE.md for one shell command: the reason it is forbidden, or null. Any error lets the call through. */
const neverViolation = async ($: EngineInterface, command: string, tool: string): Promise<string | null> => {
  try {
    const operations = findGitOperations(command, tool)
    if (operations.length === 0) return null
    const cwd = await $.session.cwd()
    const originIsPublic = (await $.env.get('CLAUDE_CODE_REMOTE')) === 'true'
    for (const operation of operations) {
      const branch = needsBranch(operation) ? await currentBranch($, operationDirectory(cwd, operation.dirs)) : undefined
      const reason = checkGitOperation(operation, { branch, originIsPublic })
      if (reason) return reason
    }
  } catch {
    return null
  }
  return null
}

export const register: Register = on => {
  on('tool.call', async ($, e, next) => {
    const command = (e as { command?: unknown }).command
    if (isShellTool(e.tool) && typeof command === 'string') {
      const deny = await neverViolation($, command, e.tool).catch(() => null)
      if (deny) return { deny }
    }
    return next(e)
  })

  on('session.start', async ($, e, next) => {
    const config = await loadConfig($)
    const nowSeconds = (await $.clock.now()) / 1000
    const usage = await $.session.usage()
    await update($, line, () => formatLine(usage, config.budget.shares, nowSeconds, config.context.stopTokens))
    await update($, hint, s => ({ checked: false, text: '', generation: s.generation + 1 }))
    await probeToolbar($, e.cwd)
    return next(e)
  })

  on('session.measure', async ($, e, next) => {
    const config = await loadConfig($)
    const nowSeconds = (await $.clock.now()) / 1000
    await update($, line, () => formatLine(e, config.budget.shares, nowSeconds, config.context.stopTokens))
    if (await isAppOnly($)) {
      await warnBudget($, e, config, nowSeconds)
      await warnContext($, e.context.tokens, config)
    }
    await watchUsageLimits($, e.rateLimits, nowSeconds)
    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      const activeAt = await $.clock.now()
      await update($, lastTurn, () => ({ activeAt, running: true }))
    }
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) {
      const activeAt = await $.clock.now()
      await update($, lastTurn, () => ({ activeAt, running: false }))
    }
    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    if (e.command || e.isMeta || e.text.trimStart().startsWith('/')) return next(e)
    if (isChildSessionReport(e.text) || isSubagentReport(e.text)) return next(e)
    await warnCold($)
    await startHint($, e.text)
    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const usage = e.surface === 'terminal' ? '' : await read($, line)
    const { text: recommendation } = await read($, hint)
    const { available } = await read($, toolbar)
    if (usage === '' && recommendation === '' && !available) return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    return (
      <Box flexDirection="column">
        {(recommendation !== '' || available) && (
          <Box>
            {recommendation !== '' && (
              <Box>
                <Text dimColor>{recommendation}</Text>
                <Text> </Text>
                <Button key="switch-model" label="Vaihda malli" plain dimColor onPress={() => { $.command.run({ command: 'model' }).catch(() => undefined) }} />
              </Box>
            )}
            {available && (
              <Box>
                {recommendation !== '' && <Text> </Text>}
                <Button key="clean-branches" label="Siivoa haarat" plain dimColor onPress={() => { startCleanBranches($).catch(() => undefined) }} />
                <Text> </Text>
                <Button key="check-origin" label="Tarkista origin/main" plain dimColor onPress={() => { checkOriginMain($).catch(() => undefined) }} />
              </Box>
            )}
          </Box>
        )}
        {usage !== '' && <Text dimColor>{usage}</Text>}
      </Box>
    )
  })
}
