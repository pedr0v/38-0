import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { encodeChallenge, makeChallenge, type ChallengePayload } from '../src/engine/challenge'
import { getLang, setLang, type Lang } from '../src/i18n'
import {
  SHARE_LINK_ID_ALPHABET,
  SHARE_LINK_ID_LENGTH,
  isShareRequestId,
  normalizeRoomCode,
  normalizeShareLinkId,
  parseShareRoute,
  randomShareToken,
  tokenFromBytes,
} from '../src/shareLinks'
import {
  CHALLENGE_LINK_OUTCOMES,
  CHALLENGE_LINK_STAGES,
  challengeLinkOutcome,
  challengeShareDescription,
  challengeShareImageKey,
  challengeShareTitle,
  parseChallengeLinkPayload,
  withLang,
  type ChallengeLink,
  type ChallengeLinkPayload,
} from '../src/shareMeta'
import { parseRoomShareSummary, roomShareDescription, roomShareTitle } from '../src/roomShareMeta'
import { ticketDisplayName } from '../workers/mp-api/src/roomTicketClaims'
import { normalizeRoomCode as multiplayerRoomCode } from '../src/multiplayer'

const migration = readFileSync(resolve(__dirname, '../supabase/migrations/0125_share_links.sql'), 'utf8')
// create_share_link checks the payload. Its latest definition is in 0203 (the stage 'playoff').
const payloadCheck = (() => {
  const sql = readFileSync(resolve(__dirname, '../supabase/migrations/0203_multiplayer_sudamericana.sql'), 'utf8')
  const start = sql.indexOf('create or replace function public.create_share_link(')
  if (start < 0) throw new Error('create_share_link is not defined in 0203')
  return sql.slice(start, sql.indexOf('$$;', start))
})()

function token(overrides: Partial<Omit<ChallengePayload, 'v' | 'id'>> = {}): string {
  const base = {
    league: 'brasileirao' as const,
    mode: 'roundRobin' as const,
    seed: 123456,
    team: 'Flamengo',
    w: 30,
    d: 5,
    l: 3,
    gd: 41,
    pos: 1,
    star: 'Zico',
    ...overrides,
  }
  return encodeChallenge(makeChallenge({ ...base, pts: base.w * 3 + base.d }))
}

function link(payload: Omit<ChallengeLinkPayload, 'token'>, overrides: Partial<Omit<ChallengePayload, 'v' | 'id'>> = {}): ChallengeLink {
  const parsed = parseChallengeLinkPayload({ token: token(overrides), ...payload })
  if (!parsed) throw new Error('fixture payload must parse')
  return parsed
}

function titles(value: ChallengeLink): Record<Lang, string> {
  return {
    pt: withLang('pt', () => challengeShareTitle(value)),
    en: withLang('en', () => challengeShareTitle(value)),
    es: withLang('es', () => challengeShareTitle(value)),
  }
}

afterEach(() => setLang('en'))

