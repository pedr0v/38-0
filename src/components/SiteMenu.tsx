import { useAuth } from '../authContext'
import { dailyAttemptState } from '../dailyAttempts'
import { todaysChallenge } from '../engine/daily'
import { fmtNum, L, LANGS, type Lang } from '../i18n'
import { memberPerksShortLine } from '../membershipPerks'
import { isNativeExperience } from '../native'
import { siteLinks } from '../siteLinks'
import { soloCompetitions } from '../soloCompetitions'
import { useServerClock } from '../useServerClock'
import { OverlaySheet } from './OverlaySheet'
import { PushSettings } from './PushSettings'
import './SiteMenu.css'

/** The destinations of the menu. Every action closes the menu first. */
export interface SiteMenuActions {
  home: () => void
  daily: () => void
  multiplayer: () => void
  solo: () => void
  ranking: () => void
  trophies: () => void
  friends: () => void
  notifications?: () => void
  /** Present only while the Squad Bank is launched. */
  career?: () => void
  squadBank?: () => void
}

export type SiteMenuItemId = 'home' | 'daily' | 'career' | 'multiplayer' | 'solo' | 'ranking' | 'trophies' | 'friends' | 'squads' | 'notifications'

export interface SiteMenuProps {
  open: boolean
  onClose: () => void
  actions: SiteMenuActions
  /** The item of the screen on view, marked as the current page. */
  current?: SiteMenuItemId | null
  lang: Lang
  onLang: (lang: Lang) => void
  theme: 'light' | 'dark'
  onToggleTheme: () => void
  friendsUnread?: number
  notificationsUnread?: number
  /**
   * The member offer of the menu, its one member call. Null hides it (a member). A null price hides
   * the price (the native app shows the store price later). A signed-in free account finds it on
   * top; a signed-out visitor finds "Entrar / criar conta" there and the offer at the end.
   */
  memberOffer: { price: string | null } | null
  onMemberOffer: () => void
  /** Null hides the account entry (no cloud account on this build). */
  onAccount: (() => void) | null
}

const LANG_LABELS: Record<Lang, string> = { pt: 'PT', en: 'EN', es: 'ES' }

// The Daily line reads local attempts only, so the menu stays network-silent.
function useDailyLine(paid: boolean, scope: string | null): string {
  const { serverTime } = useServerClock()
  const challenge = todaysChallenge('wc', serverTime)
  const { left } = dailyAttemptState(challenge, 'main', paid, scope)
  return left > 0
    ? L(`#${challenge.number} · ${left} hoje`, `#${challenge.number} · ${left} left`, `#${challenge.number} · ${left} hoy`)
    : L(`#${challenge.number} · feito`, `#${challenge.number} · done`, `#${challenge.number} · hecho`)
}

// The menu renders nothing while closed. Each opening mounts a fresh sheet, so the Daily line and
// the focus return start from the current state.
export function SiteMenu(props: SiteMenuProps) {
  if (!props.open) return null
  return <SiteMenuSheet {...props} />
}

