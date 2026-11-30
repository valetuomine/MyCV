import type { AgentInfo } from 'claude-code'

/** How long a finished agent stays in the view, in milliseconds. */
export const FINISHED_TTL_MS = 12_000

/** The longest agent label drawn, in characters. */
const MAX_LABEL = 70

/** An agent that has ended and is shown briefly with the last thing it reported. */
export type FinishedAgent = {
  id: string
  type: string
  label: string
  outcome: Outcome
  endedAt: number
}

/** How an agent ended: finished, failed or killed, or gone from the list without saying which. */
export type Outcome = 'done' | 'failed' | 'gone'

/** One drawn line of the view; `id` is stable across ticks so the row keeps its place. */
export type DeskRow = {
  id: string
  text: string
}

/** The running and recently finished agents that the view tracks between timer ticks. */
export type Tracked = {
  running: ReadonlyMap<string, AgentInfo>
  finished: ReadonlyMap<string, FinishedAgent>
}

const ACTIVE = new Set(['pending', 'running', 'waiting'])
const FAILED = new Set(['failed', 'killed'])

/**
 * Keeps one line of an agent's label: the first non-empty line, cut to a fixed length.
 *
 * @param label - The agent's description or latest progress summary.
 * @returns A single short line, or `(ei kuvausta)` when there is nothing to show.
 */
export function oneLine(label: string): string {
  const line = label.split('\n').find(part => part.trim() !== '')?.trim() ?? ''

  if (line === '') {
    return '(ei kuvausta)'
  }

  return line.length > MAX_LABEL ? `${line.slice(0, MAX_LABEL - 1)}…` : line
}

/**
 * Formats a duration as `12 s` or `3 min 05 s`.
 *
 * @param ms - The duration in milliseconds.
 * @returns The Finnish-style short duration.
 */
export function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))

  if (seconds < 60) {
    return `${seconds} s`
  }

  return `${Math.floor(seconds / 60)} min ${String(seconds % 60).padStart(2, '0')} s`
}

/**
 * Tells whether an agent is a subagent whose work the view reports. Teammates are left out. The agent list has no background flag, so foreground subagents are included too.
 *
 * @param agent - One entry of `$.agent.list()`.
 * @returns True for a subagent.
 */
export function isSubagent(agent: AgentInfo): boolean {
  return agent.kind === 'local_agent'
}

/**
 * Tells how an agent that left the running set ended.
 *
 * @param last - Its latest entry in the list, or undefined when it vanished from the list.
 * @returns `failed` for a failed or killed agent, `gone` for a vanished one, otherwise `done`
 *   (an `idle` agent has ended its turn).
 */
function outcomeOf(last: AgentInfo | undefined): Outcome {
  if (last === undefined) {
    return 'gone'
  }

  return FAILED.has(last.status) ? 'failed' : 'done'
}

/**
 * Compares the agent list with what the last tick saw: agents that were running and have
 * ended or vanished become finished entries, and entries older than the time limit leave.
 *
 * @param before - The state of the previous tick.
 * @param list - The current `$.agent.list()`.
 * @param now - The current time in milliseconds.
 * @returns The state to keep for the next tick.
 */
export function track(before: Tracked, list: readonly AgentInfo[], now: number): Tracked {
  const running = new Map<string, AgentInfo>()
  const finished = new Map<string, FinishedAgent>()
  const current = new Map(list.filter(isSubagent).map(agent => [agent.id, agent]))

  for (const [id, entry] of before.finished) {
    if (now - entry.endedAt < FINISHED_TTL_MS) {
      finished.set(id, entry)
    }
  }

  for (const agent of current.values()) {
    if (ACTIVE.has(agent.status)) {
      running.set(agent.id, agent)
    }
  }

  for (const [id, agent] of before.running) {
    if (running.has(id) || finished.has(id)) {
      continue
    }

    const last = current.get(id)
    const source = last ?? agent
    finished.set(id, {
      id,
      type: source.type,
      label: oneLine(source.label),
      outcome: outcomeOf(last),
      endedAt: now,
    })
  }

  for (const id of running.keys()) {
    finished.delete(id)
  }

  return { running, finished }
}

const OUTCOME_MARK: Record<Outcome, string> = {
  done: '✓ valmis',
  failed: '✗ epäonnistui',
  gone: '• päättyi',
}

/**
 * Builds the header text: how many agents run and how many have just ended.
 *
 * @param runningCount - The number of running agents.
 * @param endedCount - The number of recently ended agents.
 * @returns The header line.
 */
function headerText(runningCount: number, endedCount: number): string {
  if (runningCount === 0) {
    return `Tausta-agentit: kaikki päättyneet (${endedCount})`
  }

  const ended = endedCount > 0 ? `, ${endedCount} päättynyt` : ''

  return `Tausta-agentit: ${runningCount} käynnissä${ended}`
}

/**
 * Builds the rows of the view: a header, one row per running agent and one per
 * recently ended agent. An empty list means that nothing is drawn.
 *
 * @param tracked - The state from {@link track}.
 * @param now - The current time in milliseconds.
 * @returns The rows, header first.
 */
export function deskRows(tracked: Tracked, now: number): DeskRow[] {
  const { running, finished } = tracked

  if (running.size === 0 && finished.size === 0) {
    return []
  }

  const rows: DeskRow[] = [{ id: 'header', text: headerText(running.size, finished.size) }]

  for (const agent of running.values()) {
    const mark = agent.status === 'waiting' ? '⏸' : '…'
    rows.push({
      id: agent.id,
      text: `${mark} ${agent.type} · ${oneLine(agent.label)} · ${formatElapsed(now - agent.startTime)}`,
    })
  }

  for (const agent of finished.values()) {
    rows.push({ id: agent.id, text: `${OUTCOME_MARK[agent.outcome]} ${agent.type} · ${agent.label}` })
  }

  return rows
}
