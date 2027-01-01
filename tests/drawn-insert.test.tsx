// @vitest-environment jsdom
import './dom-setup'
import { existsSync, readdirSync } from 'node:fs'
import { StrictMode, createElement } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as adsRuntime from '../src/ads'
import { AD_SIZES, AD_SLOTS, holdFloatingAds, holdPaymentScreen } from '../src/ads'
import { OPEN_MEMBERSHIP_EVENT } from '../src/adblock'
import * as analytics from '../src/analytics'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { PaperInsert } from '../src/components/PaperInsert'
import { setLang, type Lang } from '../src/i18n'
import { memberCallClaims } from '../src/memberCallSlot'
import * as nativeRuntime from '../src/native'
import {
  drawPiece,
  INSERT_FORMATS,
  INSERT_PIECES,
  insertFormatForWidth,
  insertFormatOfSize,
  insertFormatSize,
  pieceImage,
} from '../src/paperInsertPieces'
import { posthogRule, toPosthogEvent } from '../src/posthogEvents'
import { refreshRemoteFlags, remoteFlagResolved, REMOTE_FLAGS_CACHE_KEY, REMOTE_FLAGS_OVERRIDE_KEY, resetRemoteFlagsForTests } from '../src/remoteFlags'

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15'

type Props = Parameters<typeof PaperInsert>[0]

function tree(props: Partial<Props> = {}, auth: Partial<AuthValue> = {}) {
  const value = { ready: true, paid: false, paidResolved: true, userId: null, ...auth } as unknown as AuthValue
  return createElement(AuthCtx.Provider, { value }, createElement(PaperInsert, { slot: AD_SLOTS.footer, ...props } as Props))
}

function flag(on: boolean) {
  localStorage.setItem(REMOTE_FLAGS_OVERRIDE_KEY, JSON.stringify({ paper_insert_estalo: on }))
  resetRemoteFlagsForTests()
}

/** The next insert to mount draws these two numbers: the side, then the piece. */
function draws(side: number, piece = 0) {
  return vi.spyOn(Math, 'random').mockReturnValueOnce(side).mockReturnValueOnce(piece)
}

const adsenseScript = () => [...document.scripts].find((script) => script.src.includes('googlesyndication'))
const link = (view: { container: HTMLElement }) => view.container.querySelector<HTMLAnchorElement>('a.paper-insert-link')
/** jsdom loads no image. */
const loadImage = (view: { container: HTMLElement }) => fireEvent.load(view.container.querySelector('.paper-insert-piece img')!)
const line = (view: { container: HTMLElement }) => view.container.querySelector<HTMLButtonElement>('.paper-insert-line')
const memberCall = (view: { container: HTMLElement }) => view.container.querySelector<HTMLButtonElement>('button.paper-insert-link')

let track: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  setLang('en')
  vi.stubGlobal('IntersectionObserver', undefined)
  track = vi.spyOn(analytics, 'trackPosthogEvent').mockImplementation(() => {})
  flag(true)
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.useRealTimers()
  adsenseScript()?.remove()
  localStorage.clear()
  resetRemoteFlagsForTests()
})

