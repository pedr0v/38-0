import { stageLabel } from '../engine/season'
import { L } from '../i18n'
import { type MultiplayerCompetition } from '../multiplayer'

export function multiplayerErrorCode(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export type ParsedChatBanError = { bannedUntil: string | null }

export function parseChatBanError(error: unknown): ParsedChatBanError | null {
  const code = multiplayerErrorCode(error)
  if (code === 'chat_banned') return { bannedUntil: null }
  if (!code.startsWith('chat_banned:')) return null
  const rawExpiry = code.slice('chat_banned:'.length)
  const expiryMs = Date.parse(rawExpiry)
  return { bannedUntil: Number.isFinite(expiryMs) ? new Date(expiryMs).toISOString() : null }
}

export type MultiplayerLegLabel = {
  stage: string
  separator: '—' | '·'
  leg: 'ida' | 'volta'
}

export function multiplayerLegLabel(label: string): MultiplayerLegLabel | null {
  const match = /^(.*?)\s*([—·])\s*(ida|volta)$/i.exec(label.trim())
  if (!match) return null
  return {
    stage: match[1].trim(),
    separator: match[2] as MultiplayerLegLabel['separator'],
    leg: match[3].toLowerCase() as MultiplayerLegLabel['leg'],
  }
}

// The server labels the stage after the groups 'play-off' in a Copa Sudamericana room and in a
// Champions League room. The Copa Sudamericana calls it what the solo game does (stageLabel in
// src/engine/season.ts: Repescagem, Knockout play-off, Repechaje), like the description of the room.
export function soloPlayoffStageName(competition: MultiplayerCompetition | undefined): string | null {
  return competition === 'sudamericana' ? stageLabel('playoff') : null
}

function localizedMultiplayerStageLabel(label: string, competition?: MultiplayerCompetition): string | null {
  switch (label.trim().toLowerCase()) {
    case 'groups': return L(label, 'Group stage', 'Fase de grupos')
    case 'grupos': return L(label, 'Groups', 'Grupos')
    case 'fase de liga': return L(label, 'League phase', 'Fase de liga')
    case 'play-off': return soloPlayoffStageName(competition) ?? L(label, 'Play-off', 'Play-off')
    case '16 avos': return L(label, 'Round of 32', 'Dieciseisavos')
    case 'oitavas': return L(label, 'Round of 16', 'Octavos')
    case 'quartas': return L(label, 'Quarter-finals', 'Cuartos')
    case 'semis':
    case 'semifinais': return L(label, 'Semi-finals', 'Semifinales')
    case 'semifinal': return L(label, 'Semi-final', 'Semifinal')
    case 'final': return L(label, 'Final', 'Final')
    case 'campeão definido': return L(label, 'Champion decided', 'Campeón definido')
    default: return null
  }
}

export function localizedMultiplayerRoundLabel(label: string, competition?: MultiplayerCompetition): string {
  const trimmed = label.trim()
  const round = /^Rodada\s+(\d+)$/i.exec(trimmed)
  if (round) return L(label, `Round ${round[1]}`, `Jornada ${round[1]}`)

  const leagueRound = /^Fase de liga\s*·\s*(\d+)(?:ª|a)?\s+rodada$/i.exec(trimmed)
  if (leagueRound) return L(label, `League phase · Round ${leagueRound[1]}`, `Fase de liga · Jornada ${leagueRound[1]}`)

  const groupRound = /^Grupos\s*·\s*(\d+)(?:ª|a)?\s+rodada$/i.exec(trimmed)
  if (groupRound) return L(label, `Group stage · Round ${groupRound[1]}`, `Fase de grupos · Jornada ${groupRound[1]}`)

  const leg = multiplayerLegLabel(trimmed)
  if (leg) {
    const stage = localizedMultiplayerStageLabel(leg.stage, competition)
    if (stage) {
      const legLabel = leg.leg === 'ida' ? L('ida', '1st leg', 'ida') : L('volta', '2nd leg', 'vuelta')
      return `${stage} ${leg.separator} ${legLabel}`
    }
  }

  return localizedMultiplayerStageLabel(trimmed, competition) ?? label
}

export function multiplayerRailLabel(label: string, competition?: MultiplayerCompetition): string {
  const leg = multiplayerLegLabel(label)
  if (leg) return `${localizedMultiplayerStageLabel(leg.stage, competition) ?? leg.stage} (${leg.leg === 'ida' ? '1/2' : '2/2'})`
  return localizedMultiplayerRoundLabel(label, competition)
}
