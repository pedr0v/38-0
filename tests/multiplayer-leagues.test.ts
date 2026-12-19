import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { getLang, LANGS, setLang } from '../src/i18n'
import { memberComparison, memberHighlights, membershipCostCopy, memberPerks, patronPerks } from '../src/membershipPerks'
import {
  isValidLeagueKey,
  leagueChampionFromRow,
  leagueErrorMessage,
  leagueKeyFromInput,
  leagueNameProblem,
  leaguePatronCallLabel,
  leaguePatronRuleActive,
  leaguePatronRuleFirstDay,
  leaguePatronRuleLastOpenDay,
  leaguePublicFromRow,
  leagueStandingFromRow,
  leagueSummaryFromRow,
  MULTIPLAYER_LEAGUE_MEMBERS_PER_LEAGUE,
  MULTIPLAYER_LEAGUE_NAME_MAX,
  MULTIPLAYER_LEAGUE_NAME_MIN,
  MULTIPLAYER_LEAGUE_OPEN_PER_OWNER,
  MULTIPLAYER_LEAGUE_PATRON_RULE_STARTS_AT,
  MULTIPLAYER_LEAGUE_PATRON_SURFACE,
  MULTIPLAYER_LEAGUE_PER_MEMBER,
  normalizeLeagueKey,
} from '../src/multiplayerLeagues'
import { memberOfferOpens } from '../src/membershipCopy'
import { isPatronCallSurface } from '../src/patronOffer'

const rootDir = resolve(__dirname, '..')
const migrationsDir = resolve(rootDir, 'supabase/migrations')
const migration = readFileSync(resolve(migrationsDir, '0117_multiplayer_leagues.sql'), 'utf8')
const memberMigration = readFileSync(resolve(migrationsDir, '0128_member_leagues.sql'), 'utf8')
const PATRON_MIGRATION = '0205_patron_leagues.sql'
/** Read inside the tests that need it, so a checkout without the file fails those tests only. */
const patronMigration = (): string => readFileSync(resolve(migrationsDir, PATRON_MIGRATION), 'utf8')

// 0128 moves these three owner RPCs from the Patrono gate to the member gate.
const OWNER_RPCS = [
  { name: 'multiplayer_league_create', signature: 'multiplayer_league_create(text)' },
  { name: 'multiplayer_league_rename', signature: 'multiplayer_league_rename(text, text)' },
  { name: 'multiplayer_league_reopen', signature: 'multiplayer_league_reopen(text)' },
] as const

/** One `create or replace function` statement, from its first line to its closing `$$;`. */
function functionSource(sql: string, name: string): string {
  const start = sql.indexOf(`create or replace function public.${name}(`)
  expect(start, name).toBeGreaterThan(-1)
  const end = sql.indexOf('\n$$;', start)
  expect(end, name).toBeGreaterThan(start)
  return sql.slice(start, end + '\n$$;'.length)
}

function withoutComments(sql: string): string {
  return sql.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n')
}

/** Puts the 0117 Patrono gate back, so the rest of a 0128 body can match 0117 exactly. */
function withPatronGate(sql: string): string {
  return sql
    .replaceAll('public.is_member(profiles)', 'public.is_patron(profiles)')
    .replaceAll('multiplayer-league-member-only', 'multiplayer-league-patron-only')
}

const userKey = 'a'.repeat(64)

