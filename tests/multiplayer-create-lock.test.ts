// The launch lock on the creation of a room (supabase/functions/_shared/multiplayerCreateLock.ts):
// the table, its dates and the rule, with no server and no screen. The real router runs the rule in
// tests/multiplayer-room-behavior.test.ts, and the lobby shows it in tests/multiplayer-screen.test.tsx.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { ENGINE_VERSION_STARTS_AT_MS } from '../src/engine/engineVersion'
import { setLang } from '../src/i18n'
import { memberRoomCompetitionsText } from '../src/membershipCompetitions'
import { memberOfferOpens, multiplayerCompetitionPatronUpsellSurface, multiplayerCompetitionUpsellSurface, multiplayerCreateUpsellSurface, offerVariantFor } from '../src/membershipCopy'
import { MULTIPLAYER_ROOM_SIZES, multiplayerCompetitionRequiresMemberToCreate, multiplayerCompetitionRequiresPatronToCreate, type MultiplayerCompetition } from '../src/multiplayer'
import {
  multiplayerCreateLockTier,
  multiplayerCreateMissingTier,
  multiplayerCreatePerkTier,
  patronLockedMultiplayerCompetitions,
  setMultiplayerCreateLockNowForTests,
} from '../src/multiplayerCreateLock'
import { isPatronCallSurface } from '../src/patronOffer'
import { leaguesNewInEngineVersion } from '../supabase/functions/_shared/competitionLaunch'
import { seasonWindowAt } from '../supabase/functions/_shared/mpScoring/index'
import {
  MULTIPLAYER_CREATE_LOCKS,
  multiplayerCreateLockAt,
  multiplayerCreateLockError,
  multiplayerCreateLockedCompetitions,
  multiplayerSeasonStartMs,
  nextMultiplayerCreateLockChange,
  type MultiplayerCreateLock,
} from '../supabase/functions/_shared/multiplayerCreateLock'
import { multiplayerHostNeedsMember } from '../supabase/functions/_shared/multiplayerRoomCreate'
import { SEASON_7_DAY, SEASON_7_EVE, SEASON_8_DAY } from './season7'

const ROOT = process.cwd()
const COMPETITIONS = Object.keys(MULTIPLAYER_ROOM_SIZES) as MultiplayerCompetition[]
const SEASON_7 = Date.parse('2026-11-30T03:00:00.000Z')
const SEASON_8 = Date.parse('2026-12-21T03:00:00.000Z')
const SEASON_7_ROOMS = ['bundesliga', 'seriea', 'ligue1', 'ligamx', 'argentina', 'mls', 'sudamericana']
// The seasons around the launch: the eve and the two borders of season 7, a day in its middle, the
// two borders of season 8 and a day of it.
const LAUNCH_MOMENTS = [Date.parse(SEASON_7_EVE), SEASON_7 - 1, SEASON_7, Date.parse(SEASON_7_DAY), SEASON_8 - 1, SEASON_8, Date.parse(SEASON_8_DAY)]

const free = { isMember: false, isPatron: false }
const member = { isMember: true, isPatron: false }
const patron = { isMember: true, isPatron: true }

describe('the season calendar of the lock', () => {
  it('gives the start of a season as the settlement calendar does', () => {
    expect(multiplayerSeasonStartMs(7)).toBe(SEASON_7)
    expect(multiplayerSeasonStartMs(8)).toBe(SEASON_8)
    for (let season = 1; season <= 30; season++) {
      const start = multiplayerSeasonStartMs(season)
      expect(start, `season ${season}`).not.toBeNull()
      const window = seasonWindowAt(new Date(start as number).toISOString())
      expect(window.seasonNumber, `season ${season}`).toBe(season)
      expect(Date.parse(window.seasonStart), `season ${season}`).toBe(start)
      // The moment before belongs to the season before.
      if (season > 1) expect(seasonWindowAt(new Date((start as number) - 1).toISOString()).seasonNumber, `before season ${season}`).toBe(season - 1)
    }
  })

  it('starts season 7 at the moment engine v8 does', () => {
    // The fallback of the engine schedule (src/engine/engineVersion.ts); the database gives the same
    // moment, the start of season 7 (public.engine_version_starts_at).
    expect(multiplayerSeasonStartMs(7)).toBe(ENGINE_VERSION_STARTS_AT_MS)
  })

  it('has no season for a number that is not one', () => {
    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) expect(multiplayerSeasonStartMs(bad), String(bad)).toBeNull()
  })
})

