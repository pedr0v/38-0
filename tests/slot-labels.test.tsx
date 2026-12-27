// @vitest-environment jsdom
//
// The names of the formation slots in the language of the game: on the draft (solo and room), in the
// season and in the dressing room. The wing-backs are named apart, as their label holds no position code.
import './dom-setup'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppShellProvider } from '../src/appShell'
import { LockerRoom } from '../src/components/LockerRoom'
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

beforeEach(() => { localStorage.clear() })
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

  it.each([false, true])('are translated in a stopped match of the season (app shell: %s)', (shell) => {
    vi.useFakeTimers()
    const { s, rng } = startSeason('roundRobin', 'english', POOLS.english(), 21, 0)!
    const config: GameConfig = {
      league: 'english', mode: 'roundRobin', formationId: id, style: 'balanced', teamName: 'TEST XI',
      encyclopedia: false, manager: true, stars: false, seed: 21,
    }
    render(
      <AppShellProvider value={shell}>
        <Season season={s} config={config} picks={[]} teamName="TEST XI" encyclopedia={false} rng={rng}
          manager={{ initialFormationId: id, style: 'balanced', roster: rosterFor(id) }}
          initialLineup={labels.map((_, index) => index)} onChange={noop} onHome={noop} onRematch={noop} />
      </AppShellProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: /^(Jogar rodada|Play round|Jugar jornada) 1/ }))
    act(() => { vi.advanceTimersByTime(240) })
    fireEvent.click(screen.getByRole('button', { name: /Intervalo técnico|Take a break|Pausa táctica/ }))
    const scope = shell ? '#match-panel-lineup' : '.pause-panel'
    expect(rowLabels(`${scope} .locker-grid`)).toEqual(labels)
    if (shell) expect(mapLabels(scope).sort()).toEqual([...labels].sort())
  })
})