describe('share link ids', () => {
  it('uses Crockford base32 without vowels, and the migration uses the same alphabet', () => {
    expect(SHARE_LINK_ID_ALPHABET).toHaveLength(30)
    expect(new Set(SHARE_LINK_ID_ALPHABET).size).toBe(30)
    expect(SHARE_LINK_ID_ALPHABET).not.toMatch(/[aeiou]/)
    expect(SHARE_LINK_ID_ALPHABET).not.toMatch(/[ilou]/)
    expect(migration).toContain(`'${SHARE_LINK_ID_ALPHABET}'`)
    // The SQL character class [0-9bcdfghjkmnpqrstvwxyz] must list the same symbols.
    const sqlClass = /\[0-9([a-z]+)\]\{7\}/.exec(migration)?.[1]
    expect(`0123456789${sqlClass}`).toBe(SHARE_LINK_ID_ALPHABET)
    expect(migration).toContain(`{${SHARE_LINK_ID_LENGTH}}$'`)
  })

  it('generates tokens of the requested length from the alphabet only', () => {
    for (let i = 0; i < 200; i++) {
      const id = randomShareToken(SHARE_LINK_ID_LENGTH)
      expect(id).toHaveLength(SHARE_LINK_ID_LENGTH)
      expect(normalizeShareLinkId(id)).toBe(id)
    }
  })

  it('skips biased bytes (rejection sampling) and keeps symbols uniform', () => {
    // Bytes 240..255 would favour the first 16 symbols, so the generator must drop them.
    let call = 0
    const biasedFirst = (bytes: Uint8Array<ArrayBuffer>) => {
      bytes.fill(call++ === 0 ? 250 : 31)
    }
    expect(randomShareToken(3, biasedFirst)).toBe(SHARE_LINK_ID_ALPHABET[31 % 30].repeat(3))

    const counts = new Map<string, number>()
    const draws = 30_000
    const sample = randomShareToken(draws)
    for (const symbol of sample) counts.set(symbol, (counts.get(symbol) ?? 0) + 1)
    expect(counts.size).toBe(30)
    for (const count of counts.values()) {
      expect(count).toBeGreaterThan(800)
      expect(count).toBeLessThan(1200)
    }
  })

  it('maps digest bytes to a stable request key', () => {
    const bytes = Uint8Array.from([0, 29, 30, 255])
    expect(tokenFromBytes(bytes, 6)).toBe('0z0h0z')
    expect(tokenFromBytes(new Uint8Array(0), 6)).toBe('')
    expect(isShareRequestId(`${randomShareToken(12)}-${tokenFromBytes(bytes, 12)}`)).toBe(true)
    expect(isShareRequestId('short-key')).toBe(false)
  })

  it('reads typed ids: capitals, and o/i/l as 0/1', () => {
    expect(normalizeShareLinkId('BCD1234')).toBe('bcd1234')
    expect(normalizeShareLinkId(' bcdO1I2 ')).toBe('bcd0112')
    expect(normalizeShareLinkId('bcdl234')).toBe('bcd1234')
    expect(normalizeShareLinkId('abc1234')).toBeNull() // a vowel never appears in an id
    expect(normalizeShareLinkId('bcd123')).toBeNull()
    expect(normalizeShareLinkId('bcd12345')).toBeNull()
    expect(normalizeShareLinkId('bcd-234')).toBeNull()
    expect(normalizeShareLinkId(null)).toBeNull()
  })
})

describe('share route parser', () => {
  it.each([
    ['/d/bcd1234', { kind: 'challenge', id: 'bcd1234' }],
    ['/d/zzzzzzz/', { kind: 'challenge', id: 'zzzzzzz' }],
    ['/D/BCD1234', { kind: 'challenge', id: 'bcd1234' }],
    ['/s/abc123', { kind: 'room', code: 'ABC123' }],
    ['/S/AB-C1-23/', { kind: 'room', code: 'ABC123' }],
    ['/s/ABCDEFGHJK', { kind: 'room', code: 'ABCDEFGH' }],
  ] as const)('parses %s', (path, expected) => {
    expect(parseShareRoute(path)).toEqual(expected)
  })

  it.each([
    '/', '/d', '/d/', '/d/abc1234', '/d/bcd1234/extra', '/s/x', '/s/%E0%A4%A', '/multi/ABC123', '/dd/bcd1234',
  ])('rejects %s', (path) => {
    expect(parseShareRoute(path)).toBeNull()
  })

  it('reads room codes with the same rule as src/multiplayer.ts', () => {
    for (const code of ['abc123', 'AB-C1 23', 'ABCDEFGHJKLM', '', '!!', 'ção9']) {
      expect(normalizeRoomCode(code)).toBe(multiplayerRoomCode(code))
    }
  })
})