describe('the table', () => {
  it('locks the seven competitions that arrive with season 7 until season 8, and no other', () => {
    expect(MULTIPLAYER_CREATE_LOCKS).toEqual(
      SEASON_7_ROOMS.map((competition) => ({ competition, minTier: 'patron', from: null, until: SEASON_8 })),
    )
    // The Libertadores did not arrive with season 7: it has no row (owner's decision of 2026-11-30).
    expect(MULTIPLAYER_CREATE_LOCKS.map((lock) => lock.competition)).not.toContain('libertadores')
  })

  it('names room competitions, each one once, and every competition new in engine v8', () => {
    const listed = MULTIPLAYER_CREATE_LOCKS.map((lock) => lock.competition)
    expect(new Set(listed).size).toBe(listed.length)
    for (const competition of listed) expect(COMPETITIONS, competition).toContain(competition)
    expect(listed).not.toContain('weekend')
    // A competition that arrives with the engine of season 7 is in the lock of that launch.
    for (const league of leaguesNewInEngineVersion(8)) expect(listed, league).toContain(league)
    // The undated list of the season 7 launch (an engine bundle source) names the same seven.
    expect(COMPETITIONS.filter(multiplayerCompetitionRequiresPatronToCreate).sort()).toEqual([...SEASON_7_ROOMS].sort())
  })

  it('has every date in order and none it could not read from the calendar', () => {
    for (const lock of MULTIPLAYER_CREATE_LOCKS) {
      // A null `until` would be a lock with no end: no row of the launch has one.
      expect(Number.isFinite(lock.until), lock.competition).toBe(true)
      if (lock.from !== null) expect(lock.from, lock.competition).toBeLessThan(lock.until as number)
    }
  })

  it('answers for each moment of the launch', () => {
    const at = (moment: string | number) => COMPETITIONS.filter((competition) => multiplayerCreateLockAt(competition, typeof moment === 'number' ? moment : Date.parse(moment)) !== null)
    expect(at(SEASON_7_EVE).sort()).toEqual([...SEASON_7_ROOMS].sort())
    expect(at(SEASON_7 - 1).sort()).toEqual([...SEASON_7_ROOMS].sort())
    expect(at(SEASON_7).sort()).toEqual([...SEASON_7_ROOMS].sort())
    expect(at(SEASON_7_DAY).sort()).toEqual([...SEASON_7_ROOMS].sort())
    expect(at(SEASON_8 - 1).sort()).toEqual([...SEASON_7_ROOMS].sort())
    expect(at(SEASON_8)).toEqual([])
    expect(at(SEASON_8_DAY)).toEqual([])
    expect(at('2030-01-01T00:00:00Z')).toEqual([])
    // The order the lobby names them in.
    expect(multiplayerCreateLockedCompetitions(Date.parse(SEASON_7_DAY), 'patron')).toEqual(SEASON_7_ROOMS)
    expect(multiplayerCreateLockedCompetitions(Date.parse(SEASON_7_DAY), 'member')).toEqual([])
  })

  it('never locks a competition outside the table', () => {
    const listed = new Set(MULTIPLAYER_CREATE_LOCKS.map((lock) => lock.competition))
    const moments = [0, Date.parse(SEASON_7_EVE), SEASON_7 - 1, SEASON_7, Date.parse(SEASON_7_DAY), SEASON_8 - 1, SEASON_8, Date.parse(SEASON_8_DAY), Date.parse('2099-01-01T00:00:00Z')]
    for (const competition of COMPETITIONS.filter((key) => !listed.has(key))) {
      for (const now of moments) expect(multiplayerCreateLockAt(competition, now), `${competition} at ${now}`).toBeNull()
    }
  })
})

