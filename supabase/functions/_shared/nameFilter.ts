// The filter of a name a player saves: the nickname (profiles.display_name) and the three free texts
// of the club (club name, initials and stadium, in profiles.club_identity).
//
// It refuses more than the display-name tier of profanity.ts: the hate and abuse terms of
// PROFANITY_WORDS and the everyday swears of NAME_SWEAR_WORDS. isProfaneDisplayName stays as it is,
// because it also decides what a room shows for a name that is already stored, and what is stored
// is not changed by this filter.
//
// A name is refused when one of its forms matches one of the patterns:
// - forms: accents, zero-width characters, Cyrillic look-alikes and leetspeak (0 1 3 4 5 7 @ $) are
//   folded, everything that is not a letter is a separator, a capital after a small letter starts a
//   word (PutasDasBolas), and a second form drops the digits at the edges of a word first (puta10,
//   10puta);
// - patterns: a term matches whole words only (Scunthorpe, Cuiabá and Curitiba pass), with a vowel
//   repeated any number of times and a consonant three times or more (puuta, porrra; a doubled
//   consonant is another word: Bucetta, Oued Fodda, Cullera) and, for a term of four letters or
//   more, split by separators (p.o.r.r.a, pu ta);
// - clipped terms: a word of the two lists without its last letter, when that letter is the one a
//   symbol stands for ("porr" and "merd", what a form that cleans the nickname before the send
//   makes of "p0rr@" and "merd@"). As one word only;
// - stems: the few terms of NAME_FILTER_STEMS, which are part of no clean word, also match inside
//   a longer word (EstupradorDeDavi is read by the capitals, estupradordedavi only by the stem).
//
// The same forms and patterns run in SQL: public.name_not_allowed (the migration of the name filter),
// which guards the club texts in a trigger on profiles. scripts/name-filter-sql.mjs writes the SQL
// side from this file, and tests/name-filter.test.ts fails when the two drift.
import { PROFANITY_WORDS, isProfaneDisplayName, normalizedTermsWithInflections } from './profanity.ts'

/** The error code of a refused name: profile-name answers it, and the profiles trigger raises it. */
export const NAME_NOT_ALLOWED = 'name-not-allowed'

// Everyday swears and sexual terms, refused in a name on top of PROFANITY_WORDS. Left out on
// purpose, because each one is also a clean word or a name: ass (Ass. Atlética, Ass. Desportiva),
// dick (Dick, Kerr Ladies), bastard, coño (cono: Cono Sur), polla (a betting pool in Latin America),
// verga (a surname), fode (Fodé, a given name), pau, pinto, pica (Pica-Pau), rola, corno.
export const NAME_SWEAR_WORDS = [
  // Portuguese
  'cu',
  'cuzao',
  'cuzinho',
  'caralho',
  'karalho',
  'krl',
  'crlh',
  'porra',
  'merda',
  'bosta',
  'buceta',
  'boceta',
  'foda',
  'fodase',
  'foder',
  'fudido',
  'fdp',
  'pqp',
  'vsf',
  'vtnc',
  'vtmnc',
  'cacete',
  'babaca',
  'piroca',
  'xoxota',
  'xereca',
  'punheta',
  'boquete',
  'siririca',
  'putaria',
  'puteiro',
  'prostituta',
  'vadia',
  'filhodaputa',
  'filhadaputa',
  'xota',
  'bct',
  'cuzoes',
  // English
  'fuck',
  'fucking',
  'fucker',
  'shit',
  'bitch',
  'pussy',
  'cock',
  'motherfucker',
  'porn',
  'porno',
  'pornhub',
  'xvideos',
  'penis',
  'vagina',
  'dildo',
  'blowjob',
  'wanker',
  'twat',
  // Spanish
  'mierda',
  'joder',
  'pendejo',
  'cabron',
  'chingar',
  'chingado',
  'gilipollas',
  'culero',
  'carajo',
  'hijueputa',
  'hijodeputa',
  'putamadre',
  'conchetumadre',
  'culiao',
  'hdp',
] as const

