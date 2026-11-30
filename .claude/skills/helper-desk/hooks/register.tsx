import type { Hook, Register, Timer } from 'claude-code'

import { deskRows, track, type Tracked } from './summary'

/** The engine interface that every hook receives as its first argument. */
type Engine = Parameters<Hook<'session.start'>>[0]

/** How often the view reads the agent list while an agent runs, in milliseconds. */
const ACTIVE_TICK_MS = 2000

/** How often the view reads the agent list while nothing is tracked, in milliseconds. */
const IDLE_TICK_MS = 5000

/** What the view keeps between reads. A reload of the module resets it, which at worst drops the ended rows. */
const desk: { tracked: Tracked; signature: string; timer: Timer | undefined; generation: number } = {
  tracked: { running: new Map(), finished: new Map() },
  signature: '|',
  timer: undefined,
  generation: 0,
}

/** The number of the latest read that started, and of the latest one whose result was applied. */
const reads = { started: 0, applied: 0 }

/**
 * Reads the agent list and folds it into the tracked state. The state is read and
 * written in one synchronous step after the awaits, and a result older than the one
 * already applied is dropped, so reads that finish out of order lose nothing.
 *
 * @param $ - The engine interface.
 * @returns True when the set of tracked agents changed since the last applied read.
 */
async function refresh($: Engine): Promise<boolean> {
  reads.started += 1

  const mine = reads.started
  const [list, now] = await Promise.all([$.agent.list(), $.clock.now()])

  if (mine < reads.applied) {
    return false
  }

  reads.applied = mine
  desk.tracked = track(desk.tracked, list, now)

  const seen = [...desk.tracked.running.keys(), '|', ...desk.tracked.finished.keys()].join(',')
  const changed = seen !== desk.signature

  desk.signature = seen

  return changed
}

/**
 * Forgets what the view tracked and stops its timer chain. Reads that are still in
 * flight belong to an older generation and neither apply nor schedule anything.
 */
function reset(): void {
  desk.generation += 1
  desk.timer?.cancel()
  desk.timer = undefined
  desk.tracked = { running: new Map(), finished: new Map() }
  desk.signature = '|'
  reads.applied = reads.started
}

/**
 * Reads the list once, redraws when something changed or the view is not empty, and
 * schedules the next read. The next read is scheduled only after this one ends, so
 * reads never overlap, a failed read or redraw is skipped instead of stopping the
 * view, and a chain that a newer `session.start` replaced ends here.
 *
 * @param $ - The engine interface.
 * @param generation - The generation that started this chain.
 */
async function tick($: Engine, generation: number): Promise<void> {
  let delay = IDLE_TICK_MS

  try {
    const changed = await refresh($)

    if (generation !== desk.generation) {
      return
    }

    const isBusy = desk.tracked.running.size > 0 || desk.tracked.finished.size > 0

    if (changed || isBusy) {
      await $.ui.invalidate('ui.render')
    }

    delay = isBusy ? ACTIVE_TICK_MS : IDLE_TICK_MS
  } catch {
    delay = IDLE_TICK_MS
  }

  if (generation !== desk.generation) {
    return
  }

  try {
    desk.timer = $.clock.after(delay, () => {
      tick($, generation).catch(() => undefined)
    })
  } catch {
    desk.timer = undefined
  }
}

/**
 * Helper Desk: a row above the prompt that tells how many subagents run, what each
 * does, and the last words of the ones that just ended. It only reads `$.agent.list()`;
 * it never starts, stops or changes an agent and sends the model nothing. The terminal
 * draws its own agent list, so the row is left out there and nothing is shown twice.
 */
export const register: Register = on => {
  on('session.start', ($, e, next) => {
    reset()
    tick($, desk.generation).catch(() => undefined)

    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.surface === 'terminal') {
      return next(e)
    }

    try {
      await refresh($)
    } catch {
      /* draw what the last read found */
    }

    const rows = deskRows(desk.tracked, await $.clock.now())

    if (rows.length === 0) {
      return next(e)
    }

    const { Box, Text } = $.ui.resolve(e)

    return (
      <Box flexDirection="column">
        {rows.map((row, index) => (
          <Text key={row.id} dimColor={index > 0}>
            {row.text}
          </Text>
        ))}
      </Box>
    )
  })
}
