import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

import * as filter from '../supabase/functions/_shared/nameFilter'
import {
  NAME_FILTER_ALLOWED_WORDS,
  NAME_FILTER_STEMS,
  NAME_NOT_ALLOWED,
  NAME_SWEAR_WORDS,
  isDisplayNameNotAllowed,
  isNameNotAllowed,
  nameFilterClippedTerms,
  nameFilterForms,
  nameFilterPattern,
  nameFilterPatterns,
  nameFilterStemPattern,
  nameFilterTerms,
} from '../supabase/functions/_shared/nameFilter'
import * as profanity from '../supabase/functions/_shared/profanity'
import { PROFANITY_WORDS, isProfaneDisplayName, sanitizeDisplayName } from '../supabase/functions/_shared/profanity'
import * as clientFilter from '../src/nameFilter'
import { auditNames, auditReport, nameFilterAuditSql, parseAuditRows } from '../scripts/nameFilterAudit.mjs'
import { nameFilterParityCases, termSpellings } from '../scripts/nameFilterParity.mjs'
import { nameFilterSql, nameFilterSqlBlock } from '../scripts/nameFilterSql.mjs'
import cases from './fixtures/name-filter-cases.json'

const root = process.cwd()
const read = (path: string) => readFileSync(join(root, path), 'utf8')

