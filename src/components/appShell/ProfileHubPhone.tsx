import { useEffect, useRef, useState, type SyntheticEvent } from 'react'
import { reportDeletion, accountDeletionFailure, accountDeletionLostAccount, accountDeletionQuestion } from '../../accountDeletion'
import { accountName } from '../../accountName'
import { trackEvent } from '../../analytics'
import { useAuth } from '../../authContext'
import { askConfirm, showNotice } from '../../confirm'
import { challengeDayIndex } from '../../engine/daily'
import { hapticsEnabled, setHapticsEnabled } from '../../hapticsPreference'
import { helpFrameLink, helpFramePageUrl } from '../../helpFrameLinks'
import { fmtNum, L, LANGS, type Lang } from '../../i18n'
import { memberCallPromise, useMemberCallPrice } from '../../memberCallPrice'
import { useMemberCallSlot } from '../../memberCallSlot'
import { memberPerksShortLine } from '../../membershipPerks'
import { multiplayerFrameLabel, type MultiplayerFrameKey } from '../../multiplayerMedals'
import { multiplayerSeriesLabel } from '../../multiplayerSeries'
import { isNativeApp, isNativeExperience } from '../../native'
import { nativeBillingUnavailable } from '../../nativeBillingUnavailable'
import { ImpactStyle, nativeImpact, nativeNotify, NotificationType } from '../../nativeFeedback'
import { nativeOffline } from '../../network'
import { liveDailyStreak, loadDailyStreak } from '../../persistence'
import { effectiveCareer, loadCareer, loadRecords } from '../../records'
import { trackSheetOpen } from '../../shellEvents'
import { fanGameNote, guideLinks, siteLinks } from '../../siteLinks'
import { trophyTotals } from '../../trophyTotals'
import { useConfirmedAction } from '../../useConfirmedAction'
import { useServerClock } from '../../useServerClock'
import { ClubCrest } from '../ClubIdentity'
import { MembershipBadge } from '../MembershipBadge'
import { OverlaySheet } from '../OverlaySheet'
import { PlayerFrame } from '../PlayerFrame'
import { PushSettings } from '../PushSettings'
import { useAppShellRail } from '../../appShell'
import { AppChevron, AppGroup, AppMark, AppPill, AppRow, AppSection } from './AppKit'
import { AppDeskAside, AppDeskCols, AppDeskHead } from './AppDesk'
import type { ProfileHubProps } from './ProfileHub'
import { useProfileHubData } from './profileHubData'
// The phone alerts (PushSettings) keep the classes of the ≡ menu they came from.
import '../ClubProfileIdentity.css'
import '../SiteMenu.css'
import './AppShell.css'
import './ProfileHubPhone.css'
import './ProfileHubDesk.css'

const LANG_LABELS: Record<Lang, string> = { pt: 'PT', en: 'EN', es: 'ES' }

interface HelpPage { href: string; title: string }

/**
 * The Perfil tab in the app shell of a phone (mobile rework, phase 4): the club of the player and
 * what it has won, the membership, the settings of the app, the help pages opened inside the app,
 * and the way out of the account. Beside the side rail of a desktop (desktop rework, D3) the same
 * blocks stand in two columns under the head of the page (ProfileHubDesk.css).
 */
