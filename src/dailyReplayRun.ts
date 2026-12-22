import { challengeDateLabel } from './engine/daily'
import { L } from './i18n'
import type { GameConfig } from './screens/Home'

// A Daily Challenge played again outside its ranked window. The run keeps `daily: N`, so the
// engine deals the draft, the draw and the modifiers of that day (src/gameFlow.ts), and carries
// `dailyReplay`, which takes every ranked effect away: no attempt, no streak, no submission, no
// trophy, no career record. Every Daily side effect of the app asks `isRankedDaily`, never
// `config.daily` alone.

/**
 * Where a replay comes from. `archive`: the Patrono's list of past Dailies (src/dailyArchive.ts).
 * `rematch`: a friend's challenge on a Daily the friend played ranked (src/dailyRematch.ts); its
 * result goes to the two of them and nowhere else.
 */
export type DailyReplayKind = 'archive' | 'rematch'

/** What a rematch run carries from its start to its end: the server row it answers and the rival's name. */
export interface DailyRematchRun {
  id: string
  rivalName: string
}

/**
 * The attempt number every replay is traced with. The match dice of a Daily run come from the seed
 * of the day and the trace of the run, attempt included (`dailyTraceSeedKey`), so a number no
 * ranked attempt has (1 or 2) gives the replay dice of its own. That matters because the server
 * still takes a ranked run of the two days before today: with the dice of attempt 1, a replay
 * would tell the player of a ranked run still open how each line-up ends. It is also the last
 * line of defence: `daily-challenge-submit` refuses a trace with an attempt above 2.
 */
export const DAILY_REPLAY_ATTEMPT = 99

type DailyRunConfig = Pick<GameConfig, 'daily' | 'dailyReplay'>

/** True for the Daily of its own day: the run that uses an attempt and goes to the ranking. */
export function isRankedDaily(config: DailyRunConfig | null | undefined): boolean {
  return !!config && config.daily !== undefined && !config.dailyReplay
}

/** True for a Daily played again as practice: nothing of it counts anywhere. */
export function isDailyReplay(config: DailyRunConfig | null | undefined): boolean {
  return !!config && config.daily !== undefined && !!config.dailyReplay
}

type DailyRunIdentity = Pick<GameConfig, 'daily' | 'dailySlot' | 'dailyAttempt' | 'dailyReplay' | 'dailyRematch' | 'league' | 'mode' | 'seed'>

/** True when both configs are the same run of the same Daily, from its draft to its season. */
export function sameDailyRun(a: DailyRunIdentity, b: DailyRunIdentity | null | undefined): boolean {
  return !!b && a.daily !== undefined && a.daily === b.daily && a.dailySlot === b.dailySlot &&
    a.dailyAttempt === b.dailyAttempt && a.dailyReplay === b.dailyReplay && a.dailyRematch?.id === b.dailyRematch?.id &&
    a.league === b.league && a.mode === b.mode && a.seed === b.seed
}

/**
 * The rematch a replay run answers, or null: an archive run, a ranked Daily, any other game, and
 * a rematch run without the id of its row (it could never send its result).
 */
export function dailyRematchRun(config: Pick<GameConfig, 'daily' | 'dailyReplay' | 'dailyRematch'> | null | undefined): DailyRematchRun | null {
  return config && isDailyReplay(config) && config.dailyReplay === 'rematch' && config.dailyRematch?.id ? config.dailyRematch : null
}

/**
 * How a replay names its Daily wherever the run shows: where it comes from, the number and the
 * date of the day. A rematch also names the rival.
 */
export function dailyReplayLabel(dailyNumber: number, rematch?: Pick<DailyRematchRun, 'rivalName'> | null): string {
  const date = challengeDateLabel(dailyNumber)
  if (rematch) {
    return L(
      `Revanche · #${dailyNumber} (${date}) · contra ${rematch.rivalName}`,
      `Rematch · #${dailyNumber} (${date}) · vs ${rematch.rivalName}`,
      `Revancha · #${dailyNumber} (${date}) · contra ${rematch.rivalName}`,
    )
  }
  return L(
    `Arquivo de Desafios · #${dailyNumber} (${date})`,
    `Challenge archive · #${dailyNumber} (${date})`,
    `Archivo de Desafíos · #${dailyNumber} (${date})`,
  )
}

/** The line that tells the player of a replay that the run counts for nothing. */
export function dailyReplayNote(rematch?: Pick<DailyRematchRun, 'rivalName'> | null): string {
  if (rematch) {
    return L(
      'Revanche entre amigos: não vale ranking, sequência nem troféu.',
      'A rematch between friends: it counts for no ranking, streak or trophy.',
      'Revancha entre amigos: no cuenta para ranking, racha ni trofeo.',
    )
  }
  return L(
    'Treino do Arquivo de Desafios: não vale ranking, sequência nem troféu.',
    'Practice from the Challenge archive: it counts for no ranking, streak or trophy.',
    'Práctica del Archivo de Desafíos: no cuenta para ranking, racha ni trofeo.',
  )
}
