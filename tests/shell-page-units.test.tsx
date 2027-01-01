// @vitest-environment jsdom
//
// The ad units of a screen when the shell of the site changes with the width of the window: the
// phone shell up to 640px (`mobile_web_shell`), the site, the side rail from 1024px
// (`desktop_shell`). A screen whose page is another tree on each side, or whose dialog is another
// component in the shell, mounts its units again at a crossing, and on the site every mount is a
// new request to AdSense. The rule is one hook (`useShellPageUnits`, src/appShell.ts): the units
// are those of the page that mounted them. Here: the hook itself, at both cuts, and the screen of
// a campaign, which holds it for the unit of the final paper (SeasonDialog is a dialog on the site
// and a sheet in either shell) and needs none for the draft of the World Cup call-up (one dialog at
// every width). The Home, the lobby of Multi and the stages of a room have their cases in
// app-shell-jogar, desktop-shell-multi and desktop-shell-room-units. The count of requests in a
// browser is in the PR.
import './dom-setup'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const native = vi.hoisted(() => ({ on: false }))
// Every ad unit that mounts: on the site each one is a request.
const units = vi.hoisted(() => ({ mounted: [] as string[] }))

vi.mock('../src/native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/native')>()),
  isNativeExperience: () => native.on,
}))
vi.mock('../src/components/PaperInsert', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/components/PaperInsert')>()
  const React = await import('react')
  type Props = Parameters<typeof actual.PaperInsert>[0]
  return {
    ...actual,
    PaperInsert: (props: Props) => {
      const name = (props.className ?? '').split(' ')[0]
      React.useEffect(() => { units.mounted.push(name) }, [name])
      return React.createElement('div', { className: `ad-slot ${props.className ?? ''}` })
    },
  }
})
vi.mock('../src/engine/sound', () => ({
  isSoundOn: () => false,
  toggleSound: () => false,
  playCardWhistle: vi.fn(),
  playConcededGroan: vi.fn(),
  playFullTimeWhistle: vi.fn(),
  playGoalRoar: vi.fn(),
  playInjuryMurmur: vi.fn(),
  playKickoffWhistle: vi.fn(),
  playPenaltyWhistle: vi.fn(),
  playSiren: vi.fn(),
}))

import { AppShellProvider, RAIL_SWAP_SETTLE_MS, useShellPageUnits, type ShellPageCut } from '../src/appShell'
import type { Squad } from '../src/data/types'
import { potPicksFor, splitPots, startDraft, type DraftState, type PickedPlayer } from '../src/engine/draft'
import { mulberry32, shuffle } from '../src/engine/rng'
import { createSeason, playLeagueRound, type SeasonState } from '../src/engine/season'
import { MODE_CONFIG } from '../src/engine/sim'
import { squadToTeam, xiEntries } from '../src/engine/team'
import { setLang } from '../src/i18n'
import type { GameConfig } from '../src/screens/Home'
import { Season } from '../src/screens/Season'
import { buildUser, draftXI, F433, fieldFor, POOLS } from './harness'

// The three sides of the two cuts, with both flags of the site on: the shell of a phone (tab bar),
// the site as it is between the two, the shell of a desktop (side rail).
type Side = 'phone' | 'site' | 'rail'
const shellOf = (side: Side) => ({ value: side !== 'site', rail: side === 'rail' })

const wait = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })

beforeEach(() => {
  setLang('pt')
  localStorage.clear()
  native.on = false
  units.mounted = []
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})
afterEach(() => {
  vi.useRealTimers()
  cleanup()
})

