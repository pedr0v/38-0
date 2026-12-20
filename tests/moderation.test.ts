// @vitest-environment jsdom

import './dom-setup'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  chatFilterEnabled,
  getAutoReady,
  getAutoStart,
  grantChatConsent,
  hasChatConsent,
  isMuted,
  listMutes,
  muteUser,
  setAutoReady,
  setAutoStart,
  setChatFilterEnabled,
  unmuteUser,
} from '../src/chatModeration'
import { scopedStorageKey } from '../src/storageScope'
import { isProfaneDisplayName, maskProfanity, sanitizeDisplayName } from '../supabase/functions/_shared/profanity'

const playerActionsSource = readFileSync(join(process.cwd(), 'src/components/PlayerActionsSheet.tsx'), 'utf8')
const multiplayerRoomSource = readFileSync(join(process.cwd(), 'supabase/functions/multiplayer-room/index.ts'), 'utf8')

beforeEach(() => {
  localStorage.clear()
  vi.useRealTimers()
})

describe('removed room-removal actions', () => {
  it('rejects both stale-client actions with an explicit feature-removed response', () => {
    const feature = ['vote', 'kick'].join('')
    const startAction = `start_${feature}`
    const voteAction = 'vote_kick'

    expect(multiplayerRoomSource).toContain(
      `if (action === '${startAction}' || action === '${voteAction}') return respond({ ok: false, error: '${feature}-removed' })`,
    )
  })
})

describe('chat report reason controls', () => {
  it('keeps every reason and the optional detail prompt trilingual', () => {
    for (const localizedReason of [
      "L('Racismo ou ódio', 'Racism or hate', 'Racismo u odio')",
      "L('Ofensas ou assédio', 'Abuse or harassment', 'Ofensas o acoso')",
      "L('Spam ou flood', 'Spam or flood', 'Spam o flood')",
      "L('Se passar por outro jogador', 'Impersonating another player', 'Hacerse pasar por otro jugador')",
      "L('Outro', 'Other', 'Otro')",
    ]) {
      expect(playerActionsSource).toContain(localizedReason)
    }
    expect(playerActionsSource).toContain('placeholder={L(')
    expect(playerActionsSource).toContain("'Conte com suas palavras (opcional)...'")
    expect(playerActionsSource).toContain("'Tell us in your own words (optional)...'")
    expect(playerActionsSource).toContain("'Cuéntalo con tus palabras (opcional)...'")
  })

  it('requires a category while keeping detail optional for every category', () => {
    expect(playerActionsSource).toContain('maxLength={120}')
    expect(playerActionsSource).toContain('disabled={pendingAction !== null || reportReason === null}')
    expect(playerActionsSource).toContain('reason: reportReason')
    expect(playerActionsSource).toContain('reason_detail: reportReasonDetail || null')
  })

  it('sends an optional localized reason with in-room chat bans', () => {
    expect(playerActionsSource).toContain("L('Motivo do ban (opcional)', 'Ban reason (optional)', 'Motivo del baneo (opcional)')")
    expect(playerActionsSource).toContain('maxLength={200}')
    expect(playerActionsSource).toContain('reason: adminBanReason')
  })
})

describe('chat ban delivery', () => {
  it('includes the timed expiry while preserving the bare permanent-ban error', () => {
    expect(multiplayerRoomSource).toContain("throw new Error(bannedUntil ? `chat_banned:${bannedUntil}` : 'chat_banned', { cause: error })")
  })
})

