// @vitest-environment node

import { describe, expect, it } from 'vitest'
import { normalizeClubIdentity } from '../supabase/functions/_shared/clubIdentity'
import { cleanDmBody } from '../supabase/functions/_shared/friendsCore'

// The sets the old character-class regexes matched, written as code point ranges so the test does
// not need a control character in a regex literal.
const clubControl = (code: number) => code <= 0x1f || code === 0x7f
const dmSeparator = (ch: string, code: number) => /\s/.test(ch) || code <= 0x1f || (code >= 0x7f && code <= 0x9f)

const everyCodeUnit = Array.from({ length: 0x10000 }, (_, code) => code)

describe('edge function control character filters', () => {
  it('club identity text drops U+0000-U+001F and U+007F and keeps every other code unit', () => {
    const wrong = everyCodeUnit.filter((code) => {
      const ch = String.fromCharCode(code)
      const expected = clubControl(code) ? 'ab' : `a${ch}b`
      return normalizeClubIdentity({ clubName: `a${ch}b` }).clubName !== expected
    })
    expect(wrong).toEqual([])
  })

  it('club identity text keeps C1 controls and astral characters', () => {
    expect(normalizeClubIdentity({ clubName: 'a\u0080\u009fb' }).clubName).toBe('a\u0080\u009fb')
    expect(normalizeClubIdentity({ clubName: 'a\u{1F600}\u0007b' }).clubName).toBe('a\u{1F600}b')
  })

  it('DM bodies turn whitespace, U+0000-U+001F and U+007F-U+009F into one space and keep the rest', () => {
    const wrong = everyCodeUnit.filter((code) => {
      const ch = String.fromCharCode(code)
      const expected = dmSeparator(ch, code) ? 'a b' : `a${ch}b`
      return cleanDmBody(`a${ch}b`) !== expected
    })
    expect(wrong).toEqual([])
    expect(cleanDmBody('a\u0000\u0085\u00a0\u2028b')).toBe('a b')
    expect(cleanDmBody('a\u{1F600}b')).toBe('a\u{1F600}b')
  })
})
