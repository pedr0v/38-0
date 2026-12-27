// @vitest-environment jsdom
//
// The names of the formation slots in the language of the game: on the draft (solo and room), in the
// season and in the dressing room. The wing-backs are named apart, as their label holds no position code.
import './dom-setup'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const harness = vi.hoisted(() => ({
  // The incidents of the next manager match (null: the ones the engine draws).
  incidents: null as unknown[] | null,
}))
vi.mock('../src/engine/roster', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/engine/roster')>()
  return {
    ...actual,
    generateMatchIncidents: (...args: Parameters<typeof actual.generateMatchIncidents>) =>
      (harness.incidents as ReturnType<typeof actual.generateMatchIncidents> | null) ?? actual.generateMatchIncidents(...args),
  }
})

import { AppShellProvider } from '../src/appShell'
import { LockerRoom } from '../src/components/LockerRoom'
import { PitchMap } from '../src/components/PitchMap'
import { draftSlotLabel } from '../src/draftUi'
import { startDraft } from '../src/engine/draft'
import { FORMATIONS } from '../src/engine/formations'
import { mulberry32 } from '../src/engine/rng'
import type { RosterPlayer } from '../src/engine/roster'
import { setLang, type Lang } from '../src/i18n'
import { Draft } from '../src/screens/Draft'
import type { GameConfig } from '../src/screens/Home'
import { Season } from '../src/screens/Season'
import { POOLS, startSeason } from './harness'

const LABELS: Record<string, Record<Lang, string>> = {
  '3-5-2': {
    pt: 'GOL, ZAG 1, ZAG 2, ZAG 3, ALA D, VOL 1, VOL 2, MEI, ALA E, CA 1, CA 2',
    en: 'GK, CB 1, CB 2, CB 3, RWB, DM 1, DM 2, CM, LWB, ST 1, ST 2',
    es: 'POR, DFC 1, DFC 2, DFC 3, CAD, MCD 1, MCD 2, MC, CAI, DC 1, DC 2',
  },
  '5-3-2': {
    pt: 'GOL, ALA D, ZAG 1, ZAG 2, ZAG 3, ALA E, VOL, MEI 1, MEI 2, CA 1, CA 2',
    en: 'GK, RWB, CB 1, CB 2, CB 3, LWB, DM, CM 1, CM 2, ST 1, ST 2',
    es: 'POR, CAD, DFC 1, DFC 2, DFC 3, CAI, MCD, MC 1, MC 2, DC 1, DC 2',
  },
  '5-4-1': {
    pt: 'GOL, ALA D, ZAG 1, ZAG 2, ZAG 3, ALA E, VOL 1, VOL 2, MEI 1, MEI 2, CA',
    en: 'GK, RWB, CB 1, CB 2, CB 3, LWB, DM 1, DM 2, CM 1, CM 2, ST',
    es: 'POR, CAD, DFC 1, DFC 2, DFC 3, CAI, MCD 1, MCD 2, MC 1, MC 2, DC',
  },
  '3-4-3': {
    pt: 'GOL, ZAG 1, ZAG 2, ZAG 3, ALA D, VOL, MEI, ALA E, PD, CA, PE',
    en: 'GK, CB 1, CB 2, CB 3, RWB, DM, CM, LWB, RW, ST, LW',
    es: 'POR, DFC 1, DFC 2, DFC 3, CAD, MCD, MC, CAI, ED, DC, EI',
  },
}
const CASES = Object.entries(LABELS).flatMap(([id, labels]) =>
  (['pt', 'en', 'es'] as const).map((lang) => ({ id, lang, labels: labels[lang].split(', ') })))
const formationOf = (id: string) => FORMATIONS.find((formation) => formation.id === id)!
const rowLabels = (scope: string) => [...document.querySelectorAll(`${scope} .slot-row .slot-pos`)].map((node) => node.textContent)
const mapLabels = (scope: string) => [...document.querySelectorAll(`${scope} .pitch-slot`)]
  .map((node) => node.getAttribute('aria-label')!.split(':')[0])

const rosterFor = (id: string): RosterPlayer[] => formationOf(id).slots.map((slot, index) => ({
  name: `Player ${index}`, pos: [slot.pos], overall: 82, club: 'Fixture', year: 2000,
  squadId: 'fixture', yellowCards: 0, suspendedGames: 0, injuredGames: 0, fatigue: 0,
}))
const noop = () => {}