describe('client chat moderation preferences', () => {
  it('expires duration mutes at the stored deadline and drops them from the list', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-07-21T12:00:00.000Z'))
    const expiresAt = Date.now() + 60_000

    muteUser('account-1', 'user-key-1', 'Rival', 60_000)

    expect(isMuted('account-1', 'user-key-1', expiresAt - 1)).toBe(true)
    expect(isMuted('account-1', 'user-key-1', expiresAt)).toBe(false)
    expect(listMutes('account-1', expiresAt)).toEqual({})
  })

  it('keeps forever mutes until they are explicitly removed', () => {
    muteUser('account-1', 'user-key-1', 'Rival', null)

    expect(listMutes('account-1', Date.now() + 10 * 365 * 24 * 60 * 60 * 1000)).toEqual({
      'user-key-1': { until: null, name: 'Rival' },
    })

    unmuteUser('account-1', 'user-key-1')
    expect(isMuted('account-1', 'user-key-1', Date.now())).toBe(false)
  })

  it('persists anonymous spectator mutes in the unscoped store and filters muted users', () => {
    muteUser(null, 'muted-user', 'Muted rival', null)

    expect(isMuted(null, 'muted-user')).toBe(true)
    expect(localStorage.getItem('38-0:chat-mutes')).toBe(JSON.stringify({
      'muted-user': { until: null, name: 'Muted rival' },
    }))
    expect(['muted-user', 'visible-user'].filter((userKey) => !isMuted(null, userKey))).toEqual(['visible-user'])

    unmuteUser(null, 'muted-user')
    expect(isMuted(null, 'muted-user')).toBe(false)
    expect(localStorage.getItem('38-0:chat-mutes')).toBe('{}')
  })

  it('drops every expired mute while preserving active entries', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-07-21T12:00:00.000Z'))
    muteUser('account-1', 'expired', 'Expired', 1_000)
    muteUser('account-1', 'active', 'Active', 5_000)

    expect(listMutes('account-1', Date.now() + 2_000)).toEqual({
      active: { until: Date.now() + 5_000, name: 'Active' },
    })
  })

  it('enables the profanity filter by default and persists its toggle', () => {
    expect(chatFilterEnabled()).toBe(true)
    setChatFilterEnabled(false)
    expect(chatFilterEnabled()).toBe(false)
    setChatFilterEnabled(true)
    expect(chatFilterEnabled()).toBe(true)
  })

  it('requires consent once per account and remembers the grant', () => {
    expect(hasChatConsent('account-1')).toBe(false)
    grantChatConsent('account-1')
    expect(hasChatConsent('account-1')).toBe(true)
    expect(hasChatConsent('account-2')).toBe(false)
  })

  it('defaults auto-ready off and persists it in the current account scope', () => {
    expect(getAutoReady(null)).toBe(false)
    expect(getAutoReady('account-1')).toBe(false)

    setAutoReady(null, true)
    setAutoReady('account-1', true)

    expect(localStorage.getItem('38-0:multiplayer-auto-ready')).toBe('true')
    expect(localStorage.getItem(scopedStorageKey('38-0:multiplayer-auto-ready', 'account-1'))).toBe('true')
    expect(getAutoReady(null)).toBe(true)
    expect(getAutoReady('account-1')).toBe(true)
    expect(getAutoReady('account-2')).toBe(false)

    setAutoReady('account-1', false)
    expect(getAutoReady('account-1')).toBe(false)
    expect(getAutoReady(null)).toBe(true)
  })

  it('defaults auto-start off and persists it in the current account scope', () => {
    expect(getAutoStart(null)).toBe(false)
    expect(getAutoStart('account-1')).toBe(false)

    setAutoStart(null, true)
    setAutoStart('account-1', true)

    expect(localStorage.getItem('38-0:multiplayer-auto-start')).toBe('true')
    expect(localStorage.getItem(scopedStorageKey('38-0:multiplayer-auto-start', 'account-1'))).toBe('true')
    expect(getAutoStart(null)).toBe(true)
    expect(getAutoStart('account-1')).toBe(true)
    expect(getAutoStart('account-2')).toBe(false)

    setAutoStart('account-1', false)
    expect(getAutoStart('account-1')).toBe(false)
    expect(getAutoStart(null)).toBe(true)
  })
})

