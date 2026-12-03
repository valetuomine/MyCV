import { describe, expect, test } from 'claude-code/testing'

import { maskText, maskValue, parsePatterns, parseSwitch } from '../hooks/core.mjs'

/**
 * A copy of `patterns.json`: a hooks module may not import JSON or read the disk in a test, so the copy stands in for
 * the file. Keep the two in step by hand; `claude plugin test` does not compare them.
 */
const CONFIG = {
  "mask": "[peitetty: {name}]",
  "patterns": [
    {
      "name": "avain",
      "regex": "\\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}"
    },
    {
      "name": "github-token",
      "regex": "\\bgh[pousr]_[A-Za-z0-9]{20,}"
    },
    {
      "name": "aws-avain",
      "regex": "\\b(?:AKIA|ASIA)[A-Z0-9]{16}\\b"
    },
    {
      "name": "jwt",
      "regex": "\\beyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}"
    },
    {
      "name": "authorization",
      "regex": "\\b(?:Basic|Bearer)\\s+[A-Za-z0-9+/=._-]{16,}"
    },
    {
      "name": "salaisuus",
      "regex": "(\\b(?:password|passwd|secret|token|api[_-]?key|client[_-]?secret|pat)[\"']?\\s*[:=]\\s*[\"']?)[^\\s\"',;]{8,}",
      "flags": "i",
      "keep": 1
    },
    {
      "name": "sahkoposti",
      "regex": "\\b[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\\.[A-Za-z0-9-]{1,63}){0,5}\\.[A-Za-z]{2,24}\\b"
    },
    {
      "name": "kayttajapolku",
      "regex": "((?:[A-Za-z]:)?[\\\\/]{1,4}(?:Users|home)[\\\\/]{1,4})[^\\\\/\\s\"'\\[]{1,64}",
      "keep": 1
    },
    {
      "name": "tunniste",
      "regex": "\\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\b",
      "flags": "i"
    }
  ]
}

const FAKE_KEY = `sk-${'a1B2'.repeat(6)}`
const FAKE_GUID = '12345678-abcd-4ef0-8123-456789abcdef'

describe('masking text', () => {
  const masker = parsePatterns(CONFIG)

  test('hides a key, an e-mail address, a user-name path and a GUID, and keeps the rest', () => {
    const text = String.raw`key ${FAKE_KEY} mail someone@example.com path C:\Users\someone\repo tenant ${FAKE_GUID} end`
    expect(maskText(text, masker)).toBe(
      'key [peitetty: avain] mail [peitetty: sahkoposti] path C:\\Users\\[peitetty: kayttajapolku]\\repo tenant [peitetty: tunniste] end',
    )
  })

  test('keeps the name of an assignment and hides its value', () => {
    expect(maskText('password=hunter2hunter2', masker)).toBe('password=[peitetty: salaisuus]')
    expect(maskText('"client_secret": "abcdef123456"', masker)).toBe('"client_secret": "[peitetty: salaisuus]"')
  })

  test('hides home paths with forward slashes and bearer tokens', () => {
    expect(maskText('/home/someone/x', masker)).toBe('/home/[peitetty: kayttajapolku]/x')
    expect(maskText('Authorization: Bearer abcdefghijklmnop1234', masker)).toContain('[peitetty: authorization]')
  })

  test('masks a path once even when it is masked twice', () => {
    const once = maskText('C:\\Users\\someone\\x', masker)
    expect(maskText(once, masker)).toBe(once)
  })

  test('does not mask a type annotation or an identifier that only ends in a keyword', () => {
    expect(maskText('password: string', masker)).toBe('password: string')
    expect(maskText('CancellationToken: SomeValueHere', masker)).toBe('CancellationToken: SomeValueHere')
  })

  test('prints nothing for a kept group that did not take part in the match', () => {
    const optional = parsePatterns({ patterns: [{ name: 'o', regex: '(a)?b', keep: 1 }] })
    expect(maskText('b', optional)).toBe('[peitetty: o]')
  })

  test('stays fast on long strings that look like the start of an e-mail address or a path', () => {
    const started = Date.now()
    maskText('a.'.repeat(25_000), masker)
    maskText('a-'.repeat(50_000), masker)
    maskText('/'.repeat(100_000), masker)
    expect(Date.now() - started).toBeLessThan(1000)
  })

  test('leaves ordinary text alone', () => {
    const plain = 'Ran 12 tests, all passed in src/Frontend/app.ts'
    expect(maskText(plain, masker)).toBe(plain)
  })

  test('masks strings inside nested values without touching keys, other values or the original', () => {
    const value = { a: ['x someone@example.com'], n: 3, ok: true, nested: { s: FAKE_KEY } }
    expect(maskValue(value, masker)).toEqual({
      a: ['x [peitetty: sahkoposti]'],
      n: 3,
      ok: true,
      nested: { s: '[peitetty: avain]' },
    })
    expect(value.a[0]).toBe('x someone@example.com')
  })
})

describe('the pattern list', () => {
  test('compiles every pattern', () => {
    expect(parsePatterns(CONFIG).rules.length).toBe(CONFIG.patterns.length)
  })

  test('skips a broken entry and keeps the others', () => {
    const parsed = parsePatterns({
      patterns: [{ name: 'bad', regex: '(' }, { name: 'nokeep', regex: 'x', keep: 2 }, { regex: 'y' }, { name: 'ok', regex: 'z' }],
    })
    expect(parsed.rules.map(rule => rule.name)).toEqual(['ok'])
  })

  test('has no pattern for an empty config', () => {
    expect(parsePatterns(undefined).rules).toEqual([])
  })
})

describe('the switch', () => {
  test('reads the argument', () => {
    expect(parseSwitch('')).toBe('toggle')
    expect(parseSwitch(' ON ')).toBe('on')
    expect(parseSwitch('pois')).toBe('off')
    expect(parseSwitch('status')).toBeUndefined()
  })
})
