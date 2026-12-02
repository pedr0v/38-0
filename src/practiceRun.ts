import { L } from './i18n'
import type { GameConfig } from './screens/Home'

// The practice run of the Patrono ("Draft livre (treino)"): a solo campaign with a hand-picked XI
// (src/engine/freeDraft.ts) that counts for nothing. `GameConfig.practice` marks it, from the menu
// to the saved game.

/**
 * False for a practice run. Every write a campaign makes outside its own save asks this first: the
 * trophy room and the career (and so the cloud copy and whatever reads them), the challenge link,
 * the store review moment, the member offers of a result and the campaign funnel events.
 */
export function countsForRecords(cfg: Pick<GameConfig, 'practice'>): boolean {
  return cfg.practice !== true
}

/** The analytics mark of a practice run, for the events a running campaign still sends. */
export function practiceEventFlag(cfg: Pick<GameConfig, 'practice'>): { practice?: true } {
  return countsForRecords(cfg) ? {} : { practice: true }
}

/** Only a Patrono starts a practice run; any other config starts as it always did. */
export function practiceStartAllowed(cfg: Pick<GameConfig, 'practice'>, account: { patron: boolean }): boolean {
  return countsForRecords(cfg) || account.patron
}

type PracticeChoice = Pick<GameConfig, 'league' | 'mode' | 'formationId' | 'style' | 'teamName'>

/**
 * The config of a practice run, built from the five choices alone: the classic XI on the full pool,
 * with ratings on view, and never a Daily, a friend challenge or a fixed seed. Whatever else the
 * caller's object carried is dropped.
 */
export function practiceConfig({ league, mode, formationId, style, teamName }: PracticeChoice): GameConfig {
  return { league, mode, formationId, style, teamName, encyclopedia: false, manager: false, stars: false, practice: true }
}

/** The name of the mode, as the Home entry, the lock and the picker print it. */
export function freeDraftName(): string {
  return L('Draft livre (treino)', 'Free draft (practice)', 'Draft libre (práctica)')
}

/** What the Patrono gets: the one line of the lock. */
export function freeDraftPitch(): string {
  return L(
    'Monte qualquer time, sem sorteio, e simule. Não conta para troféus nem ranking.',
    'Build any team, no draw, and simulate. It does not count for trophies or rankings.',
    'Arma cualquier equipo, sin sorteo, y simula. No cuenta para trofeos ni ranking.',
  )
}

/** The line a practice run carries from the picker to its final paper. */
export function practiceRunNotice(): string {
  return L(
    'Treino: não conta para troféus nem ranking',
    'Practice: it does not count for trophies or rankings',
    'Práctica: no cuenta para trofeos ni ranking',
  )
}
