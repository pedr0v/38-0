export function isLastPromoDay(endsAt: string | null, now: number): boolean {
  if (!endsAt || Date.parse(endsAt) <= now) return false
  const day = (date: number) => new Date(date).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' })
  return day(Date.parse(endsAt) - 1) === day(now)
}