describe('challenge link payload', () => {
  it('accepts the encodeChallenge token plus preview fields, and decodes the same challenge', () => {
    const parsed = parseChallengeLinkPayload({ token: token(), outcome: 'out', stage: 'round16' })
    expect(parsed?.challenge).toMatchObject({ league: 'brasileirao', mode: 'roundRobin', seed: 123456, team: 'Flamengo' })
    expect(parsed?.stage).toBe('round16')
  })

  it.each([
    null,
    [],
    { outcome: 'out' },
    { token: 'not a token', outcome: 'out' },
    { token: token(), outcome: 'won' },
    { token: token(), outcome: 'out', stage: 'final' },
    { token: token(), outcome: 'finished', trophies: 11 },
    { token: token(), outcome: 'finished', trophies: 1.5 },
  ])('rejects %j', (value) => {
    expect(parseChallengeLinkPayload(value)).toBeNull()
  })

  it('keeps the outcome and stage lists equal to the migration checks', () => {
    for (const outcome of CHALLENGE_LINK_OUTCOMES) expect(payloadCheck).toContain(`'${outcome}'`)
    for (const stage of CHALLENGE_LINK_STAGES) expect(payloadCheck).toContain(`'${stage}'`)
    expect(payloadCheck).toContain("'^([0-9]|10)$'")
    // The stage list of the migration holds nothing the client does not know.
    const sqlStages = /p_payload->>'stage'\) in \(([^)]*)\)/.exec(payloadCheck)?.[1].match(/'[a-z0-9]+'/g)?.map((stage) => stage.slice(1, -1))
    expect([...(sqlStages ?? [])].sort()).toEqual([...CHALLENGE_LINK_STAGES].sort())
  })

  it('classifies a finished campaign for the preview', () => {
    expect(challengeLinkOutcome({ phase: 'champion', perfect: true, lostFinal: false })).toEqual({ outcome: 'perfect' })
    expect(challengeLinkOutcome({ phase: 'champion', perfect: false, lostFinal: false })).toEqual({ outcome: 'champion' })
    expect(challengeLinkOutcome({ phase: 'eliminated', perfect: false, lostFinal: true, stage: 'final' })).toEqual({ outcome: 'runner_up' })
    expect(challengeLinkOutcome({ phase: 'eliminated', perfect: false, lostFinal: false, stage: 'final' })).toEqual({ outcome: 'runner_up' })
    expect(challengeLinkOutcome({ phase: 'eliminated', perfect: false, lostFinal: false, stage: 'quarterfinals' }))
      .toEqual({ outcome: 'out', stage: 'quarterfinals' })
    expect(challengeLinkOutcome({ phase: 'eliminated', perfect: false, lostFinal: false, stage: 'group' }))
      .toEqual({ outcome: 'out', stage: 'group' })
    expect(challengeLinkOutcome({ phase: 'eliminated', perfect: false, lostFinal: false, stage: 'mystery' })).toEqual({ outcome: 'out' })
    expect(challengeLinkOutcome({ phase: 'failed', perfect: false, lostFinal: false, stage: 'league' })).toEqual({ outcome: 'finished' })
    expect(challengeLinkOutcome({ phase: 'failed', perfect: false, lostFinal: false, trophies: 2 })).toEqual({ outcome: 'finished', trophies: 2 })
    expect(challengeLinkOutcome({ phase: 'failed', perfect: false, lostFinal: false, trophies: 99 })).toEqual({ outcome: 'finished', trophies: 10 })
  })
})

