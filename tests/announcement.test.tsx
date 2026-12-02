// @vitest-environment jsdom
import './dom-setup'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

import { AnnounceBar } from '../src/components/AnnounceBar'
import { showAnnouncementForHost } from '../src/components/announceLogic'
import { setLang } from '../src/i18n'

const announceHost = vi.hoisted(() => ({ force: false }))
const billing = vi.hoisted(() => ({ pix: false, brazil: false, usd: false, promos: [] as unknown[] }))
vi.mock('../src/billing', () => ({
  get PIX_INSTABILITY_NOTICE() { return billing.pix },
  isBrazilBillingHost: () => billing.brazil,
  stripeCardOffersAvailable: () => billing.usd,
  fetchMembershipPromoStatus: async () => billing.promos,
}))
vi.mock('../src/components/announceLogic', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/components/announceLogic')>()
  return {
    ...actual,
    showAnnouncementForHost: (host: string) => announceHost.force || actual.showAnnouncementForHost(host),
  }
})

describe('AnnounceBar', () => {
  afterEach(() => {
    cleanup()
    announceHost.force = false
    billing.pix = false
    billing.brazil = false
    billing.usd = false
    billing.promos = []
  })

  it('shows only on the Brazilian domain', () => {
    expect(showAnnouncementForHost('38zero.com.br')).toBe(true)
    expect(showAnnouncementForHost('www.38zero.com.br')).toBe(true)
    expect(showAnnouncementForHost('38nil.fun')).toBe(false)
    expect(showAnnouncementForHost('8nil.fun')).toBe(false)
  })

  it('does not render outside the Brazilian domain', () => {
    billing.pix = true
    const view = render(createElement(AnnounceBar))
    expect(view.container.querySelector('.announce-bar')).toBeNull()
  })

  it('renders nothing while no notice is active', () => {
    announceHost.force = true
    const view = render(createElement(AnnounceBar))
    expect(view.container.querySelector('.announce-bar')).toBeNull()
  })

  it('shows the PIX incident alone, without rotation arrows', () => {
    announceHost.force = true
    billing.pix = true
    setLang('pt')
    render(createElement(AnnounceBar))
    expect(screen.getByText(/PIX instável/i)).toBeTruthy()
    expect(screen.queryByLabelText(/próximo anúncio|anúncio anterior/i)).toBeNull()
  })

  // The Black Friday in US dollars sells outside Brazil, so its notice is the one that leaves the
  // Brazilian host. jsdom runs on `localhost`, which is not that host.
  describe('on the other hosts of the site', () => {
    const blackFridayRows = (usd: boolean) => {
      const window = { remaining: 999_000, startsAt: new Date(Date.now() - 3_600_000).toISOString(), endsAt: new Date(Date.now() + 2 * 86_400_000).toISOString(), active: true }
      return [
        { key: 'black-2026-member-annual', tier: 'member', amountBrl: 59, ...window, ...(usd ? { amountUsd: 29, renewalUsd: 45 } : {}) },
        { key: 'black-2026-patron-annual', tier: 'patron', amountBrl: 179, ...window, ...(usd ? { amountUsd: 89, renewalUsd: 180 } : {}) },
        { key: 'black-2026-patron-upgrade', tier: 'patron', amountBrl: 15, ...window, ...(usd ? { amountUsd: 7, renewalUsd: 15 } : {}) },
      ]
    }

    it.each([
      ['pt', 'BLACK FRIDAY 38-0 · Membro anual US$29 · Patrono anual US$89 · termina em '],
      ['en', 'BLACK FRIDAY 38-0 · Yearly Member US$29 · Yearly Patron US$89 · ends in '],
      ['es', 'BLACK FRIDAY 38-0 · Miembro anual US$29 · Patrono anual US$89 · termina en '],
    ] as const)('announces the Black Friday in US dollars to a visitor outside Brazil (%s)', async (lang, text) => {
      expect(showAnnouncementForHost(location.hostname)).toBe(false)
      setLang(lang)
      billing.usd = true
      billing.promos = blackFridayRows(true)
      const onBlackFriday = vi.fn()
      render(createElement(AnnounceBar, { onBlackFriday }))
      const bar = await screen.findByRole('button', { name: /BLACK FRIDAY 38-0/ })
      expect(bar.textContent?.startsWith(text)).toBe(true)
      expect(bar.textContent).not.toContain('R$')
      fireEvent.click(bar)
      expect(onBlackFriday).toHaveBeenCalledTimes(1)
    })

    it('still keeps the PIX incident to the Brazilian host, next to the USD Black Friday', async () => {
      setLang('pt')
      billing.usd = true
      billing.pix = true
      billing.promos = blackFridayRows(true)
      const view = render(createElement(AnnounceBar, { onBlackFriday: vi.fn() }))
      await screen.findByRole('button', { name: /BLACK FRIDAY 38-0/ })
      expect(screen.queryByText(/PIX instável/i)).toBeNull()
      // One notice: nothing to rotate to.
      expect(screen.queryByLabelText(/próximo anúncio|anúncio anterior/i)).toBeNull()
      view.unmount()

      // On the Brazilian host that same visitor gets both, as before.
      announceHost.force = true
      render(createElement(AnnounceBar, { onBlackFriday: vi.fn() }))
      await screen.findByRole('button', { name: /BLACK FRIDAY 38-0/ })
      expect(screen.getByLabelText('próximo anúncio')).toBeTruthy()
      fireEvent.click(screen.getByLabelText('próximo anúncio'))
      expect(screen.getByText(/PIX instável/i)).toBeTruthy()
    })

    it('keeps the BRL Black Friday to the Brazilian host', async () => {
      setLang('pt')
      billing.brazil = true
      billing.promos = blackFridayRows(true)
      const view = render(createElement(AnnounceBar, { onBlackFriday: vi.fn() }))
      await act(async () => { await Promise.resolve() })
      expect(view.container.querySelector('.announce-bar')).toBeNull()
      view.unmount()
      announceHost.force = true
      render(createElement(AnnounceBar, { onBlackFriday: vi.fn() }))
      const bar = await screen.findByRole('button', { name: /BLACK FRIDAY 38-0/ })
      expect(bar.textContent).toContain('Membro anual R$59 · Patrono anual R$179')
      expect(bar.textContent).not.toContain('US$')
    })

    it('shows no bar outside Brazil while the rows carry no USD price', async () => {
      billing.usd = true
      billing.pix = true
      billing.promos = blackFridayRows(false)
      const view = render(createElement(AnnounceBar, { onBlackFriday: vi.fn() }))
      await act(async () => { await Promise.resolve() })
      expect(view.container.querySelector('.announce-bar')).toBeNull()
    })
  })

  it('keeps no announcement in the boot shell and no old giveaway copy', () => {
    announceHost.force = true
    billing.pix = true
    const view = render(createElement(AnnounceBar))
    const shell = readFileSync(resolve(__dirname, '../index.html'), 'utf8')

    expect(view.container.textContent).not.toMatch(/sorteio|giveaway|prêmio/i)
    expect(shell).not.toContain('data-shell-announce')
    expect(shell).not.toContain('announceMultiplayerUpdate')
  })

  it('keeps the mobile bar anchored in the page flow', () => {
    const css = readFileSync(resolve(__dirname, '../src/index.css'), 'utf8')
    expect(css).toContain('@media (max-width: 640px) {\n  .announce-bar { position: relative;')
    expect(css).toContain('.announce-message > button')
  })
})
