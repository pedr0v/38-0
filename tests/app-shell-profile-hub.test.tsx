// @vitest-environment jsdom
//
// The head of the club in the Perfil tab (app shell, on a phone and beside the rail of a desktop)
// names the player's tier as the account button of the site header does: the Patrono badge of the
// header, and for a member the gold of the header's ring on the "★ membro" pill. jsdom draws
// nothing, so the test reads what the stylesheets declare.
import './dom-setup'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppShellProvider } from '../src/appShell'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { ProfileHub } from '../src/components/appShell/ProfileHub'
import { SiteHeader } from '../src/components/SiteHeader'
import type { SiteMenuActions } from '../src/components/SiteMenu'
import { setLang } from '../src/i18n'
import { createCssResolver } from './css-computed'
import { unwrapSupports } from './css-rules'

const css = (path: string) => readFileSync(resolve(__dirname, '../src', path), 'utf8')
const stylesheets = [css('components/SiteHeader.css'), unwrapSupports(css('components/appShell/AppKit.css'))]

type Tier = 'free' | 'member' | 'patron'

function account(tier: Tier): AuthValue {
  const value: Partial<AuthValue> = {
    ready: true,
    session: null,
    userId: '38000000-0000-4000-8000-000000000016',
    email: 'craque@38zero.local',
    isRegistered: true,
    paid: tier !== 'free',
    patron: tier === 'patron',
    renewsAt: null,
    provider: null,
    subscriptionActive: tier !== 'free',
    discordId: null,
    displayName: 'Craque 10',
    displayNameChangedAt: null,
    cloudEnabled: true,
    wakeAuth: () => {},
    signInWithEmail: async () => ({ ok: true }),
    verifyEmailCode: async () => ({ ok: true }),
    signInWithGoogle: async () => ({ ok: false }),
    signInWithApple: async () => ({ ok: false }),
    signOut: async () => {},
    deleteAccount: async () => ({ ok: false }),
    refreshProfile: async () => false,
    updateDisplayName: async () => ({ ok: false }),
  }
  return value as AuthValue
}

const noop = () => {}

function renderBoth(tier: Tier, rail = false) {
  return render(
    <AuthCtx.Provider value={account(tier)}>
      <AppShellProvider value rail={rail}>
      <SiteHeader
        crumb={null}
        current={null}
        onHome={noop}
        onUpsell={noop}
        onAccount={noop}
        actions={{} as SiteMenuActions}
        lang="pt"
        onLang={noop}
        theme="light"
        onToggleTheme={noop}
      />
      <ProfileHub
        lang="pt"
        onLang={noop}
        theme="light"
        onToggleTheme={noop}
        onAccount={noop}
        onUpsell={noop}
        onSubscription={noop}
        onPlayer={noop}
        onFriends={noop}
        onTrophies={noop}
        onNotifications={noop}
      />
      </AppShellProvider>
    </AuthCtx.Provider>,
  )
}

beforeEach(() => {
  localStorage.clear()
  setLang('pt')
  vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }))
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('the tier in the head of the Perfil tab', () => {
  /** The ring of the header's avatar and the colour of the hub's member pill, or null without one. */
  function marks(tier: Tier, rail: boolean) {
    renderBoth(tier, rail)
    const resolver = createCssResolver(stylesheets, { width: rail ? 1280 : 390 })
    const avatar = document.querySelector('.site-header-account .site-header-avatar')
    if (!avatar) throw new Error(`No header avatar for a ${tier} account`)
    const pill = document.querySelector('.perfil-head .app-pill.is-member')
    const result = {
      header: resolver.winners(avatar).get('border-color')?.value.trim() ?? null,
      hub: pill ? resolver.winners(pill).get('color')?.value.trim() ?? null : null,
    }
    cleanup()
    return result
  }

  it.each([false, true])('wears the gold the site header gives a member (rail: %s)', (rail) => {
    const free = marks('free', rail)
    const member = marks('member', rail)
    // The site header: no tier ring on a free account, gold on a member.
    expect(free.header).toBeNull()
    expect(member.header).toBe('var(--yellow)')
    // The hub follows it: no member pill for a free account, the gold of the ring on a member's.
    expect(free.hub).toBeNull()
    expect(member.hub).toBe(member.header)
  })

  it.each([false, true])('names the tier beside the name, as the site header does (rail: %s)', (rail) => {
    renderBoth('patron', rail)
    const badge = document.querySelector('.perfil-head .member-badge.is-patron')
    expect(badge).not.toBeNull()
    expect(badge?.textContent).toBe(document.querySelector('.site-header-account .member-badge')?.textContent)
    cleanup()
    renderBoth('member', rail)
    // The pill is drawn in capitals (AppKit.css), as the header writes its mark.
    expect(document.querySelector('.perfil-head .app-pill.is-member')?.textContent?.toUpperCase()).toBe('★ MEMBRO')
    expect(document.querySelector('.site-header-account .site-header-tier')?.textContent).toBe('★ MEMBRO')
    cleanup()
    renderBoth('free', rail)
    expect(document.querySelector('.perfil-head .app-pill.is-soft')?.textContent).toBe('Conta grátis')
    expect(document.querySelector('.site-header-account .site-header-tier')).toBeNull()
  })
})
