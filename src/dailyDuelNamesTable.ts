import type { DailyDuelNamesTable } from './dailyDuelNames'

// The duel names of the coming days, for the first render of the Home's Daily card: an unscheduled
// duel reads its names from the squad pool, a lazy chunk that lands after mount, and the number of
// lines of the title depends on them.
//
// This file is the table of a run without the build plugin (the tests): no table, so the card holds
// the title with its placeholder until the pool lands. In `vite` and `vite build` the plugin
// `dailyDuelNamesTable` (vite.daily-duel-names.ts) replaces this module with the table that
// `buildDailyDuelNamesTable` (src/dailyDuelNamesTableBuild.ts) computes from the squads at that
// moment. Only the Home imports it, so the table ships in the Home chunk.
export const DAILY_DUEL_NAMES_TABLE: DailyDuelNamesTable | null = null
