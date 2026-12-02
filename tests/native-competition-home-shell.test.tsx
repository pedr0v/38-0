// @vitest-environment jsdom
//
// HomeFirstPaintShell (src/App.tsx) under the native competition names of NATIVE_COMPETITION_NAMES.md.
// It is the React copy of the static shell of index.html, and App paints it at `/` while the account
// resolves and while the Home chunk loads. The build brands the static shell
// (vite.native-competition-branding.ts), but the copy once wrote Brasileirão, Libertadores and
// Premier League as plain text, so the app could flash them.
// Each mode boots its own module graph the way main.tsx does: the build flag, then
// src/nativeCompetitionBranding, then App.
import './dom-setup'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { cleanup, render, waitFor } from '@testing-library/react'
import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AuthValue } from '../src/authContext'
import { transformNativeIndexHtml } from '../vite.native-competition-branding'
import { officialNames } from './native-competition-oracle'

type Lang = 'pt' | 'en' | 'es'
const LANGS: Lang[] = ['pt', 'en', 'es']

vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn(async () => null) }))

// The Home chunk: App asks for it, and it stays on its way until the test lets it arrive.
const homeChunk = { requested: false, arrive: () => {} }

// The four cards of the solo grid, in order, and the campaign line above them.
const NATIVE_SHELL: Record<Lang, { cards: string[]; campaign: string }> = {
  pt: { cards: ['Liga Brasileira', 'Copa Continental', 'Liga Inglesa', 'Copa das Seleções'], campaign: 'MEU ESQUADRÃO · Copa das Seleções' },
  en: { cards: ['Brazilian League', 'Continental Cup', 'English League', 'Nations Cup'], campaign: 'MY SQUAD · Nations Cup' },
  es: { cards: ['Liga Brasileña', 'Copa Continental', 'Liga Inglesa', 'Copa de Selecciones'], campaign: 'MI ESCUADRA · Copa de Selecciones' },
}

const WEB_SHELL: Record<Lang, { cards: string[]; campaign: string }> = {
  pt: { cards: ['Brasileirão', 'Libertadores', 'Premier League', 'Copa do Mundo'], campaign: 'MEU ESQUADRÃO · Copa do Mundo' },
  en: { cards: ['Brasileirão', 'Libertadores', 'Premier League', 'World Cup'], campaign: 'MY SQUAD · World Cup' },
  es: { cards: ['Brasileirão', 'Libertadores', 'Premier League', 'Copa del Mundo'], campaign: 'MI ESCUADRA · Copa del Mundo' },
}

const OFFICIAL_LITERALS = /Brasileirão|Libertadores|Premier League/

type ShellApp = Awaited<ReturnType<typeof bootApp>>

async function bootApp(native: boolean) {
  vi.resetModules()
  vi.stubEnv('VITE_NATIVE_APP', native ? '1' : '')
  homeChunk.requested = false
  const arrived = new Promise<void>((arrive) => { homeChunk.arrive = arrive })
  // Registered per graph: a mocked module is evaluated once, so each boot needs its own pending chunk.
  vi.doMock('../src/screens/Home', async () => {
    homeChunk.requested = true
    await arrived
    return { Home: () => <div data-testid="real-home" /> }
  })
  await import('../src/nativeCompetitionBranding')
  const [{ default: App }, { AuthCtx }, { setLang }, { isNativeExperience }] = await Promise.all([
    import('../src/App'),
    import('../src/authContext'),
    import('../src/i18n'),
    import('../src/native'),
  ])
  expect(isNativeExperience()).toBe(native)
  return { App, AuthCtx, setLang }
}

function authValue(ready: boolean): AuthValue {
  return {
    ready,
    paidResolved: ready,
    membershipReady: ready,
    session: null,
    userId: null,
    email: null,
    isRegistered: false,
    paid: false,
    renewsAt: null,
    paidUntil: null,
    patron: false,
    patronUntil: null,
    lifetimeMember: false,
    lifetimePatron: false,
    provider: null,
    subscriptionActive: false,
    subscriptionCanceled: false,
    discordId: null,
    displayName: null,
    displayNameChangedAt: null,
    favoriteClub: null,
    favoriteClubPrompted: true,
    cloudEnabled: true,
    wakeAuth: () => {},
    signInWithEmail: async () => ({ ok: false }),
    verifyEmailCode: async () => ({ ok: false }),
    signInWithGoogle: async () => ({ ok: false }),
    signInWithApple: async () => ({ ok: false }),
    signOut: async () => {},
    deleteAccount: async () => ({ ok: false }),
    refreshProfile: async () => false,
    updateDisplayName: async () => ({ ok: false }),
    setFavoriteClub: async () => ({ ok: false }),
  }
}

function renderApp(app: ShellApp, lang: Lang, ready: boolean) {
  localStorage.clear()
  history.replaceState(null, '', '/')
  app.setLang(lang)
  const ui = (value: AuthValue) => <app.AuthCtx.Provider value={value}><app.App /></app.AuthCtx.Provider>
  const view = render(ui(authValue(ready)))
  return { ...view, setReady: (value: boolean) => view.rerender(ui(authValue(value))) }
}