describe('challenge link preview text', () => {
  it('builds the title for every outcome in PT, EN and ES', () => {
    expect(titles(link({ outcome: 'perfect' }, { w: 38, d: 0, l: 0 }))).toEqual({
      pt: 'Flamengo fez 38-0-0 e fechou a campanha perfeita. Bate essa?',
      en: 'Flamengo went 38-0-0 and completed the perfect run. Beat that?',
      es: 'Flamengo hizo 38-0-0 y cerró la campaña perfecta. ¿La superas?',
    })
    expect(titles(link({ outcome: 'champion' }))).toEqual({
      pt: 'Flamengo fez 30-5-3 e foi campeão. Bate essa?',
      en: 'Flamengo went 30-5-3 and won the title. Beat that?',
      es: 'Flamengo hizo 30-5-3 y salió campeón. ¿La superas?',
    })
    expect(titles(link({ outcome: 'champion' }, { w: 30, d: 8, l: 0 }))).toEqual({
      pt: 'Flamengo fez 30-8-0 e foi campeão invicto. Bate essa?',
      en: 'Flamengo went 30-8-0 and won the title unbeaten. Beat that?',
      es: 'Flamengo hizo 30-8-0 y salió campeón invicto. ¿La superas?',
    })
    const cup = { league: 'selecoes' as const, mode: 'worldcup' as const, team: 'Brazil 1970', w: 5, d: 1, l: 1, gd: 9, pos: 0 }
    expect(titles(link({ outcome: 'runner_up' }, cup))).toEqual({
      pt: 'Brazil 1970 fez 5-1-1 e ficou com o vice. Bate essa?',
      en: 'Brazil 1970 went 5-1-1 and finished runner-up. Beat that?',
      es: 'Brazil 1970 hizo 5-1-1 y quedó subcampeón. ¿La superas?',
    })
    expect(titles(link({ outcome: 'out', stage: 'round16' }, { ...cup, w: 3, d: 1, l: 1 }))).toEqual({
      pt: 'Brazil 1970 fez 3-1-1 e caiu nas oitavas. Bate essa?',
      en: 'Brazil 1970 went 3-1-1 and went out in the round of 16. Beat that?',
      es: 'Brazil 1970 hizo 3-1-1 y cayó en octavos. ¿La superas?',
    })
    expect(titles(link({ outcome: 'finished' }, { pos: 3 }))).toEqual({
      pt: 'Flamengo fez 30-5-3 e terminou em 3º. Bate essa?',
      en: 'Flamengo went 30-5-3 and finished 3rd. Beat that?',
      es: 'Flamengo hizo 30-5-3 y terminó 3º. ¿La superas?',
    })
    expect(titles(link({ outcome: 'finished', trophies: 2 }, { league: 'brasileirao', mode: 'season', pos: 2 }))).toEqual({
      pt: 'Flamengo fez 30-5-3 e ganhou 2 taças. Bate essa?',
      en: 'Flamengo went 30-5-3 and won 2 trophies. Beat that?',
      es: 'Flamengo hizo 30-5-3 y ganó 2 títulos. ¿La superas?',
    })
  })

  it('names every exit stage', () => {
    const cup = { league: 'brasileirao' as const, mode: 'copadobrasil' as const, w: 2, d: 0, l: 1, gd: 2, pos: 0 }
    const pt = (stage: ChallengeLinkPayload['stage']) =>
      withLang('pt', () => challengeShareTitle(link({ outcome: 'out', stage }, cup)))
    expect(pt('phase3')).toContain('caiu na 3ª fase')
    expect(pt('quarterfinals')).toContain('caiu nas quartas')
    expect(pt('semifinals')).toContain('caiu na semi')
    expect(pt(undefined)).toContain('foi eliminado')
    const en = (stage: ChallengeLinkPayload['stage'], overrides = {}) =>
      withLang('en', () => challengeShareTitle(link({ outcome: 'out', stage }, { ...cup, ...overrides })))
    expect(en('faround2', { league: 'english', mode: 'facup' })).toContain('went out in round 2')
    expect(en('wcround32', { league: 'wc2026', mode: 'worldcup' })).toContain('went out in the round of 32')
    expect(en('championsplayoff', { league: 'champions', mode: 'champions' })).toContain('went out in the play-off')
    expect(en('group', { league: 'selecoes', mode: 'worldcup' })).toContain('went out in the group stage')
    expect(en('league', { league: 'champions', mode: 'champions' })).toContain('went out in the league phase')
  })

  it('uses English ordinals for league positions', () => {
    const en = (pos: number) => withLang('en', () => challengeShareTitle(link({ outcome: 'finished' }, { pos })))
    expect(en(1)).toContain('finished 1st')
    expect(en(2)).toContain('finished 2nd')
    expect(en(11)).toContain('finished 11th')
    expect(en(12)).toContain('finished 12th')
    expect(en(13)).toContain('finished 13th')
  })

  it('describes the competition in the language of the host', () => {
    const cup = link({ outcome: 'champion' }, { league: 'selecoes', mode: 'worldcup', w: 7, d: 1, l: 0, gd: 12, pos: 0 })
    expect(withLang('pt', () => challengeShareDescription(cup))).toBe(
      'Copa do Mundo Clássica · 22 pontos · saldo +12. Mesmo sorteio, mesmos adversários: tente superar essa campanha.',
    )
    expect(withLang('en', () => challengeShareDescription(cup))).toBe(
      'Classic World Cup · 22 points · goal difference +12. Same draw, same opponents: try to beat this run.',
    )
    expect(withLang('es', () => challengeShareDescription(cup))).toContain('Copa del Mundo Clásica · 22 puntos')
  })

  it('picks one of the three static preview images', () => {
    expect(challengeShareImageKey({ outcome: 'perfect' })).toBe('perfect')
    expect(challengeShareImageKey({ outcome: 'champion' })).toBe('champion')
    expect(challengeShareImageKey({ outcome: 'finished', trophies: 1 })).toBe('champion')
    expect(challengeShareImageKey({ outcome: 'finished', trophies: 0 })).toBe('out')
    expect(challengeShareImageKey({ outcome: 'runner_up' })).toBe('out')
    expect(challengeShareImageKey({ outcome: 'out' })).toBe('out')
    for (const key of ['perfect', 'champion', 'out']) {
      expect(readFileSync(resolve(__dirname, `../public/og-share-${key}.png`)).subarray(1, 4).toString()).toBe('PNG')
    }
  })

  it('restores the previous language after withLang, even when the callback throws', () => {
    setLang('es')
    expect(withLang('pt', () => getLang())).toBe('pt')
    expect(getLang()).toBe('es')
    expect(() => withLang('en', () => { throw new Error('boom') })).toThrow('boom')
    expect(getLang()).toBe('es')
  })
})

