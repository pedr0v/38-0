import { trackEvent } from './analytics'
import { dailyArchiveConfig } from './dailyArchive'
import { dailyAttemptState } from './dailyAttempts'
import type { DailyChallengeScoreFields } from './dailyLeaderboard'
import { challengeDayIndex, type DailyChallenge } from './engine/daily'
import { dailyChallengeAccess } from './entitlements'
import { friendDisplayName } from './friends'
import { L } from './i18n'
import { getSupabase } from './lib/supabase'
import type { GameConfig } from './screens/Home'
import { serverMoment } from './serverClock'
import type { StorageScope } from './storageScope'

// The Daily rematch with a friend, a Patrono perk (migration 0231): a Patrono who has a ranked
// result in the Daily of today or of yesterday challenges one friend on it. The friend plays that
// Daily again as a replay run (src/dailyReplayRun.ts, kind `rematch`) and the two results are
// compared. Only the two accounts read the row; no ranking, streak, trophy or career reads it. The
// server owns every rule; this module only asks and words the answers.

/** The numbers two results are compared by. The same fields the ranked Daily keeps, minus the perfect mark. */
export type DailyRematchResult = Omit<DailyChallengeScoreFields, 'isPerfect'>

export type DailyRematchStatus = 'pending' | 'finished' | 'declined'

export interface DailyRematch {
  id: string
  /** `challenger`: this account sent it. `opponent`: this account received it. */
  role: 'challenger' | 'opponent'
  rival: { userKey: string; displayName: string | null }
  dailyNumber: number
  challengeDate: string
  status: DailyRematchStatus
  /** This account's result: the ranked one of the challenger, the replay one of the opponent. */
  mine: DailyRematchResult | null
  theirs: DailyRematchResult | null
  createdAt: string
  finishedAt: string | null
}

export type DailyRematchError =
  | 'auth-required'
  | 'patron-only'
  | 'invalid-opponent'
  | 'not-friends'
  | 'invalid-day'
  | 'no-score'
  | 'limit'
  | 'not-found'
  | 'invalid-result'
  | 'already-finished'
  // The server did not answer: worth another try.
  | 'network'
  // No backend in this build, or an answer this build cannot read.
  | 'unavailable'

const SERVER_ERRORS: readonly DailyRematchError[] = [
  'auth-required', 'patron-only', 'invalid-opponent', 'not-friends', 'invalid-day', 'no-score', 'limit',
  'not-found', 'invalid-result', 'already-finished',
]

/** Rematches one challenger sends for one Daily, until the server says its own number (`daily_rematch_limit`). */
export const DAILY_REMATCH_LIMIT = 10

/** A Daily open to a rematch now, as the server answers it: today's or yesterday's. */
export interface DailyRematchDay {
  dailyNumber: number
  challengeDate: string
  /** This account has a ranked result of that Daily to challenge on. */
  hasScore: boolean
  /** Rematches this account already sent for it: every one counts for the allowance. */
  sent: number
}

export type DailyRematchFailure = { ok: false; error: DailyRematchError }
export type DailyRematchCreateResult = { ok: true; created: boolean; rematch: DailyRematch } | DailyRematchFailure
export type DailyRematchFinishResult = { ok: true; recorded: boolean; rematch: DailyRematch } | DailyRematchFailure
export type DailyRematchListResult = {
  ok: true
  rematches: DailyRematch[]
  /** The Dailies open to a rematch, today's first. Null when the answer does not say: the screen then offers today's. */
  days: DailyRematchDay[] | null
  limit: number
} | DailyRematchFailure

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseResult(value: unknown): DailyRematchResult | null {
  if (!isRecord(value)) return null
  const whole = (['points', 'wins', 'draws', 'losses', 'goalDifference'] as const).every((key) => Number.isInteger(value[key]))
  if (!whole || typeof value.wonTitle !== 'boolean') return null
  if (value.finalPosition !== null && !Number.isInteger(value.finalPosition)) return null
  return {
    points: value.points as number,
    wins: value.wins as number,
    draws: value.draws as number,
    losses: value.losses as number,
    goalDifference: value.goalDifference as number,
    finalPosition: value.finalPosition as number | null,
    wonTitle: value.wonTitle,
  }
}

