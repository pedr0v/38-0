import type { WeekendEvent } from '../multiplayerClient'
import type { WeekendRotationStatus } from '../weekendLeague'
import { WeekendLeagueNotice } from './WeekendLeagueNotice'
import { useEffect, useState, type RefObject } from 'react'
import { useAuth } from '../authContext'
import { acceptFriendRequest, declineFriendRequest, friendDisplayName, type FriendsOverview } from '../friends'
import { refreshFriends } from '../friendsStore'
import { dismissLeagueInvite, listLeagueInvites, type LeagueInvite } from '../leagueInvites'
import { L } from '../i18n'
import { markCampaignNoticeShown } from '../campaignNotice'
import { passMilesNoticeListed, passMilesNoticeReceipt, passMilesNoticeText, passMilesNoticeUnread } from '../passMilesNotice'
import { isNativeExperience } from '../native'
import type { CheckoutPlan } from '../billing'
import { AppLaunchNotice } from './AppLaunchNotice'
import { PatronNewsNotice } from './PatronNewsNotice'
import { LifetimePromoModal } from './LifetimePromoModal'
import { OverlaySheet } from './OverlaySheet'
import { useAppShell } from '../appShell'
import { useClubNoticeInbox, type ClubNoticeId, type ClubNoticeInbox } from '../clubNoticeInbox'
import { BlackFridayInboxNotice, ClubNoticeNew } from './ClubNoticeInbox'
import './NotificationCenter.css'
import { AppLoadingNote } from './appShell/AppKit'

interface Props {
  open: boolean
  onClose: () => void
  friends: FriendsOverview | null
  onFriends: () => void
  onLeague: (key: string) => void
  onSignIn: () => void
  onBuy: (plan: CheckoutPlan) => void
  onCount: (count: number) => void
  weekendEvent?: WeekendEvent | null
  weekendRotation?: WeekendRotationStatus | null
  onWeekend?: () => void
  onProfile?: () => void
  /** Opens the Passport, from the notice of the miles. */
  onPassport?: () => void
  /** The plans page of the Black Friday, for its item in the app shell. */
  onBlackFriday?: () => void
  /** "Avisos" of the desktop rail: the center opens next to it, as a popover, instead of the drawer. */
  anchor?: RefObject<HTMLElement | null>
}
/**
 * The inbox: friend requests, league invitations and the club notices. On the site the notices
 * open by themselves and can be opened again here. In the app shell they never open by themselves:
 * each one is an item here, unread until the player opens it (src/clubNoticeInbox.ts).
 */
