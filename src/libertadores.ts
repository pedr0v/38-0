import type { League, Mode } from './engine/sim'

// Libertadores launch model:
// soft-launches MEMBERS-ONLY, then opens to everyone after a 7-day early-access window.
export const LIB_READY = true
// Squad Bank (Banco de Elencos): built but NOT launched — owner is still deciding the member story
// (a future multiplayer encyclopedia mode would undercut the perk). Flip to true to show all entry points.
export const SQUAD_BANK_READY = false
// Brasileirão/Copa 2026 era selectors: launched 2026-07-09.
// Single-player BR26 follows the member gate of the Brazilian season; multiplayer BR26 room creation is member-only (server-enforced).
export const BR2026_READY = true
export const LIB_PUBLIC_AT: number | null = Date.UTC(2026, 5, 26, 0, 0, 0) // 2026-06-26 — open to everyone
const LIB_EARLY_MS = 7 * 24 * 3600_000
const EARLY_ACCESS_MS = 7 * 24 * 3600_000

export const SEASON_PUBLIC_AT: number | null = Date.UTC(2026, 5, 30, 0, 0, 0) // 2026-06-30 — members-only for 7 days
export const CHAMPIONS_PUBLIC_AT: number | null = Date.UTC(2026, 6, 1, 0, 0, 0) // 2026-07-01 — members-only for 7 days

export type LibPhase = 'soon' | 'members' | 'public'

// What the card DISPLAYS, from the clock alone — independent of LIB_READY, so the teaser can run early.
export function libPhase(now: number): LibPhase {
  if (LIB_PUBLIC_AT === null) return 'soon'
  if (now >= LIB_PUBLIC_AT) return 'public'
  if (now >= LIB_PUBLIC_AT - LIB_EARLY_MS) return 'members'
  return 'soon'
}

// Whether THIS user may actually enter the mode right now (needs the data ready + the right window).
export function libCanEnter(now: number, paid: boolean): boolean {
  if (!LIB_READY) return false
  const p = libPhase(now)
  return p === 'public' || (p === 'members' && paid)
}

export function earlyAccessPhase(publicAt: number | null, now: number): LibPhase {
  if (publicAt === null) return 'soon'
  if (now >= publicAt) return 'public'
  if (now >= publicAt - EARLY_ACCESS_MS) return 'members'
  return 'soon'
}

export function earlyAccessCanEnter(publicAt: number | null, now: number, paid: boolean): boolean {
  const p = earlyAccessPhase(publicAt, now)
  return p === 'public' || (p === 'members' && paid)
}

export function earlyAccessCountdown(publicAt: number | null, now: number): string {
  if (publicAt === null) return ''
  const s = Math.max(0, Math.floor((publicAt - now) / 1000))
  const pad = (n: number) => String(n).padStart(2, '0')
  const hms = `${pad(Math.floor((s % 86400) / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`
  const d = Math.floor(s / 86400)
  return d > 0 ? `${d}d ${hms}` : hms
}

export const PLAY_MAP: Record<string, { league: League; mode: Mode }> = {
  'world-cup': { league: 'selecoes', mode: 'worldcup' },
  'world-cup-2026': { league: 'wc2026', mode: 'worldcup' },
  brasileirao: { league: 'brasileirao', mode: 'roundRobin' },
  'brasileirao-2026': { league: 'brasileirao2026', mode: 'roundRobin' },
  'temporada-brasileira': { league: 'brasileirao', mode: 'season' },
  'brasileirao-mata-mata': { league: 'brasileirao', mode: 'knockout2002' },
  'copa-do-brasil': { league: 'brasileirao', mode: 'copadobrasil' },
  'premier-league': { league: 'english', mode: 'roundRobin' },
  'english-season': { league: 'english', mode: 'season' },
  'fa-cup': { league: 'english', mode: 'facup' },
  libertadores: { league: 'libertadores', mode: 'libertadores' },
  champions: { league: 'champions', mode: 'champions' },
  euro: { league: 'euro', mode: 'euro' },
}