describe('0117 league migration', () => {
  it('keeps both tables closed to the browser roles', () => {
    for (const table of ['multiplayer_leagues', 'multiplayer_league_members']) {
      expect(migration).toContain(`alter table public.${table} enable row level security`)
      expect(migration).toContain(`revoke all on table public.${table} from public, anon, authenticated`)
    }
  })

  it('opens with 30 seats a league and names every limit error', () => {
    // 0205 raises the seats to 100; the other limits are the ones of 0117.
    expect(migration).toContain(
      `select ${MULTIPLAYER_LEAGUE_OPEN_PER_OWNER}, 30, `
      + `${MULTIPLAYER_LEAGUE_PER_MEMBER}, ${MULTIPLAYER_LEAGUE_NAME_MIN}, ${MULTIPLAYER_LEAGUE_NAME_MAX};`,
    )
    expect(migration).toContain("raise exception 'multiplayer-league-owner-limit'")
    expect(migration).toContain("raise exception 'multiplayer-league-member-limit'")
    expect(migration).toContain("raise exception 'multiplayer-league-full'")
  })

  it('builds an invite key without the confusing characters', () => {
    expect(migration).toContain("v_alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'")
    expect(migration).toContain("check (key ~ '^[A-HJ-NP-Z2-9]{8}$')")
    for (const forbidden of ['0', 'O', '1', 'I']) {
      expect('ABCDEFGHJKLMNPQRSTUVWXYZ23456789').not.toContain(forbidden)
    }
  })

  it('never returns a uuid from a public read', () => {
    const publicReads = ['multiplayer_league_public(p_key text)', 'multiplayer_my_leagues()']
    for (const signature of publicReads) {
      const start = migration.indexOf(`create or replace function public.${signature}`)
      expect(start).toBeGreaterThan(-1)
      const columns = migration.slice(start, migration.indexOf('language sql', start))
      expect(columns).not.toContain('uuid')
    }
    const standingsStart = migration.indexOf('create or replace function public.multiplayer_league_standings(')
    const standingsColumns = migration.slice(standingsStart, migration.indexOf('language plpgsql', standingsStart))
    expect(standingsColumns).not.toContain('uuid')
    expect(standingsColumns).toContain('user_key text')
  })

  it('keeps the heavy reads inside a statement timeout', () => {
    const timeouts = migration.match(/set statement_timeout = '15s'/g)
    expect(timeouts?.length).toBe(3)
  })

  it('grants the anonymous league card but no other RPC', () => {
    expect(migration).toContain('grant execute on function public.multiplayer_league_public(text) to anon, authenticated')
    for (const signature of [
      'multiplayer_league_create(text)',
      'multiplayer_league_rename(text, text)',
      'multiplayer_league_close(text)',
      'multiplayer_league_reopen(text)',
      'multiplayer_league_join(text)',
      'multiplayer_league_leave(text)',
      'multiplayer_league_kick(text, text)',
      'multiplayer_my_leagues()',
      'multiplayer_league_standings(text, text)',
    ]) {
      expect(migration).toContain(`grant execute on function public.${signature} to authenticated`)
      expect(migration).toContain(`revoke execute on function public.${signature} from public, anon`)
    }
    expect(migration).toContain('revoke all on function public._multiplayer_league_member_ranks(uuid[], text)')
  })
})