describe('name filter: what a saved name may not hold', () => {
  it.each(cases.refused)('refuses %s', (name) => {
    expect(isNameNotAllowed(name)).toBe(true)
  })

  it.each(cases.allowed)('lets %s pass', (name) => {
    expect(isNameNotAllowed(name)).toBe(false)
  })

  it('reads the ways around a term the card names: accents, leetspeak, repeated letters, separators', () => {
    expect(nameFilterForms('P0RR@ 10')).toEqual([' porra io ', ' porra '])
    expect(nameFilterForms('p.o.r.r.a')[0]).toBe(' p o r r a ')
    expect(nameFilterForms('pórrá')[0]).toBe(' porra ')
    expect(nameFilterForms('$h1t')[0]).toBe(' shit ')
    // 0 1 3 4 5 7 @ $ are letters; any other digit is a separator.
    expect(nameFilterForms('c0c4 1nt3r 57 @$ 2689')[0]).toBe(' coca inter st as ')
    // The digits at the edges of a word are a number, not letters, in the second form.
    expect(nameFilterForms('puta10')).toEqual([' putaio ', ' puta '])
    expect(nameFilterForms('10puta')).toEqual([' ioputa ', ' puta '])
  })

  it('matches whole words only, never a part of a longer word', () => {
    for (const term of nameFilterTerms()) {
      if ((NAME_FILTER_ALLOWED_WORDS as readonly string[]).includes(term)) continue
      expect(isNameNotAllowed(term), term).toBe(true)
      expect(isNameNotAllowed(term.toUpperCase()), term).toBe(true)
      expect(isNameNotAllowed(`${term}10`), term).toBe(true)
      expect(isNameNotAllowed(`10${term}`), term).toBe(true)
    }
    // Glued to other letters the term is another word, unless it holds a stem.
    let glued = 0
    for (const base of [...PROFANITY_WORDS, ...NAME_SWEAR_WORDS]) {
      const term = nameFilterForms(base)[0].replaceAll(' ', '')
      if (NAME_FILTER_STEMS.some((stem) => term.includes(stem))) continue
      glued += 1
      for (const word of [`qw${term}`, `${term}wq`, `qw${term}wq`]) expect(isNameNotAllowed(word), word).toBe(false)
    }
    expect(glued).toBeGreaterThan(80)
  })

  it('reads a stem inside a longer word, and only the stems', () => {
    for (const stem of NAME_FILTER_STEMS) {
      expect(stem, stem).toMatch(/^[a-z]{4,}$/)
      for (const word of [stem, `meu${stem}fc`, `SUPER${stem.toUpperCase()}ZINHO`, `${stem}10`, stem.replace(/[aeiou]/g, (vowel) => vowel.repeat(2))]) {
        expect(isNameNotAllowed(word), word).toBe(true)
      }
      // A stem is not read across words: it has no separators inside.
      expect(nameFilterStemPattern(stem)).not.toContain(' ')
    }
    expect(nameFilterStemPattern('nigga')).toBe('(?:n|n{3,})i+g{2,}a+')
    // The terms left out of the stems, each inside a clean word.
    for (const word of ['disputa', 'deputado', 'Internazionale', 'Aviador', 'Bostancı', 'Peñíscola', 'Matsushita', 'Scunthorpe', 'macaquinho', 'Porrasa']) {
      expect(isNameNotAllowed(word), word).toBe(false)
    }
  })

  it('starts a word at a capital after a small letter, and at the last capital of an acronym', () => {
    expect(nameFilterForms('PutasDasBolas')[0]).toBe(' putas das bolas ')
    expect(nameFilterForms('PeléNegro FCPorto')[0]).toBe(' pele negro fc porto ')
    expect(nameFilterForms('NVPuta')[0]).toBe(' nv puta ')
    // All capitals or all small letters: one word.
    expect(nameFilterForms('DISPUTA disputa Disputa')[0]).toBe(' disputa disputa disputa ')
    expect(isNameNotAllowed('JefersonOEstuprador')).toBe(true)
    expect(isNameNotAllowed('MeuCuFc')).toBe(true)
    expect(isNameNotAllowed('Meucufc')).toBe(false)
  })

  it('takes a repeated vowel and a consonant written three times, and reads a doubled consonant as another word', () => {
    for (const term of nameFilterTerms()) {
      if ((NAME_FILTER_ALLOWED_WORDS as readonly string[]).includes(term)) continue
      expect(isNameNotAllowed(term.replace(/[aeiou]/g, (vowel) => vowel.repeat(2))), term).toBe(true)
      expect(isNameNotAllowed(Array.from(term, (letter) => letter.repeat(3)).join('')), term).toBe(true)
    }
    expect(nameFilterPattern('puta')).toBe(' (?:(?:p ?)|(?:p ?){3,})(?:u ?)+(?:(?:t ?)|(?:t ?){3,})(?:a ?)*a ')
    expect(nameFilterPattern('porra')).toBe(' (?:(?:p ?)|(?:p ?){3,})(?:o ?)+(?:r ?){2,}(?:a ?)*a ')
    // The doubled letter of a term is needed: "pora" (Ponta Porã) and "con" are not "porra" and "coon".
    expect(isNameNotAllowed('pora')).toBe(false)
    expect(isNameNotAllowed('con')).toBe(false)
    expect(isNameNotAllowed('putta')).toBe(false)
    expect(isNameNotAllowed('puttta')).toBe(true)
  })

  it('reads a term of four letters or more split by separators, and a shorter one only as one word', () => {
    for (const term of nameFilterTerms()) {
      if ((NAME_FILTER_ALLOWED_WORDS as readonly string[]).includes(term)) continue
      const letters = Array.from(term)
      for (const separator of ['.', ' ', '-', '_', '*']) {
        expect(isNameNotAllowed(letters.join(separator)), `${term} split by "${separator}"`).toBe(term.length > 3)
      }
    }
    expect(nameFilterPattern('cu')).toBe(' (?:c|c{3,})u+ ')
    expect(isNameNotAllowed('S.C.U.')).toBe(false)
    expect(isNameNotAllowed('Sport Club U')).toBe(false)
  })

  it('refuses a word of the lists without its last letter, when a symbol the sanitizer drops stands for that letter', () => {
    // What a form that cleans the nickname before the send stores: the lobby of Multi did, and
    // every build already installed does.
    for (const [typed, stored] of [['p0rr@', 'p0rr'], ['merd@', 'merd'], ['BUCET@', 'BUCET'], ['gilipolla$', 'gilipolla']]) {
      expect(sanitizeDisplayName(typed), typed).toBe(stored)
      expect(isNameNotAllowed(stored), stored).toBe(true)
    }
    // The whole list: a word added to PROFANITY_WORDS or NAME_SWEAR_WORDS that ends in "a" or "s"
    // shows here. Check that its clipped form is no name and no clean word (the cities, the clubs
    // and the squads), or add it to NAME_CLIPPED_EXCLUSIONS.
    expect(nameFilterClippedTerms()).toEqual([
      'bocet', 'bucet', 'cuzoe', 'fascist', 'filhadaput', 'filhodaput', 'gilipolla', 'higger', 'hijodeput', 'hijueput',
      'merd', 'mierd', 'nigg', 'pederast', 'piranh', 'piroc', 'porr', 'prostitut', 'putari', 'racist', 'sapaton',
      'siriric', 'xerec', 'xoxot', 'zorr',
    ])
    for (const term of nameFilterClippedTerms()) {
      expect(nameFilterTerms(), term).not.toContain(term)
      for (const word of [term, term.toUpperCase(), `${term} FC`, `Real ${term}`, `${term}10`, `10${term}`]) {
        expect(isNameNotAllowed(word), word).toBe(true)
      }
      // One word only: never a part of a longer word.
      for (const word of [`qw${term}`, `${term}wq`]) expect(isNameNotAllowed(word), word).toBe(false)
    }
    // And never split by separators: these are the initials of a name as often as a spelled-out term.
    for (const word of ['p.o.r.r', 'p o r r', 'P.O.R.R.', 'm e r d', 'b-u-c-e-t']) expect(isNameNotAllowed(word), word).toBe(false)
    expect(nameFilterPattern('porr', false)).toBe(' (?:p|p{3,})o+r{2,} ')
    // Too short to be read as a clipped term: an English word, the initials of a club.
    for (const word of ['put', 'PUT', 'fod', 'xot']) expect(isNameNotAllowed(word), word).toBe(false)
    // A name or a clean word (NAME_CLIPPED_EXCLUSIONS).
    for (const word of ['Maric', 'Enver Marić', 'Bich', 'Bost', 'Babac', 'Sudac', 'Vadi', 'Peni', 'Vagin']) {
      expect(isNameNotAllowed(word), word).toBe(false)
    }
    // Only the words as listed, never an inflection: "racism" is not "racisma" clipped.
    for (const word of ['racism', 'nazism', 'cocke', 'bitche', 'viad', 'macac']) expect(isNameNotAllowed(word), word).toBe(false)
  })

  it('lets a real city or club pass, and keeps the term of its name refused outside it', () => {
    // Maricá, the city and its club, with and without the accent.
    for (const name of ['Maricá', 'Marica', 'MARICA', 'Maricá FC', 'Marica FC', 'Esporte Clube Marica', 'marica10']) {
      expect(isNameNotAllowed(name), name).toBe(false)
    }
    for (const name of ['Maricas', 'Maricon', 'maricón', 'm.a.r.i.c.a', 'Marica Puta']) expect(isNameNotAllowed(name), name).toBe(true)
    // A phrase passes, the term by itself does not.
    for (const [phrase, term] of [
      ['CU Micaelense', 'CU'], ['Trà Cú', 'Cú'], ['Malu cu Flori', 'cu Flori'], ['Alto Boquete', 'Boquete'],
      ['Conceição das Crioulas', 'Crioulas'], ['Lagoa dos Crioulos', 'Crioulos'], ['São Miguel dos Macacos', 'Macacos'],
      ['Cachoeiras de Macacu', 'Macacu'], ['Cargados Carajos', 'Carajos'], ['Coon Valley', 'Coon'],
    ]) {
      expect(isNameNotAllowed(phrase), phrase).toBe(false)
      expect(isNameNotAllowed(phrase.normalize('NFD').replace(/[\u0300-\u036f]/g, '')), phrase).toBe(false)
      expect(isNameNotAllowed(term), term).toBe(true)
      expect(isNameNotAllowed(`${phrase} do ${term}`), phrase).toBe(true)
    }
    for (const entry of NAME_FILTER_ALLOWED_WORDS) expect(entry, entry).toMatch(/^[a-z]+( [a-z]+)*$/)
    expect([...NAME_FILTER_ALLOWED_WORDS]).toEqual([...NAME_FILTER_ALLOWED_WORDS].sort())
    // Left refused on purpose.
    for (const name of ['Boquete', 'Crioulos', 'Dildo', 'Puta', 'KRL FC', 'Las Zorras', 'Residência Fuck', 'Nigg']) {
      expect(isNameNotAllowed(name), name).toBe(true)
    }
  })

  it('never refuses a club, a short name or a player of the squads', () => {
    const names = new Set<string>()
    const walk = (directory: string) => {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name)
        if (entry.isDirectory()) walk(path)
        else if (entry.name.endsWith('.json')) {
          const squad = JSON.parse(readFileSync(path, 'utf8')) as { club?: string; shortName?: string; players?: Array<{ name?: string }> }
          for (const name of [squad.club, squad.shortName, ...(squad.players ?? []).map((player) => player.name)]) {
            if (name) names.add(name)
          }
        }
      }
    }
    walk(join(root, 'src/data/squads'))
    expect(names.size).toBeGreaterThan(10_000)
    const refused = Array.from(names).filter((name) => isNameNotAllowed(name)).sort()
    // Dykes is a term of the display-name filter since before this one (PROFANITY_WORDS: dyke).
    expect(refused).toEqual(['Lyndon Dykes'])
    expect(isProfaneDisplayName('Lyndon Dykes')).toBe(true)
  })

  it('keeps the two lists apart and every pattern in syntax both regex engines read', () => {
    expect(new Set(NAME_SWEAR_WORDS).size).toBe(NAME_SWEAR_WORDS.length)
    for (const word of NAME_SWEAR_WORDS) {
      expect(word, word).toMatch(/^[a-z]+$/)
      expect((PROFANITY_WORDS as readonly string[]).includes(word), word).toBe(false)
    }
    // Left out on purpose: each is also a clean word or a name (see NAME_SWEAR_WORDS).
    for (const word of ['ass', 'dick', 'bastard', 'cono', 'polla', 'verga', 'fode', 'pau', 'pinto', 'pica', 'rola', 'kkk']) {
      expect(nameFilterTerms(), word).not.toContain(word)
    }
    const patterns = nameFilterPatterns()
    const words = nameFilterTerms().length
    const clipped = nameFilterClippedTerms().length
    expect(patterns).toHaveLength(words + clipped + NAME_FILTER_STEMS.length)
    for (const pattern of patterns.slice(0, words)) expect(pattern).toMatch(/^ [a-z?:(){}|+*,0-9 ]+ $/)
    for (const pattern of patterns.slice(words, words + clipped)) expect(pattern).toMatch(/^ [a-z?:(){}|+*,0-9]+ $/)
    for (const pattern of patterns.slice(words + clipped)) expect(pattern).toMatch(/^[a-z?:(){}|+*,0-9]+$/)
    expect(() => nameFilterPattern('coño')).toThrow('not a-z')
  })

  it('never throws and lets through what it cannot read', () => {
    for (const value of [null, undefined, 42, {}, '', '   ', '🔥⚽', '....', '12345']) {
      expect(isNameNotAllowed(value)).toBe(false)
    }
    expect(isNameNotAllowed(`${'a'.repeat(79)} puta`)).toBe(false)
    expect(isNameNotAllowed(`${'a'.repeat(70)} puta`)).toBe(true)
  })

  it('gives the client the module of the server', () => {
    expect(clientFilter.isNameNotAllowed).toBe(isNameNotAllowed)
    expect(clientFilter.isDisplayNameNotAllowed).toBe(isDisplayNameNotAllowed)
    expect(clientFilter.NAME_NOT_ALLOWED).toBe('name-not-allowed')
    expect(NAME_NOT_ALLOWED).toBe('name-not-allowed')
  })
})

