// @vitest-environment jsdom
//
// The Home at the instant a competition opens (src/competitionLaunch.ts). The grid gains the cards
// of the season 7 competitions at the start of engine v8 with the Home on screen
// (useCompetitionLaunch), and each card asks competitionAccess with the clock of the Home, which
// otherwise moves once a minute: the cards must come in open, not closed until the next minute.
import './dom-setup'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { ENGINE_VERSION } from '../src/engine/engineVersion'
import { noteServerEngineSchedule, resetEngineScheduleForTests } from '../src/engineSchedule'
import { setLang } from '../src/i18n'
import { Home } from '../src/screens/Home'

const noop = () => {}

function authValue(): AuthValue {
  return {
    ready: true, paidResolved: true, session: null, userId: null, email: null, isRegistered: false, paid: false, patron: false,
    lifetimeMember: false, lifetimePatron: false, renewsAt: null, provider: null, subscriptionActive: false, discordId: null,
    displayName: null, displayNameChangedAt: null, favoriteClub: null, favoriteClubPrompted: true, cloudEnabled: false,
    wakeAuth: noop,
    signInWithEmail: async () => ({ ok: false }),
    verifyEmailCode: async () => ({ ok: false }),
    signInWithGoogle: async () => ({ ok: false }),
    signInWithApple: async () => ({ ok: false }),
    signOut: async () => {},
    deleteAccount: async () => ({ ok: false }),
    refreshProfile: async () => false,
    updateDisplayName: async () => ({ ok: false }),
    setFavoriteClub: async () => ({ ok: false }),
  } as AuthValue
}

const soloCard = (container: HTMLElement, name: string) =>
  Array.from(container.querySelectorAll<HTMLButtonElement>('.h1a-solo-card')).find((card) => card.textContent?.includes(name)) ?? null

beforeEach(() => {
  localStorage.clear()
  setLang('pt')
  resetEngineScheduleForTests()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  resetEngineScheduleForTests()
})

it('lists the season 7 cards open at the instant engine v8 starts, with the Home on screen', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  // The server says engine v8 starts in five seconds.
  noteServerEngineSchedule({ version: ENGINE_VERSION, startsAt: new Date(Date.now() + 5_000).toISOString() })
  const { container } = render(createElement(AuthCtx.Provider, { value: authValue() }, createElement(Home, { onStart: noop, onContinue: noop, onTrophies: noop })))
  expect(soloCard(container, 'Premier League')).toBeTruthy()
  for (const name of ['Bundesliga', 'Serie A', 'Ligue 1', 'MLS', 'Liga MX']) expect(soloCard(container, name), name).toBeNull()

  // One second before the start nothing changed; right after it the cards are in, and open.
  act(() => { vi.advanceTimersByTime(4_000) })
  expect(soloCard(container, 'Bundesliga')).toBeNull()
  act(() => { vi.advanceTimersByTime(1_500) })
  for (const name of ['Bundesliga', 'Serie A', 'Ligue 1', 'MLS', 'Liga MX']) {
    const card = soloCard(container, name)
    expect(card, name).toBeTruthy()
    expect(card!.disabled, name).toBe(false)
    expect(card!.classList.contains('is-disabled'), name).toBe(false)
  }
  // A league is free in solo: the click selects it.
  fireEvent.click(soloCard(container, 'Bundesliga')!)
  expect(soloCard(container, 'Bundesliga')!.getAttribute('aria-pressed')).toBe('true')
})

it('asks the clock of the click when the draft starts, not a clock of its own', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  noteServerEngineSchedule({ version: ENGINE_VERSION, startsAt: new Date(Date.now() + 5_000).toISOString() })
  const onStart = vi.fn()
  const { container } = render(createElement(AuthCtx.Provider, { value: authValue() }, createElement(Home, { onStart, onContinue: noop, onTrophies: noop })))
  act(() => { vi.advanceTimersByTime(5_500) })
  fireEvent.click(soloCard(container, 'Bundesliga')!)
  const start = container.querySelector<HTMLButtonElement>('.home-config-actions .btn.green, .jogar-campaign-start')
  expect(start).toBeTruthy()
  // The Bundesliga opened with engine v8: only a click that reads the clock now may start it.
  fireEvent.click(start!)
  expect(onStart).toHaveBeenCalledOnce()
  expect(onStart).toHaveBeenCalledWith(expect.objectContaining({ league: 'bundesliga' }))
})
