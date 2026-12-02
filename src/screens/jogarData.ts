// What the Jogar tab of the app shell (HomeJogar.tsx) reads besides the state of the Home: the
// seven boxes of the Daily streak and the rooms of the player.

import { useEffect, useState } from 'react'
import { getLang, L } from '../i18n'
import { liveDailyStreak, type DailyStreak } from '../persistence'
import { fetchMyMultiplayerRooms, loadMultiplayerSessions } from '../multiplayerClient'
import { isMpRoomCode } from '../mpRoomRoute'
import {
  MULTIPLAYER_ROOM_SIZES,
  multiplayerCompetitionLabel,
  normalizeRoomCode,
  type MultiplayerCompetition,
} from '../multiplayer'

const DAY_MS = 24 * 3_600_000

export interface JogarStreakDay {
  /** The initial of the weekday. */
  label: string
  /** `on`: a day of the streak. `today`: today, not played yet. `off`: a day without a play. */
  state: 'on' | 'today' | 'off'
}

export interface JogarStreak {
  /** The last seven days, today last. */
  days: JogarStreakDay[]
  /** The length of the streak that is still alive. */
  length: number
}

function locale(): string {
  return getLang() === 'pt' ? 'pt-BR' : getLang() === 'es' ? 'es-MX' : 'en-US'
}

/**
 * The device keeps the length of the streak and the day of its last play, not the list of days
 * played. So the boxes are the days the streak covers: the `length` days that end at its last play
 * (today or yesterday). A play before a missed day is not kept anywhere, and is not drawn.
 */
export function jogarStreak(streak: DailyStreak, todayIndex: number, now: number): JogarStreak {
  const length = liveDailyStreak(streak, todayIndex)
  const playedToday = length > 0 && streak.last === todayIndex
  const weekday = new Intl.DateTimeFormat(locale(), { weekday: 'narrow' })
  const days: JogarStreakDay[] = []
  for (let ago = 6; ago >= 0; ago--) {
    // The streak ends today (ago 0) or yesterday (ago 1), and covers `length` days back from there.
    const first = playedToday ? 0 : 1
    const inStreak = ago >= first && ago < first + length
    days.push({
      label: weekday.format(new Date(now - ago * DAY_MS)).toLocaleUpperCase(),
      state: inStreak ? 'on' : ago === 0 ? 'today' : 'off',
    })
  }
  return { days, length }
}

export function jogarStreakLabel(length: number): string {
  return length === 1 ? L('1 dia', '1 day', '1 día') : L(`${length} dias`, `${length} days`, `${length} días`)
}

/** A room the player has a seat in. Without the answer of the server only its code is known. */
export interface JogarRoom {
  code: string
  competition: string | null
  capacity: number | null
  status: string | null
}

function savedRooms(userId: string | null): JogarRoom[] {
  const codes = new Set<string>()
  for (const saved of loadMultiplayerSessions(userId)) {
    const code = normalizeRoomCode(saved.roomCode)
    if (code) codes.add(code)
  }
  return [...codes].map((code) => ({ code, competition: null, capacity: null, status: null }))
}

/**
 * The rooms of the player, as the lobby lists them in "Suas salas": the seats this device saved,
 * then the list of the account (`list_my_rooms`, the request the lobby makes), which has the last
 * word. The request is made only for a player who has a saved seat here, so the Home of everyone
 * else asks the server nothing.
 */
export function useJogarRooms(userId: string | null): JogarRoom[] {
  const [rooms, setRooms] = useState<JogarRoom[]>(() => savedRooms(userId))
  useEffect(() => {
    const saved = savedRooms(userId)
    setRooms(saved)
    if (!userId || saved.length === 0) return
    let active = true
    void fetchMyMultiplayerRooms().then((result) => {
      if (!active || !result.ok) return
      const byCode = new Map<string, JogarRoom>()
      for (const room of result.rooms) {
        const code = normalizeRoomCode(room.code)
        if (code) byCode.set(code, { code, competition: room.competition, capacity: room.capacity, status: room.status })
      }
      // The legacy rooms only (mp-api did not answer): the Durable Object rooms saved here stay, as
      // the lobby keeps them (src/screens/Multiplayer.tsx).
      if (result.partial) {
        for (const room of saved) if (isMpRoomCode(room.code) && !byCode.has(room.code)) byCode.set(room.code, room)
      }
      setRooms([...byCode.values()])
    })
    return () => { active = false }
  }, [userId])
  return rooms
}

/** "Champions League · 8 vagas", or the way back when only the code is known. */
export function jogarRoomDetail(room: JogarRoom): string {
  if (room.competition === null || room.capacity === null) return L('Voltar para a sala', 'Return to the room', 'Volver a la sala')
  const competition = Object.hasOwn(MULTIPLAYER_ROOM_SIZES, room.competition)
    ? multiplayerCompetitionLabel(room.competition as MultiplayerCompetition)
    : L('Competição multiplayer', 'Multiplayer competition', 'Competición multijugador')
  return `${competition} · ${L(`${room.capacity} vagas`, `${room.capacity} seats`, `${room.capacity} plazas`)}`
}

/** The state of a room on its pill. `live` is the red one. */
export function jogarRoomState(status: string | null): { kind: 'live' | 'wait' | 'soft'; label: string } | null {
  switch (status) {
    case 'lobby': return { kind: 'wait', label: L('Aguardando', 'Waiting', 'Esperando') }
    case 'drafting': return { kind: 'wait', label: L('Draft', 'Draft', 'Draft') }
    case 'ready': return { kind: 'wait', label: L('Pronta', 'Ready', 'Lista') }
    case 'live': return { kind: 'live', label: L('Ao vivo', 'Live', 'En vivo') }
    case 'finished': return { kind: 'soft', label: L('Encerrada', 'Finished', 'Terminada') }
    default: return null
  }
}