describe('useShellPageUnits', () => {
  function Probe({ on, cut }: { on?: boolean; cut?: ShellPageCut }) {
    return <output>{String(useShellPageUnits(on, cut))}</output>
  }
  const probe = (side: Side, on?: boolean, cut?: ShellPageCut) => (
    <AppShellProvider {...shellOf(side)}><Probe on={on} cut={cut} /></AppShellProvider>
  )
  const kept = () => document.querySelector('output')?.textContent

  describe('across 1024px (the side rail)', () => {
    it('takes the units while the window is on the other side, and for good once it stayed a second', () => {
      const view = render(probe('rail'))
      expect(kept()).toBe('true')
      view.rerender(probe('site'))
      expect(kept()).toBe('false')
      wait(RAIL_SWAP_SETTLE_MS - 1)
      view.rerender(probe('rail'))
      expect(kept()).toBe('true')
      // The time on the other side does not add up over two crossings.
      view.rerender(probe('site'))
      wait(RAIL_SWAP_SETTLE_MS - 1)
      view.rerender(probe('rail'))
      expect(kept()).toBe('true')
      view.rerender(probe('site'))
      wait(RAIL_SWAP_SETTLE_MS)
      expect(kept()).toBe('false')
      view.rerender(probe('rail'))
      expect(kept()).toBe('false')
      wait(60_000)
      expect(kept()).toBe('false')
    })

    it('starts over when the page of the units comes on again, at the side the window is on then', () => {
      const view = render(probe('rail', true))
      view.rerender(probe('site', true))
      wait(RAIL_SWAP_SETTLE_MS)
      expect(kept()).toBe('false')
      // The page goes off (Multi enters a room) and comes on again under 1024px: its units are those of the site.
      view.rerender(probe('site', false))
      view.rerender(probe('site', true))
      expect(kept()).toBe('true')
      wait(60_000)
      expect(kept()).toBe('true')
      view.rerender(probe('rail', true))
      expect(kept()).toBe('false')
      wait(200)
      view.rerender(probe('site', true))
      expect(kept()).toBe('true')
    })

    it('counts no time on the other side while the page is off', () => {
      const view = render(probe('rail', false))
      view.rerender(probe('site', false))
      wait(60_000)
      view.rerender(probe('site', true))
      expect(kept()).toBe('true')
      // A crossing that started before the page went off does not end after it came back.
      view.rerender(probe('rail', true))
      wait(RAIL_SWAP_SETTLE_MS - 1)
      view.rerender(probe('rail', false))
      wait(RAIL_SWAP_SETTLE_MS)
      view.rerender(probe('rail', true))
      expect(kept()).toBe('true')
    })
  })

  describe('across 640px (the phone shell)', () => {
    it('takes the units at once and for good when a page of the site goes into the phone shell', () => {
      const view = render(probe('site'))
      expect(kept()).toBe('true')
      view.rerender(probe('phone'))
      expect(kept()).toBe('false')
      // No wait saves them: the way back, at once, asks for nothing.
      view.rerender(probe('site'))
      expect(kept()).toBe('false')
      wait(60_000)
      expect(kept()).toBe('false')
      view.rerender(probe('phone'))
      view.rerender(probe('site'))
      expect(kept()).toBe('false')
    })

    it('does the same for a page that mounted in the phone shell (a phone turned on its side)', () => {
      const view = render(probe('phone'))
      expect(kept()).toBe('true')
      wait(60_000)
      expect(kept()).toBe('true')
      view.rerender(probe('site'))
      expect(kept()).toBe('false')
      view.rerender(probe('phone'))
      expect(kept()).toBe('false')
    })

    it('counts a window that goes from the phone shell to the rail in one resize, and back', () => {
      const view = render(probe('phone'))
      view.rerender(probe('rail'))
      expect(kept()).toBe('false')
      view.rerender(probe('phone'))
      expect(kept()).toBe('false')
      cleanup()

      const desk = render(probe('rail'))
      desk.rerender(probe('phone'))
      expect(kept()).toBe('false')
      desk.rerender(probe('rail'))
      expect(kept()).toBe('false')
    })

    it('ends the wait of 1024px when the window goes on into the phone shell', () => {
      const view = render(probe('rail'))
      view.rerender(probe('site'))
      wait(200)
      view.rerender(probe('phone'))
      wait(200)
      // Back beside the rail inside the second: the phone shell had taken the units already.
      view.rerender(probe('rail'))
      expect(kept()).toBe('false')
    })

    it('starts over when the page of the units comes on again', () => {
      const view = render(probe('site', true))
      view.rerender(probe('phone', true))
      expect(kept()).toBe('false')
      view.rerender(probe('phone', false))
      view.rerender(probe('phone', true))
      expect(kept()).toBe('true')
      view.rerender(probe('site', true))
      expect(kept()).toBe('false')
    })
  })

  describe("a screen that keeps its units in place under the phone shell (cut 'rail')", () => {
    it('leaves 640px alone, and keeps the rule of 1024px', () => {
      const view = render(probe('site', true, 'rail'))
      view.rerender(probe('phone', true, 'rail'))
      expect(kept()).toBe('true')
      wait(60_000)
      view.rerender(probe('site', true, 'rail'))
      expect(kept()).toBe('true')
      view.rerender(probe('rail', true, 'rail'))
      expect(kept()).toBe('false')
      wait(RAIL_SWAP_SETTLE_MS - 1)
      view.rerender(probe('site', true, 'rail'))
      expect(kept()).toBe('true')
      view.rerender(probe('rail', true, 'rail'))
      wait(RAIL_SWAP_SETTLE_MS)
      view.rerender(probe('site', true, 'rail'))
      expect(kept()).toBe('false')
    })

    it('gives the window that went from the phone shell to the rail the second of 1024px', () => {
      const view = render(probe('phone', true, 'rail'))
      view.rerender(probe('rail', true, 'rail'))
      expect(kept()).toBe('false')
      wait(RAIL_SWAP_SETTLE_MS - 1)
      view.rerender(probe('phone', true, 'rail'))
      expect(kept()).toBe('true')
    })
  })

  describe("a screen whose page is the same in both shells (cut 'shell')", () => {
    it('keeps the units when the window goes from one shell to the other: nothing mounts again', () => {
      const view = render(probe('rail', true, 'shell'))
      view.rerender(probe('phone', true, 'shell'))
      expect(kept()).toBe('true')
      wait(60_000)
      expect(kept()).toBe('true')
      view.rerender(probe('rail', true, 'shell'))
      expect(kept()).toBe('true')
      wait(60_000)
      expect(kept()).toBe('true')
    })

    it('takes them at once when the window leaves the phone shell for the site, or enters it', () => {
      const view = render(probe('phone', true, 'shell'))
      view.rerender(probe('site', true, 'shell'))
      expect(kept()).toBe('false')
      view.rerender(probe('phone', true, 'shell'))
      expect(kept()).toBe('false')
      cleanup()

      const site = render(probe('site', true, 'shell'))
      site.rerender(probe('phone', true, 'shell'))
      expect(kept()).toBe('false')
      site.rerender(probe('site', true, 'shell'))
      expect(kept()).toBe('false')
    })

    it('gives the second of 1024px when the window leaves the rail for the site, or enters it', () => {
      const view = render(probe('rail', true, 'shell'))
      view.rerender(probe('site', true, 'shell'))
      expect(kept()).toBe('false')
      wait(RAIL_SWAP_SETTLE_MS - 1)
      view.rerender(probe('rail', true, 'shell'))
      expect(kept()).toBe('true')
      view.rerender(probe('site', true, 'shell'))
      wait(RAIL_SWAP_SETTLE_MS)
      view.rerender(probe('rail', true, 'shell'))
      expect(kept()).toBe('false')
    })

    it('reads the cut the window crosses, not the shell the page mounted in', () => {
      // Mounted in the phone shell, then beside the rail: the way out to the site is 1024px.
      const view = render(probe('phone', true, 'shell'))
      view.rerender(probe('rail', true, 'shell'))
      view.rerender(probe('site', true, 'shell'))
      expect(kept()).toBe('false')
      wait(RAIL_SWAP_SETTLE_MS - 1)
      view.rerender(probe('rail', true, 'shell'))
      expect(kept()).toBe('true')
      cleanup()

      // Mounted beside the rail, then in the phone shell: the way out to the site is 640px.
      const desk = render(probe('rail', true, 'shell'))
      desk.rerender(probe('phone', true, 'shell'))
      desk.rerender(probe('site', true, 'shell'))
      expect(kept()).toBe('false')
      desk.rerender(probe('phone', true, 'shell'))
      expect(kept()).toBe('false')
    })
  })

  it('leaves a window that changes width on the same side alone, and the site with both flags off', () => {
    for (const side of ['phone', 'site', 'rail'] as const) {
      const view = render(probe(side))
      view.rerender(probe(side))
      wait(60_000)
      view.rerender(probe(side))
      expect(kept(), side).toBe('true')
      cleanup()
    }
  })

  it('takes nothing in the store app, which decides its shell once, after the screen is up', () => {
    native.on = true
    const view = render(probe('site'))
    view.rerender(probe('phone'))
    expect(kept()).toBe('true')
    wait(60_000)
    expect(kept()).toBe('true')
  })
})