describe('name filter: one RegExp per term, made when a name holds its letters', () => {
  // The patterns the filter compiles while a fresh copy of the module (a new isolate) reads the names.
  async function compiledFor(names: string[]): Promise<string[]> {
    const built: string[] = []
    vi.resetModules()
    vi.stubGlobal('RegExp', new Proxy(RegExp, {
      construct(target, args) {
        built.push(String(args[0]))
        return Reflect.construct(target, args) as RegExp
      },
    }))
    try {
      const fresh = await import('../supabase/functions/_shared/nameFilter')
      for (const name of names) fresh.isNameNotAllowed(name)
      const patterns = new Set(fresh.nameFilterPatterns())
      expect(built.filter((source) => source.length > 5_000)).toEqual([])
      return built.filter((source) => patterns.has(source))
    } finally {
      vi.unstubAllGlobals()
      vi.resetModules()
    }
  }

  it('answers as all the patterns in a single RegExp do', () => {
    const single = new RegExp(nameFilterPatterns().join('|'))
    const expected = (name: string) => nameFilterForms(name).some((form) => single.test(form))
    const names = new Set<string>([...cases.refused, ...cases.allowed])
    for (const term of [...nameFilterTerms(), ...nameFilterClippedTerms(), ...NAME_FILTER_STEMS]) {
      for (const name of termSpellings(term) as string[]) names.add(name)
    }

    // Pieces of the terms glued at random, with letters repeated, separators, capitals and leetspeak.
    let seed = 3469
    const next = (below: number) => {
      seed = (Math.imul(seed, 1_103_515_245) + 12_345) & 0x7fffffff
      return Math.floor((seed / 0x80000000) * below)
    }
    const terms = [...nameFilterTerms(), ...nameFilterClippedTerms(), ...NAME_FILTER_STEMS, ...NAME_FILTER_ALLOWED_WORDS]
    const leet: Record<string, string> = { a: '4', e: '3', i: '1', o: '0', s: '$', t: '7' }
    for (let count = 0; count < 5_000; count += 1) {
      let name = ''
      for (let piece = 0; piece <= next(3); piece += 1) {
        const term = terms[next(terms.length)]
        const start = next(3) === 0 ? next(term.length) : 0
        for (const letter of term.slice(start, next(3) === 0 ? start + 1 + next(term.length) : undefined)) {
          const written = next(8) === 0 ? leet[letter] ?? letter : next(8) === 0 ? letter.toUpperCase() : letter
          name += written.repeat(next(6) === 0 ? 2 + next(2) : 1)
          if (next(10) === 0) name += [' ', '.', '-', '_'][next(4)]
        }
        if (next(2) === 0) name += ' '
      }
      names.add(name)
    }

    const answers = Array.from(names, (name) => ({ name, refused: expected(name) }))
    expect(answers.length).toBeGreaterThan(20_000)
    expect(answers.filter(({ refused }) => refused).length).toBeGreaterThan(5_000)
    expect(answers.filter(({ refused }) => !refused).length).toBeGreaterThan(5_000)
    expect(answers.filter(({ name, refused }) => isNameNotAllowed(name) !== refused)).toEqual([])
  })

  it('compiles nothing for a clean name, and one pattern for a refused one', async () => {
    expect(await compiledFor(['Zé Pequeno', 'Craque da Vila', 'Real Madrid'])).toEqual([])
    expect(await compiledFor(['Porra Louca', 'PORRA'])).toEqual([nameFilterPattern('porra')])
    // A clean name that holds the letters of some terms compiles those only.
    const some = await compiledFor(['Cuiabá 1907', 'Disputa FC', 'Scunthorpe United'])
    expect(some).toContain(nameFilterPattern('cu'))
    expect(some).toContain(nameFilterPattern('puta'))
    expect(some.length).toBeLessThan(15)
    expect(new Set(some).size).toBe(some.length)
  })
})

