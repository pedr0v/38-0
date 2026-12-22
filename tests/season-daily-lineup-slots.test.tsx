// @vitest-environment jsdom
//
// A Daily campaign plays the players of a position in the order they were signed, so that one team
// has one campaign (src/engine/dailyReplay.ts). The season screen still shows every player in the slot
// the draft left him in: in the line-up before and during a match, on the shared front page and in the
// World Cup call-up.
import './dom-setup'
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const harness = vi.hoisted(() => ({ buildHeadlineCard: vi.fn() }))

vi.mock('../src/share', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/share')>()),
  createShortLink: async () => null,
  buildHeadlineCard: harness.buildHeadlineCard,
}))
vi.mock('../src/dailyLeaderboard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/dailyLeaderboard')>()),
  submitDailyChallengeScoreWithRetry: async () => null,
  submitDailyChallengeScore: async () => null,
}))
vi.mock('../src/lib/supabase', () => ({
  getSupabase: async () => ({ rpc: async () => ({ data: null, error: null }) }),
}))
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

import { AppShellProvider } from '../src/appShell'
import { appendDailyTracePick, appendDailyTraceSwap, createDailyChallengeTrace, type DailyChallengeTrace } from '../src/dailyLeaderboard'
import { loadPool } from '../src/data/squads'
import { DAILY_DUEL_CUTOVER_DAY_INDEX, dailyChallengeFor } from '../src/engine/daily'
import { buildUserTeam, xiFromDraft } from '../src/engine/dailyReplay'
import { eligibleSlotsFor, isDraftDone, pickPlayer, potPicksFor, rerollBudget, startDraft, type DraftState } from '../src/engine/draft'
import { swapDraftSlots } from '../src/engine/draftSwap'
import { ENGINE_VERSION } from '../src/engine/engineVersion'
import { FORMATIONS } from '../src/engine/formations'
import { mulberry32, type Rng } from '../src/engine/rng'
import { declineSeasonWorldCup, playPlayoffLeg, playSeasonRound, seasonFixtureCompetition, type SeasonState } from '../src/engine/season'
import { buildSeasonFlow, pickedPlayersFromDraft, startWorldCupDraftFlow } from '../src/gameFlow'
import { setLang } from '../src/i18n'
import type { GameConfig } from '../src/screens/Home'
import { Season } from '../src/screens/Season'
import type { HeadlineCard } from '../src/share'
import { offeredMoves } from './draftSwapRun'

const noop = () => {}
const challenge = dailyChallengeFor('season', DAILY_DUEL_CUTOVER_DAY_INDEX - 5)
const formation = FORMATIONS.find((item) => item.id === challenge.formationId)!
const config: GameConfig = {
  league: challenge.league, mode: challenge.mode, formationId: challenge.formationId, style: challenge.style,
  teamName: 'TEST XI', encyclopedia: false, manager: false, stars: challenge.stars, paid: false,
  seed: challenge.seed, daily: challenge.number, dailyAttempt: 1,
}

/** Signs the best player of each draw, then exchanges two players of one position. */
function draftWithExchange(start: DraftState, trace: DailyChallengeTrace, stage: 'draft' | 'worldCup') {
  let draft = start
  let next = trace
  while (!isDraftDone(draft)) {
    const best = draft.current.players
      .map((player, index) => ({ player, index, slots: eligibleSlotsFor(player, draft) }))
      .filter((option) => option.slots.length > 0)
      .sort((a, b) => b.player.overall - a.player.overall)[0]
    next = appendDailyTracePick(next, best.index, best.slots[0], stage)
    draft = pickPlayer(draft, best.player, best.slots[0])
  }
  const { slots } = draft.formation
  const [from, to] = offeredMoves(draft).find(([a, b]) => slots[a].pos === slots[b].pos)!
  return { draft: swapDraftSlots(draft, from, to), trace: appendDailyTraceSwap(next, from, to, stage) }
}

const draftedLineup = (draft: DraftState) => draft.formation.slots.map((slot, index) => `${slot.label}: ${draft.picks[index]!.name}`).sort()
const shownLineup = (panel: HTMLElement) => within(panel).getAllByRole('img').map((slot) => slot.getAttribute('aria-label')).sort()
const lineupPanel = () => document.querySelector<HTMLElement>('.season-lineup, #match-panel-lineup')!

let club: { draft: DraftState; trace: DailyChallengeTrace }
let callUp: { draft: DraftState; trace: DailyChallengeTrace }
let kickOff: SeasonState
let seededRng: () => Rng

