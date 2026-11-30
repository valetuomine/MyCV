import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import { maskText, maskValue, parsePatterns, parseSwitch } from './core.mjs'
import type { Masker } from './core.mjs'

/**
 * Recording Mode: while it is on, secrets, keys, e-mail addresses, user-name paths and tenant or client IDs
 * are masked in what the transcript draws. Only `ui.render` hooks rewrite props, and for these components a
 * rewrite "changes the row alone" (types of `RenderInputs`): the stored messages, the tool calls and the
 * results that the model reads are never touched, and the plugin writes no file. It is off in every new session.
 */

const enabled = atom({ plugin: 'recording-mode', key: 'enabled' } as const, false)

/** Drawn instead of a row whose masking threw, so an error never leaves the unmasked text on screen. */
const FAILED_MASK = '[peitetty]'

let cached: Masker | undefined

/** The compiled patterns of `patterns.json` in the plugin folder, read once; undefined when the file is missing or has no usable pattern. */
const loadMasker = async ($: EngineInterface): Promise<Masker | undefined> => {
  if (cached) return cached
  try {
    const masker = parsePatterns(JSON.parse(await $.fs.read(`${$.plugin.root}/patterns.json`)))
    if (masker.rules.length > 0) cached = masker
  } catch {
    cached = undefined
  }
  return cached
}

/** Switches the mode; refuses to switch it on when there are no patterns, because a mode that hides nothing would look protective. */
const setEnabled = async ($: EngineInterface, on: boolean): Promise<string> => {
  if (on && !(await loadMasker($))) return 'Recording Mode ei käynnisty: patterns.json puuttuu tai siinä ei ole käyttökelpoisia kuvioita.'
  await update($, enabled, () => on)
  $.ui.status(on ? '● Recording Mode päällä' : undefined)
  return on ? 'Recording Mode on päällä: salaisuudet peitetään näytöllä, Claude näkee oikean datan.' : 'Recording Mode on pois päältä.'
}

/** The masker while the mode is on, otherwise undefined. */
const activeMasker = async ($: EngineInterface): Promise<Masker | undefined> => ((await read($, enabled)) ? loadMasker($) : undefined)

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await update($, enabled, () => false)
    $.ui.status(undefined)
    await $.command.register({
      name: 'recording-mode',
      description: 'Peitä salaisuudet näytöltä nauhoituksen ajaksi (on, off tai ilman parametria kytkin)',
      argumentHint: 'on | off',
    })
    return next(e)
  })

  on('command.run', { command: 'recording-mode' }, async ($, e) => {
    const wanted = parseSwitch(e.args)
    const now = await read($, enabled)
    if (wanted === undefined) return { text: now ? 'Recording Mode on päällä.' : 'Recording Mode on pois päältä.' }
    return { text: await setEnabled($, wanted === 'toggle' ? !now : wanted === 'on') }
  })

  on('ui.render', { component: 'UserMessage' }, async ($, e, next) => {
    const masker = await activeMasker($)
    if (!masker) return next(e)
    let text: string
    try {
      text = maskText(e.props.text, masker)
    } catch {
      text = FAILED_MASK
    }
    return next({ ...e, props: { ...e.props, text } })
  })

  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    const masker = await activeMasker($)
    if (!masker) return next(e)
    let text: string
    try {
      text = maskText(e.props.text, masker)
    } catch {
      text = FAILED_MASK
    }
    return next({ ...e, props: { ...e.props, text } })
  })

  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    const masker = await activeMasker($)
    if (!masker) return next(e)
    const props: Record<string, unknown> = { ...e.props }
    try {
      props.input = maskValue(e.props.input, masker)
      if (e.props.output !== undefined) props.output = maskValue(e.props.output, masker)
    } catch {
      props.input = FAILED_MASK
      if (e.props.output !== undefined) props.output = FAILED_MASK
    }
    return next({ ...e, props: props as typeof e.props })
  })

  on('ui.render', { component: 'ToolResult' }, async ($, e, next) => {
    const masker = await activeMasker($)
    if (!masker) return next(e)
    let output: typeof e.props.output
    try {
      output = maskValue(e.props.output, masker)
    } catch {
      output = FAILED_MASK as typeof e.props.output
    }
    return next({ ...e, props: { ...e.props, output } })
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey || !(await read($, enabled))) return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    return (
      <Box>
        <Text color="red">● Recording Mode päällä: salaisuudet peitetään näytöllä. </Text>
        <Button key="recording-off" label="Sammuta" plain dimColor onPress={() => { setEnabled($, false).catch(() => undefined) }} />
      </Box>
    )
  })
}
