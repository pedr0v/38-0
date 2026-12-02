import { useCallback, useRef, useState } from 'react'
import { accountName } from '../accountName'
import { trackEvent } from '../analytics'
import { useAuth } from '../authContext'
import { L, type Lang } from '../i18n'
import { isNativeExperience } from '../native'
import { nativeBillingUnavailable } from '../nativeBillingUnavailable'
import { memberCallPromise, useMemberCallPrice, type MemberCallPromise, type MemberUpsell } from '../memberCallPrice'
import { useMemberCallSlot } from '../memberCallSlot'
import { usePhoneLayout } from '../usePhoneLayout'
import { useNativeBackHandler } from '../nativeBack'
import { MembershipBadge } from './MembershipBadge'
import { SiteMenu, type SiteMenuActions, type SiteMenuItemId } from './SiteMenu'
import './SiteHeader.css'

export interface SiteHeaderProps {
  /** The page name after "INÍCIO /" on an inner screen. Null on the Home. */
  crumb: string | null
  /** The menu item of the screen on view. */
  current: SiteMenuItemId | null
  onHome: () => void
  /** The App-level upsell handler. The header sends the CTA surface and the price its call printed. */
  onUpsell: MemberUpsell
  onAccount: () => void
  /**
   * Hides the member button on a screen that already sells the membership: the plans page, the
   * subscription page and the Home, whose member line is the one call of that screen.
   */
  hideMemberOffer?: boolean
  actions: SiteMenuActions
  lang: Lang
  onLang: (lang: Lang) => void
  theme: 'light' | 'dark'
  onToggleTheme: () => void
  friendsUnread?: number
  notificationsUnread?: number
}