describe('name filter: the nickname rule', () => {
  it('reads the name as typed and as stored, and keeps the display-name filter', () => {
    const rule = (typed: string) => isDisplayNameNotAllowed(typed, sanitizeDisplayName(typed).slice(0, 24))
    // The sanitizer drops "@": the stored name would be "p0rr", a clipped term. A form that sends
    // the cleaned name is refused as well as one that sends what was typed.
    expect(sanitizeDisplayName('p0rr@')).toBe('p0rr')
    for (const typed of ['p0rr@', 'p0rr', 'p.0.r.r.a', 'porr4']) {
      expect(rule(typed), typed).toBe(true)
      expect(rule(sanitizeDisplayName(typed)), typed).toBe(true)
    }
    // A symbol in the middle of the word leaves no term in the stored name: only the typed text
    // is refused, which is why a form checks it before it cleans the name.
    expect(sanitizeDisplayName('c@ralho')).toBe('cralho')
    expect(rule('c@ralho')).toBe(true)
    expect(rule('cralho')).toBe(false)
    expect(rule('p.o.r.r.a')).toBe(true)
    expect(rule('Porra Louca')).toBe(true)
    expect(rule('Nate Higgers')).toBe(true)
    expect(rule('Zé Pequeno')).toBe(false)
    expect(rule('Cuiabá 1907')).toBe(false)
    // A room hides a stored name the display-name filter refuses (marica is one of its terms), so
    // the nickname rule keeps it: the city passes as a club name, not as a nickname.
    expect(isNameNotAllowed('Maricá')).toBe(false)
    expect(isNameNotAllowed('Marica')).toBe(false)
    expect(isProfaneDisplayName('Marica')).toBe(true)
    expect(rule('Maricá')).toBe(true)
  })
})

