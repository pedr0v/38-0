// @vitest-environment jsdom
//
// The chip of the Multiplayer card of the Home whose room only a Patrono creates now. None of the
// four chips has a launch lock in the real table (supabase/functions/_shared/multiplayerCreateLock.ts;
// the Libertadores had one for season 7 until the owner's decision of 2026-11-30), so the lock here
// is a made-up one on the Champions chip: the card must still mark it and send it as the lobby and
// the Passport do, the day a row of the table names one of its chips.
import './dom-setup'
import { fireEvent, render, within } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const lock = vi.hoisted(() => ({ on: true }))
vi.mock('../src/multiplayerCreateLock', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/multiplayerCreateLock')>()
  return {
    ...original,
    // A free player lacks the Patrono tier on the Champions chip while the made-up lock is on.
    multiplayerCreatePerkTier: (competition: Parameters<typeof original.multiplayerCreatePerkTier>[0], paid: boolean, now?: number) =>
      (lock.on && !paid && competition === 'champions' ? 'patron' : original.multiplayerCreatePerkTier(competition, paid, now)),
  }
})

import { MultiplayerCard } from '../src/components/home/MultiplayerCard'
import { LANGS, setLang } from '../src/i18n'
import { memberOfferOpens } from '../src/membershipCopy'
import { isPatronCallSurface } from '../src/patronOffer'
import { SEASON_7_DAY, setCreateLockClock } from './season7'

function renderCard(paid: boolean) {
  const onMultiplayer = vi.fn()
  const onUpsell = vi.fn()
  const view = render(createElement(MultiplayerCard, { paid, onMultiplayer, onUpsell }))
  const chip = (competition: string) => view.container.querySelector<HTMLButtonElement>(`[data-multiplayer-chip="${competition}"]`)!
  return { chip, onMultiplayer, onUpsell, view }
}

beforeEach(async () => {
  lock.on = true
  setLang('pt')
  await setCreateLockClock(SEASON_7_DAY)
})

afterEach(() => setCreateLockClock(null))

describe('a chip of the Multiplayer card whose room only a Patrono creates', () => {
  it('carries the PATRONO badge in place of the ★ and sends a free player to the Patrono plans, in pt, en and es', () => {
    for (const lang of LANGS) {
      setLang(lang)
      const card = renderCard(false)
      const chip = card.chip('champions')
      const perk = { pt: 'vantagem de Patrono', en: 'Patron perk', es: 'ventaja de Patrono' }[lang]
      // The badge is a mark the screen reader skips: the name of the chip is the competition and its perk.
      const badge = chip.querySelector('.member-badge.is-patron.h1a-multi-patron-mark')
      expect(badge?.textContent).toBe({ pt: 'PATRONO', en: 'PATRON', es: 'PATRONO' }[lang])
      expect(badge?.closest('[aria-hidden="true"]')).not.toBeNull()
      expect(chip.textContent).not.toContain('★')
      expect(within(card.view.container).getByRole('button', { name: new RegExp(`^Champions\\s*· ${perk}$`) })).toBe(chip)
      fireEvent.click(chip)
      // A call for the Patrono tier: the plans page, never the in-place member offer.
      expect(card.onUpsell.mock.calls).toEqual([['patron_multiplayer_champions']])
      expect(isPatronCallSurface('patron_multiplayer_champions')).toBe(true)
      expect(memberOfferOpens('patron_multiplayer_champions', { paid: false, onMembershipPage: false })).toBe(false)
      expect(card.onMultiplayer).not.toHaveBeenCalled()

      // The Libertadores chip beside it is a member lock, with the ★ and the member offer.
      const libertadores = card.chip('libertadores')
      expect(libertadores.querySelector('.member-badge')).toBeNull()
      expect(libertadores.querySelector('[aria-hidden="true"]')?.textContent).toBe('★ ')
      fireEvent.click(libertadores)
      expect(card.onUpsell).toHaveBeenLastCalledWith('multiplayer_libertadores')
      card.view.unmount()
    }
  })

  it('has no mark for a member, who goes to the lobby', () => {
    const card = renderCard(true)
    for (const competition of ['champions', 'libertadores']) {
      const chip = card.chip(competition)
      expect(chip.querySelector('.member-badge'), competition).toBeNull()
      expect(chip.textContent, competition).not.toContain('★')
      fireEvent.click(chip)
    }
    expect(card.onMultiplayer).toHaveBeenCalledTimes(2)
    expect(card.onUpsell).not.toHaveBeenCalled()
  })

  it('with the real table no chip of the card is a Patrono room in season 7', () => {
    lock.on = false
    const card = renderCard(false)
    expect(card.view.container.querySelector('.h1a-multi-patron-mark')).toBeNull()
    expect(card.chip('champions').textContent).toContain('vantagem de membro')
    expect(card.chip('libertadores').textContent).toContain('vantagem de membro')
  })
})