// Clean words the suffixing of normalizedTermsWithInflections would create from NAME_SWEAR_WORDS:
// Carajás (the region of Pará and its clubs) and the Karajá people, and the surname Porras.
const NAME_INFLECTION_EXCLUSIONS = ['caraja', 'carajas', 'porras'] as const

// The last letters "@" and "$" stand for in leetspeak. sanitizeDisplayName drops both symbols, so
// a form that sends the cleaned nickname stores "p0rr@" as "p0rr": the word without its last
// letter, which no pattern of the whole word reads. Every build already installed sends it so.
const CLIPPED_LAST_LETTERS = 'as'

// A clipped term shorter than this is left alone: "put", "fod" and "xot" (puta, foda, xota) are an
// English word and the initials a club may have.
const CLIPPED_TERM_MIN_LENGTH = 4

// Clipped terms that are a name or a clean word: the surnames Marić (two players of the squads),
// Babac, Sudac ("referee" in Croatian), Bost (also a town in Belgium) and Vagin, the given names
// Bích (Vietnam: Nha Bích, Bích Động) and Peni (Tonga, Fiji), and "vadi", valley in Turkish.
const NAME_CLIPPED_EXCLUSIONS = ['babac', 'bich', 'bost', 'maric', 'peni', 'sudac', 'vadi', 'vagin'] as const

// Terms that are part of no clean word in the three languages, so they also match inside a longer
// word, where most of the worst stored names hide them (no space, no capital). Everything else
// matches as a whole word only: puta (disputa, deputado), nazi (Internazionale), viado (Aviador),
// bosta (Bostancı), penis (Peñíscola), shit (Matsushita), cunt (Scunthorpe), porra (Porras) and
// macaco (macaco-prego) stay out of this list.
export const NAME_FILTER_STEMS = [
  'estupr',
  'estrupador',
  'estrupo',
  'pedofil',
  'pedophil',
  'paedophil',
  'molestador',
  'hitler',
  'nazist',
  'nigger',
  'nigga',
  'faggot',
  'traveco',
  'mongoloide',
  'arrombad',
  'buceta',
  'boceta',
  'xoxota',
  'xereca',
  'punhet',
  'piroca',
  'caralho',
  'karalho',
  'cuzao',
  'cuzinho',
  'filhodaputa',
  'filhadaputa',
  'hijodeputa',
  'hijueputa',
  'putamadre',
  'conchetumadre',
  'gilipollas',
  'fuck',
  'porno',
  'pornhub',
  'xvideo',
] as const

// Legitimate names made of a term: a real city or club, checked against the municipalities and
// districts of Brazil (IBGE), the places of GeoNames and the football clubs of Wikidata. An entry
// is one or more whole words of a form, and is taken out of the form before the patterns run.
// - One word, so the word itself passes: Maricá, the city of Rio de Janeiro and its club, written
//   with or without the accent; Piranhas, cities of Alagoas and Goiás (and São José de Piranhas,
//   Jardim de Piranhas); the Turkish Şehitler ("martyrs", in the name of stadiums and districts),
//   which holds the stem hitler.
// - A phrase, so the term by itself stays refused. Brazil: Cachoeiras de Macacu, São Miguel dos
//   Macacos, Conceição das Crioulas, Lagoa dos Crioulos. "cu" as a word of another language or the
//   initials of a club: Củ Chi, Trà Cú, Lũng Cú and Cù Lao Dung in Vietnam, Malu cu Flori and Puțu
//   cu Salcie in Romania ("with"), Clube União Micaelense, Club Unión Collado Villalba, Deportivo
//   Provincial and Zona Norte. Alto Boquete and Bajo Boquete in Panama, Cargados Carajos in
//   Mauritius, Coon Rapids and Coon Valley in the United States.
// Left refused on purpose, although a place or a club has the name: a strong term by itself
// (Boquete in Panama, Crioulos, Dildo in Canada, Puta in Azerbaijan, and Nigg in Scotland, which is
// a clipped term) and a name whose reading in Portuguese, English or Spanish is the swear (KRL FC
// of Pakistan, Las Zorras, Residência Fuck).
export const NAME_FILTER_ALLOWED_WORDS = [
  'alto boquete',
  'bajo boquete',
  'cachoeiras de macacu',
  'cargados carajos',
  'conceicao das crioulas',
  'coon rapids',
  'coon valley',
  'cu chi',
  'cu collado villalba',
  'cu deportivo provincial',
  'cu lao dung',
  'cu micaelense',
  'cu zona norte',
  'lagoa dos crioulos',
  'lung cu',
  'malu cu flori',
  'marica',
  'piranhas',
  'putu cu salcie',
  'sao miguel dos macacos',
  'sehitler',
  'tra cu',
] as const

