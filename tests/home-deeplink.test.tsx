// @vitest-environment jsdom
//
// Deep-link vs saved-preference regression suite. Production bug: Home captured the ?play= deep
// link ONCE at module load, but its replaceState effect keeps writing the CURRENT selection back
// into ?play=. Any session whose URL carried ?play= when the bundle loaded (landing-page CTA, tab
// reload, restored PWA) therefore pinned that competition for the whole session — the stale
// module-scope link overrode the saved preference on every return Home, snapping the Copa 2026 era
// selector back to Copa Clássica after a game. These tests import Home WITH a pinned ?play= URL
// (its own file: each vitest file gets a fresh module registry) and assert the saved era wins on
// remount for both eras and both auth scopes.
import './dom-setup'
import { beforeEach, it, expect, vi } from 'vitest'
import { fireEvent, render, within } from '@testing-library/react'
import { createElement, type ReactElement } from 'react'
import { genericCompetitionText } from '../src/competitionBranding'
import { registerDisplayTextTransform } from '../src/i18n'
import * as native from '../src/native'

// The 2026 era selectors must be live for these scenarios, whatever the launch flag says.
vi.mock('../src/libertadores', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/libertadores')>()),
  BR2026_READY: true,
}))

// Pin the deep link BEFORE Home is imported — exactly how a landing-page CTA or a reload of a URL
// the menu itself wrote enters the app. The pre-fix module-scope capture happens right here.
history.replaceState(null, '', '/?play=world-cup')

const { Home } = await import('../src/screens/Home')
const { setLang } = await import('../src/i18n')
const { AuthCtx } = await import('../src/authContext')
const { scopedStorageKey } = await import('../src/storageScope')
type AuthValue = import('../src/authContext').AuthValue
type GameConfig = import('../src/screens/Home').GameConfig

const noop = () => {}

function authValue(paid: boolean): AuthValue {
  return {
    ready: true, session: null, userId: paid ? 'member' : null, email: paid ? 'member@test.local' : null,
    isRegistered: paid, paid, renewsAt: null, provider: null, subscriptionActive: false,
    displayName: paid ? 'Member' : null, displayNameChangedAt: null, cloudEnabled: false,
    wakeAuth: () => {},
    signInWithEmail: async () => ({ ok: false }),
    verifyEmailCode: async () => ({ ok: false }),
    signInWithGoogle: async () => ({ ok: false }),
    signInWithApple: async () => ({ ok: false }),
    signOut: async () => {},
    deleteAccount: async () => ({ ok: false }),
    refreshProfile: async () => paid,
    updateDisplayName: async () => ({ ok: false }),
  } as unknown as AuthValue
}

function mountHome(paid: boolean, onStart: (config: GameConfig) => void = noop): ReturnType<typeof render> {
  const home: ReactElement = createElement(Home, {
    onStart, onContinue: noop, onTrophies: noop,
  })
  return render(createElement(AuthCtx.Provider, { value: authValue(paid) }, home))
}

function eraButton(view: ReturnType<typeof render>, label: string): HTMLButtonElement {
  return view.getAllByText(label)
    .map((node) => node.closest('button'))
    .find((button) => button?.classList.contains('option'))! as HTMLButtonElement
}

function openConfig(view: ReturnType<typeof render>) {
  const chips = view.container.querySelector<HTMLElement>('.home-campaign-chips')
  if (!chips) throw new Error('campaign chips not rendered')
  fireEvent.click(within(chips).getAllByRole('button')[0])
}

beforeEach(() => {
  setLang('pt')
  localStorage.clear()
  history.replaceState(null, '', '/?play=world-cup')
})

for (const paid of [false, true]) {
  const scope = paid ? 'member' : null
  it(`Copa 2026 stays selected after playing and returning Home (${paid ? 'signed-in' : 'anonymous'})`, () => {
    let started: GameConfig | null = null
    const first = mountHome(paid, (config) => { started = config })
    openConfig(first)

    // The landing deep link legitimately wins the FIRST mount: the classic World Cup is selected.
    expect(eraButton(first, 'Copa do Mundo Clássica').className).toContain('active')

    fireEvent.click(eraButton(first, 'Copa do Mundo 2026'))
    fireEvent.click(within(first.getByRole('dialog')).getByRole('button', { name: /rolar o sorteio/i }))
    expect(started).toMatchObject({ league: 'wc2026', mode: 'worldcup' })
    expect(JSON.parse(localStorage.getItem(scopedStorageKey('38-0:last-config', scope))!)).toMatchObject({ league: 'wc2026' })
    first.unmount()

    // Back from the match: the era choice must survive the remount, not snap back to Classic.
    const second = mountHome(paid)
    openConfig(second)
    expect(eraButton(second, 'Copa do Mundo 2026').className).toContain('active')
    expect(eraButton(second, 'Copa do Mundo Clássica').className).not.toContain('active')
  })
}

