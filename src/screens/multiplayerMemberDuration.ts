import { L } from '../i18n'

export function multiplayerMemberDuration(memberSince: string | null, nowMs = Date.now()): string | null {
  if (!memberSince) return null
  const startedMs = Date.parse(memberSince)
  if (!Number.isFinite(startedMs) || startedMs > nowMs) return null
  const days = Math.max(0, Math.floor((nowMs - startedMs) / 86_400_000))
  if (days < 1) return L('desde hoje', 'since today', 'desde hoy')
  if (days < 30) return L(`há ${days} dia${days === 1 ? '' : 's'}`, `for ${days} day${days === 1 ? '' : 's'}`, `desde hace ${days} día${days === 1 ? '' : 's'}`)
  const months = Math.max(1, Math.floor(days / 30))
  if (months < 12) return L(`há ${months} ${months === 1 ? 'mês' : 'meses'}`, `for ${months} month${months === 1 ? '' : 's'}`, `desde hace ${months} ${months === 1 ? 'mes' : 'meses'}`)
  const years = Math.max(1, Math.floor(days / 365))
  return L(`há ${years} ano${years === 1 ? '' : 's'}`, `for ${years} year${years === 1 ? '' : 's'}`, `desde hace ${years} año${years === 1 ? '' : 's'}`)
}