describe('the draw', () => {
  const fixed = (...numbers: number[]) => () => numbers.shift()!

  it('gives each side half of the inserts, and each piece of a side the same share', () => {
    const count = new Map<string, number>()
    for (let side = 0; side < 100; side++) {
      for (let index = 0; index < 60; index++) {
        const { id } = drawPiece(fixed((side + 0.5) / 100, (index + 0.5) / 60))
        count.set(id, (count.get(id) ?? 0) + 1)
      }
    }
    expect(Object.fromEntries(count)).toEqual({
      'membro-placar': 1500,
      'membro-sorteio': 1500,
      'estalo-desafio': 500,
      'estalo-lagartixa': 500,
      'estalo-relogio': 500,
      'estalo-truque-26': 500,
      'estalo-truque-35': 500,
      'estalo-truque-43': 500,
    })
  })

  it('splits at one half', () => {
    expect(drawPiece(fixed(0.4999, 0)).id).toBe('membro-placar')
    expect(drawPiece(fixed(0.4999, 0.9999)).id).toBe('membro-sorteio')
    expect(drawPiece(fixed(0.5, 0)).id).toBe('estalo-desafio')
    expect(drawPiece(fixed(0.9999, 0.9999)).id).toBe('estalo-truque-43')
  })

  it('has the file of every piece in every format and language, and no other file', () => {
    const wanted = (['pt', 'en', 'es'] as Lang[]).flatMap((lang) => INSERT_PIECES.flatMap((piece) => INSERT_FORMATS.flatMap((format) => [
      pieceImage(piece, format, lang),
      ...(piece.animated ? [pieceImage(piece, format, lang, true)] : []),
    ])))
    expect(wanted).toHaveLength(198)
    expect(wanted.filter((path) => !existsSync(`public${path}`))).toEqual([])
    const kept = readdirSync('public/paper-insert', { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile()).map((entry) => `/${entry.parentPath.replace(/^public\//, '')}/${entry.name}`)
    expect(kept.sort()).toEqual([...new Set(wanted)].sort())
  })

  it('finds the format of every slot size and of every slot width', () => {
    const sizes = [AD_SIZES.band.desktop, AD_SIZES.band.mobile, AD_SIZES.seasonPause, AD_SIZES.homeHalfPage, AD_SIZES.homeBandWide]
    expect(sizes.map(insertFormatOfSize)).toEqual(['728x90', '320x100', '300x250', '300x600', '970x90'])
    expect([358, 727, 728, 969, 970].map((width) => insertFormatForWidth(width)))
      .toEqual(['320x100', '320x100', '728x90', '728x90', '970x90'])
    expect([390, 728, 970].map((width) => insertFormatForWidth(width, true))).toEqual(['320x100', '728x90', '970x250'])
  })
})

describe('with the flag on', () => {
  it('draws Estalo, marked as advertising, and asks nothing of AdSense', () => {
    const load = vi.spyOn(adsRuntime, 'loadAdSense')
    draws(0.9)
    const view = render(tree({ size: AD_SIZES.draft }))
    expect(link(view)).toBeTruthy()
    expect(screen.getByText('advertisement')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Estalo: 35 × 35. You can do it in your head. Free to start' })).toBe(link(view))
    expect(view.container.querySelector('ins')).toBeNull()
    expect(load).not.toHaveBeenCalled()
    expect(adsenseScript()).toBeUndefined()
  })

  it('keeps the draw while mounted: a render and another language do not draw again', () => {
    const random = draws(0.9, 0.9)
    const view = render(tree({ size: AD_SIZES.draft }))
    const before = random.mock.calls.length
    const image = () => view.container.querySelector('img')?.getAttribute('src')
    expect(image()).toBe('/paper-insert/en/estalo-truque-43-en-quadro.webp')
    act(() => setLang('pt'))
    view.rerender(tree({ size: AD_SIZES.draft, className: 'insert-draft' }))
    expect(image()).toBe('/paper-insert/pt/estalo-truque-43-pt-quadro.webp')
    expect(random.mock.calls.length).toBe(before)
  })

  it('draws again for the next mount', () => {
    draws(0.9)
    const first = render(tree())
    expect(link(first)).toBeTruthy()
    expect(line(first)!.style.visibility).toBe('')
    first.unmount()
    draws(0.1)
    const second = render(tree())
    expect(memberCall(second)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Become a 38-0 member. Zero ads, from the draft to the final whistle.' })).toBe(memberCall(second))
    // The line of the Estalo side keeps its room, so both sides have the same height.
    expect(line(second)!.style.visibility).toBe('hidden')
  })

  it('shows the member call in every insert that drew it, with no turn in memberCallSlot', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.1)
    const view = render(createElement('div', null, tree(), tree({ slot: AD_SLOTS.draft }), tree({ slot: AD_SLOTS.trophies })))
    expect(view.container.querySelectorAll('button.paper-insert-link')).toHaveLength(3)
    expect(memberCallClaims()).toEqual([])
  })

  it('opens the offer from the member call, through the screen where it has a handler', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.1)
    const opened = vi.fn()
    window.addEventListener(OPEN_MEMBERSHIP_EVENT, opened)
    const view = render(tree())
    fireEvent.click(memberCall(view)!)
    window.removeEventListener(OPEN_MEMBERSHIP_EVENT, opened)
    expect(opened).toHaveBeenCalledOnce()
    const onRemoveAds = vi.fn()
    view.rerender(tree({ onRemoveAds }))
    fireEvent.click(memberCall(view)!)
    fireEvent.click(screen.getByRole('button', { name: 'Remove ads →' }))
    expect(onRemoveAds).toHaveBeenCalledTimes(2)
    expect(opened).toHaveBeenCalledOnce()
  })

  it('shows the last frame of an animated piece to a visitor who asked for less motion', () => {
    draws(0.9, 0.9)
    const view = render(tree({ size: AD_SIZES.draft }))
    const source = view.container.querySelector('source')
    expect(source?.getAttribute('media')).toBe('(prefers-reduced-motion: reduce)')
    expect(source?.getAttribute('srcset')).toBe('/paper-insert/en/estalo-truque-43-en-quadro-parado.webp')
    expect(view.container.querySelector('img')?.getAttribute('loading')).toBe('lazy')
  })

  it.each([
    [1200, true, '970 / 250'], [1200, false, '970 / 90'], [800, true, '728 / 90'], [358, false, '320 / 100'],
  ])('takes the format of a slot %ipx wide (tall: %s)', (width, tall, ratio) => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(width)
    const view = render(tree({ tall }))
    expect(view.container.querySelector<HTMLElement>('.paper-insert-piece')?.style.aspectRatio).toBe(ratio)
  })

  it('has a piece box for the six formats', () => {
    for (const format of INSERT_FORMATS) {
      const view = render(tree({ size: insertFormatSize(format) as Props['size'] }))
      expect(view.container.querySelector<HTMLElement>('.paper-insert-piece')?.style.aspectRatio).toBe(format.replace('x', ' / '))
      view.unmount()
    }
  })

  it.each([0.1, 0.9])('uses no class, file or address that blocklists look for (%f)', (side) => {
    draws(side, 0.9)
    const view = render(tree({ className: 'insert-footer' }))
    for (const element of view.container.querySelectorAll('*')) {
      for (const name of ['class', 'src', 'srcset', 'href']) {
        expect(element.getAttribute(name) ?? '').not.toMatch(/(^|[-_ /?&=.])(ads?|advert\w*|sponsor\w*|banner|promo)([-_ /?&=.]|$)|\d{2,4}x\d{2,4}/i)
      }
    }
  })

  it.each([
    ['a member', { paid: true, userId: 'member' }],
    ['an account on its way', { ready: false }],
    ['a profile on its way', { userId: 'player', paidResolved: false }],
  ])('shows nothing to %s', (_who, auth) => {
    expect(render(tree({}, auth as Partial<AuthValue>)).container.innerHTML).toBe('')
  })

  it('leaves the store apps as they are', () => {
    vi.spyOn(nativeRuntime, 'isNativeExperience').mockReturnValue(true)
    vi.spyOn(nativeRuntime, 'isNativeApp').mockReturnValue(true)
    vi.spyOn(nativeRuntime, 'nativeStoreProvider').mockReturnValue('apple')
    const view = render(tree())
    expect(view.container.querySelector('.paper-insert')).toBeNull()
    expect(view.container.querySelector('button.ad-support')).toBeTruthy()
  })
})