function SiteMenuSheet({
  open,
  onClose,
  actions,
  current = null,
  lang,
  onLang,
  theme,
  onToggleTheme,
  friendsUnread = 0,
  notificationsUnread = 0,
  memberOffer,
  onMemberOffer,
  onAccount,
}: SiteMenuProps) {
  const auth = useAuth()
  const nativeExperience = isNativeExperience()
  const dailyLine = useDailyLine(auth.paid, auth.userId)
  const soloCount = soloCompetitions().length
  const run = (action: () => void) => () => {
    onClose()
    action()
  }

  const items: { id: SiteMenuItemId; label: string; sub?: string; badge?: number; action: () => void }[] = [
    ...(actions.notifications ? [{ id: 'notifications' as const, label: L('Notificações', 'Notifications', 'Notificaciones'), badge: notificationsUnread, action: actions.notifications }] : []),
    { id: 'home', label: L('Início', 'Home', 'Inicio'), action: actions.home },
    { id: 'daily', label: L('Desafio do Dia', 'Daily Challenge', 'Desafío del Día'), sub: dailyLine, action: actions.daily },
    ...(actions.career ? [{ id: 'career' as const, label: L('Carreira', 'Career', 'Carrera'), action: actions.career }] : []),
    { id: 'multiplayer', label: L('Multiplayer', 'Multiplayer', 'Multijugador'), action: actions.multiplayer },
    {
      id: 'solo',
      label: L('Jogar sozinho', 'Play solo', 'Jugar solo'),
      sub: L(`${soloCount} campeonatos`, `${soloCount} competitions`, `${soloCount} campeonatos`),
      action: actions.solo,
    },
    { id: 'ranking', label: L('Ranking', 'Ranking', 'Ranking'), action: actions.ranking },
    { id: 'trophies', label: L('Troféus', 'Trophies', 'Trofeos'), action: actions.trophies },
    { id: 'friends', label: L('Amigos', 'Friends', 'Amigos'), badge: friendsUnread, action: actions.friends },
    ...(actions.squadBank
      ? [{ id: 'squads' as const, label: L('Elencos', 'Squads', 'Plantillas'), action: actions.squadBank }]
      : []),
  ]

  const accountLabel = auth.isRegistered
    ? L('Minha conta', 'My account', 'Mi cuenta')
    : L('Entrar / criar conta', 'Sign in / create account', 'Entrar / crear cuenta')
  const links = siteLinks(nativeExperience).filter((link) => link.id === 'about' || link.id === 'privacy' || link.id === 'x')

  // A signed-out visitor meets the account first (Pedro, 17/11): "Entrar / criar conta" opens the
  // menu and the member offer closes it. A signed-in account keeps the offer on top and "Minha
  // conta" in the footer.
  // The store apps keep their menu as it was.
  const signedOut = !auth.isRegistered && !nativeExperience
  const accountEntry = onAccount && (
    <button
      type="button"
      className={`site-menu-account${signedOut ? ' is-first' : ''}`}
      data-account-entry
      aria-label={auth.isRegistered
        ? L('Abrir conta', 'Open account', 'Abrir cuenta')
        : L('Entrar ou criar conta', 'Sign in or create account', 'Entrar o crear cuenta')}
      onClick={run(onAccount)}
    >
      {accountLabel}
    </button>
  )
  const offer = memberOffer && (
    <button type="button" className={`site-menu-offer${signedOut ? ' is-last' : ''}`} onClick={run(onMemberOffer)}>
      <span className="site-menu-offer-text">
        <b>★ {L('Seja membro', 'Become a member', 'Hazte miembro')}</b>
        <span>{memberPerksShortLine()}</span>
      </span>
      <span className="site-menu-offer-price">
        {memberOffer.price ? `${memberOffer.price} →` : '→'}
      </span>
    </button>
  )

  const footer = (
    <div className="site-menu-footer">
      {!signedOut && accountEntry}
      <p className="site-menu-links">
        {links.map((link, index) => (
          <span key={link.id}>
            {index > 0 && <span aria-hidden="true"> · </span>}
            <a
              href={link.href}
              {...(link.external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
            >
              {link.label}
            </a>
          </span>
        ))}
      </p>
    </div>
  )

  return (
    <OverlaySheet
      open={open}
      onClose={onClose}
      desktop="drawer"
      mobileTop={0}
      labelledBy="site-menu-title"
      className="site-menu"
      footer={footer}
    >
      <div className="site-menu-top">
        <h2 id="site-menu-title" className="site-menu-logo">
          <span aria-hidden="true">
            <span className="site-logo-38">38</span>–<span className="site-logo-0">0</span>
          </span>
          <span className="site-menu-sr">{L('Menu', 'Menu', 'Menú')}</span>
        </h2>
        <button
          type="button"
          className="site-menu-close"
          aria-label={L('Fechar menu', 'Close menu', 'Cerrar menú')}
          onClick={onClose}
        >
          ✕
        </button>
      </div>

      <div className="site-menu-content">
        {signedOut ? accountEntry : offer}

        <nav className="site-menu-nav" aria-label={L('Navegação', 'Navigation', 'Navegación')}>
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`site-menu-item${current === item.id ? ' is-current' : ''}`}
              aria-current={current === item.id ? 'page' : undefined}
              data-menu-item={item.id}
              onClick={run(item.action)}
            >
              <span className="site-menu-item-label">{item.label}</span>
              {item.badge ? (
                <span
                  className="site-menu-badge"
                  aria-label={L(`${fmtNum(item.badge)} não lidas`, `${fmtNum(item.badge)} unread`, `${fmtNum(item.badge)} sin leer`)}
                >
                  {fmtNum(item.badge)}
                </span>
              ) : item.sub ? (
                <span className="site-menu-item-sub">{item.sub}</span>
              ) : null}
            </button>
          ))}
        </nav>

        <div className="site-menu-settings">
          <div className="site-menu-setting">
            <span id="site-menu-lang-label">{L('Idioma', 'Language', 'Idioma')}</span>
            <div className="site-menu-langs" role="group" aria-labelledby="site-menu-lang-label">
              {LANGS.map((option) => (
                <button
                  key={option}
                  type="button"
                  lang={option === 'pt' ? 'pt-BR' : option}
                  aria-pressed={lang === option}
                  onClick={() => onLang(option)}
                >
                  {LANG_LABELS[option]}
                </button>
              ))}
            </div>
          </div>
          <button
            type="button"
            className="site-menu-setting site-menu-theme"
            role="switch"
            aria-checked={theme === 'dark'}
            onClick={onToggleTheme}
          >
            <span>{L('Modo noturno', 'Night mode', 'Modo nocturno')}</span>
            <span className="site-menu-switch" aria-hidden="true"><span /></span>
          </button>
          <PushSettings />
        </div>

        {signedOut && offer}
      </div>
    </OverlaySheet>
  )
}
