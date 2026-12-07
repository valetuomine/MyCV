import { describe, expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { KEY_PREFIX, displayPath, editedPath, findCollision, parseConfig, sessionName, storeKey } from '../hooks/core.mjs'

const NOW_MS = Date.UTC(2026, 10, 16, 12)
const MINUTE = 60_000
const ROOT = 'C:\\work\\demo'
const FILE = 'C:\\work\\demo\\src\\app.ts'
const OTHER_FILE = 'C:\\work\\demo\\src\\other.ts'
const FIRST = 'aaaaaaaa-1111'
const SECOND = 'bbbbbbbb-2222'
const CONTINUE = 'Jatka muokkausta'
const SETTINGS_PATH = '.claude/hooks/collision-guard.json'

/** Resolves `..` first, so that the plugin's own `hooks/` folder does not pass for the project's settings. */
const isSettingsPath = (path: string) => storeKey(path, ROOT).endsWith(SETTINGS_PATH)

type Options = {
  /** The dialog's answer; null is a dismissed dialog, or a run with no one to ask. */
  answer?: string | null
  settings?: string
  failStore?: 'get' | 'set' | 'delete'
}

/** Stands for the engine and for a second session: switching `session.id` plays the other one against the same store. */
const engine = async (on: On, { answer = CONTINUE, settings, failStore }: Options = {}) => {
  const session = { id: FIRST }
  const reply = { answer, edit: 'ok' as 'ok' | 'error' | 'deny' }
  const questions: string[] = []
  const edits: string[] = []
  const reads: string[] = []
  const store = new Map<string, unknown>()
  const clock = mock.clock(on)
  await clock.set(NOW_MS)
  const refuse = (call: string) => {
    if (failStore === call) throw new Error('store broken')
  }
  on('store.get', (_, e) => {
    refuse('get')
    return { value: store.get(e.key) }
  })
  on('store.set', (_, e) => {
    refuse('set')
    store.set(e.key, e.value)
    return { value: undefined }
  })
  on('store.delete', (_, e) => {
    refuse('delete')
    store.delete(e.key)
    return { value: undefined }
  })
  on('store.keys', () => ({ value: [...store.keys()] }))
  on('session.id', () => ({ value: session.id }))
  on('session.cwd', () => ({ value: ROOT }))
  on('session.root', () => ({ value: ROOT }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  on('fs.read', (_, e) => {
    reads.push(e.path)
    if (settings === undefined || !isSettingsPath(e.path)) throw new Error('missing')
    return { value: settings }
  })
  on('classic.SessionStart', () => ({}) as never)
  on('classic.UserPromptSubmit', () => ({}) as never)
  on('tool.call', (_, e) => {
    if (e.tool === 'AskUserQuestion') {
      const { questions: asked } = e as unknown as { questions: { question: string }[] }
      const text = asked[0]!.question
      questions.push(text)
      if (reply.answer === null) return { deny: 'dismissed' }
      return { result: { questions: asked, answers: { [text]: reply.answer } } as never }
    }
    edits.push(e.tool)
    if (reply.edit === 'deny') return { deny: 'not permitted' }
    if (reply.edit === 'error') return { isError: true, result: 'no match', text: 'no match' }
    return { result: 'ran' as never }
  })
  return { session, reply, questions, edits, reads, store, clock }
}

const editOf = (file_path: string) => ({ tool: 'Edit', file_path, old_string: 'a', new_string: 'b' }) as const

const ending = (reason: 'clear' | 'resume' | 'other', sessionId: string) => ({ reason, sessionId, resume: { id: sessionId } })

describe('two sessions on the same file', () => {
  test('asks the second session, naming the file, the first session and the time', async ($, on) => {
    const world = await engine(on)
    await $.classic.UserPromptSubmit({ prompt: 'hi', session_title: 'Login page' })
    await $.tool.call(editOf(FILE))
    expect(world.questions).toEqual([])
    await world.clock.advance(3 * MINUTE)
    world.session.id = SECOND
    const result = await $.tool.call(editOf(FILE))
    expect(world.questions).toEqual([
      'Toinen istunto "Login page" (aaaaaaaa) muokkasi tiedostoa src/app.ts 3 min sitten. Muokataanko silti?',
    ])
    expect(result.deny).toBeUndefined()
    expect(world.edits).toEqual(['Edit', 'Edit'])
    expect(world.store.get(storeKey(FILE, ROOT))).toMatchObject({ sessionId: SECOND })
  })

  for (const [name, answer] of [
    ['cancel', 'Peruuta'],
    ['free text', 'yes please'],
    ['a dismissed dialog or no one to ask', null],
  ] as const) {
    test(`denies on ${name}, and records nothing`, async ($, on) => {
      const world = await engine(on, { answer })
      await $.tool.call(editOf(FILE))
      world.session.id = SECOND
      const result = await $.tool.call(editOf(FILE))
      expect(world.questions).toHaveLength(1)
      expect(result.deny).toContain('another Claude Code session')
      expect(result.deny).toContain('ask the user')
      expect(world.edits).toEqual(['Edit'])
      expect(world.store.get(storeKey(FILE, ROOT))).toMatchObject({ sessionId: FIRST })
    })
  }

  test('names the first session by the title it started with', async ($, on) => {
    const world = await engine(on)
    await $.classic.SessionStart({ source: 'resume', session_title: 'Resumed work' })
    await $.tool.call(editOf(FILE))
    world.session.id = SECOND
    await $.tool.call(editOf(FILE))
    expect(world.questions).toEqual([expect.stringContaining('"Resumed work" (aaaaaaaa)')])
  })

  test('sees the same file through another spelling and through Write and NotebookEdit', async ($, on) => {
    const world = await engine(on)
    await $.tool.call({ tool: 'Write', file_path: FILE, content: 'x' })
    await $.tool.call({ tool: 'NotebookEdit', notebook_path: OTHER_FILE, new_source: 'x' })
    world.session.id = SECOND
    await $.tool.call(editOf('c:/Work/demo/src/../src/APP.ts'))
    await $.tool.call(editOf(OTHER_FILE))
    expect(world.questions).toHaveLength(2)
  })
})

describe('no question', () => {
  test('for the same session, a different file, or a tool that edits nothing', async ($, on) => {
    const world = await engine(on)
    await $.tool.call(editOf(FILE))
    await $.tool.call(editOf(FILE))
    await $.tool.call({ ...editOf(FILE), agentId: 'subagent-1' } as never)
    world.session.id = SECOND
    await $.tool.call(editOf(OTHER_FILE))
    await $.tool.call({ tool: 'Read', file_path: FILE })
    await $.tool.call({ tool: 'Bash', command: 'ls' })
    expect(world.questions).toEqual([])
    expect(world.edits).toHaveLength(6)
  })

  test('for an entry as old as the window', async ($, on) => {
    const world = await engine(on)
    await $.tool.call(editOf(FILE))
    await world.clock.advance(10 * MINUTE)
    world.session.id = SECOND
    await $.tool.call(editOf(FILE))
    expect(world.questions).toEqual([])
  })

  test('after an edit that failed or was refused, because it is not recorded', async ($, on) => {
    const world = await engine(on)
    world.reply.edit = 'error'
    await $.tool.call(editOf(FILE))
    world.reply.edit = 'deny'
    await $.tool.call(editOf(OTHER_FILE))
    expect(world.store.size).toBe(0)
    world.reply.edit = 'ok'
    world.session.id = SECOND
    await $.tool.call(editOf(FILE))
    expect(world.questions).toEqual([])
  })
})

describe('the end of a session', () => {
  test('removes its own entries and keeps the others', async ($, on) => {
    const world = await engine(on)
    await $.tool.call(editOf(FILE))
    world.session.id = SECOND
    await $.tool.call(editOf(OTHER_FILE))
    await $.session.end(ending('other', FIRST))
    expect([...world.store.keys()]).toEqual([storeKey(OTHER_FILE, ROOT)])
    await $.tool.call(editOf(FILE))
    expect(world.questions).toEqual([])
  })

  for (const reason of ['clear', 'resume'] as const) {
    test(`does not make a chat ask about its own edits after ${reason}, even if removing them failed`, async ($, on) => {
      const world = await engine(on, { failStore: 'delete' })
      await $.tool.call(editOf(FILE))
      await $.session.end(ending(reason, FIRST))
      world.session.id = SECOND
      await $.tool.call(editOf(FILE))
      expect(world.questions).toEqual([])
    })

    test(`asks about an edit that the session left by ${reason} makes later elsewhere`, async ($, on) => {
      const world = await engine(on)
      await $.session.end(ending(reason, FIRST))
      await world.clock.advance(MINUTE)
      await $.tool.call(editOf(FILE))
      world.session.id = SECOND
      await $.tool.call(editOf(FILE))
      expect(world.questions).toHaveLength(1)
    })
  }

  test('does not take over the entries of a session that ended for another reason', async ($, on) => {
    const world = await engine(on, { failStore: 'delete' })
    await $.tool.call(editOf(FILE))
    await $.session.end(ending('other', FIRST))
    world.session.id = SECOND
    await $.tool.call(editOf(FILE))
    expect(world.questions).toHaveLength(1)
  })
})

describe('state errors', () => {
  test('let the edit through when the state cannot be read', async ($, on) => {
    const world = await engine(on, { failStore: 'get' })
    const result = await $.tool.call(editOf(FILE))
    expect(result.deny).toBeUndefined()
    expect(world.edits).toEqual(['Edit'])
  })

  test('let the edit through, and keep its result, when the state cannot be written', async ($, on) => {
    const world = await engine(on, { failStore: 'set' })
    const result = await $.tool.call(editOf(FILE))
    expect(result.deny).toBeUndefined()
    expect(world.edits).toEqual(['Edit'])
  })
})

describe('the store', () => {
  test('loses its expired entries after a later edit', async ($, on) => {
    const world = await engine(on)
    world.store.set(`${KEY_PREFIX}c:/work/demo/old.ts`, { sessionId: SECOND, at: NOW_MS - 11 * MINUTE })
    world.store.set(`${KEY_PREFIX}c:/work/demo/bad.ts`, 'not an entry')
    world.store.set(`${KEY_PREFIX}c:/work/demo/new.ts`, { sessionId: SECOND, at: NOW_MS - MINUTE })
    await $.tool.call(editOf(FILE))
    await world.clock.advance(0)
    const kept = [`${KEY_PREFIX}c:/work/demo/new.ts`, storeKey(FILE, ROOT)]
    expect([...world.store.keys()]).toHaveLength(kept.length)
    expect([...world.store.keys()]).toEqual(expect.arrayContaining(kept))
  })
})

describe('settings', () => {
  test('uses the window of the settings file', async ($, on) => {
    const world = await engine(on, { settings: '{"windowMinutes": 1}' })
    await $.tool.call(editOf(FILE))
    await world.clock.advance(2 * MINUTE)
    world.session.id = SECOND
    await $.tool.call(editOf(FILE))
    expect(world.questions).toEqual([])
    expect(world.reads).not.toHaveLength(0)
    expect(world.reads.filter(path => !isSettingsPath(path))).toEqual([])
  })

  test('falls back to ten minutes for a bad file', async ($, on) => {
    const world = await engine(on, { settings: 'not json' })
    await $.tool.call(editOf(FILE))
    await world.clock.advance(9 * MINUTE)
    world.session.id = SECOND
    await $.tool.call(editOf(FILE))
    expect(world.questions).toHaveLength(1)
  })

  test('falls back to ten minutes for a bad value', () => {
    for (const raw of [undefined, null, {}, { windowMinutes: 0 }, { windowMinutes: -5 }, { windowMinutes: '5' }]) {
      expect(parseConfig(raw).windowMs).toBe(10 * MINUTE)
    }
    expect(parseConfig({ windowMinutes: 0.5 }).windowMs).toBe(30_000)
  })
})

describe('paths and entries', () => {
  test('keeps letter case apart outside Windows', () => {
    expect(storeKey('/srv/App.ts', '/srv')).not.toBe(storeKey('/srv/app.ts', '/srv'))
    expect(storeKey('./a//b.ts', '/srv')).toBe(`${KEY_PREFIX}/srv/a/b.ts`)
  })

  test('keeps a long path within the key limit of the store, and long paths apart', () => {
    const tail = `${'folder/'.repeat(50)}file.ts`
    const first = storeKey(`C:\\one\\${tail}`, ROOT)
    expect(first).toHaveLength(256)
    expect(first).not.toBe(storeKey(`C:\\two\\${tail}`, ROOT))
  })

  test('shows a path inside the project relative to it, and another one whole', () => {
    expect(displayPath('c:\\WORK\\demo\\src\\App.ts', ROOT, ROOT)).toBe('src/App.ts')
    expect(displayPath('C:\\work\\demo2\\a.ts', ROOT, ROOT)).toBe('C:/work/demo2/a.ts')
  })

  test('names a session by its title, else by its project folder', () => {
    expect(sessionName(' Fix login ', ROOT)).toBe('Fix login')
    expect(sessionName('', `${ROOT}\\`)).toBe('demo')
  })

  test('reads a path only from the editing tools', () => {
    expect(editedPath('Read', { file_path: FILE })).toBeUndefined()
    expect(editedPath('Edit', {})).toBeUndefined()
    expect(editedPath('NotebookEdit', { notebook_path: FILE })).toBe(FILE)
  })

  test('counts an entry of a left session as own only up to the moment it was left', () => {
    const left = new Map([[FIRST, NOW_MS]])
    const at = (time: number) => ({ sessionId: FIRST, at: time })
    expect(findCollision(at(NOW_MS), SECOND, left, NOW_MS + 2, MINUTE)).toBeUndefined()
    expect(findCollision(at(NOW_MS + 1), SECOND, left, NOW_MS + 2, MINUTE)).toEqual(at(NOW_MS + 1))
  })

  test('ignores a stored value that is not an entry', () => {
    expect(findCollision({ sessionId: 1, at: 'x' }, FIRST, new Map(), NOW_MS, MINUTE)).toBeUndefined()
  })
})
