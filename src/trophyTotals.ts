// The totals of the trophy room: the header of Troféus and the numbers of the Perfil tab of the
// app shell read the same count, so the two never disagree.

import { careerCompetition } from './careerStats'
import { isTitleOutcome, recordKind, type CareerStats, type RecordEntry, type RecordKind } from './records'

export interface TrophyTotals {
  kindTotals: Record<RecordKind, { campaigns: number; titles: number }>
  campaigns: number
  titles: number
}

/**
 * Campaigns and titles, solo and multiplayer. The career counters come first; a kind the career
 * has no row for is counted from the record cards. `career` is the effective one (records.ts).
 */
export function trophyTotals(career: CareerStats, records: readonly RecordEntry[]): TrophyTotals {
  const kindTotals: TrophyTotals['kindTotals'] = {
    single: { campaigns: 0, titles: 0 },
    multiplayer: { campaigns: 0, titles: 0 },
  }
  for (const [key, row] of Object.entries(career.byComp)) {
    // A key that names no competition is not a row of the trophy room either.
    const competition = careerCompetition(key)
    if (!competition) continue
    kindTotals[competition.kind].campaigns += row.played
    kindTotals[competition.kind].titles += row.titles
  }
  for (const kind of ['single', 'multiplayer'] as const) {
    const cards = records.filter((record) => recordKind(record) === kind)
    if (kindTotals[kind].campaigns === 0 && cards.length > 0) {
      kindTotals[kind].campaigns = cards.length
      kindTotals[kind].titles = cards.filter((record) => isTitleOutcome(record.outcome)).length
    }
  }
  return {
    kindTotals,
    campaigns: Math.max(career.campaigns, kindTotals.single.campaigns + kindTotals.multiplayer.campaigns),
    titles: Math.max(career.titles, kindTotals.single.titles + kindTotals.multiplayer.titles),
  }
}