export function SiteHeader({
  crumb,
  current,
  onHome,
  onUpsell,
  onAccount,
  hideMemberOffer = false,
  actions,
  lang,
  onLang,
  theme,
  onToggleTheme,
  friendsUnread,
  notificationsUnread,
}: SiteHeaderProps) {
  const auth = useAuth()
  const { paidResolved = true } = auth
  const phone = usePhoneLayout()
  const [menuOpen, setMenuOpen] = useState(false)
  const menuButtonRef = useRef<HTMLButtonElement | null>(null)
  const closeMenu = useCallback(() => setMenuOpen(false), [])
  useNativeBackHandler(menuOpen, closeMenu)

  // The tier is known only after the profile resolves. Until then the header shows no offer, so a
  // member never sees a flash of "Seja membro".
  const tierKnown = auth.ready && paidResolved
  // Nor in a native bundle without a store, which sells nothing: neither the button nor the menu offer.
  const showMemberOffer = auth.cloudEnabled && tierKnown && !auth.paid && !nativeBillingUnavailable()
  const showAccount = auth.cloudEnabled && auth.ready
  // The one price of every member call. Null in the native app: it shows the store price on the
  // offer screen, never a web price here.
  const memberPrice = useMemberCallPrice()
  const price = memberPrice?.label ?? null
  // The price inside the member button. A narrow header drops it (SiteHeader.css), and a button
  // without a price promises none.
  const buttonPriceRef = useRef<HTMLSpanElement | null>(null)
  // On a phone a signed-out visitor gets "Entrar" in this place (Pedro, 17/11): the account comes
  // before the offer, which stays one tap away in the menu. A signed-in free account keeps the button.
  // The store apps keep their header as it was.
  const signInFirst = phone && !auth.isRegistered && !isNativeExperience()
  // One member call per screen: the button gives way to the member line of the page (`hideMemberOffer`).
  const memberButton = useMemberCallSlot('header', showMemberOffer && !hideMemberOffer && !signInFirst)
  const name = accountName(auth.displayName, auth.email)
  const initial = (name.charAt(0) || '?').toUpperCase()
  const member = auth.paid || auth.patron

  const openOffer = (surface: string, promised?: MemberCallPromise) => {
    trackEvent('membership_cta_clicked', { surface })
    onUpsell(surface, promised)
  }
  const openMenu = () => {
    // Safari does not focus a clicked button. The sheet returns focus to this button on close.
    menuButtonRef.current?.focus()
    setMenuOpen(true)
  }

  return (
    <header className={`site-header${crumb === null ? ' is-home' : ' is-inner'}`}>
      <div className="site-header-brand">
        <button
          className="site-header-logo"
          type="button"
          onClick={onHome}
          aria-label={L('Voltar ao inicio', 'Back to home', 'Volver al inicio')}
        >
          <span className="site-logo-38" aria-hidden="true">38</span>
          <span className="site-logo-dash" aria-hidden="true">–</span>
          <span className="site-logo-0" aria-hidden="true">0</span>
        </button>
        {crumb === null ? (
          <p className="site-header-tagline">
            {L('o jornal da campanha perfeita', 'the paper of the perfect campaign', 'el diario de la campaña perfecta')}
          </p>
        ) : (
          <p className="site-header-crumb">
            <button type="button" onClick={onHome}>← {L('Início', 'Home', 'Inicio')}</button>
            <span aria-hidden="true"> / </span>
            <span>{crumb}</span>
          </p>
        )}
      </div>

      <div className="site-header-actions">
        {memberButton && (
          <button
            type="button"
            className="site-header-member member-chip"
            onClick={() => openOffer('header', memberCallPromise(memberPrice, buttonPriceRef.current))}
          >
            <span aria-hidden="true">★ </span>
            <span className="site-header-member-long">
              {L('Seja membro', 'Become a member', 'Hazte miembro')}
              {/* A narrow header drops the price to keep the breadcrumb (SiteHeader.css). */}
              {price && <span ref={buttonPriceRef} className="site-header-member-price"> · {price}</span>}
            </span>
            <span className="site-header-member-short">{L('Membro', 'Member', 'Miembro')}</span>
          </button>
        )}
        {showAccount && !auth.isRegistered && (
          <button
            type="button"
            className="site-header-signin"
            data-account-entry
            aria-label={L('Entrar ou criar conta', 'Sign in or create account', 'Entrar o crear cuenta')}
            onClick={onAccount}
          >
            {L('Entrar', 'Sign in', 'Entrar')}
          </button>
        )}
        {showAccount && auth.isRegistered && (
          <button
            type="button"
            className={`site-header-account${member ? ' is-member' : ''}${auth.patron ? ' is-patron' : ''}`}
            data-account-entry
            aria-label={L('Abrir conta', 'Open account', 'Abrir cuenta')}
            onClick={onAccount}
          >
            <span className="site-header-avatar" aria-hidden="true">{initial}</span>
            <span className="site-header-account-text" aria-hidden="true">
              <b>{name}</b>
              {/* A Patrono keeps the neon PATRONO badge that the game shows everywhere else. */}
              {auth.patron
                ? <MembershipBadge tier="patron" className="site-header-tier" />
                : member && <span className="site-header-tier">{L('★ MEMBRO', '★ MEMBER', '★ MIEMBRO')}</span>}
            </span>
          </button>
        )}
        <button
          ref={menuButtonRef}
          type="button"
          className="site-header-menu-button"
          aria-label={L('Abrir menu', 'Open menu', 'Abrir menú')}
          aria-haspopup="dialog"
          aria-expanded={menuOpen}
          onClick={openMenu}
        >
          <span aria-hidden="true">≡</span>
        </button>
      </div>

      <SiteMenu
        open={menuOpen}
        onClose={closeMenu}
        actions={actions}
        current={current}
        lang={lang}
        onLang={onLang}
        theme={theme}
        onToggleTheme={onToggleTheme}
        friendsUnread={friendsUnread}
        notificationsUnread={notificationsUnread}
        memberOffer={showMemberOffer ? { price } : null}
        onMemberOffer={() => openOffer('menu', memberCallPromise(memberPrice))}
        onAccount={auth.cloudEnabled ? onAccount : null}
      />
    </header>
  )
}
