import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { revealInStrip } from './revealFocusedAction'

// The section tabs of a page that sticks them to the top of the screen (the club editor up to 760 px)
// follow the scroll: the pressed tab is the one of the section right under the strip. A tab only
// changed on a tap, so "Identidade" stayed pressed over the kit once the strip stuck to the screen.

/**
 * How far under the strip's bottom a section's top may sit and still count as the one under it, in px.
 * A tab scrolls its section to the page's scroll-padding line, about 11 px under a 59 px strip.
 */
export const SECTION_SPY_SLACK = 24

/**
 * How long the page must stay still after a tap on a tab before a scroll is the reader's own, in ms, in a
 * browser that does not tell when a scroll ends. Where it does (`scrollend`), no timer counts: a smooth
 * scroll may start, or stall, later than this on a busy phone, and the tab flickered over the sections
 * on the way when it did. There the end of the scroll lets the tab go, or the reader's wheel, touch or key.
 */
export const SECTION_SPY_SETTLE_MS = 300

const tellsScrollEnd = () => typeof window !== 'undefined' && 'onscrollend' in window

/**
 * The section right under the strip: the last one whose top has reached the strip's bottom (plus the
 * slack), or the first one. At the bottom of the page, the last section whose top is on screen: it
 * may never reach the strip. Null when the strip is not laid out (above 760 px the editor hides it).
 */
export function sectionUnderStrip(strip: HTMLElement, ids: readonly string[], prefix: string): string | null {
  if (getComputedStyle(strip).display === 'none' || strip.getBoundingClientRect().height <= 0) return null
  const sections = ids
    .map((id) => [id, document.getElementById(prefix + id)] as const)
    .filter((entry): entry is readonly [string, HTMLElement] => entry[1] !== null)
  if (!sections.length) return null
  const page = document.scrollingElement ?? document.documentElement
  const scrolls = page.scrollHeight > page.clientHeight
  if (scrolls && page.scrollTop + page.clientHeight >= page.scrollHeight - 2) {
    const [lastId, last] = sections[sections.length - 1]
    if (last.getBoundingClientRect().top < page.clientHeight) return lastId
  }
  const line = strip.getBoundingClientRect().bottom + SECTION_SPY_SLACK
  let active = sections[0][0]
  for (const [id, section] of sections) {
    if (section.getBoundingClientRect().top <= line) active = id
  }
  return active
}

/**
 * The pressed tab of a strip of section tabs, and what a tap on one does. The tab follows the scroll of
 * the window. A tap presses its tab and scrolls to its section, and the tab stays pressed through that
 * scroll (no flicker over the sections on the way) and after it, even when the section cannot reach the
 * strip, until the reader scrolls again. The pressed tab is brought inside the strip by scrolling the
 * strip alone, and not while the keyboard focus is on another tab of the strip.
 */
export function useSectionSpy(strip: RefObject<HTMLElement | null>, ids: readonly string[], prefix: string) {
  const [active, setActive] = useState(ids[0])
  // A tap holds its tab until the page has come to rest and then scrolls again, or until the reader
  // takes over (a wheel, a touch, a key). At rest: its scroll ended, as `scrollend` tells, or, in a
  // browser without it, the page stayed still for a moment.
  const held = useRef<{ settled: boolean; timer: number } | null>(null)
  const key = ids.join('\n')

  const release = useCallback(() => {
    if (!held.current) return
    window.clearTimeout(held.current.timer)
    held.current = null
  }, [])

  const settleLater = useCallback(() => {
    const hold = held.current
    if (!hold) return
    window.clearTimeout(hold.timer)
    hold.settled = false
    if (tellsScrollEnd()) return
    hold.timer = window.setTimeout(() => {
      hold.settled = true
    }, SECTION_SPY_SETTLE_MS)
  }, [])

  useEffect(() => {
    const list = key.split('\n')
    let frame = 0
    const read = () => {
      frame = 0
      const node = strip.current
      if (held.current || !node) return
      const id = sectionUnderStrip(node, list, prefix)
      if (id) setActive(id)
    }
    const onScroll = () => {
      const hold = held.current
      if (hold && !hold.settled) {
        settleLater()
        return
      }
      release()
      if (!frame) frame = window.requestAnimationFrame(read)
    }
    const onScrollEnd = () => {
      const hold = held.current
      if (!hold) return
      window.clearTimeout(hold.timer)
      hold.settled = true
    }
    const passive = { passive: true } as const
    window.addEventListener('scroll', onScroll, passive)
    window.addEventListener('scrollend', onScrollEnd, passive)
    window.addEventListener('resize', onScroll, passive)
    window.addEventListener('wheel', release, passive)
    window.addEventListener('touchstart', release, passive)
    window.addEventListener('keydown', release)
    read()
    return () => {
      if (frame) window.cancelAnimationFrame(frame)
      window.removeEventListener('scroll', onScroll)
      window.removeEventListener('scrollend', onScrollEnd)
      window.removeEventListener('resize', onScroll)
      window.removeEventListener('wheel', release)
      window.removeEventListener('touchstart', release)
      window.removeEventListener('keydown', release)
    }
  }, [key, prefix, strip, release, settleLater])

  useEffect(() => () => release(), [release])

  // The pressed tab stays inside the strip, which scrolls sideways on a phone.
  useEffect(() => {
    const node = strip.current
    const tab = node?.querySelector<HTMLElement>(`[data-section="${active}"]`)
    if (!node || !tab) return
    const focused = document.activeElement
    if (focused instanceof HTMLElement && focused !== tab && node.contains(focused)) return
    revealInStrip(node, tab)
  }, [active, strip])

  const choose = useCallback((id: string) => {
    release()
    held.current = { settled: false, timer: 0 }
    settleLater()
    setActive(id)
    document.getElementById(prefix + id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }, [prefix, release, settleLater])

  return [active, choose] as const
}
