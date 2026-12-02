// @vitest-environment jsdom
import './dom-setup'
import { describe, expect, it } from 'vitest'
import {
  byCode, challengeFromSearch, decodeChallenge, encodeChallenge, makeChallenge, type ChallengePayload,
} from '../src/engine/challenge'
import { eligibleSlotsFor, isDraftDone, pickPlayer, type DraftState } from '../src/engine/draft'
import { playGroupRound, playPlayoffLeg, type SeasonState } from '../src/engine/season'
import { modesForLeague, type League, type Mode } from '../src/engine/sim'
import { buildSeasonFlow, buildUserTeam, startDraftFlow, xiFromDraft } from '../src/gameFlow'
import { ALL_LEAGUES, usesGroupStage } from '../src/gameModes'
import { challengeShareUrl } from '../src/share'
import type { GameConfig } from '../src/screens/Home'

// "Challenge a friend" in every format with a group stage: the result becomes a link, the link
// opens, and the friend replays the same draft deal and the same group draw to the final whistle.
// Copa America and the Club World Cup had no wire code in src/engine/challenge.ts, so their links
// encoded as -1 and opened on the "broken link" card.

const PAIRS = ALL_LEAGUES.flatMap((league) => modesForLeague(league).map((mode) => ({ league, mode })))
const GROUP_PAIRS = PAIRS.filter(({ mode }) => usesGroupStage(mode))

