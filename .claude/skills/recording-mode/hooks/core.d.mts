export type Rule = { name: string; regex: RegExp; keep: number }
export type Masker = { mask: string; rules: Rule[] }
export function parsePatterns(config: unknown): Masker
export function maskText(text: string, masker: Masker): string
export function maskValue<T>(value: T, masker: Masker, depth?: number): T
export function parseSwitch(args: string): 'on' | 'off' | 'toggle' | undefined