describe('0128 member league gate', () => {
  it('gates creation, rename and reopen on an active member', () => {
    const memberGate = /where profiles\.id = v_caller and public\.is_member\(profiles\)/g
    expect(memberMigration.match(memberGate)?.length).toBe(3)
    expect(memberMigration.match(/raise exception 'multiplayer-league-member-only' using errcode = '42501'/g)?.length).toBe(3)
    // The header comment names the old gate. The code must not.
    expect(withoutComments(memberMigration)).not.toContain('is_patron')
    expect(withoutComments(memberMigration)).not.toContain('patron-only')
  })

  it('redefines only the three owner RPCs and keeps the limits', () => {
    const redefined = [...memberMigration.matchAll(/create or replace function public\.([a-z_]+)\(/g)].map((match) => match[1])
    expect(redefined).toEqual(OWNER_RPCS.map(({ name }) => name))
  })

  it('keeps the 0117 signatures, bodies and grants apart from the gate', () => {
    for (const { name, signature } of OWNER_RPCS) {
      const before = withoutComments(functionSource(migration, name))
      const after = withoutComments(functionSource(memberMigration, name))
      expect(after, name).not.toBe(before)
      expect(withPatronGate(after), name).toBe(before)
      for (const privilege of [
        `revoke execute on function public.${signature} from public, anon;`,
        `grant execute on function public.${signature} to authenticated;`,
      ]) {
        expect(migration).toContain(privilege)
        expect(memberMigration).toContain(privilege)
      }
    }
  })

})

describe('0205 Patrono league rule', () => {
  it('mirrors the client limits in the SQL catalog', () => {
    expect([
      MULTIPLAYER_LEAGUE_OPEN_PER_OWNER, MULTIPLAYER_LEAGUE_MEMBERS_PER_LEAGUE, MULTIPLAYER_LEAGUE_PER_MEMBER,
      MULTIPLAYER_LEAGUE_NAME_MIN, MULTIPLAYER_LEAGUE_NAME_MAX,
    ]).toEqual([3, 100, 10, 3, 32])
    expect(patronMigration()).toContain('select 3, 100, 10, 3, 32')
  })

  it('starts the rule at the instant the client reads', () => {
    expect(MULTIPLAYER_LEAGUE_PATRON_RULE_STARTS_AT).toBe(Date.parse('2026-11-30T03:00:00Z'))
    expect(patronMigration()).toContain('2026-11-30T03:00:00Z')
    expect(leaguePatronRuleActive(MULTIPLAYER_LEAGUE_PATRON_RULE_STARTS_AT - 1)).toBe(false)
    expect(leaguePatronRuleActive(MULTIPLAYER_LEAGUE_PATRON_RULE_STARTS_AT)).toBe(true)
  })

  it('is the latest definition of each owner RPC and names both gates', () => {
    // Later migrations may redefine these RPCs again; 0205 is where the gate changes, so the
    // last definition must be 0205 or come after it. A changed return type is dropped and created.
    const files = readdirSync(migrationsDir).filter((file) => file.endsWith('.sql')).sort()
    for (const { name } of OWNER_RPCS) {
      const defines = new RegExp(`create (or replace )?function public\\.${name}\\(`)
      const latest = files.filter((file) => defines.test(readFileSync(resolve(migrationsDir, file), 'utf8'))).at(-1)
      expect(latest, name).toBeDefined()
      expect((latest as string) >= PATRON_MIGRATION, `${name}: ${latest}`).toBe(true)
      expect(defines.test(patronMigration()), name).toBe(true)
    }
    // The gate the client words: Patrono once the rule holds, member before it.
    const sql = withoutComments(patronMigration())
    expect(sql).toContain('multiplayer-league-patron-only')
    expect(sql).toContain('multiplayer-league-member-only')
  })

  it('sends the columns the client parses', () => {
    const sql = patronMigration()
    for (const column of ['is_frozen', 'member_limit', 'owner_is_patron', 'season_number', 'season_ends_at', 'champions', 'goals']) {
      expect(sql, column).toContain(column)
    }
  })
})

describe('league rule dates and the Patrono call', () => {
  it('prints the first day of the rule and the last day before it in Brasília time', () => {
    const original = getLang()
    try {
      for (const lang of LANGS) {
        setLang(lang)
        expect(leaguePatronRuleFirstDay(), lang).toBe('30/11')
        expect(leaguePatronRuleLastOpenDay(), lang).toBe('29/11')
      }
    } finally {
      setLang(original)
    }
  })

  it('sends the league call to the Patrono section of the plans page, never to the member offer', () => {
    expect(MULTIPLAYER_LEAGUE_PATRON_SURFACE).toBe('patron_league')
    expect(isPatronCallSurface(MULTIPLAYER_LEAGUE_PATRON_SURFACE)).toBe(true)
    expect(memberOfferOpens(MULTIPLAYER_LEAGUE_PATRON_SURFACE, { paid: false, onMembershipPage: false })).toBe(false)
    // The surface the member offer of the leagues used to open with sells nothing now.
    expect(memberOfferOpens('multiplayer_league', { paid: false, onMembershipPage: false })).toBe(false)
  })

  it('names no price on the call', () => {
    const original = getLang()
    try {
      const labels = LANGS.map((lang) => { setLang(lang); return leaguePatronCallLabel() })
      expect(labels).toEqual(['Ver o Patrono →', 'See Patron →', 'Ver el Patrono →'])
    } finally {
      setLang(original)
    }
  })
})

describe('league gate copy', () => {
  it('names the Patrono gate, the member gate before the rule and the seat limit', () => {
    const original = getLang()
    try {
      setLang('pt')
      expect(leagueErrorMessage('multiplayer-league-patron-only')).toBe('Só o Patrono cria, renomeia ou reabre uma liga.')
      expect(leagueErrorMessage('multiplayer-league-member-only')).toBe('Só um membro cria, renomeia ou reabre uma liga.')
      expect(leagueErrorMessage('multiplayer-league-member-limit')).toBe(`Você já participa de ${MULTIPLAYER_LEAGUE_PER_MEMBER} ligas.`)
      expect(leagueErrorMessage('multiplayer-league-full')).toBe('A liga já tem 100 membros.')
      setLang('en')
      expect(leagueErrorMessage('multiplayer-league-patron-only')).toBe('Only a Patron creates, renames or reopens a league.')
      expect(leagueErrorMessage('multiplayer-league-full')).toBe('The league already has 100 members.')
      setLang('es')
      expect(leagueErrorMessage('multiplayer-league-patron-only')).toBe('Solo un Patrono crea, renombra o reabre una liga.')
      expect(leagueErrorMessage('multiplayer-league-full')).toBe('La liga ya tiene 100 miembros.')
    } finally {
      setLang(original)
    }
  })

  it('lists the private league as a Patrono perk, right after the entrance, and nowhere on the member lists', () => {
    const original = getLang()
    try {
      setLang('pt')
      const patron = patronPerks()
      const index = patron.findIndex((perk) => perk.id === 'leagues')
      expect(patron[index - 1]?.id).toBe('entrance')
      expect(patron[index]?.text).toBe(`Liga privada de ${MULTIPLAYER_LEAGUE_MEMBERS_PER_LEAGUE} vagas: você cria, os amigos entram grátis`)
      setLang('en')
      expect(patronPerks()[index]?.text).toBe('A private league with 100 spots: you create it, friends join free')
      setLang('es')
      expect(patronPerks()[index]?.text).toBe('Liga privada de 100 lugares: tú la creas, los amigos entran gratis')

      for (const lang of LANGS) {
        setLang(lang)
        const memberText = [
          ...memberPerks().map((perk) => perk.text),
          ...memberHighlights().flatMap((perk) => [perk.title, perk.detail]),
          ...memberComparison().flatMap((row) => [row.feature, row.free, row.member]),
        ].join(' | ')
        // "Premier League" stays on the list of competitions; a league of friends does not.
        expect(memberText, lang).not.toMatch(/ligas? privadas?|private leagues?|\bligas\b|(criar|create|crear|crie|crea) .{0,12}l(iga|eague)/i)
        expect(memberPerks().map((perk) => perk.id), lang).not.toContain('leagues')
        expect(memberComparison().map((row) => row.id as string), lang).not.toContain('leagues')
      }
      setLang('pt')
      expect(membershipCostCopy()).not.toMatch(/Liga/)
    } finally {
      setLang(original)
    }
  })

  it('fills the sixth tile of the member page with the extra re-roll', () => {
    const original = getLang()
    try {
      const tiles = LANGS.map((lang) => { setLang(lang); return memberHighlights() })
      expect(tiles.map((list) => list.map((tile) => tile.id))).toEqual(
        LANGS.map(() => ['ads', 'daily', 'rooms', 'competitions', 'seasons', 'reroll']),
      )
      expect(tiles.map((list) => list[5])).toEqual([
        { id: 'reroll', title: '+1 sorteio', detail: 'Em todo draft.' },
        { id: 'reroll', title: '+1 re-roll', detail: 'In every draft.' },
        { id: 'reroll', title: '+1 sorteo', detail: 'En cada draft.' },
      ])
    } finally {
      setLang(original)
    }
  })
})

describe('league key helpers', () => {
  it('accepts only the eight-character alphabet', () => {
    expect(isValidLeagueKey('38ZERO42')).toBe(false) // 0 and 1 never appear in a key
    expect(isValidLeagueKey('ABCDEFGH')).toBe(true)
    expect(isValidLeagueKey('ABCDEFG')).toBe(false)
    expect(isValidLeagueKey('ABCDEFGI')).toBe(false)
  })

  it('normalizes case and reads a pasted invite link', () => {
    expect(normalizeLeagueKey(' abcdefgh ')).toBe('ABCDEFGH')
    expect(normalizeLeagueKey('abc')).toBeNull()
    expect(leagueKeyFromInput('https://38zero.com.br/liga/ABCDEFGH')).toBe('ABCDEFGH')
    expect(leagueKeyFromInput('https://38zero.com.br/liga/abcdefgh')).toBe('ABCDEFGH')
    expect(leagueKeyFromInput('nope')).toBeNull()
  })

  it('rejects a short name and an abusive name', () => {
    expect(leagueNameProblem('ok')).toBe('length')
    expect(leagueNameProblem('x'.repeat(MULTIPLAYER_LEAGUE_NAME_MAX + 1))).toBe('length')
    expect(leagueNameProblem('Liga dos Craques')).toBeNull()
    expect(leagueNameProblem('liga do estuprador')).toBe('profanity')
  })
})

describe('league row parsers', () => {
  it('parses my-leagues rows and drops a malformed key', () => {
    expect(leagueSummaryFromRow({
      key: 'ABCDEFGH',
      name: 'Liga dos Craques',
      role: 'owner',
      member_count: '4',
      owner_display_name: 'Bia 38',
      is_open: true,
      created_at: '2026-09-01T12:00:00Z',
      my_rank: '2',
    })).toEqual({
      key: 'ABCDEFGH',
      name: 'Liga dos Craques',
      role: 'owner',
      memberCount: 4,
      ownerDisplayName: 'Bia 38',
      isOpen: true,
      createdAt: '2026-09-01T12:00:00Z',
      myRank: 2,
      // A server without 0205 sends neither field: the league scores and has the client limit.
      isFrozen: false,
      memberLimit: MULTIPLAYER_LEAGUE_MEMBERS_PER_LEAGUE,
    })
    expect(leagueSummaryFromRow({ key: 'nope', name: 'Liga' })).toBeNull()
    expect(leagueSummaryFromRow({ key: 'ABCDEFGH', name: 'Liga', my_rank: null })?.myRank).toBeNull()
  })

  it('reads a league name of the wrong shape as empty and a numeric one as text', () => {
    expect(leagueSummaryFromRow({ key: 'ABCDEFGH', name: { pt: 'Liga' } })?.name).toBe('')
    expect(leagueSummaryFromRow({ key: 'ABCDEFGH', name: 38 })?.name).toBe('38')
    expect(leaguePublicFromRow({ key: 'ABCDEFGH', name: ['Liga'] })?.name).toBe('')
    expect(leaguePublicFromRow({ key: 'ABCDEFGH', name: 38 })?.name).toBe('38')
  })

  it('reads a frozen league and the seat limit the server sends', () => {
    const frozen = leagueSummaryFromRow({ key: 'ABCDEFGH', name: 'Liga', my_rank: null, is_frozen: true, member_limit: '30' })
    expect(frozen).toMatchObject({ isFrozen: true, memberLimit: 30, myRank: null })
    // Only `true` freezes, and a limit that is not a positive whole number falls back.
    for (const value of [false, null, undefined, 'true', 1]) {
      expect(leagueSummaryFromRow({ key: 'ABCDEFGH', name: 'Liga', is_frozen: value })?.isFrozen, String(value)).toBe(false)
    }
    for (const value of [0, -5, 'abc', null, 12.5]) {
      expect(leagueSummaryFromRow({ key: 'ABCDEFGH', name: 'Liga', member_limit: value })?.memberLimit, String(value))
        .toBe(MULTIPLAYER_LEAGUE_MEMBERS_PER_LEAGUE)
    }
  })

  it('parses the public card and keeps only a valid owner key', () => {
    const parsed = leaguePublicFromRow({
      key: 'ABCDEFGH',
      name: 'Liga',
      owner_display_name: null,
      owner_user_key: userKey,
      member_count: 2,
      created_at: '2026-09-01T12:00:00Z',
      is_open: false,
      viewer_role: 'member',
    })
    expect(parsed?.ownerUserKey).toBe(userKey)
    expect(parsed?.isOpen).toBe(false)
    expect(parsed?.viewerRole).toBe('member')
    expect(leaguePublicFromRow({ key: 'ABCDEFGH', name: 'Liga', owner_user_key: 'short' })?.ownerUserKey).toBeNull()
    expect(leaguePublicFromRow({ key: 'ABCDEFGH', name: 'Liga', viewer_role: null })?.viewerRole).toBeNull()
    // A server without 0205: no state, no season, no champion, the client limit.
    expect(parsed).toMatchObject({
      memberLimit: MULTIPLAYER_LEAGUE_MEMBERS_PER_LEAGUE,
      ownerIsPatron: null,
      isFrozen: false,
      seasonNumber: null,
      seasonEndsAt: null,
      champions: [],
    })
  })

  it('parses the league state, the season and the champions of the public card', () => {
    const parsed = leaguePublicFromRow({
      key: 'ABCDEFGH',
      name: 'Liga',
      member_limit: 100,
      owner_is_patron: false,
      is_frozen: true,
      season_number: '7',
      season_ends_at: '2026-12-21T03:00:00Z',
      champions: [
        { season_number: 6, season_key: '2026-11-09', display_name: 'Bia 38', user_key: userKey, total_points: '2800', trophy: true },
        { season_number: '5', season_key: null, display_name: '', user_key: 'short', total_points: 1900, trophy: 'yes' },
        { season_key: '2026-09-28', display_name: 'Sem temporada' },
        'not a row',
        null,
      ],
    })
    expect(parsed).toMatchObject({
      memberLimit: 100,
      ownerIsPatron: false,
      isFrozen: true,
      seasonNumber: 7,
      seasonEndsAt: '2026-12-21T03:00:00Z',
    })
    // An entry without a season number is dropped; a bad user key and a loose trophy flag are not trusted.
    expect(parsed?.champions).toEqual([
      { seasonNumber: 6, seasonKey: '2026-11-09', displayName: 'Bia 38', userKey, totalPoints: 2800, trophy: true },
      { seasonNumber: 5, seasonKey: null, displayName: null, userKey: null, totalPoints: 1900, trophy: false },
    ])
    expect(leaguePublicFromRow({ key: 'ABCDEFGH', name: 'Liga', owner_is_patron: true })?.ownerIsPatron).toBe(true)
    for (const champions of [null, 'x', { season_number: 6 }, 3]) {
      expect(leaguePublicFromRow({ key: 'ABCDEFGH', name: 'Liga', champions })?.champions).toEqual([])
    }
    expect(leagueChampionFromRow({ season_number: 0 })).toBeNull()
    expect(leagueChampionFromRow({ season_number: 2.5 })).toBeNull()
  })

  it('parses a standings row with its tier and frame', () => {
    expect(leagueStandingFromRow({
      rank: '1',
      user_key: userKey,
      display_name: 'Bia 38',
      is_member: true,
      is_patron: true,
      equipped_frame_key: 'patron_aurora',
      total_points: '2800',
      rooms_played: '9',
      titles: '4',
      goals: '61',
      families_played: '10',
      is_owner: true,
      is_me: false,
      wins_in_league: '3',
      games_between: '11',
    })).toEqual({
      rank: 1,
      userKey,
      displayName: 'Bia 38',
      isMember: true,
      isPatron: true,
      equippedFrameKey: 'patron_aurora',
      totalPoints: 2800,
      roomsPlayed: 9,
      titles: 4,
      goals: 61,
      familiesPlayed: 10,
      isOwner: true,
      isMe: false,
      winsInLeague: 3,
      gamesBetween: 11,
    })
    // A server without 0205 sends no goals.
    expect(leagueStandingFromRow({ rank: 1, user_key: userKey })?.goals).toBe(0)
  })
})
