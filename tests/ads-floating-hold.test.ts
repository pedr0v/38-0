// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { holdFloatingAds, holdLinkVignettes } from '../src/ads'

// The nodes below copy what AdSense adds to 38zero.com.br (read from production on 2026-11-17).
const CHIP_STYLE = 'display: initial !important; clip-path: initial !important; visibility: visible !important; '
  + 'position: fixed !important; bottom: 16px !important; z-index: 1000 !important; transform: translateY(0px) !important;'
const VIGNETTE_STYLE = 'display: none !important; width: 100vw !important; height: 100vh !important; '
  + 'position: fixed !important; visibility: visible !important; z-index: 2147483647 !important;'

function add(parent: Element, tag: string, attributes: Record<string, string> = {}): HTMLElement {
  const node = document.createElement(tag)
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value)
  parent.appendChild(node)
  return node
}

const clip = (node: HTMLElement) => node.style.getPropertyValue('clip-path')
const held = (node: HTMLElement) => clip(node) === 'inset(50%)' && node.style.getPropertyPriority('clip-path') === 'important'
// A MutationObserver callback runs as a microtask.
const observed = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

let releases: (() => void)[] = []
function hold() {
  const release = holdFloatingAds()
  releases.push(release)
  return release
}

afterEach(() => {
  for (const release of releases) release()
  releases = []
  for (const parent of [document.documentElement, document.body]) {
    for (const node of Array.from(parent.children)) {
      if (node !== document.head && node !== document.body) node.remove()
    }
  }
})

describe('holdFloatingAds', () => {
  it('takes the floating AdSense formats off the screen and gives them back as they were', () => {
    const chip = add(document.documentElement, 'div', { id: 'google-anno-sa', style: CHIP_STYLE })
    const vignette = add(document.documentElement, 'ins', {
      class: 'adsbygoogle adsbygoogle-noablate',
      'data-vignette-loaded': 'true',
      style: VIGNETTE_STYLE,
    })
    const anchor = add(document.body, 'ins', {
      class: 'adsbygoogle adsbygoogle-noablate',
      'data-anchor-status': 'displayed',
      style: 'display: block !important; position: fixed !important; bottom: 0px !important;',
    })

    const release = hold()
    expect(held(chip)).toBe(true)
    expect(held(vignette)).toBe(true)
    expect(held(anchor)).toBe(true)
    // The hold does not touch the property that AdSense uses to open and close its formats.
    expect(vignette.style.getPropertyValue('display')).toBe('none')
    expect(anchor.style.getPropertyValue('display')).toBe('block')

    release()
    expect(clip(chip)).toBe('initial')
    expect(chip.style.getPropertyPriority('clip-path')).toBe('important')
    expect(clip(vignette)).toBe('')
    expect(clip(anchor)).toBe('')
    expect(anchor.getAttribute('style')).not.toContain('clip-path')
  })

  it('leaves the units inside the pages and the nodes of the site alone', () => {
    const root = add(document.body, 'div', { id: 'root' })
    const slot = add(root, 'div', { class: 'ad-slot' })
    const unit = add(slot, 'ins', { class: 'adsbygoogle', 'data-ad-slot': '6619870899', style: 'height: 90px;' })
    const sheet = add(document.body, 'div', { class: 'overlay-sheet overlay-sheet--drawer' })
    const other = add(document.documentElement, 'div', { id: 'extension-root' })

    hold()
    for (const node of [root, slot, unit, sheet, other]) expect(clip(node)).toBe('')
    expect(unit.getAttribute('style')).toBe('height: 90px;')
  })

  it('holds a format that AdSense adds while the payment screen is open', async () => {
    const release = hold()
    const chip = add(document.documentElement, 'div', { id: 'google-anno-sa', style: CHIP_STYLE })
    const anchor = add(document.body, 'ins', { class: 'adsbygoogle adsbygoogle-noablate', style: 'display: block !important;' })
    await observed()
    expect(held(chip)).toBe(true)
    expect(held(anchor)).toBe(true)

    release()
    expect(clip(chip)).toBe('initial')
    expect(clip(anchor)).toBe('')
    // After the release nothing is watched: a new format shows as usual.
    const later = add(document.documentElement, 'ins', { class: 'adsbygoogle adsbygoogle-noablate' })
    await observed()
    expect(clip(later)).toBe('')
  })

  it('holds again a format whose style AdSense rewrites, and gives back the rewritten value', async () => {
    const vignette = add(document.documentElement, 'ins', { class: 'adsbygoogle adsbygoogle-noablate', style: VIGNETTE_STYLE })
    const release = hold()
    expect(held(vignette)).toBe(true)

    // AdSense opens the vignette with a new style text.
    vignette.setAttribute('style', 'display: block !important; clip-path: none; z-index: 2147483647 !important;')
    await observed()
    expect(held(vignette)).toBe(true)
    expect(vignette.style.getPropertyValue('display')).toBe('block')

    // A change of another property keeps the hold and the value to give back.
    vignette.style.setProperty('display', 'none', 'important')
    await observed()
    expect(held(vignette)).toBe(true)

    release()
    expect(clip(vignette)).toBe('none')
    expect(vignette.style.getPropertyPriority('clip-path')).toBe('')
    expect(vignette.style.getPropertyValue('display')).toBe('none')
  })

  it('keeps the formats held until the last payment screen closes', () => {
    const chip = add(document.documentElement, 'div', { id: 'google-anno-sa', style: CHIP_STYLE })
    const first = hold()
    const second = hold()

    first()
    first() // A second call of the same release does nothing.
    expect(held(chip)).toBe(true)

    second()
    expect(clip(chip)).toBe('initial')
  })
})

describe('holdLinkVignettes', () => {
  const press = (node: Element, type: 'pointerdown' | 'keydown') => node.dispatchEvent(new Event(type, { bubbles: true }))

  it('gives a link AdSense\'s own switch when the visitor presses it, and takes it back at the end', () => {
    const about = add(document.body, 'a', { href: '/about' })
    const label = add(about, 'b')
    const terms = add(document.body, 'a', { href: '/terms' })
    const untouched = add(document.body, 'a', { href: '/privacy' })
    const button = add(document.body, 'button')
    // A link the page itself switched off stays as the page wrote it.
    const own = add(document.body, 'a', { href: '/contact', 'data-google-vignette': 'false' })
    const release = holdLinkVignettes()

    expect(about.hasAttribute('data-google-vignette')).toBe(false)
    press(label, 'pointerdown')
    press(terms, 'keydown')
    press(button, 'pointerdown')
    press(own, 'pointerdown')
    expect(about.getAttribute('data-google-vignette')).toBe('false')
    expect(terms.getAttribute('data-google-vignette')).toBe('false')
    expect(untouched.hasAttribute('data-google-vignette')).toBe(false)
    expect(button.hasAttribute('data-google-vignette')).toBe(false)

    release()
    expect(about.hasAttribute('data-google-vignette')).toBe(false)
    expect(terms.hasAttribute('data-google-vignette')).toBe(false)
    expect(own.getAttribute('data-google-vignette')).toBe('false')
    press(untouched, 'pointerdown')
    expect(untouched.hasAttribute('data-google-vignette')).toBe(false)
    for (const node of [about, terms, untouched, button, own]) node.remove()
  })
})