describe('the rule, on a made-up family', () => {
  const FROM = Date.parse('2031-03-01T03:00:00Z')
  const UNTIL = Date.parse('2031-03-22T03:00:00Z')
  const made: MultiplayerCreateLock[] = [{ competition: 'copa_inventada', minTier: 'patron', from: FROM, until: UNTIL }]
  const errorAt = (now: number, account: typeof free, locks = made) => multiplayerCreateLockError(multiplayerCreateLockAt('copa_inventada', now, locks), account)

  it('an account that is not a Patrono does not create before the release, and creates from it on', () => {
    for (const account of [free, member]) {
      expect(errorAt(FROM, account)).toBe('patron-required')
      expect(errorAt(FROM + 86_400_000, account)).toBe('patron-required')
      expect(errorAt(UNTIL - 1, account)).toBe('patron-required')
      expect(errorAt(UNTIL, account)).toBeNull()
      expect(errorAt(UNTIL + 86_400_000, account)).toBeNull()
    }
  })

  it('the lock is not on before its start', () => {
    for (const account of [free, member, patron]) {
      expect(errorAt(FROM - 1, account)).toBeNull()
      expect(errorAt(0, account)).toBeNull()
    }
  })

  it('a Patrono creates at every moment', () => {
    for (const now of [FROM - 1, FROM, UNTIL - 1, UNTIL]) expect(errorAt(now, patron), String(now)).toBeNull()
  })

  it('a Patrono clock without an active membership is not a Patrono', () => {
    expect(errorAt(FROM, { isMember: false, isPatron: true })).toBe('patron-required')
  })

  it('a row without a start is on from the beginning, and a row without an end never releases', () => {
    const open: MultiplayerCreateLock[] = [{ competition: 'copa_inventada', minTier: 'patron', from: null, until: UNTIL }]
    expect(errorAt(0, member, open)).toBe('patron-required')
    expect(errorAt(UNTIL, member, open)).toBeNull()
    const endless: MultiplayerCreateLock[] = [{ competition: 'copa_inventada', minTier: 'patron', from: FROM, until: null }]
    expect(errorAt(FROM - 1, member, endless)).toBeNull()
    expect(errorAt(Date.parse('2099-01-01T00:00:00Z'), member, endless)).toBe('patron-required')
  })

  it('a member tier asks for a membership, with the error of the member rooms', () => {
    const forMembers: MultiplayerCreateLock[] = [{ competition: 'copa_inventada', minTier: 'member', from: FROM, until: UNTIL }]
    expect(errorAt(FROM, free, forMembers)).toBe('member-required')
    expect(errorAt(FROM, member, forMembers)).toBeNull()
    expect(errorAt(FROM, patron, forMembers)).toBeNull()
    expect(errorAt(UNTIL, free, forMembers)).toBeNull()
  })

  it('two rows of one competition: the higher tier holds while both are on', () => {
    const both: MultiplayerCreateLock[] = [
      { competition: 'copa_inventada', minTier: 'member', from: FROM, until: null },
      { competition: 'copa_inventada', minTier: 'patron', from: FROM, until: UNTIL },
    ]
    expect(errorAt(FROM, member, both)).toBe('patron-required')
    expect(errorAt(UNTIL, member, both)).toBeNull()
    expect(errorAt(UNTIL, free, both)).toBe('member-required')
    expect(multiplayerCreateLockedCompetitions(FROM, 'patron', both)).toEqual(['copa_inventada'])
    expect(multiplayerCreateLockedCompetitions(UNTIL, 'member', both)).toEqual(['copa_inventada'])
  })

  it('locks only its own competition, and nothing that is not the id of one', () => {
    expect(multiplayerCreateLockAt('libertadores', FROM, made)).toBeNull()
    expect(multiplayerCreateLockAt('copa_inventada ', FROM, made)).toBeNull()
    expect(multiplayerCreateLockAt('COPA_INVENTADA', FROM, made)).toBeNull()
    for (const bad of [null, undefined, 7, {}, ['copa_inventada']]) expect(multiplayerCreateLockAt(bad, FROM, made)).toBeNull()
  })

  it('an empty table locks nothing: every room is created as today', () => {
    for (const competition of [...COMPETITIONS, 'copa_inventada']) {
      for (const now of [0, Date.parse(SEASON_7_EVE), Date.parse(SEASON_7_DAY), Date.parse(SEASON_8_DAY), FROM]) {
        expect(multiplayerCreateLockAt(competition, now, []), `${competition} at ${now}`).toBeNull()
        for (const account of [free, member, patron]) expect(multiplayerCreateLockError(multiplayerCreateLockAt(competition, now, []), account)).toBeNull()
      }
    }
    expect(multiplayerCreateLockedCompetitions(FROM, 'patron', [])).toEqual([])
    expect(nextMultiplayerCreateLockChange(0, [])).toBeNull()
  })

  it('tells the screen when the next lock starts or ends', () => {
    expect(nextMultiplayerCreateLockChange(FROM - 1, made)).toBe(FROM)
    expect(nextMultiplayerCreateLockChange(FROM, made)).toBe(UNTIL)
    expect(nextMultiplayerCreateLockChange(UNTIL, made)).toBeNull()
    // The real table: no lock starts with season 7 (its rows are on from the first room), and
    // season 8 ends them all.
    expect(nextMultiplayerCreateLockChange(Date.parse(SEASON_7_EVE))).toBe(SEASON_8)
    expect(nextMultiplayerCreateLockChange(SEASON_7 - 1)).toBe(SEASON_8)
    expect(nextMultiplayerCreateLockChange(Date.parse(SEASON_7_DAY))).toBe(SEASON_8)
    expect(nextMultiplayerCreateLockChange(Date.parse(SEASON_8_DAY))).toBeNull()
  })
})