const noop = () => {}
const config: GameConfig = {
  league: 'english', mode: 'roundRobin', formationId: '4-3-3', style: 'balanced', teamName: 'TEST XI',
  encyclopedia: false, manager: false, stars: false, seed: 77,
}

function opponentsFor(pool: Squad[], rng: () => number) {
  const need = MODE_CONFIG.roundRobin.teams - 1
  return fieldFor('roundRobin', splitPots(pool).map((pot) => shuffle(pot, rng)), need)
    .slice(0, need)
    .map((squad) => ({ team: squadToTeam(squad), xi: xiEntries(squad) }))
}

/** A Premier League campaign: after its last round (`over`), or three rounds in. */
function campaign(over: boolean): { season: SeasonState; rng: () => number } {
  const pool = POOLS.english()
  const rng = mulberry32(7)
  const xi = draftXI(pool, rng)
  const season = createSeason('roundRobin', 'english', buildUser(xi), xi, opponentsFor(pool, rng), rng)
  while (season.round < (over ? season.fixtures.length : 3)) playLeagueRound(season, rng)
  return { season, rng }
}

function mountSeason(side: Side, over: boolean, worldCupDraft: DraftState | null = null) {
  const { season, rng } = campaign(over)
  const tree = (at: Side) => (
    <AppShellProvider {...shellOf(at)}>
      <div className={at === 'rail' ? 'app app-shell-on app-shell-rail' : at === 'phone' ? 'app app-shell-on' : 'app'}>
        <Season
          season={season}
          config={config}
          picks={[] as PickedPlayer[]}
          teamName="TEST XI"
          encyclopedia={false}
          initialWorldCupDraft={worldCupDraft}
          rng={rng}
          onChange={noop}
          onHome={noop}
          onRematch={noop}
        />
      </div>
    </AppShellProvider>
  )
  const view = render(tree(side))
  // The window crosses a cut: App gives the screen the other shell, and the screen stays mounted.
  return { ...view, cross: (next: Side) => view.rerender(tree(next)) }
}

