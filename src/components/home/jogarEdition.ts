// The date line of the Jogar masthead (JogarMasthead.tsx). Kept apart from the helpers of the tab
// itself: the masthead is in the entry chunk, the tab in the chunk of the Home.

import { getLang } from '../../i18n'

/** "sexta · 20 nov 2026": the short date of the masthead, in the language of the player. */
export function jogarEditionDate(now: number): string {
  const locale = getLang() === 'pt' ? 'pt-BR' : getLang() === 'es' ? 'es-MX' : 'en-US'
  const parts = new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'short', year: 'numeric' }).formatToParts(new Date(now))
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((item) => item.type === type)?.value ?? ''
  // "sexta-feira" is "sexta" on a line this short; "nov." loses its dot.
  const weekday = part('weekday').replace(/-feira$/u, '')
  const month = part('month').replace(/\.$/u, '')
  return getLang() === 'en'
    ? `${weekday} · ${month} ${part('day')}, ${part('year')}`
    : `${weekday} · ${part('day')} ${month} ${part('year')}`
}
