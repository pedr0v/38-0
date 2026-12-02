import { readdir, readFile } from 'node:fs/promises'
import { basename, dirname, resolve } from 'node:path'
import type { PluginOption } from 'vite'

import type { LocalizedText, Squad } from './src/data/types'
import { hasV7Edition, v7EditionSquads } from './src/data/squadEditions'

const SQUAD_LANGUAGE_QUERY = 'squad-lang'
export const JSON_BACKED_POOLS = new Set([
  'brasileirao',
  'brasileirao2026',
  'cup',
  'english',
  'englishcup',
  'selecoes',
  'wc2026',
  'euro',
  'libertadores',
  'copaamerica',
  'clubworldcup',
  'bundesliga',
  'seriea',
  'ligue1',
  'mls',
  'ligamx',
  'argentina',
  'sudamericana',
])

export type LanguageProjectedSquad = Omit<Squad, 'title' | 'curiosity'> & {
  title: string
  curiosity: string
}
export type SquadLanguage = 'pt' | 'en' | 'es'

function projectText(text: LocalizedText, lang: SquadLanguage): string {
  if (typeof text === 'string') return text
  return text[lang] ?? text.en ?? text.pt
}

// Kept pure and exported so the invariant test exercises the exact projection used by the plugin.
export function projectSquadLanguage(squad: Squad, lang: SquadLanguage): LanguageProjectedSquad {
  return {
    ...squad,
    title: projectText(squad.title, lang),
    curiosity: projectText(squad.curiosity, lang),
  }
}

// `optional`: a chunk that v8 only added squads to has no frozen v7 files.
async function readJsonDir(dir: string, optional = false): Promise<{ paths: string[]; squads: Squad[] }> {
  const entries = optional ? await readdir(dir).catch(() => [] as string[]) : await readdir(dir)
  const filenames = entries.filter((file) => file.endsWith('.json')).sort()
  const paths = filenames.map((filename) => resolve(dir, filename))
  return { paths, squads: await Promise.all(paths.map(async (path) => JSON.parse(await readFile(path, 'utf8')) as Squad)) }
}

async function readJsonPool(modulePath: string, pool: string): Promise<Squad[]> {
  return (await readJsonDir(resolve(dirname(modulePath), 'squads', pool))).squads
}

// squadsData.<pool>.v7.ts: the pool as engine v7 played it (src/data/squadEditions.ts).
function v7FrozenDir(modulePath: string, pool: string): string {
  return resolve(dirname(modulePath), 'v7', 'squads', pool)
}

async function readV7JsonPool(modulePath: string, pool: string): Promise<Squad[]> {
  const frozen = (await readJsonDir(v7FrozenDir(modulePath, pool), true)).squads
  return v7EditionSquads(pool, await readJsonPool(modulePath, pool), frozen)
}

// squadsData.champions.ts is generated: one `SQUADS` array literal that is valid JSON.
export function parseGeneratedChampionsPool(source: string, modulePath: string): Squad[] {
  const declaration = source.indexOf('export const SQUADS')
  const assignment = source.indexOf('=', declaration)
  const arrayStart = source.indexOf('[', assignment)
  if (declaration < 0 || assignment < 0 || arrayStart < 0) {
    throw new Error(`Could not find the generated SQUADS array in ${modulePath}`)
  }
  return JSON.parse(source.slice(arrayStart)) as Squad[]
}

async function readGeneratedChampionsPool(modulePath: string): Promise<Squad[]> {
  return parseGeneratedChampionsPool(await readFile(modulePath, 'utf8'), modulePath)
}

async function readPool(modulePath: string, pool: string): Promise<Squad[]> {
  if (pool === 'champions') return readGeneratedChampionsPool(modulePath)
  if (!JSON_BACKED_POOLS.has(pool)) throw new Error(`Unknown squad pool: ${pool}`)
  return readJsonPool(modulePath, pool)
}

export function squadLanguagePools(): PluginOption {
  return {
    name: 'squad-language-pools',
    enforce: 'pre',
    async load(id) {
      const [modulePath, query = ''] = id.split('?', 2)
      const lang = new URLSearchParams(query).get(SQUAD_LANGUAGE_QUERY)
      if (lang !== 'pt' && lang !== 'en' && lang !== 'es') return null

      const match = basename(modulePath).match(/^squadsData\.([^.]+)(\.v7)?\.ts$/)
      if (!match) return null
      const v7 = match[2] !== undefined
      if (v7 && !hasV7Edition(match[1])) throw new Error(`No v7 edition of squad pool: ${match[1]}`)

      const squads = v7 ? await readV7JsonPool(modulePath, match[1]) : await readPool(modulePath, match[1])
      const projected = squads
        .map((squad) => projectSquadLanguage(squad, lang))
        .sort((a, b) => a.year - b.year || a.id.localeCompare(b.id))

      if (match[1] === 'champions') this.addWatchFile(modulePath)
      else {
        for (const filename of await readdir(resolve(dirname(modulePath), 'squads', match[1]))) {
          if (filename.endsWith('.json')) {
            this.addWatchFile(resolve(dirname(modulePath), 'squads', match[1], filename))
          }
        }
        if (v7) for (const path of (await readJsonDir(v7FrozenDir(modulePath, match[1]), true)).paths) this.addWatchFile(path)
      }

      return `export const SQUADS = ${JSON.stringify(projected)}\n`
    },
  }
}
