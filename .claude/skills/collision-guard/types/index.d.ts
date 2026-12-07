/** `title`: the session's own title as the classic hook events give it, or an empty string while none is known. */
declare module 'claude-code' {
  interface PluginState {
    'collision-guard': { title: string }
  }
}