describe('room link preview text', () => {
  const summary = {
    competition: 'brasileirao',
    capacity: 20,
    status: 'lobby',
    online_humans: 3,
    host_name: '  Pedro\u0007  ',
  }

  it('validates the RPC row and cleans the host name', () => {
    expect(parseRoomShareSummary(summary)).toEqual({
      competition: 'brasileirao', capacity: 20, status: 'lobby', onlineHumans: 3, hostName: 'Pedro',
    })
    expect(parseRoomShareSummary({ ...summary, competition: 'nope' })).toBeNull()
    expect(parseRoomShareSummary({ ...summary, status: 'gone' })).toBeNull()
    expect(parseRoomShareSummary({ ...summary, capacity: 0 })).toBeNull()
    expect(parseRoomShareSummary({ ...summary, online_humans: 99 })?.onlineHumans).toBe(20)
    expect(parseRoomShareSummary(null)).toBeNull()
  })

  it('drops a profane host name (a Durable Object room sends the stored profile name, 0252)', () => {
    expect(parseRoomShareSummary({ ...summary, host_name: 'Macaco Doido' })?.hostName).toBeNull()
    expect(parseRoomShareSummary({ ...summary, host_name: 'Ana Maria da Silva Santo' })?.hostName).toBe('Ana Maria da Silva Santo')
    const parsed = parseRoomShareSummary({ ...summary, host_name: 'Macaco Doido' })!
    expect(withLang('pt', () => roomShareTitle(parsed))).toBe('Sala no 38-0 · Brasileirão · Clássico · 3/20 vagas · aguardando jogadores')
  })

  // 0252 cuts the stored profile name of a Durable Object room's host as the room's ticket does
  // (ticketDisplayName): JavaScript's whitespace collapsed to one space, trimmed, 24 code points.
  // Postgres's own \s follows the locale, so the migration writes JavaScript's set out.
  const SPACED_HOST_NAME = '\u00a0Zé\u00a0\u00a0\u00a0Carlos\u2009\u2009da\ufeff\u202fSilva\u3000\u3000Pereira Filho\ufeff'

  it('cuts a host name with no-break and Unicode spaces where the ticket cuts it (0252, supabase/tests/mp-room-share-summary.sql)', () => {
    expect(ticketDisplayName(SPACED_HOST_NAME)).toBe('Zé Carlos da Silva Perei')
    expect(parseRoomShareSummary({ ...summary, host_name: ticketDisplayName(SPACED_HOST_NAME) })?.hostName)
      .toBe('Zé Carlos da Silva Perei')
    // The SQL test reads the same name: keep the two literals equal.
    const sqlTest = readFileSync(resolve(__dirname, '../supabase/tests/mp-room-share-summary.sql'), 'utf8')
    const literal = /E'(\\u00a0Zé[^']*)'/.exec(sqlTest)?.[1]
    expect(literal?.replace(/\\u([0-9a-f]{4})/g, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))).toBe(SPACED_HOST_NAME)
    expect(sqlTest).toContain("'host_name', 'Zé Carlos da Silva Perei'")
  })

  it('collapses in 0252 exactly the characters JavaScript\'s \\s matches', () => {
    const migration0252 = readFileSync(resolve(__dirname, '../supabase/migrations/0252_mp_room_share_summary.sql'), 'utf8')
    const klass = /regexp_replace\(\s*profile\.display_name,\s*'\[([^\]]+)\]\+'/.exec(migration0252)?.[1]
    expect(klass).toBeDefined()
    // The escapes the class uses (Postgres ARE): \t \n \v \f \r, \uXXXX, a literal space, a-b ranges.
    const named: Record<string, number> = { t: 0x09, n: 0x0a, v: 0x0b, f: 0x0c, r: 0x0d }
    const atoms: number[] = []
    const ranges: Array<[number, number]> = []
    let rest = klass!
    while (rest) {
      let code: number
      const unicode = /^\\u([0-9a-f]{4})/i.exec(rest)
      if (unicode) {
        code = parseInt(unicode[1], 16)
        rest = rest.slice(6)
      } else if (rest[0] === '\\') {
        code = named[rest[1]]
        expect(code, `escape \\${rest[1]}`).toBeDefined()
        rest = rest.slice(2)
      } else if (rest[0] === ' ') {
        code = 0x20
        rest = rest.slice(1)
      } else {
        throw new Error(`unexpected class text: ${rest}`)
      }
      if (rest[0] === '-' && rest.length > 1) {
        ranges.push([code, -1])
        rest = rest.slice(1)
        continue
      }
      const open = ranges.at(-1)
      if (open && open[1] === -1) open[1] = code
      else atoms.push(code)
    }
    const inClass = (code: number) => atoms.includes(code) || ranges.some(([from, to]) => code >= from && code <= to)
    const differ: string[] = []
    for (let code = 0; code <= 0x10ffff; code++) {
      if (code >= 0xd800 && code <= 0xdfff) continue
      if (/\s/.test(String.fromCodePoint(code)) !== inClass(code)) differ.push(code.toString(16))
    }
    expect(differ).toEqual([])
    expect(atoms.length + ranges.length).toBeGreaterThan(10)
  })

  it('builds "Sala de <host> · <competição> · <n>/<cap> vagas · <status>" in PT, EN and ES', () => {
    const parsed = parseRoomShareSummary(summary)!
    expect(withLang('pt', () => roomShareTitle(parsed))).toBe('Sala de Pedro · Brasileirão · Clássico · 3/20 vagas · aguardando jogadores')
    expect(withLang('en', () => roomShareTitle(parsed))).toBe("Pedro's room · Brasileirão · Classic · 3/20 spots · waiting for players")
    expect(withLang('es', () => roomShareTitle(parsed))).toBe('Sala de Pedro · Brasileirão · Clásico · 3/20 plazas · esperando jugadores')
    const live = parseRoomShareSummary({ ...summary, competition: 'worldcup2026', capacity: 48, status: 'live', host_name: null })!
    expect(withLang('pt', () => roomShareTitle(live))).toBe('Sala no 38-0 · Copa do Mundo · 2026 · 3/48 vagas · ao vivo')
    expect(withLang('en', () => roomShareDescription(live))).toContain('Join from the invite')
    const finished = parseRoomShareSummary({ ...summary, status: 'finished' })!
    expect(withLang('pt', () => roomShareDescription(finished))).toContain('Essa sala já terminou')
  })
})