/** Reads one rematch of a server answer. Anything malformed reads as no rematch. */
export function parseDailyRematch(value: unknown): DailyRematch | null {
  if (!isRecord(value) || typeof value.id !== 'string' || !value.id) return null
  if (value.role !== 'challenger' && value.role !== 'opponent') return null
  if (value.status !== 'pending' && value.status !== 'finished' && value.status !== 'declined') return null
  if (!isRecord(value.rival) || typeof value.rival.userKey !== 'string' || !value.rival.userKey) return null
  if (typeof value.rival.displayName !== 'string' && value.rival.displayName !== null) return null
  if (!Number.isInteger(value.dailyNumber) || (value.dailyNumber as number) <= 0) return null
  if (typeof value.challengeDate !== 'string' || typeof value.createdAt !== 'string') return null
  const mine = value.mine === null ? null : parseResult(value.mine)
  const theirs = value.theirs === null ? null : parseResult(value.theirs)
  if ((value.mine !== null && !mine) || (value.theirs !== null && !theirs)) return null
  // A finished rematch has both results; the challenger's one is there from the start.
  if (value.status === 'finished' && (!mine || !theirs)) return null
  if (value.role === 'challenger' ? !mine : !theirs) return null
  return {
    id: value.id,
    role: value.role,
    rival: { userKey: value.rival.userKey, displayName: value.rival.displayName },
    dailyNumber: value.dailyNumber as number,
    challengeDate: value.challengeDate,
    status: value.status,
    mine,
    theirs,
    createdAt: value.createdAt,
    finishedAt: typeof value.finishedAt === 'string' ? value.finishedAt : null,
  }
}

/** The open Dailies of a list answer, or null when it has none it can read (it is all of them or nothing). */
function parseDays(value: unknown): DailyRematchDay[] | null {
  if (!Array.isArray(value) || value.length === 0) return null
  const days: DailyRematchDay[] = []
  for (const day of value) {
    if (!isRecord(day) || !Number.isInteger(day.dailyNumber) || (day.dailyNumber as number) <= 0) return null
    if (typeof day.challengeDate !== 'string' || typeof day.hasScore !== 'boolean') return null
    if (!Number.isInteger(day.sent) || (day.sent as number) < 0) return null
    days.push({
      dailyNumber: day.dailyNumber as number,
      challengeDate: day.challengeDate,
      hasScore: day.hasScore,
      sent: day.sent as number,
    })
  }
  return days
}

function failure(data: unknown): DailyRematchFailure {
  const error = isRecord(data) ? SERVER_ERRORS.find((code) => code === data.error) : undefined
  return { ok: false, error: error ?? 'unavailable' }
}

type Rpc = (supabase: NonNullable<Awaited<ReturnType<typeof getSupabase>>>) => PromiseLike<{ data: unknown; error: unknown }>

/** One call of a rematch RPC: the answer body, or why there is none. */
async function call(rpc: Rpc): Promise<{ ok: true; data: unknown } | DailyRematchFailure> {
  try {
    const supabase = await getSupabase()
    if (!supabase) return { ok: false, error: 'unavailable' }
    const { data, error } = await rpc(supabase)
    if (error) return { ok: false, error: 'network' }
    return { ok: true, data }
  } catch {
    return { ok: false, error: 'network' }
  }
}

/**
 * Challenges a friend on a Daily this account played ranked. The same friend and Daily again
 * answers the rematch that exists (`created` false). `daily_rematch_sent` goes out for a new one.
 */
export async function createDailyRematch(opponentKey: string, dailyNumber: number): Promise<DailyRematchCreateResult> {
  const answer = await call((supabase) => supabase.rpc('daily_rematch_create', {
    p_opponent_key: opponentKey,
    p_daily_number: dailyNumber,
  }))
  if (!answer.ok) return answer
  const data = answer.data
  if (!isRecord(data) || data.ok !== true) return failure(data)
  const rematch = parseDailyRematch(data.rematch)
  if (!rematch) return { ok: false, error: 'unavailable' }
  const created = data.created === true
  if (created) trackEvent('daily_rematch_sent', { daily_id: rematch.dailyNumber })
  return { ok: true, created, rematch }
}

/**
 * Sends the result of a rematch run. The first result stands on the server: a second call (a
 * reload of the final paper, a retry) answers it and records nothing, so `daily_rematch_finished`
 * goes out once, with the outcome from this account's side.
 */
export async function finishDailyRematch(id: string, result: DailyRematchResult): Promise<DailyRematchFinishResult> {
  const answer = await call((supabase) => supabase.rpc('daily_rematch_finish', {
    p_id: id,
    p_points: result.points,
    p_wins: result.wins,
    p_draws: result.draws,
    p_losses: result.losses,
    p_goal_difference: result.goalDifference,
    p_final_position: result.finalPosition,
    p_won_title: result.wonTitle,
  }))
  if (!answer.ok) return answer
  const data = answer.data
  if (!isRecord(data) || data.ok !== true) return failure(data)
  const rematch = parseDailyRematch(data.rematch)
  if (!rematch || !rematch.mine || !rematch.theirs) return { ok: false, error: 'unavailable' }
  const recorded = data.recorded === true
  if (recorded) {
    trackEvent('daily_rematch_finished', {
      daily_id: rematch.dailyNumber,
      outcome: dailyRematchOutcome(rematch.mine, rematch.theirs),
    })
  }
  return { ok: true, recorded, rematch }
}