// A term of this length or shorter matches only as one word: "c u", "S.C.U." and "k r l" are too
// common as initials to be read as a spelled-out swear.
const UNSPLIT_TERM_MAX_LENGTH = 3

/** Names longer than this are cut before matching: the longest stored name is 40 characters. */
export const NAME_FILTER_MAX_LENGTH = 80

export const NAME_FILTER_LEET_FROM = '013457@$'
export const NAME_FILTER_LEET_TO = 'oieastas'

// Cyrillic letters drawn like a Latin one, in both cases: SQL lower() may leave them as they are.
export const NAME_FILTER_LOOKALIKE_FROM = '\u0430\u0435\u043e\u0440\u0441\u0443\u0445\u043a\u043c\u0442\u0432\u043d\u0456\u0455\u0458\u0410\u0415\u041e\u0420\u0421\u0423\u0425\u041a\u041c\u0422\u0412\u041d\u0406\u0405\u0408'
export const NAME_FILTER_LOOKALIKE_TO = 'aeopcyxkmtbhisjaeopcyxkmtbhisj'

/** Soft hyphen, zero-width and direction marks: written as a class both regex engines read. */
export const NAME_FILTER_INVISIBLE_CLASS = '[\\u00AD\\u200B-\\u200F\\u202A-\\u202E\\u2060-\\u2064\\uFEFF]'
export const NAME_FILTER_MARK_CLASS = '[\\u0300-\\u036f]'
/** A capital letter after a small one (accents may stand between them) starts a word: PutasDasBolas. */
export const NAME_FILTER_CAMEL_CASE = '([a-z][\\u0300-\\u036f]*)([A-Z])'
/** So does the last capital of a run of capitals, when a small letter follows it: FCPorto, NVPuta. */
export const NAME_FILTER_ACRONYM_EDGE = '([A-Z])([A-Z][a-z])'
/** A run of digits at the start and at the end of a word ("@" and "$" are letters in leetspeak). */
export const NAME_FILTER_LEADING_DIGITS = '(^|[^a-z0-9@$])[0-9]+'
export const NAME_FILTER_TRAILING_DIGITS = '[0-9]+($|[^a-z0-9@$])'

function translate(value: string, from: string, to: string): string {
  let result = ''
  for (const ch of value) {
    const index = from.indexOf(ch)
    result += index < 0 ? ch : to[index]
  }
  return result
}

// The leading "x" of "xtuprador" reads as "es"/"s". Only the PROFANITY_WORDS tier has it, as in
// isProfaneDisplayName.
function xPhoneticVariants(terms: readonly string[]): string[] {
  const variants: string[] = []
  for (const term of terms) {
    if (term.startsWith('es')) variants.push(`x${term.slice(2)}`)
    if (term.startsWith('s')) variants.push(`x${term.slice(1)}`)
  }
  return variants
}

/** Every refused term: the two lists with their inflections, in folded form, sorted. */
export function nameFilterTerms(): string[] {
  const abuse = normalizedTermsWithInflections(PROFANITY_WORDS)
  const swears = normalizedTermsWithInflections(NAME_SWEAR_WORDS, NAME_INFLECTION_EXCLUSIONS)
  return Array.from(new Set([...abuse, ...xPhoneticVariants(abuse), ...swears])).sort()
}