describe('chat profanity masking', () => {
  it.each([
    ['Esse puta não passa.', 'Esse **** não passa.'],
    ['What an a55hole!', 'What an *******!'],
    ['Ese maricón no juega.', 'Ese ******* no juega.'],
    ['p.u.t.a', '*.*.*.*'],
    ['puuutaaa', '********'],
  ])('masks unsafe text while preserving its original shape: %s', (input, expected) => {
    const masked = maskProfanity(input)
    expect(masked).toBe(expected)
    expect(masked).toHaveLength(input.length)
  })

  it('masks decomposed accented variants across their full original spans', () => {
    const input = `Ese marico\u0301n.`
    const masked = maskProfanity(input)
    expect(masked).toBe('Ese ********.')
    expect(masked).toHaveLength(input.length)
  })

  it('masks every unsafe match in the same message', () => {
    expect(maskProfanity('puta, asshole!')).toBe('****, *******!')
  })

  it.each([
    ['vai tomar no cu', 'vai tomar no **'],
    ['k4r4lho poooorra', '******* ********'],
    ['fdp', '***'],
    ['Qué mierda.', 'Qué ******.'],
    ['What the fuck?', 'What the ****?'],
  ])('masks common chat-only swears: %s', (input, expected) => {
    expect(maskProfanity(input)).toBe(expected)
  })

  it.each([
    'cuca',
    'culpa',
    'assist',
    'Passo',
    'X hit the post.',
  ])('keeps short mask-only terms on whole-token boundaries: %s', (input) => {
    expect(maskProfanity(input)).toBe(input)
  })

  it('does not promote chat-only swears into the display-name and send-block tier', () => {
    expect(isProfaneDisplayName('porra')).toBe(false)
  })

  it.each([
    ['Macacos do time', '******* do time'],
    ['macaca', '******'],
    ['macacas', '*******'],
    ['macacu', '******'],
    ['macacus', '*******'],
    ['criolu', '******'],
    ['criolus', '*******'],
    ['assholes', '********'],
    ['maricones', '*********'],
  ])('blocks and masks inflected unsafe terms: %s', (input, expected) => {
    expect(isProfaneDisplayName(input)).toBe(true)
    expect(maskProfanity(input)).toBe(expected)
  })

  it.each([
    'vamos jogar',
    'muitos gols',
    'X hits the post.',
  ])('keeps clean plural and s-ending text untouched: %s', (input) => {
    expect(isProfaneDisplayName(input)).toBe(false)
    expect(maskProfanity(input)).toBe(input)
  })

  it('keeps a clean sentence with u-ending words untouched', () => {
    const input = 'O tatu viu o urubu.'
    expect(isProfaneDisplayName(input)).toBe(false)
    expect(maskProfanity(input)).toBe(input)
  })

  it.each([
    'cues',
    'fagotes',
    'jota',
    'jotas',
    'conos',
    'rapes',
    'retardes',
    'spices',
    'violares',
  ])('does not add an audited clean-word collision: %s', (input) => {
    expect(isProfaneDisplayName(input)).toBe(false)
    expect(maskProfanity(input)).toBe(input)
  })

  it.each([
    'Clássico tranquilo entre amigos.',
    'Scunthorpe United joga hoje.',
    'Sexta-feira, 10 da noite!',
  ])('returns clean text byte-for-byte: %s', (input) => {
    expect(maskProfanity(input)).toBe(input)
  })
})

describe('display-name sanitization', () => {
  it.each([
    [`Fixture\u200BChampion`, 'FixtureChampion'],
    ['  Harry   Kane  ', 'Harry Kane'],
    ['Zé Pequeno', 'Ze Pequeno'],
    ['Craque ⚽🔥', 'Craque'],
    ['⚽🔥\u200B', ''],
    ['A\u0000\uE000B', 'AB'],
    ['FixtureChampion', 'FixtureChampion'],
  ])('sanitizes %j to %j', (input, expected) => {
    expect(sanitizeDisplayName(input)).toBe(expected)
  })
})
