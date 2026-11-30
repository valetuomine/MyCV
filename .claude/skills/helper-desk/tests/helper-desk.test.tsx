import type { AgentInfo } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

import { FINISHED_TTL_MS, deskRows as rowsOf, formatElapsed, oneLine, track, type Tracked } from '../hooks/summary'

const empty: Tracked = { running: new Map(), finished: new Map() }

/** The texts of the rows, without their ids. */
function deskRows(tracked: Tracked, now: number): string[] {
  return rowsOf(tracked, now).map(row => row.text)
}

function agent(id: string, over: Partial<AgentInfo> = {}): AgentInfo {
  return {
    id,
    description: 'Selaintarkistus',
    type: 'general-purpose',
    status: 'running',
    kind: 'local_agent',
    taskStatus: 'running',
    label: 'Avaa kirjautumissivun',
    startTime: 0,
    cwd: '/',
    tokenCount: 0,
    tokenSamples: [],
    hasRow: true,
    ...over,
  }
}

const AREA = {
  plugin: 'helper-desk',
  component: 'AbovePrompt',
  requestId: 'above-prompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 5,
    bodyColumns: 80,
    scroll: { offset: 0, bodyRows: 5 },
    view: {},
  },
} as const

test('a long multi-line label becomes one short line', () => {
  expect(oneLine('\n\nEnsimmäinen rivi\ntoinen')).toBe('Ensimmäinen rivi')
  expect(oneLine('x'.repeat(200)).length).toBe(70)
  expect(oneLine('  ')).toBe('(ei kuvausta)')
})

test('durations are short', () => {
  expect(formatElapsed(12_900)).toBe('12 s')
  expect(formatElapsed(185_000)).toBe('3 min 05 s')
})

test('the view counts running agents and lists each one', () => {
  const tracked = track(empty, [agent('a'), agent('b', { label: 'Tarkistaa diffin' })], 65_000)

  expect(deskRows(tracked, 65_000)).toEqual([
    'Tausta-agentit: 2 käynnissä',
    '… general-purpose · Avaa kirjautumissivun · 1 min 05 s',
    '… general-purpose · Tarkistaa diffin · 1 min 05 s',
  ])
})

test('a finished agent is shown with its last words, then the view clears', () => {
  const running = track(empty, [agent('a')], 1000)
  const done = track(running, [agent('a', { status: 'completed', label: 'Kaikki toimii' })], 5000)

  expect(deskRows(done, 5000)).toEqual([
    'Tausta-agentit: kaikki päättyneet (1)',
    '✓ valmis general-purpose · Kaikki toimii',
  ])

  const later = track(done, [], 5000 + FINISHED_TTL_MS)

  expect(deskRows(later, 5000 + FINISHED_TTL_MS)).toEqual([])
})

test('a failed or vanished agent is reported, a teammate is ignored', () => {
  const running = track(empty, [agent('a'), agent('t', { kind: 'in_process_teammate' })], 0)

  expect([...running.running.keys()]).toEqual(['a'])

  const gone = track(running, [], 1000)

  expect(deskRows(gone, 1000)[1]).toBe('• päättyi general-purpose · Avaa kirjautumissivun')

  const failed = track(running, [agent('a', { status: 'failed' })], 1000)

  expect(deskRows(failed, 1000)[1]).toMatch(/^✗ epäonnistui/)
})

test('an idle agent has ended its turn and a waiting one is marked', () => {
  const running = track(empty, [agent('a'), agent('b')], 0)
  const next = track(running, [agent('a', { status: 'idle' }), agent('b', { status: 'waiting' })], 3000)

  expect(deskRows(next, 3000)).toEqual([
    'Tausta-agentit: 1 käynnissä, 1 päättynyt',
    '⏸ general-purpose · Avaa kirjautumissivun · 3 s',
    '✓ valmis general-purpose · Avaa kirjautumissivun',
  ])
})

test('the header counts ended agents of any outcome', () => {
  const running = track(empty, [agent('a'), agent('b'), agent('c')], 0)
  const done = track(
    running,
    [agent('a', { status: 'failed' }), agent('b', { status: 'completed' }), agent('c')],
    1000,
  )

  expect(deskRows(done, 1000)[0]).toBe('Tausta-agentit: 1 käynnissä, 2 päättynyt')
})