describe('name filter: the SQL side', () => {
  const migrations = readdirSync(join(root, 'supabase/migrations')).filter((name) => name.endsWith('.sql')).sort()
  const withBlock = migrations.filter((name) => nameFilterSqlBlock(read(`supabase/migrations/${name}`)) != null)

  it('is the block scripts/name-filter-sql.mjs writes from the module, in the latest migration that has one', () => {
    expect(withBlock.length).toBeGreaterThan(0)
    const latest = withBlock[withBlock.length - 1]
    // A change to the lists or to the folding needs a new migration with a new block:
    // node scripts/name-filter-sql.mjs --write supabase/migrations/<new file>
    expect(nameFilterSqlBlock(read(`supabase/migrations/${latest}`)), latest).toBe(nameFilterSql(filter))
  })

  it('guards the three free texts of the club in a trigger on profiles, not in club_update', () => {
    const migration = read(`supabase/migrations/${withBlock[0]}`)
    expect(migration).toContain('before insert or update of club_identity on public.profiles')
    expect(migration).toContain("foreach v_field in array array['clubName', 'initials', 'stadium'] loop")
    expect(migration).toContain("raise exception 'name-not-allowed:%', v_field using errcode = '22023';")
    expect(migration).toContain('v_new is distinct from v_old and public.name_not_allowed(v_new)')
    expect(migration).not.toMatch(/create (or replace )?function public\.club_update/)
    for (const name of ['name_filter_pattern()', 'name_filter_form(text)', 'name_not_allowed(text)', 'profiles_refuse_disallowed_club_texts()']) {
      expect(migration).toContain(`revoke all on function public.${name} from public, anon, authenticated;`)
    }
  })

  it('is compared with the module by db:verify on the squads and on the spellings of every term', () => {
    const verify = read('scripts/verify-migrations.mjs')
    expect(verify).toContain('checkNameFilterParity(containerName)')
    expect(verify).toContain("runSqlFile(containerName, resolve(root, 'supabase/tests/name-filter.sql'), 'Name filter test')")
    const parity = nameFilterParityCases(root, filter) as Array<[string, boolean]>
    expect(parity.length).toBeGreaterThan(20_000)
    expect(parity.filter(([, refused]) => refused).length).toBeGreaterThan(5_000)
    expect(parity.filter(([, refused]) => !refused).length).toBeGreaterThan(15_000)
    expect(termSpellings('puta')).toEqual(expect.arrayContaining(['p.u.t.a', 'p u t a', 'pu ta', 'pu74', 'put@', 'puutaa', 'pputta', 'pppuuutttaaa', 'puta10', '10puta', 'putaputa']))
  })
})