it('Brasileirão 2026 stays selected after playing and returning Home', () => {
  history.replaceState(null, '', '/?play=brasileirao')
  let started: GameConfig | null = null
  const first = mountHome(false, (config) => { started = config })
  openConfig(first)

  expect(eraButton(first, 'Brasileirão Clássico').className).toContain('active')

  fireEvent.click(eraButton(first, 'Brasileirão 2026'))
  fireEvent.click(within(first.getByRole('dialog')).getByRole('button', { name: /rolar o sorteio/i }))
  expect(started).toMatchObject({ league: 'brasileirao2026', mode: 'roundRobin' })
  first.unmount()

  const second = mountHome(false)
  openConfig(second)
  expect(eraButton(second, 'Brasileirão 2026').className).toContain('active')
  expect(eraButton(second, 'Brasileirão Clássico').className).not.toContain('active')
})

it('a pre-era saved config still loads with the classic pools selected', () => {
  // Old installs saved league values from before the 2026 era selectors — no wc2026/brasileirao2026
  // anywhere in the payload. They must restore to the classic edition, not crash or reset.
  history.replaceState(null, '', '/')
  localStorage.setItem('38-0:last-config', JSON.stringify({
    league: 'selecoes',
    modeByLeague: { selecoes: 'worldcup', brasileirao: 'copadobrasil' },
    formationId: '4-3-3',
    style: 'balanced',
    teamName: 'TEST XI',
    encyclopedia: false,
    manager: false,
    stars: false,
  }))
  let started: GameConfig | null = null
  const view = mountHome(false, (config) => { started = config })
  openConfig(view)

  expect(eraButton(view, 'Copa do Mundo Clássica').className).toContain('active')
  expect(eraButton(view, 'Copa do Mundo 2026').className).not.toContain('active')

  fireEvent.click(within(view.getByRole('dialog')).getByRole('button', { name: /rolar o sorteio/i }))
  expect(started).toMatchObject({ league: 'selecoes', mode: 'worldcup' })
})

it('an unrecognizable saved league falls back to the classic World Cup default', () => {
  history.replaceState(null, '', '/')
  localStorage.setItem('38-0:last-config', JSON.stringify({ league: 'bogus', formationId: '9-9-9' }))
  const view = mountHome(false)
  openConfig(view)
  expect(eraButton(view, 'Copa do Mundo Clássica').className).toContain('active')
})

it('native generic names restore and start the same competition IDs from an older saved config', () => {
  const restore = registerDisplayTextTransform(genericCompetitionText)
  const nativeExperience = vi.spyOn(native, 'isNativeExperience').mockReturnValue(true)
  try {
    history.replaceState(null, '', '/')
    localStorage.setItem('38-0:last-config', JSON.stringify({
      league: 'wc2026', modeByLeague: { wc2026: 'worldcup' }, formationId: '4-3-3', style: 'balanced', teamName: 'TEST XI',
    }))
    let started: GameConfig | null = null
    const view = mountHome(false, (config) => { started = config })
    expect(view.getByRole('link', { name: 'Sobre' }).getAttribute('href')).toBe('/sobre.html')
    expect(view.container.querySelector('.home-seo-crawl-links')).toBeNull()
    openConfig(view)
    expect(eraButton(view, 'Copa das Seleções 2026').className).toContain('active')
    expect(view.container.textContent).not.toMatch(/Copa do Mundo|Brasileirão|Premier League|Libertadores|Champions League/)
    fireEvent.click(within(view.getByRole('dialog')).getByRole('button', { name: /rolar o sorteio/i }))
    expect(started).toMatchObject({ league: 'wc2026', mode: 'worldcup' })
    expect(JSON.parse(localStorage.getItem('38-0:last-config')!)).toMatchObject({ league: 'wc2026' })
    view.unmount()
  } finally { restore(); nativeExperience.mockRestore() }
})