// The shell App is painting right now. The real Home must not be there yet.
function paintedShell(container: HTMLElement): HTMLElement {
  expect(container.querySelector('[data-testid="real-home"]')).toBeNull()
  const shells = Array.from(container.querySelectorAll<HTMLElement>('.home-first-paint'))
  // While the Home suspends, React keeps the shell of the previous render in the page, hidden.
  const painted = shells.filter((shell) => shell.style.display !== 'none')
  expect(painted).toHaveLength(1)
  return painted[0]
}

function shellNames(shell: HTMLElement) {
  const cards = Array.from(shell.querySelectorAll('.home-shell-grid .home-shell-comp strong')).map((strong) => {
    const name = strong.cloneNode(true) as HTMLElement
    // The NEW badge sits inside the name of the second card.
    name.querySelector('.home-shell-new')?.remove()
    return name.textContent ?? ''
  })
  return { cards, campaign: shell.querySelector('.home-shell-team')?.textContent ?? '' }
}

// What the static shell of index.html shows before React mounts, as the build of each mode ships it.
const sourceIndex = readFileSync(resolve(__dirname, '..', 'index.html'), 'utf8')
function staticShellNames(native: boolean, lang: Lang) {
  const dom = new JSDOM(native ? transformNativeIndexHtml(sourceIndex) : sourceIndex, {
    runScripts: 'dangerously',
    url: 'https://localhost/',
    beforeParse(window) {
      window.localStorage.setItem('38-0:lang', lang)
    },
  })
  const text = (key: string) => dom.window.document.querySelector(`[data-shell-text="${key}"]`)?.textContent ?? ''
  const names = {
    cards: [text('brazilCompetitionName'), text('libCompetitionName'), text('englishCompetitionName'), text('worldCupName')],
    campaign: text('campaignTeam'),
  }
  dom.window.close()
  return names
}

// Both moments App paints the shell at `/`: the account still resolving, then the Home chunk on its way.
async function shellMoments(app: ShellApp, lang: Lang, check: (shell: HTMLElement, page: HTMLElement, moment: string) => void) {
  const view = renderApp(app, lang, false)
  const whileResolving = paintedShell(view.container)
  check(whileResolving, view.container, 'account resolving')
  // App does not ask for the Home before it knows whose data to show.
  expect(homeChunk.requested).toBe(false)

  view.setReady(true)
  // The storage owner settles in an effect. From then on the shell is the Suspense fallback of the
  // Home, a second instance of it.
  await waitFor(() => expect(homeChunk.requested).toBe(true))
  const whileLoading = paintedShell(view.container)
  expect(whileLoading).not.toBe(whileResolving)
  check(whileLoading, view.container, 'Home chunk loading')

  homeChunk.arrive()
  await waitFor(() => expect(view.container.querySelector('[data-testid="real-home"]')).toBeTruthy())
  expect(view.container.querySelector('.home-first-paint')).toBeNull()
  view.unmount()
}

afterEach(() => {
  cleanup()
  vi.doUnmock('../src/screens/Home')
  history.replaceState(null, '', '/')
  vi.unstubAllEnvs()
  vi.resetModules()
})

describe('native competition names in the first-paint shell of the Home', () => {
  it.each(LANGS)('shows the native names, and no official one, while the Home is not there (%s)', async (lang) => {
    const app = await bootApp(true)
    const moments: string[] = []
    await shellMoments(app, lang, (shell, page, moment) => {
      moments.push(moment)
      expect(shellNames(shell), moment).toEqual(NATIVE_SHELL[lang])
      // Nothing App has in the page before the Home: the shell, the one React hides, the header, the boot overlay.
      expect(page.textContent, moment).not.toMatch(OFFICIAL_LITERALS)
      expect(officialNames(page, lang), moment).toEqual([])
      // The copy shows what the branded static shell showed, so the names do not change under the boot overlay.
      expect(shellNames(shell), moment).toEqual(staticShellNames(true, lang))
      // A placeholder: still hidden from assistive technology and out of the tab order.
      expect(shell.getAttribute('aria-hidden'), moment).toBe('true')
      expect(shell.hasAttribute('inert'), moment).toBe(true)
    })
    expect(moments).toEqual(['account resolving', 'Home chunk loading'])
  })

  it.each(LANGS)('keeps the official names on the website (%s)', async (lang) => {
    const app = await bootApp(false)
    const moments: string[] = []
    await shellMoments(app, lang, (shell, _page, moment) => {
      moments.push(moment)
      expect(shellNames(shell), moment).toEqual(WEB_SHELL[lang])
      expect(shellNames(shell), moment).toEqual(staticShellNames(false, lang))
      expect(shell.getAttribute('aria-hidden'), moment).toBe('true')
      expect(shell.hasAttribute('inert'), moment).toBe(true)
    })
    expect(moments).toEqual(['account resolving', 'Home chunk loading'])
  })
})