describe('name filter: the audit of the stored names', () => {
  const rows = [
    { id: '00000000-0000-4000-8000-000000000001', display_name: 'Craque', club_name: 'Cuiabá EC', initials: 'CEC', stadium: null, recent: true },
    { id: '00000000-0000-4000-8000-000000000002', display_name: 'Porra Louca', club_name: 'Puta FC', initials: 'CU', stadium: 'Arena Merda', recent: true },
    { id: '00000000-0000-4000-8000-000000000003', display_name: 'Macaco', club_name: null, initials: null, stadium: null, recent: false },
    { id: '00000000-0000-4000-8000-000000000004', display_name: 'Higgers', club_name: 'Maricá FC', initials: null, stadium: '  ', recent: false },
    { id: '00000000-0000-4000-8000-000000000005', display_name: 'Jogador2CU9', club_name: null, initials: null, stadium: null, recent: true },
  ]

  it('counts what the filter would refuse, by field, and never prints a name', () => {
    const summary = auditNames(rows, filter, profanity)
    expect(summary).toMatchObject({
      accounts: 5,
      accountsRecent: 3,
      accountsRefused: 3,
      accountsRefusedRecent: 1,
      defaultNicknames: 1,
      fields: {
        nickname: { stored: 5, refused: 3, refusedRecent: 1 },
        'club name': { stored: 3, refused: 1, refusedRecent: 1 },
        initials: { stored: 2, refused: 1, refusedRecent: 1 },
        stadium: { stored: 1, refused: 1, refusedRecent: 1 },
      },
      // "Macaco" and "Higgers" are refused by the display-name filter: a room already hides them.
      nickname: { hiddenInRooms: 2, hiddenInRoomsRecent: 0, newWithThisFilter: 1, newWithThisFilterRecent: 1 },
    })
    expect(summary.refusedRows.map((row: { id: string; field: string }) => `${row.id.slice(-1)} ${row.field}`)).toEqual([
      '2 nickname', '2 club name', '2 initials', '2 stadium', '3 nickname', '4 nickname',
    ])
    expect(summary.terms).toEqual(expect.arrayContaining([
      { term: 'porra', names: 1, recent: 1 },
      { term: 'cu', names: 1, recent: 1 },
      { term: 'macaco', names: 1, recent: 0 },
    ]))
    // A stem shows with a hyphen on each side.
    expect(auditNames([{ id: 'x', display_name: 'hitlerzinho', recent: false }], filter, profanity).terms)
      .toEqual([{ term: '-hitler-', names: 1, recent: 0 }])
    const report = auditReport(summary) as string
    expect(report).toContain('Accounts with at least one text the filter would refuse: 3 (1 played in the last 30 days).')
    expect(report).toContain('nickname         5        3        1')
    for (const row of rows) {
      expect(report).not.toContain(row.id)
      for (const text of [row.display_name, row.club_name, row.stadium]) {
        if (text?.trim()) expect(report, text).not.toContain(text)
      }
    }
  })

  it('reads with one SELECT per page and writes nothing', () => {
    const sql = nameFilterAuditSql() as string
    expect(sql).toMatch(/^with recent as \(/)
    expect(sql.match(/;/g)).toHaveLength(1)
    expect(sql).not.toMatch(/\b(insert|update|delete|alter|create|drop|truncate|grant|revoke|call|do)\b/i)
    expect(sql).toContain('limit 5000;')
    expect(nameFilterAuditSql('00000000-0000-4000-8000-000000000002')).toContain("and n.id > '00000000-0000-4000-8000-000000000002'")
    expect(() => nameFilterAuditSql("x' or true --")).toThrow('not an account id')
    // The CLI prints a line before the JSON and a notice after it.
    expect(parseAuditRows('Initialising login role...\n{"rows":[{"id":"a"}]}\nA new version of Supabase CLI is available: v3 (installed v2)\n')).toEqual([{ id: 'a' }])
    expect(parseAuditRows('[{"id":"b"}]')).toEqual([{ id: 'b' }])
    expect(() => parseAuditRows('{"_tag":"Error","message":"boom"}')).toThrow('no rows')
  })
})

describe('name filter: where the server runs it and what the player reads', () => {
  it('answers the code from profile-name, after the unchanged name and before the cooldown', () => {
    const source = read('supabase/functions/profile-name/index.ts')
    expect(source).toContain("import { NAME_NOT_ALLOWED, isDisplayNameNotAllowed } from '../_shared/nameFilter.ts'")
    const unchanged = source.indexOf('if (currentName === displayName)')
    const refused = source.indexOf('if (isDisplayNameNotAllowed(body.displayName, displayName))')
    const cooldown = source.indexOf("error: 'display-name-cooldown'")
    expect(unchanged).toBeGreaterThan(0)
    expect(refused).toBeGreaterThan(unchanged)
    expect(cooldown).toBeGreaterThan(refused)
    expect(source).toContain('return json({ ok: false, error: NAME_NOT_ALLOWED }, 200)')
    expect(source).toContain("console.warn('[profile-name]', NAME_NOT_ALLOWED, user.id)")
  })

  it('filters the first name of an account and the chat send in multiplayer-room', () => {
    const source = read('supabase/functions/multiplayer-room/index.ts')
    expect(source).toContain('initialName && !isGenericPlayerName(initialName) && !isNameNotAllowed(initialName) ? initialName : null')
    const chatBody = source.slice(source.indexOf('function cleanChatBody'), source.indexOf('function cleanChatCursor'))
    expect(chatBody).toContain("if (isProfaneDisplayName(body)) throw new Error('chat-message-not-allowed')")
  })

  it('shows "Escolha outro nome" wherever a name is saved', () => {
    for (const path of ['src/components/AccountModal.tsx', 'src/components/ClubCustomizer.tsx', 'src/screens/Multiplayer.tsx']) {
      const source = read(path)
      expect(source, path).toContain("import { isNameNotAllowedError, nameNotAllowedMessage } from '../nameNotAllowed'")
      expect(source, path).toMatch(/isNameNotAllowedError\(r(esult)?\.error\)\s*\?\s*nameNotAllowedMessage\(/)
    }
    expect(read('src/components/ClubCustomizer.tsx')).toContain('isNameNotAllowedError(result.error)?nameNotAllowedMessage(result.error)')
    expect(read('src/screens/Multiplayer.tsx')).toContain("error.message === 'chat-message-not-allowed'")
  })
})
