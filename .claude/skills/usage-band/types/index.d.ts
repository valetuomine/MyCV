/** Which context warnings this session has given: `warned` under stopTokens, `overStep` the last repeatEveryTokens step warned over it (-1 for none). Both start again once the context shrinks. */
export type ContextNotice = { warned: boolean; overStep: number }

/** The model recommendation of the work item that the first message names: `checked` once the first message was looked at, `text` empty when there is nothing to show, `generation` raised on every new session so that a late lookup of the previous one is ignored. */
export type ModelHint = { checked: boolean; text: string; generation: number }

/** The last time a main-chain turn started or ended, in Unix milliseconds (0 until the first turn), and whether one is running now: a message sent during a long turn is never cold. */
export type LastTurn = { activeAt: number; running: boolean }

/** Whether the session toolbar buttons work here: a git folder and not a cloud session (`false` until the session start has looked). */
export type Toolbar = { available: boolean }

/** The usage windows that are over their handoff limit, with their reset times, whether the handoff has run while any of them was, and the kinds of windows that have had a reading (`seen`): a first reading is a baseline and runs nothing. */
export type UsageLimitState = { over: { kind: string; resetsAt?: string }[]; handoffRan: boolean; seen: string[] }

declare module 'claude-code' {
  interface PluginState {
    'usage-band': { line: string; contextNotice: ContextNotice; modelHint: ModelHint; lastTurn: LastTurn; toolbar: Toolbar; usageLimits: UsageLimitState }
  }
}
