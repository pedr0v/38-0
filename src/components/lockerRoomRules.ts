import type { RosterPlayer } from '../engine/roster'
import { L } from '../i18n'

export function unavailableReason(p: RosterPlayer): string | null {
  if (p.injuredGames > 0) return L(`lesionado — ${p.injuredGames} jogo${p.injuredGames > 1 ? 's' : ''} de DM`, `injured — ${p.injuredGames} game${p.injuredGames > 1 ? 's' : ''} out`, `lesionado — ${p.injuredGames} partido${p.injuredGames > 1 ? 's' : ''} fuera`)
  if (p.suspendedGames > 0) return L(`suspenso — ${p.suspendedGames} jogo${p.suspendedGames > 1 ? 's' : ''}`, `suspended — ${p.suspendedGames} game${p.suspendedGames > 1 ? 's' : ''}`, `suspendido — ${p.suspendedGames} partido${p.suspendedGames > 1 ? 's' : ''}`)
  return null
}