/** Turns down a rematch this account received. */
export async function declineDailyRematch(id: string): Promise<{ ok: true } | DailyRematchFailure> {
  const answer = await call((supabase) => supabase.rpc('daily_rematch_decline', { p_id: id }))
  if (!answer.ok) return answer
  return isRecord(answer.data) && answer.data.ok === true ? { ok: true } : failure(answer.data)
}

/**
 * This account's rematches of the last 30 days, sent and received, newest first, with the Dailies
 * open to a rematch now and the allowance of each.
 */
export async function fetchDailyRematches(): Promise<DailyRematchListResult> {
  const answer = await call((supabase) => supabase.rpc('daily_rematches_mine'))
  if (!answer.ok) return answer
  const data = answer.data
  if (!isRecord(data) || data.ok !== true || !Array.isArray(data.rematches)) return failure(data)
  // A row this build cannot read is left out; the rest of the list still shows.
  return {
    ok: true,
    rematches: data.rematches.flatMap((row) => parseDailyRematch(row) ?? []),
    days: parseDays(data.days),
    limit: Number.isInteger(data.limit) && (data.limit as number) > 0 ? data.limit as number : DAILY_REMATCH_LIMIT,
  }
}

export type DailyRematchOutcome = 'won' | 'lost' | 'draw'

/** Who took the rematch, from `mine`'s side: points, then goal difference, then wins. */
export function dailyRematchOutcome(mine: DailyRematchResult, theirs: DailyRematchResult): DailyRematchOutcome {
  const diff = mine.points - theirs.points || mine.goalDifference - theirs.goalDifference || mine.wins - theirs.wins
  return diff > 0 ? 'won' : diff < 0 ? 'lost' : 'draw'
}

/** The rival's public name: the nick, else the start of the public key. Never an e-mail. */
export function dailyRematchRivalName(rematch: Pick<DailyRematch, 'rival'>): string {
  return friendDisplayName(rematch.rival)
}

/**
 * The config that starts the run of a rematch: the Daily of its day as a replay (the deal of
 * `dailyArchiveConfig`), marked as a rematch and carrying the row it answers.
 */
export function dailyRematchConfig(rematch: Pick<DailyRematch, 'id' | 'rival'>, challenge: DailyChallenge, teamName: string): GameConfig {
  return {
    ...dailyArchiveConfig(challenge, teamName),
    dailyReplay: 'rematch',
    dailyRematch: { id: rematch.id, rivalName: dailyRematchRivalName(rematch) },
  }
}

/**
 * True while a rematch has to wait for the ranked Daily: it is today's Daily and this account
 * still has a ranked attempt of it left on this device. A rematch deals the same draft and the same
 * opponents, so playing it first would be a free practice of a run that still counts. A Daily this
 * account cannot play ranked (a member competition, for a free account) has nothing to wait for.
 */
export function dailyRematchWaitsForRanked(
  challenge: Pick<DailyChallenge, 'group' | 'dayIndex' | 'league' | 'mode'>,
  paid: boolean,
  scope: StorageScope | undefined,
  now: number,
): boolean {
  if (challenge.dayIndex !== challengeDayIndex(serverMoment(now))) return false
  if (!dailyChallengeAccess(challenge.league, challenge.mode, paid, now).canEnter) return false
  return dailyAttemptState(challenge, 'main', paid, scope).left > 0
}

/** What the row and the start of a run say while a rematch waits for the ranked Daily of today. */
export function dailyRematchWaitText(): string {
  return L('Jogue o seu Desafio de hoje primeiro', "Play today's Challenge of your own first", 'Juega primero tu Desafío de hoy')
}

/** The message a Patrono sends a friend after a rematch: one sentence and the link of the rematches screen. */
export function dailyRematchShareText(dailyNumber: number, link: string): string {
  return L(
    `Te desafiei para uma revanche no Desafio do Dia #${dailyNumber} do 38-0: o mesmo draft, o resultado só entre nós dois. Joga aqui: ${link}`,
    `I challenged you to a rematch on Daily Challenge #${dailyNumber} of 38-0: the same draft, the result between the two of us. Play it here: ${link}`,
    `Te reté a una revancha en el Desafío del Día #${dailyNumber} de 38-0: el mismo draft, el resultado solo entre nosotros dos. Juégala aquí: ${link}`,
  )
}