describe('the lock of the lobby', () => {
  afterEach(() => setMultiplayerCreateLockNowForTests(null))

  it('reads the table at the moment of the screen', () => {
    setMultiplayerCreateLockNowForTests(Date.parse(SEASON_7_EVE))
    expect(multiplayerCreateLockTier('libertadores')).toBeNull()
    expect(multiplayerCreateLockTier('bundesliga')).toBe('patron')
    expect(patronLockedMultiplayerCompetitions()).toEqual(SEASON_7_ROOMS)
    setMultiplayerCreateLockNowForTests(Date.parse(SEASON_7_DAY))
    expect(multiplayerCreateLockTier('libertadores')).toBeNull()
    expect(multiplayerCreateLockTier('bundesliga')).toBe('patron')
    expect(multiplayerCreateLockTier('champions')).toBeNull()
    expect(patronLockedMultiplayerCompetitions()).toEqual(SEASON_7_ROOMS)
    setMultiplayerCreateLockNowForTests(Date.parse(SEASON_8_DAY))
    for (const competition of COMPETITIONS) expect(multiplayerCreateLockTier(competition), competition).toBeNull()
    expect(patronLockedMultiplayerCompetitions()).toEqual([])
  })

  it('sends a Patrono lock to the membership page, never to the in-place member offer', () => {
    for (const lock of MULTIPLAYER_CREATE_LOCKS) {
      const competition = lock.competition as MultiplayerCompetition
      const surface = multiplayerCompetitionPatronUpsellSurface(competition)
      expect(memberOfferOpens(surface, { paid: false, onMembershipPage: false }), surface).toBe(false)
      expect(memberOfferOpens(surface, { paid: true, onMembershipPage: false }), surface).toBe(false)
      expect(offerVariantFor(surface).key, surface).toBe('default')
    }
    // The Libertadores has an in-place member offer of its own, which sells the membership: a member
    // creates the room, so its lock is the member one in every season and sends that surface.
    expect(memberOfferOpens(multiplayerCompetitionUpsellSurface('libertadores'), { paid: false, onMembershipPage: false })).toBe(true)
    for (const now of LAUNCH_MOMENTS) {
      const tier = multiplayerCreateMissingTier('libertadores', { paid: false, patron: false }, now)
      expect(tier, String(now)).toBe('member')
      expect(multiplayerCreateUpsellSurface('libertadores', tier as 'member'), String(now)).toBe('multiplayer_libertadores')
    }
    // Every Patrono lock is a call for the Patrono tier: the plans page opens on its Patrono section
    // (isPatronCallSurface). A surface without the prefix left a member on the top of that page,
    // over the "you are a member" card.
    expect(MULTIPLAYER_CREATE_LOCKS.map((lock) => lock.competition)).toEqual(SEASON_7_ROOMS)
    for (const lock of MULTIPLAYER_CREATE_LOCKS) {
      const competition = lock.competition as MultiplayerCompetition
      const surface = multiplayerCompetitionPatronUpsellSurface(competition)
      expect(surface).toBe(`patron_multiplayer_${competition}`)
      expect(isPatronCallSurface(surface), surface).toBe(true)
      expect(multiplayerCreateUpsellSurface(competition, 'patron')).toBe(surface)
      // The surface of the member list is another one, and never a call for the Patrono tier.
      expect(multiplayerCreateUpsellSurface(competition, 'member')).toBe(multiplayerCompetitionUpsellSurface(competition))
      expect(isPatronCallSurface(multiplayerCompetitionUpsellSurface(competition)), competition).toBe(false)
    }
  })

  it('names the tier an account lacks exactly when the server refuses the creation', () => {
    const FREE = { paid: false, patron: false }
    const MEMBER = { paid: true, patron: false }
    const PATRON = { paid: true, patron: true }
    for (const now of LAUNCH_MOMENTS) {
      const moment = new Date(now).toISOString()
      for (const competition of COMPETITIONS) {
        for (const account of [FREE, MEMBER, PATRON]) {
          // createRoom refuses by the member list and by the lock; the lobby names the Patrono lock first.
          const lockError = multiplayerCreateLockError(multiplayerCreateLockAt(competition, now), { isMember: account.paid, isPatron: account.patron })
          const memberError = multiplayerCompetitionRequiresMemberToCreate(competition) && !account.paid
          const tier = multiplayerCreateMissingTier(competition, account, now)
          expect(tier !== null, `${moment}/${competition}/${JSON.stringify(account)}`).toBe(lockError !== null || memberError)
          expect(tier === 'patron', `${moment}/${competition}/${JSON.stringify(account)}`).toBe(lockError === 'patron-required')
        }
        // A Patrono creates every room at every moment.
        expect(multiplayerCreateMissingTier(competition, PATRON, now), competition).toBeNull()
      }
    }
    const season7 = Date.parse(SEASON_7_DAY)
    expect(multiplayerCreateMissingTier('libertadores', FREE, season7)).toBe('member')
    expect(multiplayerCreateMissingTier('libertadores', MEMBER, season7)).toBeNull()
    expect(multiplayerCreateMissingTier('bundesliga', MEMBER, season7)).toBe('patron')
    expect(multiplayerCreateMissingTier('champions', FREE, season7)).toBe('member')
    expect(multiplayerCreateMissingTier('champions', MEMBER, season7)).toBeNull()
    expect(multiplayerCreateMissingTier('worldcup', FREE, season7)).toBeNull()
    expect(multiplayerCreateMissingTier('libertadores', FREE, Date.parse(SEASON_7_EVE))).toBe('member')
    expect(multiplayerCreateMissingTier('libertadores', MEMBER, Date.parse(SEASON_8_DAY))).toBeNull()
    expect(multiplayerCreateMissingTier('bundesliga', FREE, Date.parse(SEASON_8_DAY))).toBeNull()
  })

  it('marks a chip of the Home and a page of the Passport for a free player only, with the surface of the lock', () => {
    for (const moment of [SEASON_7_EVE, SEASON_7_DAY, SEASON_8_DAY]) {
      const now = Date.parse(moment)
      for (const competition of COMPETITIONS) {
        expect(multiplayerCreatePerkTier(competition, true, now), `${moment}/${competition}`).toBeNull()
        expect(multiplayerCreatePerkTier(competition, false, now), `${moment}/${competition}`)
          .toBe(multiplayerCreateMissingTier(competition, { paid: false, patron: false }, now))
      }
    }
    setMultiplayerCreateLockNowForTests(Date.parse(SEASON_7_DAY))
    expect(multiplayerCreatePerkTier('libertadores', false)).toBe('member')
    expect(multiplayerCreatePerkTier('sudamericana', false)).toBe('patron')
    expect(multiplayerCreateUpsellSurface('libertadores', 'member')).toBe('multiplayer_libertadores')
    expect(multiplayerCreateUpsellSurface('sudamericana', 'patron')).toBe('patron_multiplayer_sudamericana')
    expect(multiplayerCreateUpsellSurface('sudamericana', 'member')).toBe('multiplayer_sudamericana')
    expect(multiplayerCreateUpsellSurface('champions', 'member')).toBe('multiplayer_champions')
  })

  it('after the release the competition follows the member list, which the lock never changed', () => {
    expect(COMPETITIONS.filter(multiplayerCompetitionRequiresMemberToCreate)).toEqual(['brasileirao2026', 'champions', 'libertadores', 'euro', 'copaamerica', 'clubworldcup', 'sudamericana'])
  })
})