describe('a payment screen', () => {
  it('hides the piece, keeps its room, and counts the view only after it closes', () => {
    draws(0.9)
    const release = holdPaymentScreen()
    const view = render(tree({ size: AD_SIZES.draft }))
    const box = view.container.querySelector<HTMLElement>('.paper-insert')!
    expect(box.style.visibility).toBe('hidden')
    expect(box.querySelector('.paper-insert-piece')).toBeTruthy()
    loadImage(view)
    expect(track).not.toHaveBeenCalled()
    act(() => release())
    expect(box.style.visibility).toBe('')
    expect(track).toHaveBeenCalledOnce()
  })

  it('is not open when the site only holds the floating formats, as it does with the tab bar', () => {
    const release = holdFloatingAds()
    draws(0.9)
    const view = render(tree())
    expect(view.container.querySelector<HTMLElement>('.paper-insert')!.style.visibility).toBe('')
    release()
  })

  it('stays open until the last hold ends, and a release runs once', () => {
    const first = holdPaymentScreen()
    const second = holdPaymentScreen()
    first()
    first()
    expect(adsRuntime.paymentScreenOpen()).toBe(true)
    second()
    expect(adsRuntime.paymentScreenOpen()).toBe(false)
  })
})

describe('the events', () => {
  it('names the slot, the piece and the store, once per mount', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(IPHONE)
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
    const view = render(createElement(StrictMode, null, tree({ size: AD_SIZES.draft, slot: AD_SLOTS.draft })))
    const sent = { slot_key: 'draft', creative: 'estalo-truque-26', destination: 'app_store' }
    expect(track).not.toHaveBeenCalled()
    loadImage(view)
    expect(track.mock.calls).toEqual([['paper_insert_viewed', sent]])
    view.rerender(createElement(StrictMode, null, tree({ size: AD_SIZES.draft, slot: AD_SLOTS.draft, className: 'insert-draft' })))
    expect(track).toHaveBeenCalledOnce()
    fireEvent.click(link(view)!)
    expect(track).toHaveBeenLastCalledWith('paper_insert_clicked', sent)
  })

  it('counts the middle button, which opens the link with no click event, and not the right one', () => {
    draws(0.9)
    const view = render(tree())
    fireEvent(link(view)!, new MouseEvent('auxclick', { bubbles: true, button: 2 }))
    expect(track).not.toHaveBeenCalled()
    fireEvent(link(view)!, new MouseEvent('auxclick', { bubbles: true, button: 1 }))
    expect(track.mock.calls).toEqual([['paper_insert_clicked', { slot_key: 'footer', creative: 'estalo-desafio', destination: 'site' }]])
  })

  it('reaches PostHog with the three fields', () => {
    const sent = { slot_key: 'footer', creative: 'estalo-truque-26', destination: 'google_play' }
    for (const name of ['paper_insert_viewed', 'paper_insert_clicked'] as const) {
      expect(posthogRule(name)).toBe('same')
      expect(toPosthogEvent(name, sent)).toEqual({ event: name, properties: sent })
    }
  })

  it('tells the member call apart', () => {
    draws(0.1)
    const view = render(tree())
    const sent = { slot_key: 'footer', creative: 'membership', destination: 'membership' }
    loadImage(view)
    fireEvent.click(memberCall(view)!)
    expect(track.mock.calls).toEqual([['paper_insert_viewed', sent], ['paper_insert_clicked', sent]])
  })

  it('counts a view when half of the piece is on screen', () => {
    let report: IntersectionObserverCallback = () => {}
    let options: IntersectionObserverInit | undefined
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: IntersectionObserverCallback, init?: IntersectionObserverInit) { report = callback; options = init }
      observe() {}
      disconnect() {}
    })
    const view = render(tree())
    expect(options).toBeUndefined()
    loadImage(view)
    expect(options?.threshold).toBe(0.5)
    expect(track).not.toHaveBeenCalled()
    const entry = (isIntersecting: boolean) => [{ isIntersecting }] as IntersectionObserverEntry[]
    act(() => report(entry(false), {} as IntersectionObserver))
    expect(track).not.toHaveBeenCalled()
    act(() => report(entry(true), {} as IntersectionObserver))
    expect(track).toHaveBeenCalledOnce()
  })

  it('does not count the store of Estalo as a download of 38-0', () => {
    analytics.initializeAnalytics()
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(IPHONE)
    draws(0.9)
    const view = render(tree())
    const gtag = vi.fn()
    vi.stubGlobal('gtag', gtag)
    const other = document.body.appendChild(Object.assign(document.createElement('a'), { href: link(view)!.href }))
    fireEvent.click(link(view)!)
    expect(gtag.mock.calls.filter(([, name]) => name === 'outbound_clicked')).toEqual([])
    // The same address on a plain link does send it, so the line above is the mark at work.
    fireEvent.click(other)
    expect(gtag.mock.calls.filter(([, name]) => name === 'outbound_clicked')).toHaveLength(1)
    other.remove()
  })
})