/** "72 pts · 23V 3E 12D", the short line of one result. */
export function dailyRematchResultLine(result: DailyRematchResult): string {
  const record = L(
    `${result.wins}V ${result.draws}E ${result.losses}D`,
    `${result.wins}W ${result.draws}D ${result.losses}L`,
    `${result.wins}G ${result.draws}E ${result.losses}P`,
  )
  return `${result.points} pts · ${record}`
}

/**
 * The outcome of a finished rematch in one line, from this account's side:
 * "Você 72 × 68 Fulano: revanche vencida". Equal points name the tie-break that decided it.
 */
export function dailyRematchOutcomeLine(mine: DailyRematchResult, theirs: DailyRematchResult, rivalName: string): string {
  const outcome = dailyRematchOutcome(mine, theirs)
  const score = L(
    `Você ${mine.points} × ${theirs.points} ${rivalName}`,
    `You ${mine.points} × ${theirs.points} ${rivalName}`,
    `Tú ${mine.points} × ${theirs.points} ${rivalName}`,
  )
  const verdict = outcome === 'won'
    ? L('revanche vencida', 'rematch won', 'revancha ganada')
    : outcome === 'lost'
      ? L('revanche perdida', 'rematch lost', 'revancha perdida')
      : L('revanche empatada', 'rematch drawn', 'revancha empatada')
  const tieBreak = outcome === 'draw' || mine.points !== theirs.points
    ? ''
    : mine.goalDifference !== theirs.goalDifference
      ? L(' no saldo de gols', ' on goal difference', ' por diferencia de goles')
      : L(' no número de vitórias', ' on wins', ' por número de victorias')
  return `${score}: ${verdict}${tieBreak}`
}

/** What the lock says wherever the perk shows to an account that is not a Patrono. */
export function dailyRematchLockText(): string {
  return L(
    'Só o Patrono desafia um amigo para a revanche do Desafio do Dia.',
    'Only a Patron challenges a friend to a Daily Challenge rematch.',
    'Solo el Patrono reta a un amigo a la revancha del Desafío del Día.',
  )
}

/** What the challenge section says once every rematch of a Daily was sent. */
export function dailyRematchLimitText(limit: number = DAILY_REMATCH_LIMIT): string {
  return L(
    `Você já enviou ${limit} revanches deste Desafio. Amanhã tem outro.`,
    `You already sent ${limit} rematches of this Challenge. There is another one tomorrow.`,
    `Ya enviaste ${limit} revanchas de este Desafío. Mañana hay otro.`,
  )
}

/**
 * What a challenge refused for want of a ranked result says. Today's Daily can still be played;
 * yesterday's cannot, so there the words do not send the player to a Daily that would not count.
 */
export function dailyRematchNoScoreText(today: boolean): string {
  return today
    ? L(
        'Jogue o Desafio de hoje para desafiar um amigo.',
        "Play today's Challenge to challenge a friend.",
        'Juega el Desafío de hoy para retar a un amigo.',
      )
    : L(
        'Não achamos um resultado seu no Desafio de ontem.',
        "We found no result of yours in yesterday's Challenge.",
        'No encontramos un resultado tuyo en el Desafío de ayer.',
      )
}

/** The words a player reads for each refusal. */
export function dailyRematchErrorText(error: DailyRematchError): string {
  switch (error) {
    case 'no-score':
      return dailyRematchNoScoreText(true)
    case 'not-friends':
    case 'invalid-opponent':
      // One neutral sentence for every reason the server has: a friend on the list who blocked this
      // account is refused like a stranger, and the words must not tell the two apart.
      return L(
        'Não dá para desafiar este amigo agora.',
        'You cannot challenge this friend right now.',
        'No puedes retar a este amigo ahora.',
      )
    case 'limit':
      return dailyRematchLimitText()
    case 'patron-only':
      return dailyRematchLockText()
    case 'invalid-day':
      return L(
        'Este Desafio já fechou para revanches: vale o de hoje e o de ontem.',
        "This Challenge is closed for rematches: today's and yesterday's count.",
        'Este Desafío ya cerró para revanchas: vale el de hoy y el de ayer.',
      )
    case 'auth-required':
      return L('Entre na sua conta para jogar revanches.', 'Sign in to play rematches.', 'Inicia sesión para jugar revanchas.')
    case 'not-found':
    case 'already-finished':
      return L('Esta revanche não está mais aberta.', 'This rematch is no longer open.', 'Esta revancha ya no está abierta.')
    case 'network':
      return L('Sem conexão. Tente novamente.', 'No connection. Try again.', 'Sin conexión. Inténtalo de nuevo.')
    case 'invalid-result':
    case 'unavailable':
      return L('Não foi possível concluir agora.', 'Could not complete that right now.', 'No se pudo completar ahora.')
  }
}
