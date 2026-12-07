import { atom, read, update } from 'claude-code'
import type { CatchHandler, EngineInterface, Hook, Register } from 'claude-code'

import {
  KEY_PREFIX,
  denyReason,
  displayPath,
  editedPath,
  findCollision,
  isExpired,
  parseConfig,
  question,
  sessionName,
  storeKey,
} from './core.mjs'
import type { Entry, IsStale } from './core.mjs'

/**
 * Collision Guard: before a session edits a file that another session edited recently, the user is asked to
 * confirm. The sessions share the edits through `$.store`, one key per file; nothing is written into the
 * repository. A failure to read or write that state lets the edit through, but once a collision is found,
 * only the user's explicit confirmation does.
 */

const title = atom({ plugin: 'collision-guard', key: 'title' } as const, '')

const CONTINUE = 'Jatka muokkausta'
const CANCEL = 'Peruuta'

/**
 * Ids this process left behind with `/clear` or a resume, and when: their edits until then stay its own even if
 * removing them failed. A later edit under such an id comes from that session resumed elsewhere.
 */
const leftAt = new Map<string, number>()

/** Calls with a found collision that the user has not confirmed, so a failing hook refuses them. */
const unconfirmed = new Set<string>()

let prunedAt = 0

type Edit = { key: string; file: string; sessionId: string; root: string; now: number; windowMs: number; collision: Entry | undefined }

/** The window from the settings file; a missing or bad file gives the default. */
const loadConfig = async ($: EngineInterface) => {
  try {
    return parseConfig(JSON.parse(await $.fs.read(`${$.plugin.root}/../../hooks/collision-guard.json`)))
  } catch {
    return parseConfig(undefined)
  }
}

/** What is known about the file that is about to be edited. */
const inspect = async ($: EngineInterface, path: string): Promise<Edit> => {
  const cwd = await $.session.cwd()
  const root = await $.session.root()
  const sessionId = await $.session.id()
  const { windowMs } = await loadConfig($)
  const now = await $.clock.now()
  const key = storeKey(path, cwd)
  const collision = findCollision(await $.store.get(key), sessionId, leftAt, now, windowMs)
  return { key, file: displayPath(path, cwd, root), sessionId, root, now, windowMs, collision }
}

/** Removes the entries that `isStale` accepts; one that cannot be read or removed is left to expire. */
const removeEntries = async ($: EngineInterface, isStale: IsStale) => {
  const keys = (await $.store.keys()).filter(key => key.startsWith(KEY_PREFIX))
  await Promise.all(
    keys.map(async key => {
      try {
        if (isStale(await $.store.get(key))) await $.store.delete(key)
      } catch {
        return
      }
    }),
  )
}

/** Drops the expired entries, at most once a window and from a timer, so the edit does not wait for it. */
const schedulePrune = ($: EngineInterface, now: number, windowMs: number) => {
  if (now - prunedAt < windowMs) return
  prunedAt = now
  $.clock.after(0, () => {
    removeEntries($, value => isExpired(value, now, windowMs)).catch(() => undefined)
  })
}

/** Stores that this session edited the file now. */
const record = async ($: EngineInterface, { key, sessionId, root, windowMs }: Edit) => {
  const now = await $.clock.now()
  await $.store.set(key, { sessionId, name: sessionName(await read($, title), root), at: now })
  schedulePrune($, now, windowMs)
}

/** Asks the user; only the exact label to continue counts, and a dismissed or impossible question does not. */
const confirmed = async ($: EngineInterface, text: string): Promise<boolean> => {
  try {
    return (await $.ui.ask(text, { header: 'Päällekkäin', options: [CANCEL, CONTINUE] })) === CONTINUE
  } catch {
    return false
  }
}

/** Keeps the session's title for the entries it stores. */
const keepTitle = async ($: EngineInterface, value: string | undefined) => {
  if (value) await update($, title, () => value).catch(() => undefined)
}

/** Refuses a call whose collision was found but not confirmed; after any other failure the call goes on. */
const refuseUnconfirmed: CatchHandler<Hook<'tool.call'>> = (_, e, next) =>
  !next.called && unconfirmed.has(String(e.tool_use_id))
    ? { deny: 'Collision Guard: another session edited this file and the confirmation failed. Read the file again, or ask the user how to continue.' }
    : next(e)

export const register: Register = on => {
  on('classic.SessionStart', async ($, e, next) => {
    await keepTitle($, e.session_title)
    return next(e)
  })

  on('classic.UserPromptSubmit', async ($, e, next) => {
    await keepTitle($, e.session_title)
    return next(e)
  })

  on('tool.call', async ($, e, next) => {
    const path = editedPath(e.tool, e)
    if (path === undefined) return next(e)
    let edit: Edit
    try {
      edit = await inspect($, path)
    } catch {
      return next(e)
    }
    if (edit.collision) {
      unconfirmed.add(String(e.tool_use_id))
      const isConfirmed = await confirmed($, question(edit.file, edit.collision, edit.now))
      unconfirmed.delete(String(e.tool_use_id))
      if (!isConfirmed) return { deny: denyReason(edit.file, edit.collision, edit.now) }
    }
    const result = await next(e)
    if (result.deny === undefined && !result.isError) await record($, edit).catch(() => undefined)
    return result
  }).catch(refuseUnconfirmed)

  on('session.end', async ($, e, next) => {
    if (e.reason === 'clear' || e.reason === 'resume') leftAt.set(e.sessionId, await $.clock.now())
    await removeEntries($, value => (value as Entry | undefined)?.sessionId === e.sessionId).catch(() => undefined)
    return next(e)
  })
}
