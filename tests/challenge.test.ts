import { describe, it, expect } from 'vitest'
import {
  makeChallenge, encodeChallenge, decodeChallenge, challengeFromSearch, hasChallengeParam,
  type ChallengePayload,
} from '../src/engine/challenge'
import { getPool, loadPool } from '../src/data/squads'
import { buildSeasonFromConfig, buildUserTeam, draftPoolForConfig, requiredPoolsFor } from '../src/engine/dailyReplay'
import { potPicksFor } from '../src/engine/draft'
import { ENGINE_VERSION, SUPPORTED_ENGINE_VERSIONS } from '../src/engine/engineVersion'
import { LEAGUES, starsAllowedFor } from '../src/engine/leagues'
import { mulberry32 } from '../src/engine/rng'
import { modesForLeague, type League } from '../src/engine/sim'
import { draftXI } from './harness'

const sample = (over: Partial<ChallengePayload> = {}): ChallengePayload =>
  makeChallenge({
    league: 'wc2026', mode: 'worldcup', seed: 123456, daily: 7, stars: false,
    team: 'SELEÇÃO CRAQUE', pts: 21, w: 7, d: 0, l: 1, gd: 11, pos: 0, star: 'Garrincha',
    ...over,
  })

describe('challenge encode/decode', () => {
  it('round-trips a payload losslessly', () => {
    const p = sample()
    const decoded = decodeChallenge(encodeChallenge(p))
    expect(decoded).toEqual(p)
  })

  it('survives accented team names (Unicode-safe base64url)', () => {
    const p = sample({ team: 'Grêmio Açaí Münster — ção' })
    expect(decodeChallenge(encodeChallenge(p))?.team).toBe('Grêmio Açaí Münster — ção')
  })

  it('gives the same id for the same result (deterministic)', () => {
    expect(sample().id).toBe(sample().id)
    expect(sample({ pts: 20 }).id).not.toBe(sample({ pts: 21 }).id)
  })

  it('produces a URL-safe, reasonably small token', () => {
    const enc = encodeChallenge(sample())
    expect(enc).toMatch(/^[A-Za-z0-9_-]+$/) // base64url, no +/= or spaces
    expect(enc.length).toBeLessThan(400)
  })

  it('returns null for malformed / unknown / empty input (never throws)', () => {
    expect(decodeChallenge(null)).toBeNull()
    expect(decodeChallenge('')).toBeNull()
    expect(decodeChallenge('not-base64-$$$')).toBeNull()
    expect(decodeChallenge('YWJjZGVm')).toBeNull() // valid base64 "abcdef" but not JSON
    expect(decodeChallenge(encodeChallenge({ ...sample(), v: 999 }))).toBeNull() // wrong version
    expect(decodeChallenge(btoa('{"v":1}').replace(/=+$/, ''))).toBeNull() // missing fields
  })

  it('rejects league/mode combinations that the game cannot start', () => {
    expect(decodeChallenge(encodeChallenge(sample({ league: 'english', mode: 'worldcup' })))).toBeNull()
    expect(decodeChallenge(encodeChallenge(sample({ league: 'wc2026', mode: 'roundRobin' })))).toBeNull()
  })

  it('bounds untrusted token, result and display fields', () => {
    const raw = (fields: (string | number)[]) =>
      btoa(fields.join('|')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
    const valid = [1, 4, 4, 123456, 7, 0, 7, 0, 1, 11, 0, 'Brazil', 'Garrincha']

    expect(decodeChallenge('a'.repeat(2_049))).toBeNull()
    expect(decodeChallenge(raw(valid.with(5, 2)))).toBeNull() // stars is strictly 0/1
    expect(decodeChallenge(raw(valid.with(3, '')))).toBeNull()
    expect(decodeChallenge(raw(valid.with(6, 9)))).toBeNull() // World Cup has at most 8 games
    expect(decodeChallenge(raw(valid.with(7, -1)))).toBeNull()
    expect(decodeChallenge(raw(valid.with(8, 0.5)))).toBeNull()
    expect(decodeChallenge(raw(valid.with(9, 1_000)))).toBeNull()
    expect(decodeChallenge(raw(valid.with(10, 49)))).toBeNull()
    expect(decodeChallenge(raw(valid.with(4, 10_000_001)))).toBeNull()
    expect(decodeChallenge(raw(valid.with(11, 'x'.repeat(81))))).toBeNull()
    expect(decodeChallenge(raw(valid.with(12, 'bad\u0000name')))).toBeNull()
  })

  it('keeps the full 69-match English Season result representable', () => {
    const payload = sample({ league: 'english', mode: 'season', w: 69, d: 0, l: 0, pts: 207 })
    expect(decodeChallenge(encodeChallenge(payload))).toEqual(payload)
  })

  it('keeps a 15-match Copa Sudamericana campaign (the play-off path) representable', () => {
    const payload = sample({ league: 'sudamericana', mode: 'sudamericana', w: 12, d: 2, l: 1, pts: 38 })
    expect(decodeChallenge(encodeChallenge(payload))).toEqual(payload)
    const tooLong = sample({ league: 'sudamericana', mode: 'sudamericana', w: 13, d: 2, l: 1, pts: 41 })
    expect(decodeChallenge(encodeChallenge(tooLong))).toBeNull()
  })
})

describe('challenge engine version stamp', () => {
  const raw = (fields: (string | number)[]) =>
    btoa(fields.join('|')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  const legacyFields = [1, 4, 4, 123456, 7, 0, 7, 0, 1, 11, 0, 'Brazil', 'Garrincha']

  it('stamps new links with the current engine version', () => {
    expect(sample().engineV).toBe(ENGINE_VERSION)
    expect(decodeChallenge(encodeChallenge(sample()))?.engineV).toBe(ENGINE_VERSION)
  })

  it('keeps pre-stamp 13-field links valid and marks them as engine 1', () => {
    const decoded = decodeChallenge(raw(legacyFields))
    expect(decoded).not.toBeNull()
    expect(decoded?.engineV).toBe(1)
    expect(decoded?.seed).toBe(123456)
    expect(decoded?.team).toBe('Brazil')
  })

  it('bounds the appended engine version field', () => {
    expect(decodeChallenge(raw([...legacyFields, 1]))?.engineV).toBe(1)
    expect(decodeChallenge(raw([...legacyFields, 0]))).toBeNull()
    expect(decodeChallenge(raw([...legacyFields, -1]))).toBeNull()
    expect(decodeChallenge(raw([...legacyFields, 'x']))).toBeNull()
    expect(decodeChallenge(raw([...legacyFields, 10_001]))).toBeNull()
    expect(decodeChallenge(raw([...legacyFields, 2, 2]))).toBeNull() // 15 fields is not a known shape
  })
})

// Stars exists only where the league table says so (starsAllowedFor: the rule of the Home picker and
// of the Daily roll). A link edited by hand to carry Stars in another pool is a broken link.
describe('challenge Stars rule', () => {
  const PAIRS = (Object.keys(LEAGUES) as League[]).flatMap((league) => modesForLeague(league).map((mode) => ({ league, mode })))
  const WITH_STARS = PAIRS.filter(({ league }) => starsAllowedFor(league))
  const WITHOUT_STARS = PAIRS.filter(({ league }) => !starsAllowedFor(league))
  const token = (over: Partial<ChallengePayload>) => encodeChallenge(sample({ daily: undefined, w: 1, d: 0, l: 0, gd: 1, pts: 3, ...over }))

  it('refuses a Brasileirão 2026 link with Stars', () => {
    expect(decodeChallenge(token({ league: 'brasileirao2026', mode: 'roundRobin', stars: true }))).toBeNull()
  })

  it('refuses a 2026 World Cup link with Stars', () => {
    expect(decodeChallenge(token({ league: 'wc2026', mode: 'worldcup', stars: true }))).toBeNull()
  })

  it('refuses it in the query string too, under either key', () => {
    const encoded = token({ league: 'brasileirao2026', mode: 'roundRobin', stars: true })
    expect(challengeFromSearch(`?desafio=${encoded}`)).toBeNull()
    expect(challengeFromSearch(`?challenge=${encoded}`)).toBeNull()
    expect(hasChallengeParam(`?desafio=${encoded}`)).toBe(true) // still a challenge URL: it opens the not-found card
  })

  it('keeps the two 2026 pools as the only ones without Stars', () => {
    expect(WITHOUT_STARS).toEqual([
      { league: 'brasileirao2026', mode: 'roundRobin' },
      { league: 'wc2026', mode: 'worldcup' },
    ])
  })

  it('keeps decoding the same links without Stars', () => {
    for (const { league, mode } of WITHOUT_STARS) {
      const payload = sample({ daily: undefined, w: 1, d: 0, l: 0, gd: 1, pts: 3, league, mode, stars: false })
      expect(decodeChallenge(encodeChallenge(payload)), `${league}/${mode}`).toEqual(payload)
    }
  })

  it('keeps decoding a Stars link of every league and mode that has Stars, and the same link without it', () => {
    expect(WITH_STARS.length).toBeGreaterThan(15)
    for (const { league, mode } of WITH_STARS) {
      for (const stars of [true, false]) {
        const payload = sample({ daily: undefined, w: 1, d: 0, l: 0, gd: 1, pts: 3, league, mode, stars })
        expect(decodeChallenge(encodeChallenge(payload)), `${league}/${mode} stars=${stars}`).toEqual(payload)
      }
    }
  })

  // What the rule protects: accepting a challenge drafts and then builds the season. Every Stars
  // link the decoder lets through must get that far, in each engine version a link can replay.
  it('builds the season of every Stars link it accepts', async () => {
    for (const engineVersion of SUPPORTED_ENGINE_VERSIONS) {
      const pools = { pool: (league: League, isCup: boolean) => getPool(league, isCup, engineVersion), engineVersion }
      for (const { league, mode } of WITH_STARS) {
        const decoded = decodeChallenge(token({ league, mode, stars: true, engineV: engineVersion }))!
        const cfg = {
          league: decoded.league, mode: decoded.mode, formationId: '4-3-3', style: 'balanced' as const,
          teamName: 'Stars', encyclopedia: false, manager: false, stars: decoded.stars === true,
        }
        expect(cfg.stars, `${league}/${mode}`).toBe(true)
        for (const { league: poolLeague, isCup } of requiredPoolsFor(cfg)) await loadPool(poolLeague, isCup, engineVersion)
        for (let seed = 0; seed < 3; seed++) {
          const where = `v${engineVersion} ${league}/${mode} seed ${seed}`
          const xi = draftXI(draftPoolForConfig(cfg, pools), mulberry32(seed * 9 + 3), true, potPicksFor(mode))
          expect(xi, `${where}: draft`).toHaveLength(11)
          expect(() => buildSeasonFromConfig(cfg, buildUserTeam(cfg, xi), xi, mulberry32(seed * 7 + 11), null, pools), where).not.toThrow()
        }
      }
    }
  }, 60_000)
})

describe('challenge query parsing', () => {
  it('reads ?challenge= and ?desafio= (either key)', () => {
    const enc = encodeChallenge(sample())
    expect(challengeFromSearch(`?challenge=${enc}`)?.seed).toBe(123456)
    expect(challengeFromSearch(`?desafio=${enc}`)?.seed).toBe(123456)
    expect(hasChallengeParam(`?challenge=${enc}`)).toBe(true)
    expect(hasChallengeParam(`?desafio=${enc}`)).toBe(true)
    expect(hasChallengeParam('?play=world-cup')).toBe(false)
  })

  it('a broken token in the query yields null, not a throw', () => {
    expect(challengeFromSearch('?challenge=@@@broken@@@')).toBeNull()
  })
})
