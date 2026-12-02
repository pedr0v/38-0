import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  PROFANITY_WORDS as serverWords,
  isProfaneDisplayName,
  normalizeProfanityText,
  profanityWordCount,
  sanitizeDisplayName,
} from '../supabase/functions/_shared/profanity'
import {
  PROFANITY_WORDS as clientWords,
  isProfaneDisplayName as clientIsProfaneDisplayName,
  sanitizeDisplayName as clientSanitizeDisplayName,
} from '../src/profanity'

describe('display-name profanity filter', () => {
  it('keeps the client mirror identical to the canonical Supabase wordlist', () => {
    expect(clientWords).toEqual(serverWords)
    expect(new Set(serverWords).size).toBe(serverWords.length)
    expect(new Set(serverWords.map((word) => normalizeProfanityText(word).compact)).size).toBe(serverWords.length)
    expect(profanityWordCount()).toBeGreaterThan(serverWords.length)
    expect(clientSanitizeDisplayName('Zé Pequeno')).toBe(sanitizeDisplayName('Zé Pequeno'))
  })

  it.each([
    'NESCAU XTUPRADOR',
    'e5tupr4dor',
    'e s t u p r a d o r',
    'e.s.t.u.p.r.a.d.o.r',
    'x t u p r a d o r',
    'eeestuuuprador',
    'viol@dor',
  ])('blocks obfuscated unsafe display name: %s', (name) => {
    expect(isProfaneDisplayName(name)).toBe(true)
    expect(clientIsProfaneDisplayName(name)).toBe(true)
  })

  it.each([
    'Nate Higgers',
    'nate higgers',
    'N4te H1ggers',
  ])('blocks the Higgers slur spoonerism family: %s', (name) => {
    expect(isProfaneDisplayName(name)).toBe(true)
    expect(clientIsProfaneDisplayName(name)).toBe(true)
  })

  it('keeps the legitimate Higgins surname allowed', () => {
    expect(isProfaneDisplayName('Higgins')).toBe(false)
    expect(clientIsProfaneDisplayName('Higgins')).toBe(false)
  })

  it.each([
    ['Nescau Campeao', 'the leading-x phonetic rule does not rewrite ordinary interior letters'],
    ['Scunthorpe United', 'term matching stays on normalized token boundaries'],
    ['Classico do Bairro', 'accent and punctuation normalization alone should not flag a clean name'],
    ['Ignazio Craque', 'hate terms are not matched across the middle of a longer name'],
    ['Sexta 10', 'short benign words are not expanded into sexual terms'],
  ])('allows legit display name %s (%s)', (name) => {
    expect(isProfaneDisplayName(name)).toBe(false)
    expect(clientIsProfaneDisplayName(name)).toBe(false)
  })

  it('wires server fallback and client validation to the matcher', () => {
    const root = process.cwd()
    const roomFunction = readFileSync(join(root, 'supabase/functions/multiplayer-room/index.ts'), 'utf8')
    const profileNameFunction = readFileSync(join(root, 'supabase/functions/profile-name/index.ts'), 'utf8')
    const accountModal = readFileSync(join(root, 'src/components/AccountModal.tsx'), 'utf8')
    // cleanDisplayName moved to the shared result-rows module (also used by the settlement sweeper).
    const resultRows = readFileSync(join(root, 'supabase/functions/_shared/multiplayerResultRows.ts'), 'utf8')
    const cleanDisplayNameBlock = resultRows.slice(
      resultRows.indexOf('export function cleanDisplayName'),
      resultRows.indexOf('export function cleanName'),
    )
    const identityBlock = roomFunction.slice(
      roomFunction.indexOf('async function multiplayerIdentity'),
      roomFunction.indexOf('function cleanChatBody'),
    )
    const profileNameBlock = profileNameFunction.slice(
      profileNameFunction.indexOf('function cleanDisplayName'),
      profileNameFunction.indexOf('function isMember'),
    )

    expect(resultRows).toContain("import { isProfaneDisplayName } from './profanity.ts'")
    expect(roomFunction).toContain('cleanDisplayName,')
    expect(cleanDisplayNameBlock).toContain('!isProfaneDisplayName(name)')
    expect(identityBlock).toContain('cleanDisplayName(profile.display_name)')
    expect(identityBlock).toContain('cleanDisplayName(fallbackName)')
    expect(identityBlock).toContain('randomDefaultDisplayName()')
    // profile-name judges the sanitized name with isDisplayNameNotAllowed (the name filter), which
    // keeps isProfaneDisplayName in its rule: tests/name-filter.test.ts.
    const nameFilter = readFileSync(join(root, 'supabase/functions/_shared/nameFilter.ts'), 'utf8')
    expect(profileNameFunction).toContain("import { sanitizeDisplayName } from '../_shared/profanity.ts'")
    expect(profileNameBlock.indexOf('sanitizeDisplayName')).toBeLessThan(profileNameBlock.indexOf('isDisplayNameNotAllowed(body.displayName, displayName)'))
    expect(nameFilter).toContain('return isProfaneDisplayName(stored) || isNameNotAllowed(stored) || isNameNotAllowed(typed)')
    expect(accountModal).toContain("import { isProfaneDisplayName, sanitizeDisplayName } from '../profanity'")
    expect(accountModal).toContain('profileNameProfanityError')
    expect(accountModal).toContain('aria-invalid={profileNameProfane')
  })

  it('adds a deploy-safe profile rename lock and localized client handling', () => {
    const root = process.cwd()
    const migration = readFileSync(join(root, 'supabase/migrations/0066_display_name_lock.sql'), 'utf8')
    const profileNameFunction = readFileSync(join(root, 'supabase/functions/profile-name/index.ts'), 'utf8')
    const accountModal = readFileSync(join(root, 'src/components/AccountModal.tsx'), 'utf8')
    const multiplayerScreen = readFileSync(join(root, 'src/screens/Multiplayer.tsx'), 'utf8')

    expect(migration).toContain('add column if not exists display_name_locked boolean not null default false')
    expect(profileNameFunction).toContain(".select('*')")
    expect(profileNameFunction).toContain('if (profile.display_name_locked === true)')
    expect(profileNameFunction).toContain("error: 'display-name-locked'")
    expect(accountModal).toContain("r.error === 'display-name-locked'")
    expect(multiplayerScreen).toContain("result.error === 'display-name-locked'")
    for (const copy of [
      'A troca de nome está bloqueada para esta conta.',
      'Name changes are blocked for this account.',
      'El cambio de nombre está bloqueado para esta cuenta.',
    ]) {
      expect(accountModal).toContain(copy)
      expect(multiplayerScreen).toContain(copy)
    }
  })
})
