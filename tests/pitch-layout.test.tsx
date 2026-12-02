// @vitest-environment jsdom
//
// The drawing of each formation on the pitch map (src/pitchLayout.ts, src/components/PitchMap.tsx):
// every formation in the lines it is played in, the left side on the left, the lines between the
// attack and the keeper equal to the digits of its name. A drawing only: the slots keep the indices
// of src/engine/formations.ts, which is what the swap gesture, saves, traces and rooms count by.
import './dom-setup'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fireEvent, render } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PitchMap } from '../src/components/PitchMap'
import { FORMATIONS, type Formation } from '../src/engine/formations'
import { setLang } from '../src/i18n'
import { pitchLines } from '../src/pitchLayout'
import { useSlotSwap } from '../src/slotSwap'
import { createCssResolver } from './css-computed'
import { unwrapSupports } from './css-rules'

// Top to bottom, left to right. In brackets: a step behind the others of its line.
const DRAWN: Record<string, string[]> = {
  '4-3-3': ['PE · CA · PD', 'MEI 1 · [VOL] · MEI 2', 'LE · ZAG 1 · ZAG 2 · LD', 'GOL'],
  '4-4-2': ['CA 1 · CA 2', 'MEI 1 · VOL 1 · VOL 2 · MEI 2', 'LE · ZAG 1 · ZAG 2 · LD', 'GOL'],
  '4-2-3-1': ['CA', 'PE · MEI · PD', 'VOL 1 · VOL 2', 'LE · ZAG 1 · ZAG 2 · LD', 'GOL'],
  '3-5-2': ['CA 1 · CA 2', '[ALA E] · [VOL 1] · MEI · [VOL 2] · [ALA D]', 'ZAG 1 · ZAG 2 · ZAG 3', 'GOL'],
  '4-2-4': ['PE · CA 1 · CA 2 · PD', 'VOL · MEI', 'LE · ZAG 1 · ZAG 2 · LD', 'GOL'],
  '4-3-2-1': ['CA', 'MEI 2 · MEI 3', 'VOL 1 · MEI 1 · VOL 2', 'LE · ZAG 1 · ZAG 2 · LD', 'GOL'],
  '5-3-2': ['CA 1 · CA 2', 'MEI 1 · [VOL] · MEI 2', 'ALA E · ZAG 1 · ZAG 2 · ZAG 3 · ALA D', 'GOL'],
  '5-4-1': ['CA', 'MEI 1 · VOL 1 · VOL 2 · MEI 2', 'ALA E · ZAG 1 · ZAG 2 · ZAG 3 · ALA D', 'GOL'],
  '3-4-3': ['PE · CA · PD', 'ALA E · VOL · MEI · ALA D', 'ZAG 1 · ZAG 2 · ZAG 3', 'GOL'],
}

const drawing = (formation: Formation): string[] => pitchLines(formation).map((line) => line
  .map((cell) => (cell.back ? `[${formation.slots[cell.slot].label}]` : formation.slots[cell.slot].label))
  .join(' · '))

beforeEach(() => {
  setLang('pt')
})