// The first round of a season in the formation `id`, just kicked off. Without a manager the match is only watched.
function kickOff(id: string, { shell, manager }: { shell: boolean; manager: boolean }) {
  vi.useFakeTimers()
  const { s, rng } = startSeason('roundRobin', 'english', POOLS.english(), 21, 0)!
  const roster = rosterFor(id)
  if (!manager) s.xiByTeam[s.userIndex] = roster.map(({ name, pos, overall }) => ({ name, pos: pos[0], overall }))
  const config: GameConfig = {
    league: 'english', mode: 'roundRobin', formationId: id, style: 'balanced', teamName: 'TEST XI',
    encyclopedia: false, manager, stars: false, seed: 21,
  }
  render(
    <AppShellProvider value={shell}>
      <Season season={s} config={config} picks={[]} teamName="TEST XI" encyclopedia={false} rng={rng}
        manager={manager ? { initialFormationId: id, style: 'balanced', roster } : undefined}
        initialLineup={manager ? roster.map((_, index) => index) : undefined}
        onChange={noop} onHome={noop} onRematch={noop} />
    </AppShellProvider>,
  )
  fireEvent.click(screen.getByRole('button', { name: /^(Jogar rodada|Play round|Jugar jornada) 1/ }))
}
const tick = () => act(() => { vi.advanceTimersByTime(240) })
const wingBacksOf = (id: string) => ['ALA D', 'ALA E']
  .map((label) => formationOf(id).slots.findIndex((slot) => slot.label === label))

beforeEach(() => {
  localStorage.clear()
  harness.incidents = null
})
afterEach(() => {
  vi.useRealTimers()
  setLang('pt')
})

it('covers every formation with wing-backs, and Portuguese shows the stored labels', () => {
  const withWingBacks = FORMATIONS.filter((formation) => formation.slots.some((slot) => slot.label.startsWith('ALA')))
  expect(withWingBacks.map((formation) => formation.id).sort()).toEqual(Object.keys(LABELS).sort())
  setLang('pt')
  for (const { slots } of FORMATIONS) expect(slots.map(draftSlotLabel)).toEqual(slots.map((slot) => slot.label))
})

describe.each(CASES)('the slots of a $id in $lang', ({ id, lang, labels }) => {
  beforeEach(() => { setLang(lang) })

  it('are translated on the draft', () => {
    const draft = startDraft(POOLS.english(), formationOf(id), mulberry32(7))
    render(<Draft draft={draft} teamName="TEST XI" encyclopedia={false} onChange={noop} onDone={noop} />)
    expect(rowLabels('.lineup-panel')).toEqual(labels)
  })

  it('are translated in the dressing room, and in the question of its chooser', () => {
    render(
      <LockerRoom roster={rosterFor(id)} formation={formationOf(id)} lineup={labels.map((_, index) => index)}
        encyclopedia={false} onFormation={noop} onLineup={noop} />,
    )
    expect(rowLabels('.locker-room')).toEqual(labels)
    const wingBack = formationOf(id).slots.findIndex((slot) => slot.label === 'ALA D')
    fireEvent.click(document.querySelectorAll('.locker-room .slot-row')[wingBack])
    expect(document.querySelector('.choice-box h4')?.textContent).toContain(` ${labels[wingBack]}?`)
  })

  it.each([false, true])('are translated in a stopped match of the season, and in its substitute question (app shell: %s)', (shell) => {
    kickOff(id, { shell, manager: true })
    tick()
    fireEvent.click(screen.getByRole('button', { name: /Intervalo técnico|Take a break|Pausa táctica/ }))
    const scope = shell ? '#match-panel-lineup' : '.pause-panel'
    expect(rowLabels(`${scope} .locker-grid`)).toEqual(labels)
    if (shell) expect(mapLabels(scope).sort()).toEqual([...labels].sort())
    for (const wingBack of wingBacksOf(id)) {
      fireEvent.click(document.querySelectorAll(`${scope} .locker-grid .slot-row`)[wingBack])
      expect(screen.getByRole('heading', { name: /^(Quem joga de|Who plays at|¿Quién juega de) / }).textContent)
        .toContain(` ${labels[wingBack]}?`)
    }
  })

  it('are translated on the map of a match the player only watches', () => {
    kickOff(id, { shell: true, manager: false })
    fireEvent.click(screen.getByRole('tab', { name: /^(Escalação|Line-up|Alineación)/ }))
    expect(mapLabels('#match-panel-lineup').sort()).toEqual([...labels].sort())
  })

  it('are translated on the live map when the slot is empty', () => {
    const wingBacks = wingBacksOf(id)
    harness.incidents = wingBacks.map((sentOffIdx, index) => ({ minute: index + 1, icon: '🟥', text: 'Red card', sentOffIdx }))
    kickOff(id, { shell: true, manager: true })
    const holes = () => [...document.querySelectorAll('#match-panel-lineup .pitch-slot.is-open')]
    for (let i = 0; i < 20 && holes().length < 1; i++) tick()
    fireEvent.click(screen.getByRole('button', { name: /Bola rolando|Play on|Que ruede el balón/ }))
    for (let i = 0; i < 20 && holes().length < 2; i++) tick()
    const expected = wingBacks.map((index) => labels[index]).sort()
    expect(holes().map((node) => node.querySelector('.pitch-slot-name')?.textContent).sort()).toEqual(expected)
    expect(mapLabels('#match-panel-lineup').sort()).toEqual([...labels].sort())
  })

  it('are translated on a map that got no entry for them', () => {
    render(<PitchMap formation={formationOf(id)} slots={[]} ariaLabel="Map" />)
    expect(mapLabels('.pitch-map').sort()).toEqual([...labels].sort())
    expect([...document.querySelectorAll('.pitch-slot-name')].map((node) => node.textContent).sort()).toEqual([...labels].sort())
  })
})
