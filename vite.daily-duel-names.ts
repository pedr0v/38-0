import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createServer, createServerModuleRunner, normalizePath, type PluginOption } from 'vite'
import { dailyTitleLateFontWindows, parseFontFaces, withDailyTitleFontPreload } from './vite.daily-duel-font'

// The module the app imports, and the one that computes its content (see both for the why).
const TABLE_MODULE = 'src/dailyDuelNamesTable.ts'
const BUILD_MODULE = '/src/dailyDuelNamesTableBuild.ts'

// The stylesheet that declares the fonts of the site, with the code points of each file.
const FONT_STYLESHEET = 'public/fonts/38zero-fonts.css'

type TableEntry = readonly [string, string] | null
export type BuiltDailyDuelNamesTable = { from: number; main: TableEntry[]; extra: TableEntry[] }
export type BuiltDailyDuelMainDay = { dayIndex: number; opensAt: number; closesAt: number; names: readonly [string, string] }
export type BuiltDailyDuels = {
  table: BuiltDailyDuelNamesTable
  /** The main-slot days that have a duel title, scheduled duels included. */
  mainDays: BuiltDailyDuelMainDay[]
  /** The days left out, one message each. */
  warnings: string[]
}
type BuildModule = {
  dailyDuelNamesTableWindow(nowMs: number): { from: number; days: number }
  buildDailyDuelNamesTable(
    from: number,
    days: number,
    onError?: (dayIndex: number, slot: 'main' | 'extra', error: unknown) => void,
  ): Promise<BuiltDailyDuelNamesTable>
  dailyDuelMainDays(table: BuiltDailyDuelNamesTable): BuiltDailyDuelMainDay[]
}

/**
 * Runs the app's own duel resolver over the squads, for the days around `nowMs`.
 *
 * The resolver lives in `src/` and reads the squads the way the app does (`import.meta.glob`,
 * `import.meta.env.SSR`), so it cannot be imported from the Vite config: a short-lived Vite server
 * loads it instead, the same way the tests do. It takes about 2 s.
 */
export async function computeDailyDuels(root: string, nowMs: number): Promise<BuiltDailyDuels> {
  const server = await createServer({
    root,
    configFile: false,
    envFile: false,
    logLevel: 'error',
    appType: 'custom',
    server: { middlewareMode: true, ws: false, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  })
  const runner = createServerModuleRunner(server.environments.ssr, { hmr: false })
  try {
    const build = await runner.import(BUILD_MODULE) as BuildModule
    const { from, days } = build.dailyDuelNamesTableWindow(nowMs)
    // A day that fails to resolve is left out (the Home then waits for the squad pool, as it does on
    // a day outside the table) and reported: it must not stop a deploy.
    const warnings: string[] = []
    const table = await build.buildDailyDuelNamesTable(from, days, (dayIndex, slot, error) => {
      warnings.push(`daily duel names table: day ${dayIndex} (${slot}) left out: ${error instanceof Error ? error.message : String(error)}`)
    })
    return { table, mainDays: build.dailyDuelMainDays(table), warnings }
  } finally {
    await runner.close()
    await server.close()
  }
}

export async function computeDailyDuelNamesTable(
  root: string,
  nowMs: number,
  warn: (message: string) => void = () => {},
): Promise<BuiltDailyDuelNamesTable> {
  const { table, warnings } = await computeDailyDuels(root, nowMs)
  warnings.forEach(warn)
  return table
}

/**
 * Replaces src/dailyDuelNamesTable.ts with the table of the coming days, in `vite` and `vite build`,
 * and writes into index.html the preload of the font file that the titles of some of those days need
 * (vite.daily-duel-font.ts). One computation serves both.
 */
export function dailyDuelNamesTable(now: () => number = Date.now): PluginOption {
  let root = process.cwd()
  let duels: Promise<BuiltDailyDuels> | undefined
  const built = () => (duels ??= computeDailyDuels(root, now()))
  return {
    name: 'daily-duel-names-table',
    enforce: 'pre',
    configResolved(config) {
      root = config.root
    },
    load(id) {
      if (id.split('?', 1)[0] !== normalizePath(resolve(root, TABLE_MODULE))) return null
      return built().then(({ table, warnings }) => {
        for (const message of warnings) this.warn(message)
        return `export const DAILY_DUEL_NAMES_TABLE = ${JSON.stringify(table)}\n`
      })
    },
    transformIndexHtml: {
      order: 'pre',
      async handler(html) {
        const { mainDays } = await built()
        const faces = parseFontFaces(readFileSync(resolve(root, FONT_STYLESHEET), 'utf8'))
        return withDailyTitleFontPreload(html, dailyTitleLateFontWindows(faces, mainDays))
      },
    },
  }
}