describe('the drawing of a formation', () => {
  it('has a drawing for each of the nine formations', () => {
    expect(FORMATIONS.map((formation) => formation.id).sort()).toEqual(Object.keys(DRAWN).sort())
  })

  it.each(FORMATIONS.map((formation) => [formation.id, formation] as const))('%s: every slot in its place', (id, formation) => {
    expect(drawing(formation)).toEqual(DRAWN[id])
  })

  it.each(FORMATIONS.map((formation) => [formation.id, formation] as const))('%s: the lines are the digits of its name, behind them the keeper alone', (id, formation) => {
    const lines = pitchLines(formation)
    // Every slot once: none left out, none drawn twice.
    expect(lines.flat().map((cell) => cell.slot).sort((a, b) => a - b)).toEqual(formation.slots.map((_, index) => index))
    const keeper = lines[lines.length - 1]
    expect(keeper.map((cell) => formation.slots[cell.slot].pos)).toEqual(['GOL'])
    // From the defence to the attack: "4-2-3-1" is 4, 2, 3 and 1.
    const outfield = lines.slice(0, -1).map((line) => line.length).reverse()
    expect(outfield).toEqual(id.split('-').map(Number))
    // A line of a 360px phone holds five slots at most.
    expect(Math.max(...lines.map((line) => line.length))).toBeLessThanOrEqual(5)
  })

  it.each(FORMATIONS.map((formation) => [formation.id, formation] as const))('%s: the left of the team is the left of the screen', (_id, formation) => {
    for (const line of pitchLines(formation)) {
      const positions = line.map((cell) => formation.slots[cell.slot].pos)
      for (const left of ['LE', 'PE'] as const) if (positions.includes(left)) expect(positions.indexOf(left)).toBe(0)
      for (const right of ['LD', 'PD'] as const) if (positions.includes(right)) expect(positions.indexOf(right)).toBe(positions.length - 1)
      // The line mirrors itself: the position at the left is the pair of the one at the right.
      const mirror: Record<string, string> = { LE: 'LD', LD: 'LE', PE: 'PD', PD: 'PE' }
      positions.forEach((pos, at) => {
        const other = positions[positions.length - 1 - at]
        if (mirror[pos]) expect(other).toBe(mirror[pos])
      })
    }
  })

  it('steps back the holder of a midfield triangle and the four around the playmaker of the 3-5-2, and no one else', () => {
    const stepped = Object.fromEntries(FORMATIONS.map((formation) => [
      formation.id,
      pitchLines(formation).flat().filter((cell) => cell.back).map((cell) => formation.slots[cell.slot].label).sort(),
    ]).filter(([, labels]) => labels.length > 0))
    expect(stepped).toEqual({ '4-3-3': ['VOL'], '5-3-2': ['VOL'], '3-5-2': ['ALA D', 'ALA E', 'VOL 1', 'VOL 2'] })
    // A step is only read against a slot of the same line that did not take it.
    for (const formation of FORMATIONS) {
      for (const line of pitchLines(formation)) {
        if (line.some((cell) => cell.back)) expect(line.some((cell) => !cell.back)).toBe(true)
      }
    }
  })

  it('draws a formation it has no drawing for by sector, so a new one still shows its eleven slots', () => {
    const base = FORMATIONS.find((formation) => formation.id === '4-4-2')!
    const unknown: Formation = { ...base, id: '4-4-2 (novo)' }
    const lines = pitchLines(unknown)
    expect(lines.map((line) => line.map((cell) => unknown.slots[cell.slot].label))).toEqual([
      ['CA 1', 'CA 2'], ['VOL 1', 'VOL 2', 'MEI 1', 'MEI 2'], ['LE', 'ZAG 1', 'ZAG 2', 'LD'], ['GOL'],
    ])
    expect(lines.flat().every((cell) => !cell.back)).toBe(true)
  })
})

function Swappable({ formation, onSwap }: { formation: Formation; onSwap: (from: number, to: number) => void }) {
  const swap = useSlotSwap({ targetsFor: (from) => formation.slots.map((_, index) => index).filter((index) => index !== from), onSwap })
  return (
    <PitchMap
      formation={formation}
      slots={formation.slots.map((slot, index) => ({ label: slot.label, name: `Jogador ${index}` }))}
      ariaLabel="XI"
      swap={swap}
    />
  )
}