const asked = (name: string) => units.mounted.filter((unit) => unit === name)
const finalUnit = () => document.querySelector('.final-paper .ad-slot.insert-final')
// The final paper is a sheet in the shell and the dialog of the site outside it.
const paperIsSheet = () => document.querySelector('.overlay-sheet .final-paper') !== null
// The run of the QA card: there and back with a stay on each side, then a round trip of 150 ms.
function qaRun(cross: (side: Side) => void, from: Side, other: Side) {
  cross(other)
  wait(1500)
  cross(from)
  wait(1500)
  cross(other)
  wait(150)
  cross(from)
  wait(1500)
}

describe('the unit of the final paper when the shell of the site changes', () => {
  it('shows the unit on the side the paper opened on, whichever it is', () => {
    for (const side of ['phone', 'site', 'rail'] as const) {
      units.mounted = []
      mountSeason(side, true)
      expect(paperIsSheet(), side).toBe(side !== 'site')
      expect(finalUnit(), side).not.toBeNull()
      expect(asked('insert-final'), side).toHaveLength(1)
      wait(60_000)
      expect(finalUnit(), side).not.toBeNull()
      expect(asked('insert-final'), side).toHaveLength(1)
      cleanup()
    }
  })

  it('requests it once in the run of the QA card across 1024px', () => {
    const view = mountSeason('rail', true)
    expect(asked('insert-final')).toHaveLength(1)
    view.cross('site')
    // The dialog of the site, with the paper mounted again in it, and no unit at its end.
    expect(paperIsSheet()).toBe(false)
    expect(document.querySelector('.final-paper .campaign-squad')).not.toBeNull()
    expect(finalUnit()).toBeNull()
    wait(1500)
    view.cross('rail')
    expect(paperIsSheet()).toBe(true)
    expect(finalUnit()).toBeNull()
    wait(1500)
    view.cross('site')
    wait(150)
    view.cross('rail')
    wait(1500)
    expect(finalUnit()).toBeNull()
    expect(asked('insert-final')).toHaveLength(1)
  })

  it('requests it once in the run of the QA card across 640px, from either side', () => {
    const site = mountSeason('site', true)
    qaRun(site.cross, 'site', 'phone')
    expect(paperIsSheet()).toBe(false)
    expect(finalUnit()).toBeNull()
    expect(asked('insert-final')).toHaveLength(1)
    cleanup()

    units.mounted = []
    const phone = mountSeason('phone', true)
    qaRun(phone.cross, 'phone', 'site')
    expect(paperIsSheet()).toBe(true)
    expect(finalUnit()).toBeNull()
    expect(asked('insert-final')).toHaveLength(1)
  })

  it('gets it back after a window that crossed 1024px for a moment, and not after one that crossed 640px', () => {
    const view = mountSeason('site', true)
    view.cross('rail')
    expect(finalUnit()).toBeNull()
    wait(RAIL_SWAP_SETTLE_MS - 1)
    view.cross('site')
    // The paper of the site is mounted again: its unit is a second request, the one the rule allows.
    expect(finalUnit()).not.toBeNull()
    wait(5000)
    expect(asked('insert-final')).toHaveLength(2)
    view.cross('phone')
    view.cross('site')
    wait(5000)
    expect(finalUnit()).toBeNull()
    expect(asked('insert-final')).toHaveLength(2)
  })

  it('keeps the unit, the same node, when the window goes from one shell to the other: the sheet stays', () => {
    const view = mountSeason('rail', true)
    const unit = finalUnit()
    expect(unit).not.toBeNull()
    view.cross('phone')
    wait(1500)
    expect(paperIsSheet()).toBe(true)
    expect(finalUnit()).toBe(unit)
    view.cross('rail')
    wait(1500)
    view.cross('phone')
    wait(150)
    view.cross('rail')
    wait(1500)
    expect(finalUnit()).toBe(unit)
    expect(asked('insert-final')).toHaveLength(1)
    // The way out of the shells is a crossing as any other: the dialog of the site has no unit.
    view.cross('site')
    expect(paperIsSheet()).toBe(false)
    expect(finalUnit()).toBeNull()
    wait(5000)
    expect(asked('insert-final')).toHaveLength(1)
  })

  it('starts over when the paper is opened again, at the side the window is on then', () => {
    const view = mountSeason('site', true)
    view.cross('phone')
    expect(finalUnit()).toBeNull()
    fireEvent.click(document.querySelector<HTMLElement>('.close-paper')!)
    expect(document.querySelector('.final-paper')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Reabrir edição extra/ }))
    expect(paperIsSheet()).toBe(true)
    expect(finalUnit()).not.toBeNull()
    expect(asked('insert-final')).toHaveLength(2)
  })

  it('leaves the paper of the site alone while the shell never changes (both flags off, a resize on one side)', () => {
    const view = mountSeason('site', true)
    const unit = finalUnit()
    expect(unit).not.toBeNull()
    view.cross('site')
    wait(5000)
    view.cross('site')
    expect(finalUnit()).toBe(unit)
    expect(asked('insert-final')).toHaveLength(1)
  })

  it('leaves the unit between rounds where it is: the screen keeps one page at every width', () => {
    const view = mountSeason('site', false)
    const pause = document.querySelector('.ad-slot.insert-season-pause')
    expect(pause).not.toBeNull()
    qaRun(view.cross, 'site', 'phone')
    expect(document.querySelector('.ad-slot.insert-season-pause')).toBe(pause)
    expect(asked('insert-season-pause')).toHaveLength(1)
  })
})

// The call-up is a dialog at every width (DialogOverlay, never the sheet of the shell), and the
// draft in it is the page of the site (`inDialog`): no crossing mounts its unit again.
describe('the unit of the draft in the World Cup call-up', () => {
  const callupUnit = () => document.querySelector('.callup-box .draft-screen > .ad-slot.insert-draft')

  it('is requested once, and stays the same node across 640px and 1024px', () => {
    const draft = startDraft(POOLS.selecoes(), F433, mulberry32(42), 3, false, potPicksFor('worldcup'))
    const view = mountSeason('site', false, draft)
    const unit = callupUnit()
    expect(unit).not.toBeNull()
    expect(document.querySelector('.overlay-sheet .callup-box')).toBeNull()
    qaRun(view.cross, 'site', 'phone')
    qaRun(view.cross, 'site', 'rail')
    view.cross('phone')
    wait(5000)
    view.cross('rail')
    wait(5000)
    expect(document.querySelector('.overlay-sheet .callup-box')).toBeNull()
    expect(callupUnit()).toBe(unit)
    expect(asked('insert-draft')).toHaveLength(1)
  })
})