beforeAll(async () => {
  setLang('pt')
  const pool = await loadPool(challenge.league, false, ENGINE_VERSION)
  const budget = rerollBudget(false, false)
  club = draftWithExchange(
    startDraft(pool, formation, mulberry32(challenge.seed), budget.total, challenge.stars, potPicksFor(challenge.mode), budget.adGated),
    createDailyChallengeTrace({ formationId: challenge.formationId, style: challenge.style, attempt: 1 }),
    'draft',
  )
  const xi = xiFromDraft(club.draft)
  kickOff = (await buildSeasonFlow(config, buildUserTeam(config, xi), xi, undefined, club.trace)).season
  seededRng = () => mulberry32(7)
  callUp = draftWithExchange(await startWorldCupDraftFlow(config, mulberry32(11)), club.trace, 'worldCup')
})

beforeEach(() => {
  localStorage.clear()
  setLang('pt')
  harness.buildHeadlineCard.mockReset().mockResolvedValue(new Blob())
  Object.defineProperty(window, 'scrollTo', { configurable: true, writable: true, value: vi.fn() })
})
afterEach(cleanup)

function mount(initial: SeasonState, over: { trace?: DailyChallengeTrace; worldCupDraft?: DraftState } = {}) {
  let current = initial
  const tree = () => (
    <AppShellProvider value rail>
      <Season
        season={current}
        config={config}
        picks={pickedPlayersFromDraft(club.draft)}
        teamName="TEST XI"
        encyclopedia={false}
        initialWorldCupDraft={over.worldCupDraft}
        rng={seededRng()}
        dailyTrace={over.trace ?? club.trace}
        onDailyTraceChange={noop}
        onChange={(next: SeasonState) => { current = next; view.rerender(tree()) }}
        onHome={noop}
        onRematch={noop}
      />
    </AppShellProvider>
  )
  const view = render(tree())
  return { season: () => current }
}

/** The campaign stopped before the first match of the World Cup. */
function atWorldCup(): SeasonState {
  const season = structuredClone(kickOff)
  season.round = season.seasonSchedule!.findIndex((fixture) => seasonFixtureCompetition(fixture.label, season.league) === 'worldCup')
  expect(season.round).toBeGreaterThan(0)
  return season
}

describe('the line-up of a Daily campaign on the season screen', () => {
  it('shows the drafted slots before and during a match, when the campaign plays another order', () => {
    expect(kickOff.xiByTeam[kickOff.userIndex].map((entry) => entry.name)).not.toEqual(club.draft.picks.map((pick) => pick!.name))
    mount(kickOff)
    expect(shownLineup(lineupPanel())).toEqual(draftedLineup(club.draft))

    fireEvent.click(document.querySelector<HTMLButtonElement>('.season-actions .play-primary')!)
    expect(document.querySelector('.match-shell')).toBeTruthy()
    expect(shownLineup(lineupPanel())).toEqual(draftedLineup(club.draft))
  })

  it('lists the drafted order on the shared front page', async () => {
    const season = structuredClone(kickOff)
    const rng = seededRng()
    while (season.phase === 'league' || season.phase === 'playoffs') {
      const fixture = season.phase === 'league' ? season.seasonSchedule?.[season.round] : undefined
      if (fixture && !season.worldCupDraftDone && seasonFixtureCompetition(fixture.label, season.league) === 'worldCup') declineSeasonWorldCup(season)
      else if (season.phase === 'league') playSeasonRound(season, rng)
      else playPlayoffLeg(season, rng)
    }
    mount(season)
    await waitFor(() => expect(harness.buildHeadlineCard).toHaveBeenCalled())
    const card = harness.buildHeadlineCard.mock.calls.at(-1)![0] as HeadlineCard
    expect(card.xi.map((player) => player.name)).toEqual(club.draft.picks.map((pick) => pick!.name))
  })

  it('shows the drafted slots of the call-up in the World Cup, and the club again after it', () => {
    const { season } = mount(atWorldCup(), { trace: callUp.trace, worldCupDraft: callUp.draft })
    fireEvent.click(document.querySelector<HTMLButtonElement>('.callup-box .draft-start')!)

    const drafted = callUp.draft.picks.map((pick) => pick!.name)
    expect(season().worldCupXI!.map((entry) => entry.name)).not.toEqual(drafted)
    expect(season().worldCupDrafted).toEqual(drafted)
    expect(shownLineup(lineupPanel())).toEqual(draftedLineup(callUp.draft))

    cleanup()
    mount({ ...season(), round: 0 })
    expect(shownLineup(lineupPanel())).toEqual(draftedLineup(club.draft))
  })

  it('shows the call-up of an older save as it was drafted', () => {
    mount({ ...atWorldCup(), worldCupDraftDone: true, worldCupXI: xiFromDraft(callUp.draft), worldCupTeam: kickOff.teams[kickOff.userIndex] })
    expect(shownLineup(lineupPanel())).toEqual(draftedLineup(callUp.draft))
  })
})