describe('the pitch map on screen', () => {
  it.each(FORMATIONS.map((formation) => [formation.id, formation] as const))('%s: draws its lines in order, each slot under the index of the formation', (id, formation) => {
    const { container, unmount } = render(<Swappable formation={formation} onSwap={() => {}} />)
    const rows = [...container.querySelectorAll('.pitch-map-row')]
    const shown = rows.map((row) => [...row.querySelectorAll('.pitch-slot')]
      .map((slot) => {
        const label = slot.getAttribute('aria-label')!.split(':')[0]
        return slot.classList.contains('is-back') ? `[${label}]` : label
      })
      .join(' · '))
    expect(shown).toEqual(DRAWN[id])
    // The index the swap gesture reads is the slot's place in the formation, wherever it is drawn.
    for (const slot of container.querySelectorAll('.pitch-slot')) {
      const index = Number(slot.getAttribute('data-swap-slot'))
      expect(slot.getAttribute('aria-label')).toBe(`${formation.slots[index].label}: Jogador ${index}`)
    }
    expect(container.querySelectorAll('.pitch-slot')).toHaveLength(11)
    // A line says it has a step only when one of its slots took it.
    rows.forEach((row) => {
      expect(row.classList.contains('has-step')).toBe(row.querySelector('.is-back') !== null)
    })
    expect(container.querySelector('.pitch-map-rows')!.classList.contains('is-tall')).toBe(rows.length === 5)
    expect(rows.length).toBe(id.split('-').length + 1)
    unmount()
  })

  it.each(['3-5-2', '3-4-3'])('%s: lets names wrap where the wings join the midfield', (id) => {
    const formation = FORMATIONS.find((candidate) => candidate.id === id)!
    const { container } = render(<Swappable formation={formation} onSwap={() => {}} />)
    const css = createCssResolver(sheets, { width: 360, reducedMotion: false })
    const names = [...container.querySelectorAll('.pitch-map-row')].map((line) =>
      [...line.querySelectorAll('.pitch-slot-name')].map((name) => css.winners(name).get('white-space')?.value),
    )
    expect(names[1]).toEqual(Array(formation.id === '3-5-2' ? 5 : 4).fill('normal'))
    expect(names.filter((_, index) => index !== 1).flat().every((whiteSpace) => whiteSpace === 'nowrap')).toBe(true)
  })

  it('swaps by the indices of the formation in a formation whose drawing changed (4-2-3-1: the MEI and the CA)', () => {
    const formation = FORMATIONS.find((candidate) => candidate.id === '4-2-3-1')!
    const onSwap = vi.fn()
    const { container } = render(<Swappable formation={formation} onSwap={onSwap} />)
    const slot = (label: string) => container.querySelector<HTMLElement>(`[aria-label^="${label}:"]`)!
    fireEvent.click(slot('MEI'))
    expect(slot('MEI').className).toContain('is-swap-picked')
    fireEvent.click(slot('CA'))
    expect(onSwap).toHaveBeenCalledTimes(1)
    expect(onSwap).toHaveBeenCalledWith(formation.slots.findIndex((s) => s.label === 'MEI'), formation.slots.findIndex((s) => s.label === 'CA'))
    expect(onSwap).toHaveBeenCalledWith(8, 10)
  })
})

// ───────────── the room the drawing takes ─────────────
// A formation of five lines (4-2-3-1, 4-3-2-1) and a line with a step must not make the pitch taller
// than the place it is shown in can take: five lines are drawn in the room of four lines with a
// step. jsdom has no layout, so the height is added up from what the stylesheets declare.

const sheets = ['src/components/PitchMap.css', 'src/components/SlotSwap.css', 'src/screens/DraftShell.css', 'src/screens/SeasonShell.css']
  .map((file) => unwrapSupports(readFileSync(resolve(__dirname, '..', file), 'utf8')))

interface Place {
  name: string
  width: number
  /** The classes of `.app`, then the classes of each box down to the pitch map. */
  app: string
  boxes: string[]
  /** The height of one line of a name there (font size × line height). */
  nameLine: number
}
const PLACES: Place[] = [
  { name: 'the tray of the draft on a phone', width: 390, app: 'app app-shell-on', boxes: ['app-bottombar draft-tray', 'draft-tray-pitch'], nameLine: 11.5 },
  { name: 'the pitch card of the draft beside the rail', width: 1280, app: 'app app-shell-on app-shell-rail', boxes: ['app-bottombar is-docked draft-tray', 'draft-tray-pitch'], nameLine: 12.65 },
  { name: 'the line-up of a match on a phone', width: 390, app: 'app app-shell-on', boxes: ['match-seg-panel match-lineup', 'pitch-panel match-pitch'], nameLine: 11.5 },
  { name: 'the line-up panel of the season beside the rail', width: 1280, app: 'app app-shell-on app-shell-rail', boxes: ['match-panel season-lineup', 'pitch-panel match-pitch'], nameLine: 11.5 },
]