// Owner's decision of 2026-11-30: the Libertadores is a member competition in the rooms, in season
// 7 too. The launch lock of season 7 asked for a Patrono; the row is gone and the member rule, which
// the lock never changed, is its only gate.
describe('the Libertadores: a member creates its room in every season', () => {
  const FREE = { paid: false, patron: false }
  const MEMBER = { paid: true, patron: false }
  const PATRON = { paid: true, patron: true }
  // What createRoom of multiplayer-room answers for a custom room: the member rule, then the lock.
  const serverRefusal = (competition: string, now: number, account: typeof free) => {
    if (multiplayerHostNeedsMember(competition as never) && !account.isMember) return 'member-required'
    return multiplayerCreateLockError(multiplayerCreateLockAt(competition, now), account)
  }

  it('in the middle of season 7 a free account does not create it, a member and a Patrono do', () => {
    const now = Date.parse(SEASON_7_DAY)
    expect(seasonWindowAt(SEASON_7_DAY).seasonNumber).toBe(7)
    expect(multiplayerCreateLockAt('libertadores', now)).toBeNull()
    // The server.
    expect(serverRefusal('libertadores', now, free)).toBe('member-required')
    expect(serverRefusal('libertadores', now, member)).toBeNull()
    expect(serverRefusal('libertadores', now, patron)).toBeNull()
    // The lobby, the chip of the Home and the page of the Passport.
    expect(multiplayerCreateMissingTier('libertadores', FREE, now)).toBe('member')
    expect(multiplayerCreateMissingTier('libertadores', MEMBER, now)).toBeNull()
    expect(multiplayerCreateMissingTier('libertadores', PATRON, now)).toBeNull()
    expect(multiplayerCreatePerkTier('libertadores', false, now)).toBe('member')
    expect(multiplayerCreatePerkTier('libertadores', true, now)).toBeNull()
  })

  it('answers the same before, at and after the borders of seasons 7 and 8', () => {
    for (const now of LAUNCH_MOMENTS) {
      const moment = new Date(now).toISOString()
      expect(multiplayerCreateLockAt('libertadores', now), moment).toBeNull()
      expect(serverRefusal('libertadores', now, free), moment).toBe('member-required')
      expect(serverRefusal('libertadores', now, member), moment).toBeNull()
      expect(serverRefusal('libertadores', now, patron), moment).toBeNull()
      expect(multiplayerCreateMissingTier('libertadores', FREE, now), moment).toBe('member')
      expect(multiplayerCreateMissingTier('libertadores', MEMBER, now), moment).toBeNull()
      expect(multiplayerCreateMissingTier('libertadores', PATRON, now), moment).toBeNull()
    }
  })

  it('leaves the other competitions as they were: the seven of season 7 are still Patrono rooms until season 8', () => {
    for (const now of LAUNCH_MOMENTS) {
      const moment = new Date(now).toISOString()
      const locked = now < SEASON_8
      for (const competition of SEASON_7_ROOMS) {
        expect(serverRefusal(competition, now, member), `${moment}/${competition}`).toBe(locked ? 'patron-required' : null)
        expect(serverRefusal(competition, now, patron), `${moment}/${competition}`).toBeNull()
        expect(multiplayerCreateMissingTier(competition as MultiplayerCompetition, MEMBER, now), `${moment}/${competition}`).toBe(locked ? 'patron' : null)
      }
      // The Copa Sudamericana is a member room under its lock; the six leagues are free rooms.
      expect(serverRefusal('sudamericana', now, free), moment).toBe('member-required')
      expect(serverRefusal('bundesliga', now, free), moment).toBe(locked ? 'patron-required' : null)
      // The other member rooms and the free rooms never had a lock.
      for (const competition of ['champions', 'euro', 'copaamerica', 'clubworldcup', 'brasileirao2026']) {
        expect(serverRefusal(competition, now, free), `${moment}/${competition}`).toBe('member-required')
        expect(serverRefusal(competition, now, member), `${moment}/${competition}`).toBeNull()
      }
      for (const competition of ['worldcup', 'brasileirao', 'english']) {
        expect(serverRefusal(competition, now, free), `${moment}/${competition}`).toBeNull()
      }
    }
  })

  it('no lock holds a room a selling text promises to a member', () => {
    // src/membershipCompetitions.ts (memberRoomCompetitionsText) names these rooms with no date,
    // and the CTA winback email two of them (tests/email-templates.test.ts). A row that locks one
    // of them makes those texts false: change the texts with the row.
    const promised = ['champions', 'libertadores', 'euro', 'clubworldcup', 'copaamerica']
    for (const competition of promised) {
      expect(multiplayerCompetitionRequiresMemberToCreate(competition as MultiplayerCompetition), competition).toBe(true)
      expect(MULTIPLAYER_CREATE_LOCKS.some((lock) => lock.competition === competition), competition).toBe(false)
    }
    setMultiplayerCreateLockNowForTests(Date.parse(SEASON_7_DAY))
    setLang('pt')
    expect(memberRoomCompetitionsText()).toBe('Champions, Libertadores, Euro, Mundial de Clubes e Copa América')
    setMultiplayerCreateLockNowForTests(null)
  })
})

