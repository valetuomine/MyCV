/** How long another session's edit counts as recent when the settings file gives no usable value. */
const DEFAULT_WINDOW_MINUTES = 10

/** Marks the store keys that hold an edited file. */
export const KEY_PREFIX = 'file:'

/** The longest key `$.store` accepts. */
const MAX_KEY_LENGTH = 256

/** The most characters of a session title that are stored and shown. */
const MAX_NAME_LENGTH = 60

/** The input field that names the file, for every built-in tool of this build that edits one. */
const PATH_FIELDS = new Map([
  ['Edit', 'file_path'],
  ['Write', 'file_path'],
  ['NotebookEdit', 'notebook_path'],
])

/** The file a tool call is about to edit, or undefined when the tool edits no file. */
export const editedPath = (tool, input) => {
  const field = PATH_FIELDS.get(tool)
  const path = field === undefined ? undefined : input?.[field]
  return typeof path === 'string' && path !== '' ? path : undefined
}

/** Reads the settings file's value; anything but a positive number of minutes gives the default. */
export const parseConfig = raw => {
  const value = raw && typeof raw === 'object' ? raw.windowMinutes : undefined
  const minutes = Number.isFinite(value) && value > 0 ? value : DEFAULT_WINDOW_MINUTES
  return { windowMs: minutes * 60_000 }
}

const isAbsolute = path => path.startsWith('/') || /^[A-Za-z]:\//.test(path)

/** An absolute path with forward slashes and no `.`, `..` or repeated separators; the letter case is kept. */
const resolvePath = (path, cwd) => {
  const slashed = path.replaceAll('\\', '/')
  const full = isAbsolute(slashed) ? slashed : `${cwd.replaceAll('\\', '/')}/${slashed}`
  const root = full.startsWith('//') ? '//' : (/^(?:[A-Za-z]:)?\//.exec(full)?.[0] ?? '')
  const parts = []
  for (const part of full.slice(root.length).split('/')) {
    if (part === '..') parts.pop()
    else if (part !== '' && part !== '.') parts.push(part)
  }
  return `${root}${parts.join('/')}`
}

/** Windows file names ignore letter case, so paths with a drive letter or a network share are compared in lower case. */
const foldCase = path => (/^(?:[A-Za-z]:|\/\/)/.test(path) ? path.toLowerCase() : path)

/** FNV-1a, enough to tell apart long paths whose tails are the same. */
const hash = text => {
  let value = 0x811c9dc5
  for (const char of text) value = Math.imul(value ^ char.codePointAt(0), 0x01000193) >>> 0
  return value.toString(16).padStart(8, '0')
}

/** The store key of a file: one per file, however its path was spelled, and never over the store's key limit. */
export const storeKey = (path, cwd) => {
  const normal = foldCase(resolvePath(path, cwd))
  const key = `${KEY_PREFIX}${normal}`
  if (key.length <= MAX_KEY_LENGTH) return key
  const head = `${KEY_PREFIX}${hash(normal)}:`
  return `${head}${normal.slice(head.length - MAX_KEY_LENGTH)}`
}

/** The path as shown to the user: relative to the project root when the file is inside it. */
export const displayPath = (path, cwd, root) => {
  const full = resolvePath(path, cwd)
  const base = `${resolvePath(root, cwd).replace(/\/$/, '')}/`
  return foldCase(full).startsWith(foldCase(base)) ? full.slice(base.length) : full
}

/** The name stored with an edit: the session's title, else the name of its project folder. */
export const sessionName = (title, root) => {
  const name = title.trim() || root.split(/[/\\]/).findLast(part => part !== '') || ''
  return name.slice(0, MAX_NAME_LENGTH)
}

const isEntry = value => typeof value?.sessionId === 'string' && Number.isFinite(value?.at)

/** Whether a stored value is no longer worth keeping: not an entry at all, or older than the window. */
export const isExpired = (value, now, windowMs) => !isEntry(value) || now - value.at >= windowMs

/**
 * The stored edit that should be asked about: a recent one by another session. `leftAt` maps the ids this process
 * has left to when it left them, and an edit under such an id is its own only up to that moment.
 */
export const findCollision = (value, sessionId, leftAt, now, windowMs) => {
  if (isExpired(value, now, windowMs) || value.sessionId === sessionId) return undefined
  const endedAt = leftAt.get(value.sessionId)
  return endedAt !== undefined && value.at <= endedAt ? undefined : value
}

const ago = ms => (ms < 60_000 ? 'alle minuutti sitten' : `${Math.floor(ms / 60_000)} min sitten`)

const who = ({ sessionId, name }) => {
  const id = sessionId.slice(0, 8)
  return typeof name === 'string' && name !== '' ? `"${name}" (${id})` : id
}

/** The question the user is asked before the edit runs. */
export const question = (file, entry, now) =>
  `Toinen istunto ${who(entry)} muokkasi tiedostoa ${file} ${ago(now - entry.at)}. Muokataanko silti?`

/** What Claude reads when the edit is not confirmed. */
export const denyReason = (file, entry, now) =>
  `Collision Guard: another Claude Code session ${who(entry)} edited ${file} ${Math.max(0, Math.floor((now - entry.at) / 60_000))} min ago, and the user did not confirm this edit (or nobody could be asked). The file was not changed. Do not work around this with a shell command. Read the file again, or ask the user how to continue.`
