// @vitest-environment jsdom
// The tier of the account in the site header and in the desktop rail: the PATRONO badge keeps the
// patron palette, and the plain texts keep their own colours, in any order of the stylesheets.
import './dom-setup'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createRef } from 'react'
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { AppRail } from '../src/components/appShell/AppRail'
import { MembershipBadge } from '../src/components/MembershipBadge'
import { SiteHeader, type SiteHeaderProps } from '../src/components/SiteHeader'
import { setLang } from '../src/i18n'
import { contrastRatio, createCssResolver, hex, over, type CssResolver, type Rgba } from './css-computed'

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8')
const index = read('src/index.css')
const header = read('src/components/SiteHeader.css')
const shell = read('src/components/appShell/AppShell.css')
const orders = [
  { order: 'index.css first', styles: [index, header, shell] },
  { order: 'index.css last', styles: [shell, header, index] },
]
const noop = () => {}

function account(tier: 'patron' | 'member' | 'free') {
  const auth = {
    ready: true, cloudEnabled: true, isRegistered: true, userId: 'account-1', email: 'player@test.local', displayName: 'Bia',
    paid: tier !== 'free', patron: tier === 'patron',
  } as AuthValue
  const headerProps = {
    crumb: null, current: 'home', onHome: noop, onUpsell: noop, onAccount: noop, actions: {}, lang: 'pt', onLang: noop,
    theme: 'light', onToggleTheme: noop, friendsUnread: 0,
  } as unknown as SiteHeaderProps
  const { container } = render(
    <AuthCtx.Provider value={auth}>
      <SiteHeader {...headerProps} />
      <AppRail tab="play" onSelect={noop} onHome={noop} onAccount={noop} noticesRef={createRef()} notifications={{ unread: 0, open: false, onToggle: noop }} />
      <p id="elsewhere"><MembershipBadge tier="patron" /></p>
    </AuthCtx.Provider>,
  )
  return {
    header: container.querySelector('.site-header-tier'),
    rail: container.querySelector('.app-rail-tier'),
    elsewhere: container.querySelector('#elsewhere .member-badge')!,
  }
}

/** The colour behind an element, with every translucent layer over the ones under it. */
function behind(css: CssResolver, element: Element): Rgba {
  const own = css.background(element).color
  return own.a === 1 || !element.parentElement ? own : over(own, behind(css, element.parentElement))
}

beforeEach(() => setLang('pt'))
afterEach(() => {
  cleanup()
  delete document.documentElement.dataset.theme
})

describe.each(orders)('account tier with $order', ({ styles }) => {
  it.each(['light', 'dark'])('keeps the patron palette on the PATRONO badge in %s mode', (theme) => {
    document.documentElement.dataset.theme = theme
    const view = account('patron')
    const css = createCssResolver(styles, { width: 1440, height: 900 })
    for (const badge of [view.header!, view.rail!]) {
      expect(badge.textContent).toBe('PATRONO')
      expect(hex(css.textColor(badge)), badge.className).toBe(hex(css.textColor(view.elsewhere)))
      const under = behind(css, badge)
      expect(under.a, 'something opaque is behind the badge').toBe(1)
      expect(contrastRatio(css.textColor(badge), under), badge.className).toBeGreaterThanOrEqual(4.5)
    }
  })

  it.each([
    { theme: 'light', member: '#0e4f27', free: '#4d4435' },
    { theme: 'dark', member: '#5fc886', free: '#b0a486' },
  ])('keeps the colours of the plain texts in $theme mode', ({ theme, member, free }) => {
    document.documentElement.dataset.theme = theme
    const css = createCssResolver(styles, { width: 1440, height: 900 })
    const paid = account('member')
    expect([paid.header!, paid.rail!].map((text) => hex(css.textColor(text)))).toEqual([member, member])
    cleanup()
    const unpaid = account('free')
    expect(unpaid.header).toBeNull()
    expect(hex(css.textColor(unpaid.rail!))).toBe(free)
  })
})