/**
 * The clipped terms: every word of the two lists that ends in a letter a dropped symbol stands
 * for, without that letter. Only the words as listed, never an inflection, and never a form that
 * is a term already or that a stem reads anywhere in a word.
 */
export function nameFilterClippedTerms(): string[] {
  const terms = new Set(nameFilterTerms())
  const clipped = new Set<string>()
  for (const listed of [...PROFANITY_WORDS, ...NAME_SWEAR_WORDS]) {
    const word = listed.normalize('NFD').toLowerCase().replace(/[^a-z]/g, '')
    if (!CLIPPED_LAST_LETTERS.includes(word[word.length - 1])) continue
    const term = word.slice(0, -1)
    if (term.length < CLIPPED_TERM_MIN_LENGTH || terms.has(term)) continue
    if ((NAME_CLIPPED_EXCLUSIONS as readonly string[]).includes(term)) continue
    if (NAME_FILTER_STEMS.some((stem) => term.includes(stem))) continue
    clipped.add(term)
  }
  return Array.from(clipped).sort()
}

const VOWELS = 'aeiou'

function repeated(unit: string, min: number): string {
  return min === 0 ? `${unit}*` : min === 1 ? `${unit}+` : `${unit}{${min},}`
}

// A letter the term has `count` times in a row, written `count - taken` times or more. A vowel may
// be repeated at will. A single consonant is written once, or three times or more: twice is
// another word (Bucetta, Fodda, Cullera).
function runPattern(unit: string, letter: string, count: number, taken: number): string {
  if (VOWELS.includes(letter) || count >= 2) return repeated(unit, count - taken)
  return taken === 0 ? `(?:${unit}|${repeated(unit, 3)})` : `(?:${repeated(unit, 2)})?`
}

// The pattern of one term over a form (" word word "). A split term lets one space follow any
// letter but the last one, which is written apart (`taken`), so that the space after the word is
// not part of a letter. Only syntax JavaScript and PostgreSQL read the same way. `split` is off
// for a clipped term, whatever its length.
export function nameFilterPattern(term: string, split = term.length > UNSPLIT_TERM_MAX_LENGTH): string {
  if (!/^[a-z]+$/.test(term)) throw new Error(`name filter term is not a-z: ${term}`)
  const runs: Array<{ letter: string; count: number }> = []
  for (const letter of term) {
    const last = runs[runs.length - 1]
    if (last && last.letter === letter) last.count += 1
    else runs.push({ letter, count: 1 })
  }
  if (!split) {
    return ` ${runs.map(({ letter, count }) => runPattern(letter, letter, count, 0)).join('')} `
  }
  const parts = runs.map(({ letter, count }, index) => index === runs.length - 1
    ? `${runPattern(`(?:${letter} ?)`, letter, count, 1)}${letter}`
    : runPattern(`(?:${letter} ?)`, letter, count, 0))
  return ` ${parts.join('')} `
}

/** The pattern of a stem: the same letters, anywhere inside a word. */
export function nameFilterStemPattern(stem: string): string {
  if (!/^[a-z]+$/.test(stem)) throw new Error(`name filter stem is not a-z: ${stem}`)
  const runs: Array<{ letter: string; count: number }> = []
  for (const letter of stem) {
    const last = runs[runs.length - 1]
    if (last && last.letter === letter) last.count += 1
    else runs.push({ letter, count: 1 })
  }
  return runs.map(({ letter, count }) => runPattern(letter, letter, count, 0)).join('')
}

interface TermMatcher {
  letters: string
  pattern: string
  regex: RegExp | null
}

// The letters of a term or of a form with no spaces and no letter twice in a row. Every pattern asks
// for the letters of its term in order, only repeated or split by spaces, so a form it matches always
// holds the letters of the term.
function bareLetters(text: string): string {
  return text.replaceAll(' ', '').replace(/(.)\1+/g, '$1')
}

function termMatcher(term: string, pattern: string): TermMatcher {
  return { letters: bareLetters(term), pattern, regex: null }
}

let cachedMatchers: TermMatcher[] | null = null