export function NotificationCenter(props: Props) {
  return useAppShell() ? <ShellNotificationCenter {...props} /> : <NotificationCenterBody {...props} />
}
function ShellNotificationCenter(props: Props) {
  const inbox = useClubNoticeInbox(props.weekendEvent ?? null, props.weekendRotation ?? null)
  return <NotificationCenterBody {...props} inbox={inbox} />
}
function NotificationCenterBody({ open, onClose, friends, onFriends, onLeague, onSignIn, onBuy, onCount, weekendEvent = null, weekendRotation = null, onWeekend, onProfile, onPassport, onBlackFriday, anchor, inbox = null }: Props & { inbox?: ClubNoticeInbox | null }) {
  const auth = useAuth()
  const [replay, setReplay] = useState<'app' | 'lifetime' | 'weekend' | 'patron' | 'blackFriday' | null>(null)
  const [invites, setInvites] = useState<LeagueInvite[]>([])
  const [error, setError] = useState(false)
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(false)
  // The friends overview comes from a cache that only a few screens reload. Every opening reloads
  // it, like the invitations below, and until the answer comes the center does not say there is
  // nothing pending: 'pending' is also the state of a closed center.
  const [friendsReload, setFriendsReload] = useState<'pending' | 'done' | 'failed'>('pending')
  const native = isNativeExperience()
  useEffect(() => {
    if (!open || !auth.isRegistered) return
    let cancelled = false
    void refreshFriends({ force: true }).then(result => result.ok, () => false).then((ok) => {
      if (!cancelled) setFriendsReload(ok ? 'done' : 'failed')
    })
    return () => { cancelled = true; setFriendsReload('pending') }
  }, [auth.isRegistered, auth.userId, open])
  // An overview that arrives while the center is open is the answer (or newer: an answered request,
  // another push). The wait or the warning ends in the same render that lists it.
  const [listedFriends, setListedFriends] = useState(friends)
  if (listedFriends !== friends) {
    setListedFriends(friends)
    if (open && friendsReload !== 'done') setFriendsReload('done')
  }
  useEffect(() => {
    if (!auth.isRegistered) return
    let cancelled = false
    const refresh = async () => {
      if (document.visibilityState === 'hidden') return
      setLoading(true)
      try {
        const result = await listLeagueInvites()
        if (!cancelled) { setInvites(result); setError(false) }
      } catch (error) {
        console.warn('[notifications] league invitations failed:', error)
        if (!cancelled) setError(true)
      } finally { if (!cancelled) setLoading(false) }
    }
    // refresh settles its own failure, so no call of it leaves a rejection behind.
    const reload = () => { void refresh() }
    reload()
    const timer = setInterval(reload, 60_000)
    window.addEventListener('focus', reload)
    return () => { cancelled = true; clearInterval(timer); window.removeEventListener('focus', reload) }
  }, [auth.isRegistered, auth.userId, open])
  // The notice of the Passport miles (src/passMilesNotice.ts) counts as one unread notification
  // until the center opens with it in the list; the device keeps the receipt at that moment, and the
  // count drops when the center closes. The center is mounted again for each account (its key).
  // In the app shell its line carries the mark of the club notices; on the site, the word in the kicker.
  const passNoticeListed = passMilesNoticeListed()
  const [passNoticeUnread, setPassNoticeUnread] = useState(() => passMilesNoticeUnread(auth.userId ?? null))
  useEffect(() => {
    if (!open || !passNoticeUnread) return
    markCampaignNoticeShown(passMilesNoticeReceipt(auth.userId ?? null))
    return () => setPassNoticeUnread(false)
  }, [auth.userId, open, passNoticeUnread])
  const noticesUnread = inbox?.unread.length ?? 0
  useEffect(() => {
    onCount((friends?.incoming.length ?? 0) + invites.length + noticesUnread + (passNoticeUnread ? 1 : 0))
  }, [friends, invites, noticesUnread, onCount, passNoticeUnread])
  const run = async (action: () => Promise<void>) => {
    setBusy(true); setError(false)
    try { await action() } catch { setError(true) } finally { setBusy(false) }
  }
  const close = () => { setReplay(null); onClose() }
  const leave = (action: () => void) => { close(); action() }
  // The app shell: a notice the player has not opened here yet, and the opening that reads it.
  const unread = (id: ClubNoticeId) => !!inbox?.unread.includes(id)
  const openNotice = (id: 'weekend' | 'patron') => {
    if (unread(id)) void inbox?.read(id)
    setReplay(id)
  }
  const openBlackFriday = () => {
    const offers = () => { if (onBlackFriday) leave(onBlackFriday) }
    // A read notice does not open twice (its claim is spent): the item leads to the offers.
    if (!inbox || !unread('blackFriday')) { offers(); return }
    setReplay('blackFriday')
    void inbox.read('blackFriday').then((opens) => { if (!opens) offers() })
  }
  if (!open) return null
  const waiting = loading || friendsReload === 'pending'
  const failed = error || friendsReload === 'failed'
  if (replay === 'patron' && onProfile) return <PatronNewsNotice eligible manual onClose={() => setReplay(null)} onProfile={() => leave(onProfile)} onBuy={plan => leave(() => onBuy(plan))} />
  if (replay === 'weekend') return <WeekendLeagueNotice eligible manual event={weekendEvent} rotation={weekendRotation} onClose={() => setReplay(null)} onJoin={() => leave(() => onWeekend?.())} />
  if (replay === 'app') return <AppLaunchNotice eligible manual onClose={() => setReplay(null)} onBuy={plan => leave(() => onBuy(plan))} />
  if (replay === 'lifetime') return <LifetimePromoModal eligible manual onClose={() => setReplay(null)} onBuy={plan => leave(() => onBuy(plan))} />
  if (replay === 'blackFriday') return <BlackFridayInboxNotice onDone={() => setReplay(null)} onBuy={plan => leave(() => onBuy(plan))} onOffers={() => { if (onBlackFriday) leave(onBlackFriday) }} />
  return <OverlaySheet open onClose={close} desktop={anchor ? 'popover' : 'drawer'} anchor={anchor} labelledBy="notifications-title" className="notification-center" mobileTop={0}>
    <header className="notification-head"><div><small>38-0 · {L('SUA CAIXA DE ENTRADA', 'YOUR INBOX', 'TU BANDEJA')}</small><h2 id="notifications-title">{L('Notificações', 'Notifications', 'Notificaciones')}</h2></div><button type="button" onClick={close} aria-label={L('Fechar notificações', 'Close notifications', 'Cerrar notificaciones')}>×</button></header>
    {failed && <p role="alert">{L('Não foi possível atualizar. Tente novamente em instantes.', 'Could not update. Try again shortly.', 'No se pudo actualizar. Inténtalo de nuevo.')}</p>}
    <section><h3>{L('Pedidos e convites', 'Requests and invitations', 'Solicitudes e invitaciones')}</h3>
      {!auth.isRegistered ? <button className="btn" onClick={() => leave(onSignIn)}>{L('Entrar para ver seus convites', 'Sign in to see invitations', 'Entra para ver tus invitaciones')}</button> : <>
        {waiting && invites.length === 0 && <AppLoadingNote rows={2} role="status">{L('Buscando convites…', 'Loading invitations…', 'Buscando invitaciones…')}</AppLoadingNote>}
        {(friends?.incoming ?? []).map(friend => <article key={friend.userKey}><small>{L('PEDIDO DE AMIZADE', 'FRIEND REQUEST', 'SOLICITUD DE AMISTAD')}</small><h4>{friendDisplayName(friend)}</h4><div className="notification-actions">
          <button className="btn mini green" disabled={busy} onClick={() => { void run(async () => { const result = await acceptFriendRequest(friend.userKey, 'notifications'); if (!result.ok) throw new Error(result.error) }) }}>{L('Aceitar', 'Accept', 'Aceptar')}</button>
          <button className="btn mini ghost" disabled={busy} onClick={() => { void run(async () => { const result = await declineFriendRequest(friend.userKey); if (!result.ok) throw new Error(result.error) }) }}>{L('Recusar', 'Decline', 'Rechazar')}</button>
        </div></article>)}
        {invites.map(invite => <article key={invite.id}><small>{L('CONVITE PARA LIGA', 'LEAGUE INVITATION', 'INVITACIÓN A LIGA')}</small><h4>{invite.leagueName}</h4><p>{L('Veja a liga e escolha se quer entrar.', 'View the league and choose whether to join.', 'Mira la liga y decide si quieres entrar.')}</p><div className="notification-actions">
          <button className="btn mini green" onClick={() => leave(() => onLeague(invite.leagueKey))}>{L('Ver liga →', 'View league →', 'Ver liga →')}</button>
          <button className="btn mini ghost" disabled={busy} onClick={() => { void run(async () => { await dismissLeagueInvite(invite.id); setInvites(current => current.filter(item => item.id !== invite.id)) }) }}>{L('Recusar', 'Decline', 'Rechazar')}</button>
        </div></article>)}
        {!waiting && !failed && friends && friends.incoming.length === 0 && invites.length === 0 && <p>{L('Tudo em dia. Nenhum pedido ou convite pendente.', 'All caught up. No pending requests or invitations.', 'Todo al día. No hay solicitudes ni invitaciones pendientes.')}</p>}
        {!!friends?.friends.some(friend => friend.unread > 0) && <button className="btn mini" onClick={() => leave(onFriends)}>{L('Ver mensagens dos amigos →', 'View messages from friends →', 'Ver mensajes de amigos →')}</button>}
        {/* The app shell: nothing is pending, and a friend is the way to a request. The site keeps its line alone. */}
        {inbox && !waiting && !failed && friends && friends.incoming.length === 0 && invites.length === 0 && !friends.friends.some(friend => friend.unread > 0) && <button className="btn mini" onClick={() => leave(onFriends)}>{L('Adicionar amigos →', 'Add friends →', 'Agregar amigos →')}</button>}
      </>}
    </section>
    <section><h3>{L('Avisos do 38-0', '38-0 announcements', 'Avisos de 38-0')}</h3><p>{inbox
      ? L('Os avisos do clube chegam aqui. Abra quando quiser.', 'Club announcements arrive here. Open them whenever you like.', 'Los avisos del club llegan aquí. Ábrelos cuando quieras.')
      : L('Fechou um aviso? Você pode abrir de novo aqui.', 'Closed an announcement? Open it again here.', '¿Cerraste un aviso? Puedes volver a abrirlo aquí.')}</p>
      {passNoticeListed && (() => {
        const notice = passMilesNoticeText()
        return <article className={passNoticeUnread ? 'is-unread' : undefined}><small>{notice.kicker}{passNoticeUnread && (inbox ? <ClubNoticeNew /> : ` · ${L('NOVO', 'NEW', 'NUEVO')}`)}</small><h4>{notice.title}</h4><p>{notice.body}</p>{onPassport && <button className="btn mini green" onClick={() => leave(onPassport)}>{notice.action}</button>}</article>
      })()}
      {inbox?.blackFriday && onBlackFriday && <article className={unread('blackFriday') ? 'is-unread' : undefined}><small>38-0 · BLACK FRIDAY{unread('blackFriday') && <ClubNoticeNew />}</small><h4>Black Friday 38-0</h4><p>{L('As ofertas de Black Friday dos planos anuais estão no ar, por tempo limitado.', 'The Black Friday offers on the yearly plans are on, for a limited time.', 'Las ofertas de Black Friday de los planes anuales están activas, por tiempo limitado.')}</p><button className="btn mini" onClick={openBlackFriday}>{unread('blackFriday') ? L('Abrir aviso →', 'Open announcement →', 'Abrir aviso →') : L('Ver as ofertas →', 'See the offers →', 'Ver las ofertas →')}</button></article>}
      {onProfile && <article className={unread('patron') ? 'is-unread' : undefined}><small>05.10.2026 · PATRONO{unread('patron') && <ClubNoticeNew />}</small><h4>{L('Seu clube. A sua cara.', 'Your club. Your identity.', 'Tu club. Tu identidad.')}</h4><p>{L('Escudos, cores, estádio e entradas na sala. Conheça o novo perfil.', 'Crests, colors, stadiums and room entrances. Discover your new profile.', 'Escudos, colores, estadios y entradas a la sala. Descubre tu nuevo perfil.')}</p><button className="btn mini" onClick={() => openNotice('patron')}>{L('Ver novidades →', 'See what’s new →', 'Ver novedades →')}</button></article>}
      {!native ? <>
        <article><small>28.09.2026 · APP</small><h4>{L('O 38-0 chegou ao iPhone', '38-0 is on iPhone', '38-0 llegó al iPhone')}</h4><p>{L('Download, avaliação e novidades para os primeiros jogadores.', 'Download, reviews and news for early players.', 'Descarga, reseñas y novedades para los primeros jugadores.')}</p><button className="btn mini" onClick={() => setReplay('app')}>{L('Reabrir aviso do app →', 'Reopen app announcement →', 'Reabrir aviso de la app →')}</button></article>
        <article><small>30.09.2026 · {L('MEMBRO', 'MEMBER', 'MIEMBRO')}</small><h4>{L('O prazo do vitalício tá acabando', 'Lifetime offer ends soon', 'La oferta vitalicia termina pronto')}</h4><p>{L('Reveja o aviso. Preço, prazo e vagas seguem a disponibilidade atual.', 'Revisit the announcement. Price, deadline and places reflect current availability.', 'Revisa el aviso. Precio, plazo y plazas reflejan la disponibilidad actual.')}</p><button className="btn mini" onClick={() => setReplay('lifetime')}>{L('Reabrir aviso do vitalício →', 'Reopen lifetime announcement →', 'Reabrir aviso vitalicio →')}</button></article>
      </> : !inbox && <p>{L('Novos avisos do app aparecerão aqui.', 'New app announcements will appear here.', 'Los nuevos avisos de la app aparecerán aquí.')}</p>}
      {weekendEvent && onWeekend && <article className={unread('weekend') ? 'is-unread' : undefined}><small>38-0 · MULTIPLAYER{unread('weekend') && <ClubNoticeNew />}</small><h4>{L('Liga do Fim de Semana', 'Weekend League', 'Liga del Fin de Semana')}</h4><p>{L('Todos os craques, ranking próprio e prêmio para o campeão geral.', 'Every legend, a dedicated ranking and a prize for the overall champion.', 'Todas las estrellas, ranking propio y premio para el campeón general.')}</p><button className="btn mini" onClick={() => openNotice('weekend')}>{unread('weekend') ? L('Abrir aviso da Liga →', 'Open League announcement →', 'Abrir aviso de la Liga →') : L('Reabrir aviso da Liga →', 'Reopen League announcement →', 'Reabrir aviso de la Liga →')}</button></article>}
    </section>
  </OverlaySheet>
}
