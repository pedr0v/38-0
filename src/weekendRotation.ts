// Weekend League rotation: every new Weekend room draws, on the server, its draft kind, its pool
// and its tournament format. multiplayer-room draws them with crypto.getRandomValues and the
// enter_weekend_league RPC (0173) stores them in room.settings. Clients only read them.
//
// Keep this file import-free. The edge function imports it straight from src/, and the engine
// (src/multiplayerLive.ts) reads the format from here.

export type WeekendDraftKind = 'classic' | 'live'
export type WeekendPoolKind = 'full' | 'clubs' | 'nations'
export type WeekendFormat = 'knockout16' | 'league16' | 'groups16' | 'champions16'

export interface WeekendRotation {
  draftKind: WeekendDraftKind
  pool: WeekendPoolKind
  format: WeekendFormat
}

// settings.weekendRotation marks a rotation room. Rooms without it keep the format they started
// with: 16 seats play the two-legged group rooms (0162), 32 seats the two-legged knockout.
export const WEEKEND_ROTATION_VERSION = 1
// Every rotation room has 16 seats.
export const WEEKEND_ROTATION_CAPACITY = 16

// Draw A, 1/4 each: the classic individual draft with the whole pool, clubs only or national teams
// only, or the live draft (always the whole pool).
export const WEEKEND_DRAFT_OPTIONS: readonly { draftKind: WeekendDraftKind; pool: WeekendPoolKind }[] = [
  { draftKind: 'classic', pool: 'full' },
  { draftKind: 'classic', pool: 'clubs' },
  { draftKind: 'classic', pool: 'nations' },
  { draftKind: 'live', pool: 'full' },
]

// Draw B, 1/4 each. Every format has 16 teams and single matches only, the final included.
export const WEEKEND_FORMATS: readonly WeekendFormat[] = ['knockout16', 'league16', 'groups16', 'champions16']

// Rounds per format: knockout 16-8-4-2; league 15 rounds; groups 3 matchdays + quarterfinals,
// semifinals and final; Champions 6 league-phase rounds + play-off + quarterfinals, semifinals, final.
export const WEEKEND_FORMAT_ROUNDS: Readonly<Record<WeekendFormat, number>> = {
  knockout16: 4,
  league16: 15,
  groups16: 6,
  champions16: 10,
}

// A source of uniform uint32 values. The server passes a CSPRNG (crypto.getRandomValues); tests
// pass a seeded source.
export type WeekendRotationRandom = () => number

// Unbiased index in [0, n): rejection sampling over uint32 values.
function uniformIndex(random: WeekendRotationRandom, n: number): number {
  const limit = Math.floor(0x1_0000_0000 / n) * n
  for (let attempt = 0; attempt < 64; attempt++) {
    const value = random() >>> 0
    if (value < limit) return value % n
  }
  throw new Error('weekend-rotation-random')
}

// Draws the draft/pool and the format independently. Without the live draft (WEEKEND_LIVE_DRAFT=0)
// the draft draw keeps only the three classic options.
export function drawWeekendRotation(random: WeekendRotationRandom, options: { liveDraft: boolean }): WeekendRotation {
  const drafts = options.liveDraft ? WEEKEND_DRAFT_OPTIONS : WEEKEND_DRAFT_OPTIONS.filter((option) => option.draftKind !== 'live')
  const draft = drafts[uniformIndex(random, drafts.length)]
  const format = WEEKEND_FORMATS[uniformIndex(random, WEEKEND_FORMATS.length)]
  return { draftKind: draft.draftKind, pool: draft.pool, format }
}

// Reads a stored draw. Anything else than one of the drawable combinations is not a rotation room.
export function weekendRotationFromSettings(settings: unknown): WeekendRotation | null {
  if (!settings || typeof settings !== 'object') return null
  const value = settings as Record<string, unknown>
  if (value.weekendRotation !== WEEKEND_ROTATION_VERSION) return null
  const draft = WEEKEND_DRAFT_OPTIONS.find((option) => option.draftKind === value.draftKind && option.pool === value.pool)
  const format = WEEKEND_FORMATS.find((entry) => entry === value.format)
  return draft && format ? { draftKind: draft.draftKind, pool: draft.pool, format } : null
}

