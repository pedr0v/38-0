// The client of the Patrono monthly gift (src/patronGift.ts, migration 0219). The server owns every
// rule; the client asks with the cleaned recipient, reads the answer without trusting its shape, and
// words each refusal in the three languages.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  native: false,
  rpc: vi.fn(),
  client: true,
}))

vi.mock('../src/lib/supabase', () => ({
  getSupabase: async () => (state.client ? { rpc: state.rpc } : null),
}))
vi.mock('../src/native', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/native')>(),
  isNativeExperience: () => state.native,
}))

import { getLang, setLang, type Lang } from '../src/i18n'
import { giftRecipientInvalidText, giftSelfText } from '../src/membershipGifts'
import {
  PATRON_GIFT_DAYS,
  PATRON_GIFT_IN_NATIVE_APPS,
  fetchPatronGiftStatus,
  parsePatronGiftSend,
  parsePatronGiftStatus,
  patronGiftErrorText,
  patronMonthlyGiftOn,
  sendPatronGift,
  type PatronGiftError,
} from '../src/patronGift'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const LANGS: Lang[] = ['pt', 'en', 'es']
const ERRORS: PatronGiftError[] = [
  'patron-gift-not-patron',
  'patron-gift-already-used',
  'patron-gift-recipient-required',
  'patron-gift-recipient-not-found',
  'patron-gift-self',
  'patron-gift-recipient-member',
  'patron-gift-message-too-long',
  'patron-gift-unavailable',
]
const migration = () => readFileSync(resolve(__dirname, '../supabase/migrations/0219_patron_monthly_gift.sql'), 'utf8')

let original: Lang
beforeEach(() => {
  original = getLang()
  setLang('pt')
  state.native = false
  state.client = true
  state.rpc.mockReset()
})
afterEach(() => setLang(original))

describe('patron monthly gift · client', () => {
  it('reads the status the server answers, and nothing malformed', () => {
    expect(parsePatronGiftStatus({
      patron: true,
      available: false,
      usedThisMonth: true,
      month: '2026-11',
      nextAt: '2026-12-01T03:00:00+00:00',
      lastGift: { recipientName: 'Amigo', sentAt: '2026-11-20T15:00:00+00:00', month: '2026-11' },
    })).toEqual({
      patron: true,
      available: false,
      usedThisMonth: true,
      nextAt: '2026-12-01T03:00:00+00:00',
      lastGift: { recipientName: 'Amigo', sentAt: '2026-11-20T15:00:00+00:00' },
    })
    expect(parsePatronGiftStatus({ patron: true, available: true, lastGift: null })?.lastGift).toBeNull()
    expect(parsePatronGiftStatus(null)).toBeNull()
    expect(parsePatronGiftStatus({ patron: 'yes', available: true })).toBeNull()
    expect(parsePatronGiftStatus([])).toBeNull()
  })

  it('reads a sent gift and every refusal code; an unknown answer is "unavailable"', () => {
    expect(parsePatronGiftSend({ ok: true, recipientName: 'Amigo', sentAt: '2026-11-20T15:00:00Z', nextAt: '2026-12-01T03:00:00Z', days: 30 }))
      .toEqual({ ok: true, recipientName: 'Amigo', sentAt: '2026-11-20T15:00:00Z', nextAt: '2026-12-01T03:00:00Z' })
    for (const error of ERRORS.filter((code) => code !== 'patron-gift-unavailable')) {
      expect(parsePatronGiftSend({ ok: false, error })).toEqual({ ok: false, error })
    }
    expect(parsePatronGiftSend({ ok: false, error: 'something-else' })).toEqual({ ok: false, error: 'patron-gift-unavailable' })
    expect(parsePatronGiftSend({ ok: true })).toEqual({ ok: false, error: 'patron-gift-unavailable' })
    expect(parsePatronGiftSend('ok')).toEqual({ ok: false, error: 'patron-gift-unavailable' })
  })

  it('knows every refusal the migration answers, and grants the same number of days', () => {
    const sql = migration()
    const codes = new Set([...sql.matchAll(/'error', '(patron-gift-[a-z-]+)'/g)].map((match) => match[1]))
    expect([...codes].sort()).toEqual(ERRORS.filter((code) => code !== 'patron-gift-unavailable').sort())
    expect(sql).toContain(`c_days constant integer := ${PATRON_GIFT_DAYS};`)
  })

  it('sends the cleaned recipient and the note through patron_gift_send', async () => {
    state.rpc.mockResolvedValue({ data: { ok: true, recipientName: 'Amigo', sentAt: '2026-11-20T15:00:00Z', nextAt: '2026-12-01T03:00:00Z' }, error: null })
    await expect(sendPatronGift('craque-10', 'Bom jogo')).resolves.toMatchObject({ ok: true, recipientName: 'Amigo' })
    expect(state.rpc).toHaveBeenCalledWith('patron_gift_send', { p_recipient: 'craque-10', p_message: 'Bom jogo' })
    await sendPatronGift('craque-10')
    expect(state.rpc).toHaveBeenLastCalledWith('patron_gift_send', { p_recipient: 'craque-10', p_message: null })
  })

  it('fails closed on the client and open on the server: a network error never claims a gift was sent', async () => {
    state.rpc.mockResolvedValue({ data: null, error: { message: 'boom' } })
    await expect(sendPatronGift('craque-10')).resolves.toEqual({ ok: false, error: 'patron-gift-unavailable' })
    await expect(fetchPatronGiftStatus()).resolves.toBeNull()
    state.rpc.mockRejectedValue(new Error('offline'))
    await expect(sendPatronGift('craque-10')).resolves.toEqual({ ok: false, error: 'patron-gift-unavailable' })
    await expect(fetchPatronGiftStatus()).resolves.toBeNull()
    state.client = false
    await expect(sendPatronGift('craque-10')).resolves.toEqual({ ok: false, error: 'patron-gift-unavailable' })
    expect(state.rpc).toHaveBeenCalledTimes(4)
  })

  it('reads the status through patron_gift_status', async () => {
    state.rpc.mockResolvedValue({ data: { patron: true, available: true, usedThisMonth: false, nextAt: null, lastGift: null }, error: null })
    await expect(fetchPatronGiftStatus()).resolves.toMatchObject({ patron: true, available: true })
    expect(state.rpc).toHaveBeenCalledWith('patron_gift_status')
  })

  it('words every refusal in pt, en and es, with the gift form wording for the shared two', () => {
    for (const lang of LANGS) {
      setLang(lang)
      const texts = ERRORS.map(patronGiftErrorText)
      expect(new Set(texts).size, lang).toBe(ERRORS.length)
      for (const text of texts) expect(text.length, lang).toBeGreaterThan(10)
      expect(patronGiftErrorText('patron-gift-recipient-required')).toBe(giftRecipientInvalidText())
      expect(patronGiftErrorText('patron-gift-self')).toBe(giftSelfText())
    }
    setLang('pt')
    expect(patronGiftErrorText('patron-gift-recipient-member')).toBe('Esse amigo já é membro. O presente vai pra quem ainda não é.')
  })

  it('is on for the website only: the store apps show no gift, like every other gift', () => {
    expect(patronMonthlyGiftOn()).toBe(true)
    state.native = true
    expect(PATRON_GIFT_IN_NATIVE_APPS).toBe(false)
    expect(patronMonthlyGiftOn()).toBe(false)
  })
})