export function ProfileHubPhone({
  lang,
  onLang,
  theme,
  onToggleTheme,
  onAccount,
  onUpsell,
  onSubscription,
  onPlayer,
  onFriends,
  onTrophies,
  onSquadBank,
  friendsWaiting = 0,
}: ProfileHubProps) {
  const auth = useAuth()
  const { paidResolved = true } = auth
  const nativeExperience = isNativeExperience()
  const tierKnown = auth.ready && paidResolved
  const member = auth.paid || auth.patron
  const signedIn = auth.cloudEnabled && auth.ready && auth.isRegistered
  // A native bundle without a store sells nothing, so the offer row stays out there.
  const showOffer = auth.cloudEnabled && tierKnown && !auth.paid && !nativeBillingUnavailable()
  // The member call of this screen. The price is null in the store apps: the offer screen shows
  // the store price.
  const memberPrice = useMemberCallPrice()
  const offerOnScreen = useMemberCallSlot('page', showOffer)
  const hub = useProfileHubData(signedIn ? auth.userId : null)
  const { serverTime } = useServerClock()
  const [haptics, setHaptics] = useState(hapticsEnabled)
  const [helpPage, setHelpPage] = useState<HelpPage | null>(null)
  const [signingOut, setLeaving] = useState<'signout' | null>(null)
  // An object, so that the same sentence said again (a second tap while offline) is a new one.
  const [deleteError, setDeleteError] = useState<{ text: string } | null>(null)
  const deleteErrorRef = useRef<HTMLParagraphElement>(null)
  // The line opens under the last button of the page, which can be the last thing in view: the page
  // moves just enough to show it, above the tab bar or the anchor ad (the scroll margins in the CSS).
  // The focus stays where useConfirmedAction leaves it.
  useEffect(() => {
    if (deleteError) deleteErrorRef.current?.scrollIntoView?.({ block: 'nearest' })
  }, [deleteError])
  const { ask: confirmedAction, pending } = useConfirmedAction(auth.userId)
  const leaving = pending ? 'delete' : signingOut
  // Beside the side rail of a desktop: the same blocks, in two columns.
  const desk = useAppShellRail()

  const name = accountName(auth.displayName, auth.email)
  const clubName = hub.identity.clubName || name
  const profile = hub.profile
  const frameKey = (hub.identity.hideFrame ? null : profile?.equippedFrameKey ?? null) as MultiplayerFrameKey | null
  // The série label is the Arena's own word: it never goes through L() (the store apps rename the
  // official competitions there, and "Série B" is also one of them).
  const handle = [profile?.slug ? `@${profile.slug}` : null, hub.series ? multiplayerSeriesLabel(hub.series.series) : null]
    .filter(Boolean)
    .join(' · ')

  const totals = trophyTotals(effectiveCareer(loadCareer()), loadRecords())
  const streak = liveDailyStreak(loadDailyStreak(), challengeDayIndex(serverTime))
  const rooms = totals.kindTotals.multiplayer.campaigns

  const links = siteLinks(nativeExperience)
  const guides = nativeExperience ? [] : guideLinks()

  const openOffer = () => {
    trackEvent('membership_cta_clicked', { surface: 'menu' })
    onUpsell('menu', memberCallPromise(memberPrice))
  }

  const toggleHaptics = () => {
    const next = !haptics
    setHapticsEnabled(next)
    setHaptics(next)
    // The first thing a player who turns it on feels.
    if (next) void nativeImpact(ImpactStyle.Light)
  }

  const openHelp = (page: HelpPage) => {
    trackSheetOpen('help_page', 'profile_hub')
    setHelpPage(page)
  }

  // The page in the sheet is a static page of the app: a tap on one of its links goes through
  // helpFrameLink, so the frame never loads the app itself or another site.
  const watchHelpFrame = (event: SyntheticEvent<HTMLIFrameElement>) => {
    const frame = event.currentTarget
    const doc = frame.contentDocument
    if (!doc) return
    // On iOS the app, and so the page, is at capacitor://localhost.
    const pageUrl = helpFramePageUrl(doc.location?.href, frame.getAttribute('src') ?? '', window.location.href)
    // In the capture phase: a script of the page that stops the click on its way up cannot keep it
    // from this.
    doc.addEventListener('click', (click) => {
      const link = (click.target as Element | null)?.closest?.('a[href]')
      const href = link?.getAttribute('href')
      if (!href) return
      const action = helpFrameLink(href, pageUrl)
      if (action === 'stay') return
      click.preventDefault()
      if (action === 'app') {
        setHelpPage(null)
        return
      }
      if (action === 'blocked') return
      const url = new URL(href, pageUrl).href
      // The window of the app only ever takes an e-mail or a phone, which the system opens: any
      // other address there would replace the app.
      if (action === 'contact') window.location.href = url
      else if (isNativeApp()) void import('@capacitor/browser').then(({ Browser }) => Browser.open({ url })).catch(() => {})
      else window.open(url, '_blank', 'noopener,noreferrer')
    }, true)
  }

  const signOut = async () => {
    if (leaving) return
    const yes = await askConfirm({
      title: L('Sair da conta?', 'Sign out?', '¿Salir de la cuenta?'),
      text: L(
        'Suas campanhas e seus troféus ficam guardados na conta. É só entrar de novo.',
        'Your campaigns and trophies stay saved on the account. Just sign in again.',
        'Tus campañas y trofeos quedan guardados en la cuenta. Solo vuelve a entrar.',
      ),
      confirmLabel: L('Sair', 'Sign out', 'Salir'),
      surface: 'profile_hub_signout',
    })
    if (!yes) return
    setLeaving('signout')
    trackEvent('account_signed_out', { surface: 'profile_hub' })
    try {
      await auth.signOut()
    } finally {
      setLeaving(null)
    }
  }

  // Offline is told before the question, and again after the yes: the connection can drop while
  // the sheet is open.
  const blockOffline = () => {
    if (!nativeOffline()) return false
    void nativeNotify(NotificationType.Warning)
    setDeleteError({ text: L(
      'Sem internet. Conecte-se para apagar a conta pelo app.',
      'Offline. Connect to delete the account in the app.',
      'Sin internet. Conéctate para borrar la cuenta en la app.',
    ) })
    return true
  }

  // The same guarantees as the drawer's delete: one question at a time, and a yes given after the
  // account changed deletes nothing. `leaving` draws the buttons while the call runs.
  const deleteAccount = (button: HTMLElement) => {
    if (leaving) return
    setDeleteError(null)
    if (blockOffline()) return
    void confirmedAction(button, {
      ...accountDeletionQuestion(auth),
      confirmLabel: L('Apagar conta', 'Delete account', 'Borrar cuenta'),
      danger: true,
      surface: 'profile_hub_delete',
    }, async (origin) => {
      void nativeImpact(ImpactStyle.Medium)
      if (blockOffline()) return
      const result = await auth.deleteAccount(origin.userId, origin.isCurrent)
      if (!reportDeletion(result, origin.isCurrent)) return
      if (result.ok) {
        trackEvent('account_deleted', { surface: 'profile_hub' })
        void nativeNotify(NotificationType.Success)
        return
      }
      void nativeNotify(NotificationType.Error)
      const text = accountDeletionFailure(result.error)
      // The App mounts this tab again when the account leaves the device, with no line and, for
      // a visitor, no place for one: that is told in the notice of the App.
      if (accountDeletionLostAccount(result.error)) void showNotice({ text, surface: 'profile_hub_delete' })
      else setDeleteError({ text })
    })
  }

  const title = L('Perfil', 'Profile', 'Perfil')

  const account = auth.cloudEnabled && auth.ready && (
    auth.isRegistered ? (
      <section className="perfil-head" aria-label={L('Seu clube', 'Your club', 'Tu club')}>
        {/* The wrapper of the "Meu jogador" page: every frame is drawn for a crest inside it. */}
        <div className="club-public-identity perfil-crest">
          <PlayerFrame frameKey={frameKey} medalKey={profile?.equippedMedalKey} isMember={member} isPatron={auth.patron}>
            <ClubCrest identity={hub.identity} name={name} />
          </PlayerFrame>
        </div>
        <div className="perfil-head-text">
          <h2 className="perfil-name">{clubName}</h2>
          {/* The line is there from the first render: the handle and the série land in it. A
              club with a name of its own and no handle yet says whose it is. */}
          <p className="perfil-handle">{handle || (clubName !== name ? name : '\u00a0')}</p>
          {auth.patron
            ? <MembershipBadge tier="patron" />
            : tierKnown && <AppPill kind={member ? 'member' : 'soft'}>{member ? L('★ membro', '★ member', '★ miembro') : L('Conta grátis', 'Free account', 'Cuenta gratis')}</AppPill>}
        </div>
      </section>
    ) : (
      <section className="app-card perfil-signin">
        <h2>{L('Entre para salvar seus troféus', 'Sign in to save your trophies', 'Entra para guardar tus trofeos')}</h2>
        <p>{L(
          'Suas campanhas, a sequência do Desafio, o passaporte e as salas em qualquer aparelho.',
          'Your campaigns, the Daily streak, the passport and your rooms on any device.',
          'Tus campañas, la racha del Desafío, el pasaporte y tus salas en cualquier dispositivo.',
        )}</p>
        <button
          type="button"
          className="app-btn is-green"
          data-account-entry
          aria-label={L('Entrar ou criar conta', 'Sign in or create account', 'Entrar o crear cuenta')}
          onClick={onAccount}
        >
          {L('Entrar / criar conta', 'Sign in / create account', 'Entrar / crear cuenta')}
        </button>
      </section>
    )
  )

  const stats = (
    <dl className="perfil-stats" aria-label={L('Seus números', 'Your numbers', 'Tus números')}>
      <div><dd>{fmtNum(totals.titles)}</dd><dt>{L('títulos', 'titles', 'títulos')}</dt></div>
      <div><dd>{fmtNum(rooms)}</dd><dt>{L('salas', 'rooms', 'salas')}</dt></div>
      <div><dd>{fmtNum(streak)}</dd><dt>{streak === 1 ? L('dia seguido', 'day streak', 'día seguido') : L('dias seguidos', 'day streak', 'días seguidos')}</dt></div>
    </dl>
  )

  const club = (
    <AppSection>
      <AppGroup ariaLabel={L('Seu clube', 'Your club', 'Tu club')}>
        {signedIn && (
          <button
            type="button"
            className="app-row is-link"
            data-account-entry
            aria-label={L('Abrir conta', 'Open account', 'Abrir cuenta')}
            onClick={onAccount}
          >
            <AppMark tone="ink">@</AppMark>
            <span className="app-row-main" aria-hidden="true">
              <span className="app-row-title">{L('Minha conta', 'My account', 'Mi cuenta')}</span>
              <span className="app-row-sub">{auth.email ?? L('Nome, time do coração e assinatura', 'Name, favourite club and subscription', 'Nombre, equipo favorito y suscripción')}</span>
            </span>
            <AppChevron />
          </button>
        )}
        <AppRow
          leading={<AppMark tone="gold">★</AppMark>}
          title={L('Molduras e medalhas', 'Frames and medals', 'Marcos y medallas')}
          sub={frameKey
            ? multiplayerFrameLabel(frameKey)
            : L('Meu jogador e página pública', 'My player and public page', 'Mi jugador y página pública')}
          onClick={onPlayer}
        />
        <AppRow
          leading={<AppMark tone="green">T</AppMark>}
          title={L('Troféus', 'Trophies', 'Trofeos')}
          sub={L(
            `${fmtNum(totals.titles)} ${totals.titles === 1 ? 'título' : 'títulos'} · ${fmtNum(totals.campaigns)} ${totals.campaigns === 1 ? 'campanha' : 'campanhas'}`,
            `${fmtNum(totals.titles)} ${totals.titles === 1 ? 'title' : 'titles'} · ${fmtNum(totals.campaigns)} ${totals.campaigns === 1 ? 'campaign' : 'campaigns'}`,
            `${fmtNum(totals.titles)} ${totals.titles === 1 ? 'título' : 'títulos'} · ${fmtNum(totals.campaigns)} ${totals.campaigns === 1 ? 'campaña' : 'campañas'}`,
          )}
          onClick={onTrophies}
        />
        <AppRow
          leading={<AppMark tone="blue">A</AppMark>}
          title={L('Amigos', 'Friends', 'Amigos')}
          trailing={friendsWaiting > 0 && (
            <span
              className="app-shell-badge is-inline"
              aria-label={L(`${fmtNum(friendsWaiting)} novidades`, `${fmtNum(friendsWaiting)} new`, `${fmtNum(friendsWaiting)} novedades`)}
            >
              {fmtNum(Math.min(friendsWaiting, 99))}
            </span>
          )}
          onClick={onFriends}
        />
        {onSquadBank && (
          <AppRow leading={<AppMark tone="red">E</AppMark>} title={L('Elencos', 'Squads', 'Plantillas')} onClick={onSquadBank} />
        )}
      </AppGroup>
    </AppSection>
  )

  const membership = auth.cloudEnabled && tierKnown && (auth.paid || offerOnScreen) && (
    <AppSection>
      <AppGroup ariaLabel={L('Membro', 'Member', 'Miembro')}>
        {auth.paid ? (
          <AppRow
            leading={<AppMark tone="ink">★</AppMark>}
            title={auth.patron ? L('Patrono 38-0', '38-0 Patron', 'Patrono 38-0') : L('Membro 38-0', '38-0 Member', 'Miembro 38-0')}
            sub={L('Minha assinatura', 'My subscription', 'Mi suscripción')}
            onClick={onSubscription}
          />
        ) : (
          <AppRow
            className="perfil-offer"
            leading={<AppMark tone="ink">★</AppMark>}
            title={L('Seja membro 38-0', 'Become a 38-0 member', 'Hazte miembro 38-0')}
            sub={memberPerksShortLine()}
            trailing={memberPrice?.label ? <span className="perfil-price">{memberPrice.label}</span> : undefined}
            onClick={openOffer}
          />
        )}
      </AppGroup>
    </AppSection>
  )

  // Beside the rail of a desktop the settings are those of the site (the prototype's "Site"): the
  // phone alerts and the vibration are of the store apps, which never show the rail.
  const settings = (
    <AppSection title={desk && !nativeExperience ? L('Site', 'Website', 'Sitio web') : 'App'} titleId="perfil-app-title" kicker>
      <AppGroup className="perfil-settings">
        <PushSettings />
        {isNativeApp() && (
          <AppRow
            title={L('Vibração', 'Vibration', 'Vibración')}
            sub={L('Ao contratar, no gol e nos avisos', 'On a signing, a goal and alerts', 'Al fichar, en el gol y en los avisos')}
            trailing={(
              <button
                type="button"
                className="perfil-switch"
                role="switch"
                aria-checked={haptics}
                aria-label={L('Vibração', 'Vibration', 'Vibración')}
                onClick={toggleHaptics}
              />
            )}
          />
        )}
        <AppRow
          title={<span id="perfil-theme-label">{L('Tema', 'Theme', 'Tema')}</span>}
          trailing={(
            <span className="perfil-miniseg" role="group" aria-labelledby="perfil-theme-label">
              <button type="button" aria-pressed={theme === 'light'} onClick={() => { if (theme !== 'light') onToggleTheme() }}>
                {L('Dia', 'Day', 'Día')}
              </button>
              <button type="button" aria-pressed={theme === 'dark'} onClick={() => { if (theme !== 'dark') onToggleTheme() }}>
                {L('Noite', 'Night', 'Noche')}
              </button>
            </span>
          )}
        />
        <AppRow
          title={<span id="perfil-lang-label">{L('Idioma', 'Language', 'Idioma')}</span>}
          trailing={(
            <span className="perfil-miniseg" role="group" aria-labelledby="perfil-lang-label">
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
            </span>
          )}
        />
      </AppGroup>
    </AppSection>
  )

  const help = (
    <AppSection title={L('Ajuda', 'Help', 'Ayuda')} titleId="perfil-help-title" kicker>
      <AppGroup>
        {guides.map((guide) => <AppRow key={guide.href} title={guide.label} href={guide.href} />)}
        {links.map((link) => (
          // The store app opens its packaged pages in a sheet: a link would leave the app for
          // a page with no way back. The e-mail and the site keep the link.
          nativeExperience && !link.external && link.href.startsWith('/')
            ? <AppRow key={link.id} title={link.label} onClick={() => openHelp({ href: link.href, title: link.label })} />
            : <AppRow key={link.id} title={link.label} href={link.href} external={link.external} />
        ))}
      </AppGroup>
    </AppSection>
  )

  const leave = signedIn && (
    <div className="perfil-leave">
      <button type="button" className="app-btn is-plain is-danger" disabled={leaving !== null} onClick={() => void signOut()}>
        {leaving === 'signout' ? L('Saindo…', 'Signing out…', 'Saliendo…') : L('Sair da conta', 'Sign out', 'Salir de la cuenta')}
      </button>
      <button type="button" className="app-btn is-plain perfil-delete" disabled={leaving !== null} onClick={(event) => deleteAccount(event.currentTarget)}>
        {leaving === 'delete' ? L('Apagando…', 'Deleting…', 'Borrando…') : L('Apagar conta', 'Delete account', 'Borrar cuenta')}
      </button>
      {deleteError && <p ref={deleteErrorRef} className="perfil-leave-error" role="alert">{deleteError.text}</p>}
    </div>
  )

  const helpSheet = helpPage && (
    <OverlaySheet
      open
      onClose={() => setHelpPage(null)}
      desktop="modal"
      labelledBy="perfil-help-sheet-title"
      className="perfil-help-sheet"
    >
      <div className="perfil-help-head">
        <h2 id="perfil-help-sheet-title">{helpPage.title}</h2>
        <button type="button" className="perfil-help-close" aria-label={L('Fechar', 'Close', 'Cerrar')} onClick={() => setHelpPage(null)}>×</button>
      </div>
      <iframe className="perfil-help-frame" src={helpPage.href} title={helpPage.title} tabIndex={0} onLoad={watchHelpFrame} />
    </OverlaySheet>
  )

  if (desk) {
    // Beside the rail of a desktop (desktop rework, D3): the club, its numbers and its rows at the
    // left; the settings, the help and the way out in the column at the right. The fan game note is
    // the footer's, which ends every page there.
    const since = member && profile?.memberSince ? Date.parse(profile.memberSince) : NaN
    // The line holds a character from the first render: an empty one is 11px shorter, and the
    // columns would move when the handle lands.
    const edition = (
      <>
        <span>{(signedIn && handle) || '\u00a0'}</span>
        <span>{Number.isFinite(since) ? L(`membro desde ${new Date(since).getFullYear()}`, `member since ${new Date(since).getFullYear()}`, `miembro desde ${new Date(since).getFullYear()}`) : ''}</span>
      </>
    )
    return (
      <main className="app-hub app-page perfil-page perfil-desk">
        <AppDeskHead
          title={title}
          side={signedIn && (
            <button type="button" className="app-btn is-ghost is-small is-auto perfil-desk-customize" onClick={onPlayer}>
              {L('Personalizar clube', 'Customize club', 'Personalizar club')}
            </button>
          )}
          edition={edition}
        />
        <AppDeskCols wide className="perfil-desk-cols">
          <div className="perfil-desk-main">
            {account}
            {stats}
            {club}
            {membership}
          </div>
          <AppDeskAside className="perfil-desk-aside" ariaLabel={L('Ajustes e ajuda', 'Settings and help', 'Ajustes y ayuda')}>
            {settings}
            {help}
            {leave}
          </AppDeskAside>
        </AppDeskCols>
        {helpSheet}
      </main>
    )
  }

  return (
    <main className="app-hub app-page perfil-page">
      <div className="app-large-title">
        <h1>{title}</h1>
      </div>

      {account}

      {stats}

      {club}

      {membership}

      {settings}

      {help}

      {leave}

      <p className="app-hub-note">{fanGameNote()}</p>

      {helpSheet}
    </main>
  )
}
