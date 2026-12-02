// The link preview of a room invite (/s/<code>): og:title and og:description from the
// room_share_summary() RPC. All text goes through L(); the edge renders it with withLang().
import { L } from './i18n'
import {
  MULTIPLAYER_ROOM_SIZES,
  multiplayerCompetitionLabel,
  type MultiplayerCompetition,
  type MultiplayerRoomStatus,
} from './multiplayer'
import { isProfaneDisplayName } from './profanity'
import { isCount, isRecord } from './shareMeta'

const MAX_HOST_NAME_LENGTH = 40
const ROOM_STATUSES: readonly MultiplayerRoomStatus[] = ['lobby', 'drafting', 'ready', 'live', 'finished']

export interface RoomShareSummary {
  competition: MultiplayerCompetition
  capacity: number
  status: MultiplayerRoomStatus
  onlineHumans: number
  hostName: string | null
}

function cleanHostName(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const name = Array.from(value.replace(/\s+/g, ' ').trim())
    .filter((character) => {
      const code = character.codePointAt(0)!
      return code > 0x1f && code !== 0x7f
    })
    .slice(0, MAX_HOST_NAME_LENGTH)
    .join('')
    .trim()
  // A Durable Object room's host name is the stored profile name (migration 0252), which the room's
  // ticket drops when it is profane; SQL has no twin of that list, so the preview drops it here. A
  // legacy seat name was already cleaned when the seat was taken.
  return name && !isProfaneDisplayName(name) ? name : null
}

// Validates the room_share_summary() row. Unknown competitions or statuses return null.
export function parseRoomShareSummary(value: unknown): RoomShareSummary | null {
  if (!isRecord(value)) return null
  const competition = value.competition
  if (typeof competition !== 'string' || !Object.hasOwn(MULTIPLAYER_ROOM_SIZES, competition)) return null
  if (typeof value.status !== 'string' || !(ROOM_STATUSES as readonly string[]).includes(value.status)) return null
  if (!isCount(value.capacity, 1_000) || value.capacity < 1) return null
  const onlineHumans = isCount(value.online_humans, 1_000) ? Math.min(value.online_humans, value.capacity) : 0
  return {
    competition: competition as MultiplayerCompetition,
    capacity: value.capacity,
    status: value.status as MultiplayerRoomStatus,
    onlineHumans,
    hostName: cleanHostName(value.host_name),
  }
}

function roomStatusLabel(status: MultiplayerRoomStatus): string {
  if (status === 'lobby') return L('aguardando jogadores', 'waiting for players', 'esperando jugadores')
  if (status === 'drafting') return L('no draft', 'drafting', 'en el draft')
  if (status === 'ready') return L('prestes a começar', 'about to start', 'a punto de empezar')
  if (status === 'live') return L('ao vivo', 'live', 'en vivo')
  return L('encerrada', 'finished', 'terminada')
}

// "Sala de <host> · <competição> · <n>/<cap> vagas · <status>"
export function roomShareTitle(summary: RoomShareSummary): string {
  const room = summary.hostName
    ? L(`Sala de ${summary.hostName}`, `${summary.hostName}'s room`, `Sala de ${summary.hostName}`)
    : L('Sala no 38-0', 'A 38-0 room', 'Sala en 38-0')
  const seats = `${summary.onlineHumans}/${summary.capacity}`
  return [
    room,
    multiplayerCompetitionLabel(summary.competition),
    L(`${seats} vagas`, `${seats} spots`, `${seats} plazas`),
    roomStatusLabel(summary.status),
  ].join(' · ')
}

export function roomShareDescription(summary: RoomShareSummary): string {
  return summary.status === 'finished'
    ? L(
        'Essa sala já terminou. Crie a sua e chame os amigos: draft ao vivo, grátis, no navegador.',
        'This room is over. Create your own and invite friends: a live draft, free, in your browser.',
        'Esta sala ya terminó. Crea la tuya e invita a tus amigos: draft en vivo, gratis, en el navegador.',
      )
    : L(
        'Entre pelo convite: draft ao vivo com amigos e times da CPU. Grátis, no navegador.',
        'Join from the invite: a live draft with friends and CPU teams. Free, in your browser.',
        'Entra con la invitación: draft en vivo con amigos y equipos de la CPU. Gratis, en el navegador.',
      )
}