function matchers(): TermMatcher[] {
  cachedMatchers ??= [
    ...nameFilterTerms().map((term) => termMatcher(term, nameFilterPattern(term))),
    ...nameFilterClippedTerms().map((term) => termMatcher(term, nameFilterPattern(term, false))),
    ...NAME_FILTER_STEMS.map((stem) => termMatcher(stem, nameFilterStemPattern(stem))),
  ]
  return cachedMatchers
}

/** Every pattern: one per term (whole words), one per clipped term (one word), then one per stem (inside a word). */
export function nameFilterPatterns(): string[] {
  return matchers().map(({ pattern }) => pattern)
}

// One RegExp per term, made the first time a form holds its letters. All the patterns in one RegExp
// take the engine hundreds of milliseconds to compile, and an Edge isolate answers nobody meanwhile.
function matchesTerm(form: string): boolean {
  const letters = bareLetters(form)
  return matchers().some((matcher) => {
    if (!letters.includes(matcher.letters)) return false
    matcher.regex ??= new RegExp(matcher.pattern)
    return matcher.regex.test(form)
  })
}

const INVISIBLE = new RegExp(NAME_FILTER_INVISIBLE_CLASS, 'g')
const MARKS = new RegExp(NAME_FILTER_MARK_CLASS, 'g')
const CAMEL_CASE = new RegExp(NAME_FILTER_CAMEL_CASE, 'g')
const ACRONYM_EDGE = new RegExp(NAME_FILTER_ACRONYM_EDGE, 'g')
const LEADING_DIGITS = new RegExp(NAME_FILTER_LEADING_DIGITS, 'g')
const TRAILING_DIGITS = new RegExp(NAME_FILTER_TRAILING_DIGITS, 'g')

function form(value: string): string {
  let spaced = ` ${translate(value, NAME_FILTER_LEET_FROM, NAME_FILTER_LEET_TO).replace(/[^a-z]+/g, ' ').trim()} `
  // Twice: two allowed entries in a row share the space between them.
  for (const allowed of NAME_FILTER_ALLOWED_WORDS) {
    spaced = spaced.replaceAll(` ${allowed} `, ' ').replaceAll(` ${allowed} `, ' ')
  }
  return spaced
}

/** The forms of a name the patterns run over: leetspeak read as letters, with and without the digits at the edges of each word. */
export function nameFilterForms(value: string): string[] {
  // By code point, as SQL left() counts.
  const folded = translate(Array.from(value).slice(0, NAME_FILTER_MAX_LENGTH).join('')
    .normalize('NFKC')
    .replace(INVISIBLE, '')
    .normalize('NFD')
    .replace(CAMEL_CASE, '$1 $2')
    .replace(ACRONYM_EDGE, '$1 $2')
    .toLowerCase()
    .replace(MARKS, ''), NAME_FILTER_LOOKALIKE_FROM, NAME_FILTER_LOOKALIKE_TO)
  const withoutEdgeDigits = folded.replace(LEADING_DIGITS, '$1 ').replace(TRAILING_DIGITS, ' $1')
  return [form(folded), form(withoutEdgeDigits)]
}

/** True when the name must be refused. Never throws: a name it cannot read passes. */
export function isNameNotAllowed(value: unknown): boolean {
  if (typeof value !== 'string' || !value) return false
  try {
    return nameFilterForms(value).some(matchesTerm)
  } catch (error) {
    console.error('[name-filter]', error instanceof Error ? error.message : String(error))
    return false
  }
}

/**
 * The rule of a nickname, for profile-name and for the form that saves it: `typed` is what the
 * player wrote and `stored` what sanitizeDisplayName makes of it. Both are read, because the
 * sanitizer drops the symbols of "c@ralho" before the filter could read them (a symbol in the
 * place of the last letter leaves a clipped term, which the stored name is refused for).
 * isProfaneDisplayName stays in the rule: a room shows "Jogador" for a stored name it refuses.
 */
export function isDisplayNameNotAllowed(typed: unknown, stored: string): boolean {
  return isProfaneDisplayName(stored) || isNameNotAllowed(stored) || isNameNotAllowed(typed)
}
