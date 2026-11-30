/** `enabled`: whether Recording Mode is on; it is switched off again at every session start. */
declare module 'claude-code' {
  interface PluginState {
    'recording-mode': { enabled: boolean }
  }
}
