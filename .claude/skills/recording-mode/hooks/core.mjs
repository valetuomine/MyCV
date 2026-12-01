/** Deepest nesting that is masked; anything deeper is left as it was. */
const MAX_DEPTH = 8

/**
 * Compiles the pattern list of `patterns.json`. A bad entry (not an object, no name, a regex that does not compile,
 * a `keep` that is no group of it) is skipped, so one typo never switches the whole mask off.
 * @param {unknown} config the parsed file
 * @returns {{ mask: string, rules: { name: string, regex: RegExp, keep: number }[] }}
 */
export const parsePatterns = config => {
  const mask = typeof config?.mask === 'string' && config.mask !== '' ? config.mask : '[peitetty: {name}]'
  const entries = Array.isArray(config?.patterns) ? config.patterns : []
  return { mask, rules: entries.map(compileRule).filter(rule => rule !== null) }
}

/** Compiles one entry of the pattern list, or returns null for an entry that `parsePatterns` skips. */
const compileRule = entry => {
  if (typeof entry?.name !== 'string' || typeof entry?.regex !== 'string') return null
  try {
    const flags = typeof entry.flags === 'string' ? entry.flags.replaceAll(/[^imsu]/g, '') : ''
    const regex = new RegExp(entry.regex, `${flags}g`)
    const keep = Number.isInteger(entry.keep) && entry.keep > 0 ? entry.keep : 0
    if (keep > new RegExp(`${regex.source}|`).exec('').length - 1) return null
    return { name: entry.name, regex, keep }
  } catch {
    return null
  }
}

/**
 * Replaces everything the patterns match in a text with the mask, keeping the part of a match that a rule's `keep`
 * group names (the `Users\` of a path, the `password=` of an assignment). Rules run in order on the result of the previous one.
 */
export const maskText = (text, { mask, rules }) => {
  let result = text
  for (const { name, regex, keep } of rules) {
    const label = mask.replaceAll('{name}', name)
    result = result.replace(regex, (...args) => (keep > 0 ? `${args[keep] ?? ''}${label}` : label))
  }
  return result
}

/** Masks every string inside a value (arrays and plain objects, `MAX_DEPTH` deep); other values and keys stay as they are. */
export const maskValue = (value, masker, depth = 0) => {
  if (typeof value === 'string') return maskText(value, masker)
  if (depth >= MAX_DEPTH || value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(item => maskValue(item, masker, depth + 1))
  const proto = Object.getPrototypeOf(value)
  if (proto !== Object.prototype && proto !== null) return value
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, maskValue(item, masker, depth + 1)]))
}

/** What `/recording-mode <args>` asks for: `on`, `off` or `toggle` (no argument), or undefined for status and anything else. */
export const parseSwitch = args => {
  const word = args.trim().toLowerCase()
  if (word === '') return 'toggle'
  if (['on', 'päälle', 'paalle'].includes(word)) return 'on'
  if (['off', 'pois'].includes(word)) return 'off'
  return undefined
}
