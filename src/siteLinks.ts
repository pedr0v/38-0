import { getLang, L } from './i18n'

export interface SiteLink {
  id: 'about' | 'privacy' | 'terms' | 'contact' | 'x' | 'discord'
  label: string
  href: string
  external: boolean
}

/**
 * The legal and social links of the Home footer and the menu. The native app opens the packaged
 * .html pages. It keeps the support e-mail but gets no external social links (store review rule).
 */
export function siteLinks(nativeExperience: boolean): SiteLink[] {
  const links: SiteLink[] = [
    {
      id: 'about',
      label: L('Sobre', 'About', 'Acerca de'),
      href: nativeExperience ? L('/sobre.html', '/about.html', '/about.html') : L('/sobre', '/about', '/sobre'),
      external: false,
    },
    {
      id: 'privacy',
      label: L('Privacidade', 'Privacy', 'Privacidad'),
      href: nativeExperience ? L('/privacidade.html', '/privacy-policy.html', '/privacy-policy.html') : L('/privacidade', '/privacy-policy', '/privacidade'),
      external: false,
    },
    {
      id: 'terms',
      label: L('Termos', 'Terms', 'Términos'),
      href: nativeExperience ? L('/termos.html', '/terms.html', '/terms.html') : L('/termos', '/terms', '/termos'),
      external: false,
    },
  ]
  links.push({ id: 'contact', label: L('Contato', 'Contact', 'Contacto'), href: 'mailto:pedro@38zero.com.br', external: false })
  if (nativeExperience) return links
  return [
    ...links,
    { id: 'x', label: '@jogue38zero', href: 'https://x.com/jogue38zero', external: true },
    { id: 'discord', label: 'Discord', href: 'https://discord.gg/DSvbKmnUPJ', external: true },
  ]
}

/**
 * The guide pages of the English site (scripts/site-content.mjs), for the Home footer. They exist
 * only in English, so the Portuguese Home does not link to them. Spanish gets the English pages,
 * as it does for the legal ones.
 */
export function guideLinks(): { href: string; label: string }[] {
  if (getLang() === 'pt') return []
  return [
    { href: '/how-to-play', label: L('Como jogar', 'How to play', 'Cómo jugar') },
    { href: '/competitions', label: L('Competições', 'Competitions and formats', 'Competiciones y formatos') },
    { href: '/historic-squads', label: L('Elencos históricos', 'Historic squads', 'Planteles históricos') },
    { href: '/faq', label: L('Perguntas frequentes', 'FAQ', 'Preguntas frecuentes') },
  ]
}

/** The note under the links: in the site footer, and in the profile hub of the app shell. */
export function fanGameNote(): string {
  return L(
    '38-0 · jogo de fãs · craques e clubes citados pertencem a seus donos',
    '38-0 · a fan game · players and clubs named belong to their owners',
    '38-0 · juego de fans · los jugadores y clubes mencionados pertenecen a sus dueños',
  )
}
