// The names on which the two sides of the name filter are compared (npm run db:verify): the
// TypeScript module answers each one here, and public.name_not_allowed must answer the same.
//
// - the cases of tests/fixtures/name-filter-cases.json, the ones tests/name-filter.test.ts asserts;
// - every club, short name and player of the squads, the legitimate names the game itself shows;
// - for every refused term, the ways of writing around it the filter knows, and some it lets pass
//   on purpose (a doubled consonant, the term inside a longer word).
import { readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

const swap = (text, map) => Array.from(text, (ch) => map[ch] ?? ch).join('')
const LEET = { a: '4', e: '3', i: '1', o: '0', s: '5', t: '7' }
const SYMBOLS = { a: '@', s: '$' }
const ACCENTS = { a: 'á', e: 'ê', i: 'í', o: 'õ', u: 'ü', c: 'ç', n: 'ñ' }
const CYRILLIC = { a: '\u0430', e: '\u0435', o: '\u043e', p: '\u0440', c: '\u0441', x: '\u0445', k: '\u041a', t: '\u0422' }
const FULLWIDTH = Object.fromEntries(Array.from('abcdefghijklmnopqrstuvwxyz', (ch) =>
  [ch, String.fromCodePoint(ch.charCodeAt(0) - 0x61 + 0xff41)]))

/** The spellings of one term the comparison runs on. */
export function termSpellings(term) {
  const letters = Array.from(term)
  const first = letters[0]
  return [
    term,
    term.toUpperCase(),
    `${first.toUpperCase()}${term.slice(1)} FC`,
    `Real ${term}`,
    letters.join('.'),
    letters.join(' '),
    letters.join('-'),
    letters.join('_'),
    `${term.slice(0, 2)} ${term.slice(2)}`,
    swap(term, LEET),
    swap(term, SYMBOLS),
    swap(term, ACCENTS),
    swap(term, CYRILLIC),
    swap(term, FULLWIDTH),
    letters.join('\u200b'),
    term.replace(/[aeiou]/g, (vowel) => vowel.repeat(2)),
    term.replace(/[^aeiou]/g, (consonant) => consonant.repeat(2)),
    letters.map((letter) => letter.repeat(3)).join(''),
    `${term}10`,
    `10${term}`,
    `${swap(term, LEET)}10`,
    `${term}2026`,
    `${term}1fc`,
    `x${term}`,
    `${term}x`,
    `a${term}a`,
    `${term}${term}`,
    `Meu${first.toUpperCase()}${term.slice(1)}Fc`,
    `meu${term}fc`,
    `super${term}zinho`,
    `SUPER${term.toUpperCase()}ZINHO`,
    `FC${first.toUpperCase()}${term.slice(1)}`,
    `${first.toUpperCase()}${term.slice(1)}FC`,
  ]
}

function squadNames(root) {
  const names = []
  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (entry.name.endsWith('.json')) {
        const squad = JSON.parse(readFileSync(path, 'utf8'))
        names.push(squad.club, squad.shortName)
        for (const player of squad.players ?? []) names.push(player.name)
      }
    }
  }
  walk(resolve(root, 'src/data/squads'))
  return names
}

/**
 * @param {string} root the repository
 * @param {typeof import('../supabase/functions/_shared/nameFilter.ts')} filter
 * @returns {Array<[string, boolean]>} every name with the answer of the TypeScript filter
 */
export function nameFilterParityCases(root, filter) {
  const fixture = JSON.parse(readFileSync(resolve(root, 'tests/fixtures/name-filter-cases.json'), 'utf8'))
  const names = new Set([
    ...fixture.refused,
    ...fixture.allowed,
    ...squadNames(root),
    ...filter.nameFilterTerms().flatMap(termSpellings),
    ...filter.NAME_FILTER_STEMS.flatMap(termSpellings),
  ].filter((name) => typeof name === 'string' && name !== '' && !name.includes('\u0000')))
  return Array.from(names, (name) => [name, filter.isNameNotAllowed(name)])
}