describe('where the rule is asked', () => {
  const roomFunction = readFileSync(join(ROOT, 'supabase/functions/multiplayer-room/index.ts'), 'utf8')
  const lobby = readFileSync(join(ROOT, 'src/screens/Multiplayer.tsx'), 'utf8')
  const createRoom = roomFunction.slice(roomFunction.indexOf('async function createRoom'), roomFunction.indexOf('async function fillCpuSeats'))

  it('the server asks once, at the creation, with its own clock and the profile it read', () => {
    expect(createRoom.length).toBeGreaterThan(500)
    expect(roomFunction.match(/multiplayerCreateLockAt\(/g)).toHaveLength(1)
    expect(roomFunction.match(/multiplayerCreateLockError\(/g)).toHaveLength(1)
    expect(createRoom).toContain('const createLockError = dailyChallenge ? null : multiplayerCreateLockError(multiplayerCreateLockAt(competition, Date.now()), identity)')
    // The lock is a rule of a room someone creates. A lobby of the "Jogar agora" queue has no
    // creator (options.quickPlay comes from enterQuickRoom alone, never from the request), so the
    // queue opens a lobby of a locked competition for an entrant of any tier.
    expect(createRoom).toContain('if (createLockError && !quickPlay) throw new Error(createLockError)')
    expect(createRoom).toContain('const quickPlay = options.quickPlay ?? null')
    expect(roomFunction.match(/createRoom\(admin, [^\n]*quickPlay: /g)).toHaveLength(1)
    // Before any write: the lock answers ahead of the idempotent lookup, the limit and the insert.
    const lockAt = createRoom.indexOf('if (createLockError && !quickPlay) throw')
    for (const later of ['requestRoom(admin', 'assertCanCreateRoom(admin', ".insert({"]) {
      expect(createRoom.indexOf(later), later).toBeGreaterThan(lockAt)
    }
    // The identity is the profile of the session, read by the function.
    expect(createRoom.indexOf('const identity = await multiplayerIdentity(admin, user, body.displayName)')).toBeGreaterThan(0)
    expect(createRoom.indexOf('const identity = await multiplayerIdentity(admin, user, body.displayName)')).toBeLessThan(lockAt)
  })

  it('neither side asks the undated list of the season 7 launch', () => {
    expect(roomFunction).not.toContain('multiplayerCompetitionRequiresPatronToCreate')
    expect(lobby).not.toContain('multiplayerCompetitionRequiresPatronToCreate')
    // The lobby asks the tier the account lacks, which reads the dated table (multiplayerCreateMissingTier).
    expect(lobby).toContain('const createMissingTier = multiplayerCreateMissingTier(competition, auth)')
    expect(lobby).toContain("const createCompetitionPatronLocked = createMissingTier === 'patron'")
    const clientLock = readFileSync(join(ROOT, 'src/multiplayerCreateLock.ts'), 'utf8')
    expect(clientLock).not.toContain('multiplayerCompetitionRequiresPatronToCreate')
    expect(clientLock).toContain("if (lockTier === 'patron' && !viewer.patron) return 'patron'")
  })
})
