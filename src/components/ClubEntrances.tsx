import { useEffect, useRef, useState } from 'react'
import type { MultiplayerPlayer } from '../multiplayer'
import { L } from '../i18n'
import { serverNow } from '../serverClock'
import { ClubArrival } from './ClubIdentity'

export function newClubEntrances(players: MultiplayerPlayer[], seen: Set<string>, now: number): MultiplayerPlayer[] {
  return players.filter(p => {
    const key = `${p.id}:${p.joined_at}`
    if (seen.has(key)) return false
    const age = now - Date.parse(p.joined_at)
    // Do not replay entrances when opening an old room or after resuming the app.
    if (!Number.isFinite(age) || age >= 15000 || p.draft_status === 'left') {
      seen.add(key)
      return false
    }
    // A partial snapshot can arrive before the Patron loadout. Do not consume it yet.
    if (age < 0 || p.is_patron !== true || !p.club_identity?.entrance) return false
    seen.add(key)
    return p.club_identity.entrance !== 'none'
  })
}

export function ClubEntrances({ roomId, players, viewerId }: { roomId: string; players: MultiplayerPlayer[]; viewerId?: string }) {
  const seen = useRef(new Set<string>())
  const currentRoom = useRef(roomId)
  const [arrivals, setArrivals] = useState<MultiplayerPlayer[]>([])
  const arrival = arrivals[0]
  const [enabled, setEnabled] = useState(() => {
    try { return localStorage.getItem('38-0:club-entrances') !== 'off' } catch { return true }
  })
  useEffect(() => {
    const changedRoom = currentRoom.current !== roomId
    if (changedRoom) {
      currentRoom.current = roomId
      seen.current.clear()
    }
    const next = newClubEntrances(players, seen.current, serverNow())
      .sort((a, b) => Number(b.id === viewerId) - Number(a.id === viewerId))
    if (!enabled || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      setArrivals([])
    } else if (changedRoom || next.length) {
      // Keep every arrival; previously only next[0] played although all were marked seen.
      setArrivals(previous => changedRoom ? next : [...previous, ...next])
    }
  }, [roomId, players, viewerId, enabled])
  useEffect(() => {
    if (!arrival) return
    const timer = window.setTimeout(() => setArrivals(previous => previous.slice(1)), 2800)
    return () => window.clearTimeout(timer)
  }, [arrival])
  return <><label className="club-entry-toggle"><input type="checkbox" checked={enabled} onChange={e => {
    setEnabled(e.target.checked)
    setArrivals([])
    try { localStorage.setItem('38-0:club-entrances', e.target.checked ? 'on' : 'off') } catch { /* device setting is optional */ }
  }}/>{L('Animações de entrada','Entrance animations','Animaciones de entrada')}</label>{enabled && arrival?.club_identity && <ClubArrival key={`${arrival.id}:${arrival.joined_at}`} identity={arrival.club_identity} name={arrival.display_name}/>}</>
}