const b64url = (fields: (string | number)[]) =>
  btoa(fields.join('|')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

function configFor(league: League, mode: Mode, seed: number, challenge?: ChallengePayload): GameConfig {
  return {
    league, mode, formationId: '4-3-3', style: 'balanced', teamName: '',
    encyclopedia: false, manager: false, stars: challenge?.stars ?? false, seed,
    ...(challenge ? { challenge: true, challengeOrigin: challenge } : {}),
  }
}

// Greedy auto-draft on the real draft state: always the best eligible player.
function finishDraft(draft: DraftState): DraftState {
  let state = draft
  for (let guard = 0; !isDraftDone(state) && guard < 60; guard++) {
    const candidates = state.current.players
      .map((player) => ({ player, slots: eligibleSlotsFor(player, state) }))
      .filter((candidate) => candidate.slots.length > 0)
      .sort((a, b) => b.player.overall - a.player.overall)
    if (!candidates.length) break
    state = pickPlayer(state, candidates[0].player, candidates[0].slots[0])
  }
  expect(isDraftDone(state)).toBe(true)
  return state
}

const groupDraw = (s: SeasonState) => s.groups!.groups.map((group) => group.teams.map((team) => s.teams[team].name))

// The same path App.tsx drives: startDraftFlow -> draft -> buildSeasonFlow -> play every match.
async function playCampaign(cfg: GameConfig) {
  const started = await startDraftFlow(cfg, false)
  const firstDeal = started.draft!.current.id
  const draft = finishDraft(started.draft!)
  const xi = xiFromDraft(draft)
  const { season: s, liveRng } = await buildSeasonFlow(cfg, buildUserTeam(cfg, xi), xi, started.rng)
  expect(s.groups).toBeDefined()
  const draw = groupDraw(s)
  const rng = liveRng ?? started.rng
  for (let guard = 0; s.phase === 'league' && guard < 40; guard++) playGroupRound(s, rng)
  for (let guard = 0; s.phase === 'playoffs' && guard < 40; guard++) playPlayoffLeg(s, rng)
  expect(['champion', 'eliminated', 'failed']).toContain(s.phase) // 'failed' = out in the groups
  return { s, firstDeal, draw, picks: draft.picks.map((pick) => pick?.name) }
}

function challengeFrom(s: SeasonState, cfg: GameConfig): ChallengePayload {
  const user = s.history.map((m) => (m.home ? [m.score.homeGoals, m.score.awayGoals] : [m.score.awayGoals, m.score.homeGoals]))
  const w = user.filter(([gf, ga]) => gf > ga).length
  const d = user.filter(([gf, ga]) => gf === ga).length
  const l = user.length - w - d
  const gd = user.reduce((acc, [gf, ga]) => acc + gf - ga, 0)
  return makeChallenge({
    league: s.league, mode: s.mode, seed: cfg.seed!, stars: cfg.stars,
    team: 'Group XI', pts: w * 3 + d, w, d, l, gd, pos: 0,
  })
}

describe('friend challenge links', () => {
  it('cover every group-stage format, Copa America and the Club World Cup included', () => {
    expect(GROUP_PAIRS.map(({ mode }) => mode)).toEqual(expect.arrayContaining(['copaamerica', 'clubworldcup']))
  })

  it.each(PAIRS)('round-trip a $league/$mode result', ({ league, mode }) => {
    const payload = makeChallenge({ league, mode, seed: 99, stars: false, team: 'XI', pts: 4, w: 1, d: 1, l: 1, gd: 0, pos: 0 })
    expect(decodeChallenge(encodeChallenge(payload))).toEqual(payload)
  })

  it('keep the wire codes of links already shared', () => {
    const legacy = (league: number, mode: number) =>
      decodeChallenge(b64url([1, league, mode, 123, 0, 0, 1, 0, 1, 0, 0, 'XI', '', 1]))
    expect(legacy(4, 4)).toMatchObject({ league: 'wc2026', mode: 'worldcup' })
    expect(legacy(3, 4)).toMatchObject({ league: 'selecoes', mode: 'worldcup' })
    expect(legacy(5, 6)).toMatchObject({ league: 'libertadores', mode: 'libertadores' })
    expect(legacy(6, 7)).toMatchObject({ league: 'champions', mode: 'champions' })
    expect(legacy(7, 8)).toMatchObject({ league: 'euro', mode: 'euro' })
    expect(legacy(2, 5)).toMatchObject({ league: 'english', mode: 'season' })
    expect(legacy(8, 9)).toMatchObject({ league: 'copaamerica', mode: 'copaamerica' })
    expect(legacy(9, 10)).toMatchObject({ league: 'clubworldcup', mode: 'clubworldcup' })
  })

  it('reject a wire code shared by two leagues or modes', () => {
    // The real records load (this module imported them); an injected duplicate must not.
    expect(byCode({ a: 0, b: 1, c: 2 })).toEqual(['a', 'b', 'c'])
    expect(() => byCode({ brasileirao: 0, english: 2, copaamerica: 2 })).toThrow(/code 2 is used by both "english" and "copaamerica"/)
    expect(() => byCode({ worldcup: 4, clubworldcup: 4 })).toThrow(/used by both/)
    expect(() => byCode({ euro: -1 })).toThrow(/non-negative integer/)
    expect(() => byCode({ euro: 1.5 })).toThrow(/non-negative integer/)
    // Every league and every mode still maps to its own code: no two decode to the same pair.
    const tokens = PAIRS.map(({ league, mode }) => encodeChallenge(makeChallenge({
      league, mode, seed: 1, team: 'X', pts: 0, w: 0, d: 0, l: 0, gd: 0, pos: 0,
    })))
    expect(new Set(tokens).size).toBe(PAIRS.length)
    for (const [i, token] of tokens.entries()) expect(decodeChallenge(token)).toMatchObject(PAIRS[i])
  })

  it.each(GROUP_PAIRS)('are created, opened and played to the end in $league/$mode', async ({ league, mode }) => {
    // The original run, played to the end, mints the link the final screen shares.
    const originalCfg = configFor(league, mode, 4_2_4_2)
    const original = await playCampaign(originalCfg)
    const sent = challengeFrom(original.s, originalCfg)
    const url = new URL(challengeShareUrl(encodeChallenge(sent), 'pt'))
    expect(url.searchParams.has('desafio')).toBe(true)

    // The friend opens it: the same payload comes back (not the "broken link" card).
    const opened = challengeFromSearch(url.search)
    expect(opened).toEqual(sent)

    // Accepting it starts the replay with the shared seed (App.handleAcceptChallenge).
    const replay = await playCampaign(configFor(opened!.league, opened!.mode, opened!.seed, opened!))
    expect(replay.s.league).toBe(league)
    expect(replay.s.mode).toBe(mode)
    expect(replay.firstDeal).toBe(original.firstDeal)
    expect(replay.picks).toEqual(original.picks)
    expect(replay.draw).toEqual(original.draw)
    expect(replay.s.history.length).toBeGreaterThan(0)
  }, 30_000)
})