export function weekendRotationOf(room: { competition?: unknown; capacity?: unknown; settings?: unknown } | null | undefined): WeekendRotation | null {
  if (!room || room.competition !== 'weekend' || Number(room.capacity) !== WEEKEND_ROTATION_CAPACITY) return null
  return weekendRotationFromSettings(room.settings)
}

export function weekendRoomFormat(room: { competition?: unknown; capacity?: unknown; settings?: unknown } | null | undefined): WeekendFormat | null {
  return weekendRotationOf(room)?.format ?? null
}

// The pool kind of a classic Weekend draft. Legacy Weekend rooms (no rotation) use the whole pool.
export function weekendRoomPoolKind(room: { competition?: unknown; capacity?: unknown; settings?: unknown } | null | undefined): WeekendPoolKind {
  return weekendRotationOf(room)?.pool ?? 'full'
}

// ---------------------------------------------------------------------------------------------
// Final placement of a finished rotation room (multiplayer_results.final_rank).
//
// 1        champion
// 2        runner-up (final loser)
// 3-4      semifinal losers
// 5-8      quarterfinal losers
// 9-16     knockout16: round-of-16 losers
// 9-12     champions16: play-off losers
// 9-16     groups16: group stage (third places, then fourth places)
// 13-16    champions16: league phase 13th to 16th
// 1-16     league16: the final table
//
// Losers of the same knockout round keep the bracket order, like every other cup room. Teams out
// before the knockout keep their standing: league table order, or group position then points, goal
// difference and goals for. Ids that appear nowhere else follow in the given participant order.
// ---------------------------------------------------------------------------------------------

type LooseRow = Record<string, unknown>

function looseText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function looseNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function looseRows(value: unknown): LooseRow[] {
  return Array.isArray(value) ? value.filter((entry): entry is LooseRow => !!entry && typeof entry === 'object') : []
}

function bracketLosersByRound(liveState: LooseRow): string[][] {
  const rounds: string[][] = []
  for (const round of looseRows(liveState.bracket)) {
    const losers: string[] = []
    for (const fixture of looseRows(round.fixtures)) {
      const winner = looseText(fixture.winnerPlayerId)
      const home = looseText(fixture.homePlayerId)
      const away = looseText(fixture.awayPlayerId)
      if (!winner || !home || !away) continue
      const loser = winner === home ? away : winner === away ? home : null
      if (loser && !losers.includes(loser)) losers.push(loser)
    }
    if (losers.length > 0) rounds.push(losers)
  }
  return rounds
}

function groupStageOrder(liveState: LooseRow): string[] {
  const entries: { playerId: string; position: number; pts: number; gd: number; gf: number }[] = []
  for (const group of looseRows(liveState.groups)) {
    looseRows(group.table).forEach((row, position) => {
      const playerId = looseText(row.playerId)
      if (!playerId) return
      entries.push({ playerId, position, pts: looseNumber(row.pts), gd: looseNumber(row.gf) - looseNumber(row.ga), gf: looseNumber(row.gf) })
    })
  }
  return entries
    .sort((a, b) => a.position - b.position || b.pts - a.pts || b.gd - a.gd || b.gf - a.gf || (a.playerId < b.playerId ? -1 : a.playerId > b.playerId ? 1 : 0))
    .map((entry) => entry.playerId)
}

function tableOrder(liveState: LooseRow): string[] {
  return looseRows(liveState.table).map((row) => looseText(row.playerId)).filter((id): id is string => !!id)
}

export function weekendRotationFinalOrder(format: WeekendFormat, liveState: unknown, participantIds: readonly string[]): string[] {
  const state = liveState && typeof liveState === 'object' ? liveState as LooseRow : {}
  const order: string[] = []
  const add = (id: string | null) => {
    if (id && !order.includes(id)) order.push(id)
  }
  if (format === 'league16') {
    // The engine keeps the table sorted with the league tiebreakers, and its first row is the champion.
    add(looseText(state.championPlayerId))
    tableOrder(state).forEach(add)
  } else {
    add(looseText(state.championPlayerId))
    const losers = bracketLosersByRound(state)
    for (let index = losers.length - 1; index >= 0; index--) losers[index].forEach(add)
    if (format === 'groups16') groupStageOrder(state).forEach(add)
    if (format === 'champions16') tableOrder(state).forEach(add)
  }
  participantIds.forEach(add)
  return order
}