function pitchHeight(place: Place, formation: Formation): { height: number; step: number; mark: number } {
  const host = document.createElement('div')
  host.className = place.app
  let box: HTMLElement = host
  for (const classes of place.boxes) {
    const next = document.createElement('div')
    next.className = classes
    box.append(next)
    box = next
  }
  document.body.append(host)
  const { unmount } = render(<PitchMap formation={formation} slots={formation.slots.map((slot) => ({ label: slot.label, name: 'Jogador' }))} ariaLabel="XI" />, { container: box })
  const css = createCssResolver(sheets, { width: place.width, reducedMotion: false })
  const px = (element: Element, property: string): number => {
    const value = css.winners(element).get(property)?.value ?? '0'
    const read = /^var\(/.test(value) ? css.winners(element.closest('.pitch-map-rows')!).get(value.slice(4, -1))?.value ?? '' : value
    expect(read, `${property} of .${element.className}`).toMatch(/^(0|[\d.]+px)$/)
    return Number.parseFloat(read)
  }
  const rows = box.querySelector('.pitch-map-rows')!
  const lines = [...rows.querySelectorAll('.pitch-map-row')]
  let step = 0
  let mark = 0
  const lineHeights = lines.map((line) => Math.max(...[...line.querySelectorAll('.pitch-slot')].map((slot) => {
    const padding = (css.winners(slot).get('padding')?.value ?? '').split(' ').map((part) => Number.parseFloat(part))
    const [top, , bottom] = [padding[0], padding[1], padding[2] ?? padding[0]]
    const markNode = slot.querySelector('.pitch-slot-mark')!
    mark = px(markNode, 'height')
    expect(px(markNode, 'width')).toBe(mark)
    const back = px(slot, 'margin-top')
    if (slot.classList.contains('is-back')) step = back
    else expect(back).toBe(0)
    // The step is room of the line itself: a transform would leave the line as tall and draw the slot over the next one.
    expect(css.winners(slot).get('transform')).toBeUndefined()
    const content = top + mark + 2 + place.nameLine + bottom
    return back + Math.max(content, px(slot, 'min-height'))
  })))
  const height = lineHeights.reduce((sum, line) => sum + line, 0) + px(rows, 'gap') * (lines.length - 1)
  unmount()
  host.remove()
  return { height, step, mark }
}

describe('the room the drawing takes', () => {
  const of = (id: string) => FORMATIONS.find((formation) => formation.id === id)!
  it.each(PLACES.map((place) => [place.name, place] as const))('%s: five lines take no more room than four lines with a step', (_name, place) => {
    const plain = pitchHeight(place, of('4-4-2'))
    const stepped = pitchHeight(place, of('4-3-3'))
    expect(plain.step).toBe(0)
    // A step of half a marker of the tray: seen at a glance, and all the room a triangle costs.
    expect(stepped.step).toBe(14)
    expect(stepped.height - plain.height).toBeCloseTo(14, 6)
    for (const id of ['3-5-2', '5-3-2']) expect(pitchHeight(place, of(id)).height, id).toBeCloseTo(stepped.height, 6)
    for (const id of ['4-2-4', '5-4-1', '3-4-3']) expect(pitchHeight(place, of(id)).height, id).toBeCloseTo(plain.height, 6)
    for (const id of ['4-2-3-1', '4-3-2-1']) {
      const tall = pitchHeight(place, of(id))
      expect(tall.height, id).toBeLessThanOrEqual(stepped.height)
      // Closer lines and a smaller marker, never a marker too small for the two digits of an overall.
      expect(tall.mark, id).toBeLessThan(plain.mark)
      expect(tall.mark, id).toBeGreaterThanOrEqual(24)
    }
  })
})
