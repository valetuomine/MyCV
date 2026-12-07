export type Entry = { sessionId: string; name?: string; at: number }
export type IsStale = (value: unknown) => boolean
export const KEY_PREFIX: string
export function editedPath(tool: string, input: unknown): string | undefined
export function parseConfig(raw: unknown): { windowMs: number }
export function storeKey(path: string, cwd: string): string
export function displayPath(path: string, cwd: string, root: string): string
export function sessionName(title: string, root: string): string
export function isExpired(value: unknown, now: number, windowMs: number): boolean
export function findCollision(
  value: unknown,
  sessionId: string,
  leftAt: ReadonlyMap<string, number>,
  now: number,
  windowMs: number,
): Entry | undefined
export function question(file: string, entry: Entry, now: number): string
export function denyReason(file: string, entry: Entry, now: number): string