describe('before the flag has an answer', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_POSTHOG_KEY', 'phc_test_key_0000')
    localStorage.clear()
    resetRemoteFlagsForTests()
  })

  it('holds the room of a new device, asks nothing of AdSense, and falls back to it with no answer', async () => {
    vi.useFakeTimers()
    const load = vi.spyOn(adsRuntime, 'loadAdSense')
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(133)
    const view = render(tree({ size: AD_SIZES.draft }))
    const box = view.container.querySelector<HTMLElement>('.paper-insert')!
    expect(box.style.visibility).toBe('hidden')
    expect(box.querySelector('.paper-insert-piece')?.childElementCount).toBe(0)
    expect(line(view)).toBeTruthy()
    await act(async () => { await vi.advanceTimersByTimeAsync(4900) })
    expect(load).not.toHaveBeenCalled()
    expect(track).not.toHaveBeenCalled()
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })
    expect(load).toHaveBeenCalled()
    expect(view.container.querySelector<HTMLElement>('.ad-slot')?.style.minHeight).toBe('133px')
  })

  const answer = (on: boolean) => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ flags: { paper_insert_estalo: { key: 'paper_insert_estalo', enabled: on } } })))
    vi.stubGlobal('fetch', fetch)
    return fetch
  }
  const ask = async () => { await act(async () => { await refreshRemoteFlags() }) }

  it.each([true, false])('follows the first answer of a new device (%s)', async (on) => {
    const load = vi.spyOn(adsRuntime, 'loadAdSense')
    answer(on)
    const view = render(tree())
    expect(load).not.toHaveBeenCalled()
    await ask()
    expect(view.container.querySelector<HTMLElement>('.paper-insert')?.style.visibility).toBe(on ? '' : undefined)
    expect(Boolean(view.container.querySelector('ins.adsbygoogle'))).toBe(!on)
    expect(load.mock.calls.length > 0).toBe(!on)
  })

  it('leaves an answer that came too late for the next page load', async () => {
    vi.useFakeTimers()
    answer(true)
    const view = render(tree())
    await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
    expect(view.container.querySelector('ins.adsbygoogle')).toBeTruthy()
    await ask()
    expect(remoteFlagResolved('paper_insert_estalo')).toBe(true)
    expect(view.container.querySelector('ins.adsbygoogle')).toBeTruthy()
    expect(render(tree()).container.querySelector('ins.adsbygoogle')).toBeTruthy()
  })

  it('reads the kept answer at once', () => {
    const keep = (on: boolean) => {
      localStorage.setItem(REMOTE_FLAGS_CACHE_KEY, JSON.stringify({ v: 1, at: Date.now(), asked: Date.now(), flags: { paper_insert_estalo: on } }))
      resetRemoteFlagsForTests()
    }
    keep(true)
    const on = render(tree())
    expect(on.container.querySelector<HTMLElement>('.paper-insert')?.style.visibility).toBe('')
    on.unmount()
    keep(false)
    expect(render(tree()).container.querySelector('ins.adsbygoogle')).toBeTruthy()
  })
})

it('with the flag off, shows the AdSense unit as before', () => {
  flag(false)
  const load = vi.spyOn(adsRuntime, 'loadAdSense')
  const view = render(tree({ className: 'insert-footer' }))
  expect(view.container.querySelector('ins.adsbygoogle')).toBeTruthy()
  expect(view.container.querySelector('.paper-insert')).toBeNull()
  expect(load).toHaveBeenCalled()
  expect(track).not.toHaveBeenCalled()
})