test('an idle agent that wakes up again is shown once, as running', () => {
  const running = track(empty, [agent('a')], 0)
  const idle = track(running, [agent('a', { status: 'idle' })], 1000)
  const woke = track(idle, [agent('a')], 2000)

  expect(rowsOf(woke, 2000).map(row => row.id)).toEqual(['header', 'a'])
  expect(deskRows(woke, 2000)[0]).toBe('Tausta-agentit: 1 käynnissä')
})

test('the rows keep a stable id for each agent', () => {
  const tracked = track(empty, [agent('a'), agent('b')], 0)

  expect(rowsOf(tracked, 0).map(row => row.id)).toEqual(['header', 'a', 'b'])
})

test('with no agents the engine draws the row alone, and the terminal is left out', async ($, on) => {
  on('ui.render', ($$, e) => {
    const { Text } = $$.ui.resolve(e)

    return <Text>engine</Text>
  })
  on('agent.list', () => ({ value: [] }))
  mock.clock(on)
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...AREA, surface })

    expect((await ui.find({ type: 'Text', text: /engine/ }))?.text).toBe('engine')
    await ui.unmount()
  }
})

test('a running agent draws the row on every surface but the terminal', async ($, on) => {
  on('ui.render', ($$, e) => {
    const { Text } = $$.ui.resolve(e)

    return <Text>engine</Text>
  })
  on('agent.list', () => ({ value: [agent('a', { startTime: 0 })] }))
  mock.clock(on, { now: 65_000 })
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  for (const surface of ['desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...AREA, surface })

    expect((await ui.find({ type: 'Text', text: /Tausta-agentit: 1 käynnissä/ }))?.text).toBe('Tausta-agentit: 1 käynnissä')
    expect((await ui.find({ type: 'Text', text: /1 min 05 s/ }))?.text).toContain('1 min 05 s')
    await ui.unmount()
  }

  const terminal = await $.ui.mount({ ...AREA, surface: 'terminal' })

  expect(await terminal.find({ type: 'Text', text: /Tausta-agentit/ })).toBeUndefined()
  expect((await terminal.find({ type: 'Text', text: /engine/ }))?.text).toBe('engine')
  await terminal.unmount()
})

test('the timer chain reads every 2 s while an agent runs and never doubles after a restart', async ($, on) => {
  let reads = 0
  const clock = mock.clock(on)

  on('ui.render', ($$, e) => {
    const { Text } = $$.ui.resolve(e)

    return <Text>engine</Text>
  })
  on('agent.list', () => {
    reads += 1

    return { value: [agent('a', { startTime: 0 })] }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.settle()

  const first = reads

  await clock.advance(2000)

  expect(reads).toBe(first + 1)

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.settle()

  const restarted = reads

  await clock.advance(2000)

  expect(reads).toBe(restarted + 1)
})

test('the timer chain slows to 5 s when nothing is tracked', async ($, on) => {
  let reads = 0
  const clock = mock.clock(on)

  on('ui.render', ($$, e) => {
    const { Text } = $$.ui.resolve(e)

    return <Text>engine</Text>
  })
  on('agent.list', () => {
    reads += 1

    return { value: [] }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.settle()

  const first = reads

  await clock.advance(4000)

  expect(reads).toBe(first)

  await clock.advance(1000)

  expect(reads).toBe(first + 1)
})

test('a failed read keeps the chain going and the row draws from the last read', async ($, on) => {
  let isFailing = true
  let reads = 0
  const clock = mock.clock(on)

  on('ui.render', ($$, e) => {
    const { Text } = $$.ui.resolve(e)

    return <Text>engine</Text>
  })
  on('agent.list', () => {
    reads += 1

    if (isFailing) {
      throw new Error('list failed')
    }

    return { value: [] }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.settle()

  const ui = await $.ui.mount({ ...AREA, surface: 'desktop' })

  expect((await ui.find({ type: 'Text', text: /engine/ }))?.text).toBe('engine')
  await ui.unmount()

  const failed = reads

  isFailing = false
  await clock.advance(5000)

  expect(reads).toBeGreaterThan(failed)
})
