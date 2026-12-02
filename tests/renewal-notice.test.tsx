// @vitest-environment jsdom
//
// The notice of the plan card that a paid period is about to end (src/components/RenewalNotice.tsx).
// The account drawer renders it twice, for the member access and for the Patrono period, and
// tests/account-drawer.test.tsx pins who reads each. These tests are the block itself: the count in
// the three languages, the last day, and what each notice puts around the text.
import './dom-setup'
import { render } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { RenewalNotice } from '../src/components/RenewalNotice'
import { setLang } from '../src/i18n'

beforeEach(() => {
  setLang('pt')
})

describe('RenewalNotice', () => {
  it.each([
    ['pt', 'patron', 0, 'Teu Patrono termina hoje. Depois.'],
    ['pt', 'patron', 1, 'Teu Patrono vence em 1 dia. Depois.'],
    ['pt', 'patron', 7, 'Teu Patrono vence em 7 dias. Depois.'],
    ['en', 'patron', 0, 'Your Patron period ends today. Depois.'],
    ['en', 'patron', 1, 'Your Patron period ends in 1 day. Depois.'],
    ['en', 'patron', 2, 'Your Patron period ends in 2 days. Depois.'],
    ['es', 'patron', 0, 'Tu Patrono termina hoy. Depois.'],
    ['es', 'patron', 1, 'Tu Patrono vence en 1 día. Depois.'],
    ['es', 'patron', 2, 'Tu Patrono vence en 2 días. Depois.'],
    ['pt', 'member', 0, 'Teu acesso de membro termina hoje. Depois.'],
    ['pt', 'member', 1, 'Teu acesso de membro vence em 1 dia. Depois.'],
    ['pt', 'member', 7, 'Teu acesso de membro vence em 7 dias. Depois.'],
    ['en', 'member', 0, 'Your membership access ends today. Depois.'],
    ['en', 'member', 1, 'Your membership access expires in 1 day. Depois.'],
    ['en', 'member', 2, 'Your membership access expires in 2 days. Depois.'],
    ['es', 'member', 0, 'Tu acceso de miembro termina hoy. Depois.'],
    ['es', 'member', 1, 'Tu acceso de miembro vence en 1 día. Depois.'],
    ['es', 'member', 2, 'Tu acceso de miembro vence en 2 días. Depois.'],
  ] as const)('counts in %s for the %s period with %d day(s) left', (lang, plan, days, text) => {
    setLang(lang)
    const view = render(<RenewalNotice plan={plan} days={days} detail="Depois." />)
    expect(view.container.querySelector('p')?.textContent).toBe(text)
  })

  it('is one block of the plan card: the text, then what the notice adds', () => {
    const view = render(
      <RenewalNotice plan="patron" days={3} detail="Depois." notice="patron-ending">
        <button type="button">Ver</button>
      </RenewalNotice>,
    )
    const block = view.container.firstElementChild as HTMLElement
    expect(view.container.children).toHaveLength(1)
    expect(block.tagName).toBe('DIV')
    expect(block.className).toBe('account-plan-renewal')
    expect(block.getAttribute('data-notice')).toBe('patron-ending')
    expect([...block.children].map((child) => child.tagName)).toEqual(['P', 'BUTTON'])
  })

  it('carries no data-notice and no action unless it is given one', () => {
    const view = render(<RenewalNotice plan="member" days={3} detail="Depois." />)
    const block = view.container.firstElementChild as HTMLElement
    expect(block.hasAttribute('data-notice')).toBe(false)
    expect([...block.children].map((child) => child.tagName)).toEqual(['P'])
  })
})
