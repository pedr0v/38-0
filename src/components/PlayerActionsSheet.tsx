import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'

import { trackEvent } from '../analytics'
import { useAuth } from '../authContext'
import {
  listMutes,
  muteUser,
  unmuteUser,
} from '../chatModeration'
import {
  canModerateChatTarget,
  forgetChatModerationAccess,
  loadChatModerationAccess,
  type ChatModerationAccess,
} from '../chatModerationAccess'
import {
  acceptFriendRequest,
  cancelFriendRequest,
  declineFriendRequest,
  fetchPublicProfile,
  isValidUserKey,
  removeFriend,
  sendFriendRequest,
  unblockUser,
  type FriendPresence,
  type PublicProfile,
} from '../friends'
import { confirmThen } from '../confirm'
import { removeFriendQuestion } from '../friendConfirm'
import { getLang, L } from '../i18n'
import { multiplayerGiftTiers } from '../membershipGifts'
import {
  giftPlanFor,
  membershipPlanPriceLabel,
  membershipTierLabel,
  type MembershipTier,
} from '../membershipTiers'
import type { MultiplayerPlayer, MultiplayerSession, MultiplayerSnapshot } from '../multiplayer'
import { multiplayerRequest } from '../multiplayerClient'
import { resetNameQuestion, type NameResetKind } from '../nameResetConfirm'
import {
  isMultiplayerPatronFrameKey,
  multiplayerPlayerFrameKey,
  shapeMultiplayerMedal,
  type MultiplayerMedalAward,
} from '../multiplayerMedals'
import { isNativeApp } from '../native'
import { PATRON_ROOM_CARD_SURFACE, patronCallAvailable, patronCallLabel } from '../patronOffer'
import { DialogOverlay } from './DialogOverlay'
import { MultiplayerMedalGallery } from './MultiplayerMedalGallery'
import { PlayerFrame } from './PlayerFrame'
import { ClubKit } from './ClubKit'
import { visibleClubKit } from '../clubKit'

const HOUR_MS = 60 * 60 * 1000

const muteDurations = [
  { key: '1h', durationMs: HOUR_MS, label: () => L('1h', '1h', '1h') },
  { key: '24h', durationMs: 24 * HOUR_MS, label: () => L('24h', '24h', '24h') },
  { key: '7d', durationMs: 7 * 24 * HOUR_MS, label: () => L('7d', '7d', '7d') },
  { key: 'forever', durationMs: null, label: () => L('Pra sempre', 'Forever', 'Para siempre') },
] as const

const adminBanDurations = [
  { key: '24h', hours: 24, label: () => L('Banir do chat por 24h', 'Ban from chat for 24h', 'Banear del chat por 24h') },
  { key: '7d', hours: 168, label: () => L('Banir do chat por 7 dias', 'Ban from chat for 7 days', 'Banear del chat por 7 días') },
  { key: '30d', hours: 720, label: () => L('Banir do chat por 30 dias', 'Ban from chat for 30 days', 'Banear del chat por 30 días') },
] as const

type ChatReportReason = 'hate' | 'harassment' | 'spam' | 'impersonation' | 'other'

const chatReportReasons: { key: ChatReportReason; label: () => string }[] = [
  { key: 'hate', label: () => L('Racismo ou ódio', 'Racism or hate', 'Racismo u odio') },
  { key: 'harassment', label: () => L('Ofensas ou assédio', 'Abuse or harassment', 'Ofensas o acoso') },
  { key: 'spam', label: () => L('Spam ou flood', 'Spam or flood', 'Spam o flood') },
  { key: 'impersonation', label: () => L('Se passar por outro jogador', 'Impersonating another player', 'Hacerse pasar por otro jugador') },
  { key: 'other', label: () => L('Outro', 'Other', 'Otro') },
]

function errorCode(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

type FriendMutation = (userKey: string) => ReturnType<typeof sendFriendRequest>

function friendshipErrorMessage(error: string): string {
  if (error === 'blocked') return L('Um bloqueio impede esta ação.', 'A block prevents this action.', 'Un bloqueo impide esta acción.')
  if (error === 'already-friends') return L('Vocês já são amigos.', 'You are already friends.', 'Ya son amigos.')
  if (error === 'already-requested') return L('O pedido já foi enviado.', 'The request was already sent.', 'La solicitud ya fue enviada.')
  if (error === 'friend-request-rate-limited') {
    return L('Muitos pedidos hoje. Tente novamente mais tarde.', 'Too many requests today. Try again later.', 'Demasiadas solicitudes hoy. Inténtalo más tarde.')
  }
  if (error === 'not-found') return L('Jogador não encontrado.', 'Player not found.', 'Jugador no encontrado.')
  if (error === 'network') return L('Sem conexão. Tente novamente.', 'No connection. Try again.', 'Sin conexión. Inténtalo de nuevo.')
  return L('Não foi possível concluir agora.', 'Could not complete that right now.', 'No se pudo completar ahora.')
}

function presenceLabel(presence: FriendPresence): string {
  if (presence === 'online') return L('Online', 'Online', 'En línea')
  if (presence === 'afk') return L('Ausente', 'Away', 'Ausente')
  return L('Offline', 'Offline', 'Desconectado')
}

export function multiplayerModerationErrorMessage(error: unknown): string {
  const code = errorCode(error)
  if (code === 'forbidden') {
    return L('Sem permissão.', 'You do not have permission.', 'Sin permiso.')
  }
  if (code === 'chat-moderation-protected-target') {
    return L(
      'Moderadores não podem banir este jogador.',
      'Moderators cannot ban this player.',
      'Los moderadores no pueden banear a este jugador.',
    )
  }
  if (code === 'report_rate_limited') {
    return L(
      'Muitas denúncias em pouco tempo. Aguarde um pouco.',
      'Too many reports in a short time. Please wait.',
      'Demasiadas denuncias en poco tiempo. Espera un poco.',
    )
  }
  return L(
    'Não foi possível concluir esta ação.',
    'Could not complete this action.',
    'No se pudo completar esta acción.',
  )
}

interface Props {
  userId: string | null
  session: MultiplayerSession | null
  roomCode: string
  target: MultiplayerPlayer
  /**
   * The target is the author of a chat line who holds no seat in the room now (the player left, or
   * the message is older than the stored author). The sheet then offers only what needs no seat:
   * the friendship, the profile, the mute and the report of that line.
   */
  detached?: boolean
  reportMessage?: { id: string; bodyPreview: string } | null
  header: ReactNode
  canAdmin: boolean
  viewerPlayerId?: string | null
  onOpenProfile?: (userKey: string) => void
  /** Opens the gift checkout. The host passes it only where the PIX gift checkout exists. */
  onGift?: (tier: MembershipTier) => void
  /**
   * Opens the Patrono section of the plans page. With it, the card of a player who is a Patrono
   * shows a viewer who is not one what that player has and how to get it.
   */
  onPatronOffer?: () => void
  /** The draft or the match is running: the card says what a Patrono has, without the button that leaves the room. */
  patronOfferHeld?: boolean
  onClose: () => void
  onSnapshot: (snapshot: MultiplayerSnapshot) => void
  onMuteChange: () => void
}

export function PlayerActionsSheet({
  userId,
  session,
  roomCode,
  target,
  detached = false,
  reportMessage,
  header,
  canAdmin,
  viewerPlayerId,
  onOpenProfile,
  onGift,
  onPatronOffer,
  patronOfferHeld = false,
  onClose,
  onSnapshot,
  onMuteChange,
}: Props) {
  const auth = useAuth()
  const [pendingAction, setPendingAction] = useState<string | null>(null)
  const [feedback, setFeedback] = useState<{ kind: 'success' | 'error'; text: string } | null>(null)
  const [reportReason, setReportReason] = useState<ChatReportReason | null>(null)
  const [reportReasonDetail, setReportReasonDetail] = useState('')
  const [adminBanReason, setAdminBanReason] = useState('')
  const [moderatorAccess, setModeratorAccess] = useState<ChatModerationAccess | null>(null)
  const [profileMedals, setProfileMedals] = useState<MultiplayerMedalAward[]>([])
  const [profileState, setProfileState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [friendshipProfile, setFriendshipProfile] = useState<PublicProfile | null>(null)
  const [friendshipState, setFriendshipState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle')
  const [friendshipLoadError, setFriendshipLoadError] = useState<string | null>(null)
  const [friendshipActionError, setFriendshipActionError] = useState<string | null>(null)
  const [friendshipBusyAction, setFriendshipBusyAction] = useState<string | null>(null)
  const friendshipRequestSerial = useRef(0)
  // The line that says what a Patrono has describes the call button under it.
  const patronHintId = useId()
  const targetMute = target.user_key ? listMutes(userId)[target.user_key] : undefined
  const dateLocale = getLang() === 'pt' ? 'pt-BR' : getLang() === 'es' ? 'es-ES' : 'en-US'
  const equippedMedal = profileMedals.find((medal) => medal.equipped) ?? null
  const rowFrameKey = multiplayerPlayerFrameKey(target)
  const kit = visibleClubKit(target.club_identity, target.is_patron === true)
  // A patron frame outranks the medal list: the equipped award is then the displayed medal.
  const patronFrameKey = isMultiplayerPatronFrameKey(rowFrameKey) ? rowFrameKey : null
  const equippedFrameKey = patronFrameKey ?? equippedMedal?.medalKey ?? rowFrameKey
  const displayedMedalKey = patronFrameKey
    ? equippedMedal?.medalKey ?? target.equipped_medal_key ?? null
    : null
  const profileUserKey = !target.is_cpu
    && target.id !== viewerPlayerId
    && onOpenProfile
    && isValidUserKey(target.user_key)
    ? target.user_key
    : null
  const friendshipUserKey = auth.isRegistered
    && !target.is_cpu
    && target.id !== viewerPlayerId
    && isValidUserKey(target.user_key)
    ? target.user_key
    : null
  const giftTiers = onGift && !detached ? multiplayerGiftTiers(target, viewerPlayerId, isNativeApp()) : []
  // The card of a Patrono, seen by someone who is not one (signed in or not), where the plans page
  // has a Patrono section to land on.
  const patronCall = !detached && onPatronOffer && target.is_patron === true && target.id !== viewerPlayerId && patronCallAvailable(auth)
    ? onPatronOffer
    : null
  // The admin keeps the full admin section. A chat moderator gets the ban controls and the name
  // resets. The role is asked without a seat too: the admin or a moderator who only watches the
  // room has no seat to say who they are, and still resets a name. A ban and a name reset act on
  // the seat of the target: an author who holds none gets neither, and the role is not asked.
  const checkModeratorAccess = !detached && !!userId && auth.isRegistered && !canAdmin
  const canModerate = !canAdmin && canModerateChatTarget(moderatorAccess, target, viewerPlayerId)
  const adminAccess = canAdmin || moderatorAccess?.role === 'admin'
  // The bans need the seat of the one who bans; the name resets do not.
  const canBan = !detached && !!session && (canAdmin || canModerate)
  const canResetName = !detached && !target.is_cpu && (adminAccess || canModerate)
  // The seat a ban or a name reset acts on, and the account that holds it: the server refuses the
  // action when the seat row went to another player in the meantime.
  const targetSeat = {
    target_player_id: target.id,
    ...(isValidUserKey(target.user_key) ? { target_user_key: target.user_key } : {}),
  }

  const refreshFriendship = useCallback(async (showLoading = true) => {
    if (!friendshipUserKey) return
    const serial = ++friendshipRequestSerial.current
    if (showLoading) setFriendshipState('loading')
    try {
      const result = await fetchPublicProfile(friendshipUserKey)
      if (serial !== friendshipRequestSerial.current) return
      if (!result.ok) {
        setFriendshipProfile(null)
        setFriendshipLoadError(friendshipErrorMessage(result.error))
        setFriendshipState('error')
        return
      }
      setFriendshipProfile(result.profile)
      setFriendshipLoadError(null)
      setFriendshipState('ready')
    } catch {
      if (serial !== friendshipRequestSerial.current) return
      setFriendshipProfile(null)
      setFriendshipLoadError(friendshipErrorMessage('network'))
      setFriendshipState('error')
    }
  }, [friendshipUserKey])

  useEffect(() => {
    friendshipRequestSerial.current += 1
    setFriendshipProfile(null)
    setFriendshipLoadError(null)
    setFriendshipActionError(null)
    setFriendshipBusyAction(null)
    if (!friendshipUserKey) {
      setFriendshipState('idle')
      return
    }
    void refreshFriendship()
    return () => { friendshipRequestSerial.current += 1 }
  }, [friendshipUserKey, refreshFriendship])

  useEffect(() => {
    if (!checkModeratorAccess || !userId) {
      setModeratorAccess(null)
      return
    }
    let active = true
    void loadChatModerationAccess(userId).then((access) => {
      if (active) setModeratorAccess(access)
    })
    return () => { active = false }
  }, [checkModeratorAccess, userId])

  useEffect(() => {
    // The medals are read through the seat.
    if (detached) return
    let active = true
    setProfileMedals([])
    setProfileState('loading')
    void multiplayerRequest('player_profile', {
      code: roomCode,
      ...(session ? { playerId: session.playerId, playerToken: session.playerToken } : {}),
      target_player_id: target.id,
    }).then((response) => {
      if (!active) return
      if (!response.ok || !response.profile) {
        setProfileState('error')
        return
      }
      setProfileMedals(response.profile.medals.map((medal) => shapeMultiplayerMedal(medal)))
      setProfileState('ready')
    }).catch(() => {
      if (active) setProfileState('error')
    })
    return () => { active = false }
  }, [detached, roomCode, session, target.id])

  const applyMute = (durationMs: number | null) => {
    if (!target.user_key) return
    muteUser(userId, target.user_key, target.display_name, durationMs)
    onMuteChange()
    setFeedback({
      kind: 'success',
      text: L(`${target.display_name} foi silenciado.`, `${target.display_name} was muted.`, `${target.display_name} fue silenciado.`),
    })
  }

  const removeMute = () => {
    if (!target.user_key) return
    unmuteUser(userId, target.user_key)
    onMuteChange()
    setFeedback({
      kind: 'success',
      text: L(`${target.display_name} foi reativado.`, `${target.display_name} was unmuted.`, `${target.display_name} fue reactivado.`),
    })
  }

  const runFriendshipMutation = async (action: string, mutate: FriendMutation) => {
    if (!friendshipUserKey || friendshipBusyAction !== null) return
    setFriendshipBusyAction(action)
    setFriendshipActionError(null)
    try {
      const result = await mutate(friendshipUserKey)
      if (!result.ok) setFriendshipActionError(friendshipErrorMessage(result.error))
    } catch {
      setFriendshipActionError(friendshipErrorMessage('network'))
    }
    await refreshFriendship(false)
    setFriendshipBusyAction(null)
  }

  const confirmRemoveFriend = () => {
    confirmThen(removeFriendQuestion('player_sheet'), () => { void runFriendshipMutation('remove', removeFriend) })
  }

  const updateChatBan = async (options: { ban_hours?: number; ban_permanent?: true; unban?: true; reason?: string }) => {
    if (!session) return
    const actionKey = options.unban ? 'unban' : options.ban_permanent ? 'ban-forever' : `ban-${options.ban_hours}`
    setPendingAction(actionKey)
    setFeedback(null)
    try {
      const response = await multiplayerRequest('admin_chat_ban', {
        code: session.roomCode,
        playerId: session.playerId,
        playerToken: session.playerToken,
        ...targetSeat,
        ...options,
      })
      if (!response.ok) {
        // A removed moderator loses the controls on the next sheet.
        if (!canAdmin && response.error === 'forbidden') forgetChatModerationAccess(userId)
        throw new Error(response.error ?? 'admin-chat-ban-failed')
      }
      if (response.snapshot) onSnapshot(response.snapshot)
      setFeedback({
        kind: 'success',
        text: options.unban
          ? L('Banimento do chat removido.', 'Chat ban removed.', 'Baneo del chat eliminado.')
          : L('Banimento do chat aplicado.', 'Chat ban applied.', 'Baneo del chat aplicado.'),
      })
    } catch (error) {
      setFeedback({ kind: 'error', text: multiplayerModerationErrorMessage(error) })
    } finally {
      setPendingAction(null)
    }
  }

  const resetName = async (kind: NameResetKind) => {
    if (!canResetName || pendingAction !== null) return
    setPendingAction(kind === 'club_name' ? 'reset-club-name' : 'reset-name')
    setFeedback(null)
    try {
      const response = await multiplayerRequest('admin_reset_name', {
        code: roomCode,
        ...(session ? { playerId: session.playerId, playerToken: session.playerToken } : {}),
        ...targetSeat,
        name_kind: kind,
      })
      if (!response.ok) {
        // A removed moderator loses the controls on the next sheet.
        if (!canAdmin && response.error === 'forbidden') forgetChatModerationAccess(userId)
        throw new Error(response.error ?? 'reset-name-failed')
      }
      if (response.snapshot) onSnapshot(response.snapshot)
      setFeedback({
        kind: 'success',
        text: kind === 'club_name'
          ? L('Nome do clube resetado.', 'Club name reset.', 'Nombre del club restablecido.')
          : L('Nome resetado.', 'Name reset.', 'Nombre restablecido.'),
      })
    } catch (error) {
      setFeedback({
        kind: 'error',
        text: errorCode(error) === 'chat-moderation-protected-target'
          ? L(
              'Moderadores não podem resetar o nome deste jogador.',
              'Moderators cannot reset the name of this player.',
              'Los moderadores no pueden restablecer el nombre de este jugador.',
            )
          : errorCode(error) === 'rate-limited'
            ? L(
                'Limite de resets de nome por hora atingido. Tente de novo mais tarde.',
                'Hourly name reset limit reached. Try again later.',
                'Límite de restablecimientos de nombre por hora alcanzado. Inténtalo más tarde.',
              )
            : multiplayerModerationErrorMessage(error),
      })
    } finally {
      setPendingAction(null)
    }
  }

  // One tap to confirm: the reset cannot be undone from here.
  const confirmResetName = (kind: NameResetKind) => {
    if (!canResetName || pendingAction !== null) return
    confirmThen(resetNameQuestion(kind, target.display_name), () => { void resetName(kind) })
  }

  const reportChatMessage = async () => {
    if (!userId || !reportMessage || !reportReason) return
    setPendingAction('report-message')
    setFeedback(null)
    try {
      const response = await multiplayerRequest('report_chat_message', {
        code: roomCode,
        message_id: reportMessage.id,
        reason: reportReason,
        reason_detail: reportReasonDetail || null,
      })
      if (!response.ok) throw new Error(response.error ?? 'chat-report-failed')
      setFeedback({
        kind: 'success',
        text: L('Denúncia enviada. Obrigado!', 'Report sent. Thank you!', 'Denuncia enviada. ¡Gracias!'),
      })
    } catch (error) {
      setFeedback({ kind: 'error', text: multiplayerModerationErrorMessage(error) })
    } finally {
      setPendingAction(null)
    }
  }

  return (
    <DialogOverlay
      overlayClassName="choice-overlay"
      panelClassName="player-actions-sheet"
      ariaLabel={L(`Ações para ${target.display_name}`, `Actions for ${target.display_name}`, `Acciones para ${target.display_name}`)}
      onClose={onClose}
    >
      <div className="player-actions-head">
        <div>
          <p className="kicker">{L('ações do jogador', 'player actions', 'acciones del jugador')}</p>
          <PlayerFrame
            className="player-actions-name"
            frameKey={equippedFrameKey}
            medalKey={displayedMedalKey}
            isMember={target.is_member}
            isPatron={target.is_patron}
          >
            {header}
          </PlayerFrame>
        </div>
        {kit && <ClubKit kit={kit.kit} primary={kit.kitPrimary} secondary={kit.kitSecondary} size={52} className="player-actions-kit" />}
        <button type="button" className="btn mini ghost" onClick={onClose} aria-label={L('Fechar', 'Close', 'Cerrar')}>✕</button>
      </div>
      {detached && (
        <section className="player-actions-section">
          <p className="player-actions-hint">
            {isValidUserKey(target.user_key)
              ? L('Este jogador saiu da sala.', 'This player left the room.', 'Este jugador salió de la sala.')
              : L(
                  'Mensagem antiga: não sabemos quem a escreveu.',
                  'Old message: we do not know who wrote it.',
                  'Mensaje antiguo: no sabemos quién lo escribió.',
                )}
          </p>
        </section>
      )}

      {onGift && giftTiers.length > 0 && (
        <section className="player-actions-section player-actions-gift">
          <h3>{L('Presente', 'Gift', 'Regalo')}</h3>
          <p className="player-actions-hint">
            {L(
              `30 dias de benefícios pra ${target.display_name}. Você paga no PIX, sem assinatura.`,
              `30 days of benefits for ${target.display_name}. You pay by PIX, no subscription.`,
              `30 días de beneficios para ${target.display_name}. Pagas por PIX, sin suscripción.`,
            )}
          </p>
          <div className="player-actions-gift-buttons">
            {giftTiers.map((tier, index) => {
              const plan = giftPlanFor(tier)
              const tierName = membershipTierLabel(tier)
              const price = plan ? membershipPlanPriceLabel(plan) : '—'
              return (
                <button
                  key={tier}
                  type="button"
                  className={`btn mini ${index === 0 ? 'player-actions-gift-primary' : 'ghost'}`}
                  disabled={!plan}
                  onClick={() => {
                    trackEvent('membership_cta_clicked', { surface: 'multiplayer_gift', action: 'gift', tier })
                    onGift(tier)
                  }}
                >
                  {L(
                    `🎁 Presentear ${tierName} · ${price}`,
                    `🎁 Gift ${tierName} · ${price}`,
                    `🎁 Regalar ${tierName} · ${price}`,
                  )}
                </button>
              )
            })}
          </div>
        </section>
      )}

      {patronCall && (
        <section className="player-actions-section player-actions-patron">
          <p className="player-actions-hint" id={patronHintId}>
            {L(
              `💠 ${target.display_name} é Patrono: escudo, estádio, entrada na sala e molduras animadas.`,
              `💠 ${target.display_name} is a Patron: crest, stadium, room entrance and animated frames.`,
              `💠 ${target.display_name} es Patrono: escudo, estadio, entrada a la sala y marcos animados.`,
            )}
          </p>
          {!patronOfferHeld && (
            <div className="player-actions-buttons">
              {/* The label alone does not say what it is about: the line above describes the button. */}
              <button
                type="button"
                className="btn mini"
                aria-describedby={patronHintId}
                onClick={() => {
                  trackEvent('membership_cta_clicked', { surface: PATRON_ROOM_CARD_SURFACE, action: 'see_patron' })
                  onClose()
                  patronCall()
                }}
              >
                {patronCallLabel()}
              </button>
            </div>
          )}
        </section>
      )}

      {!detached && <section className="player-actions-section player-actions-medals">
        <h3>{L('Medalhas', 'Medals', 'Medallas')}</h3>
        {profileState === 'loading' ? (
          <p className="player-actions-hint">{L('Carregando medalhas...', 'Loading medals...', 'Cargando medallas...')}</p>
        ) : profileState === 'error' ? (
          <p className="player-actions-hint">{L('Medalhas indisponíveis agora.', 'Medals are unavailable right now.', 'Las medallas no están disponibles ahora.')}</p>
        ) : profileState === 'ready' ? (
          <MultiplayerMedalGallery
            medals={profileMedals}
            isMember={target.is_member === true}
            equippedPatronFrameKey={patronFrameKey}
            compact
          />
        ) : null}
      </section>}

      {friendshipUserKey && (
        <section className="player-actions-section">
          <h3>{L('Amizade', 'Friendship', 'Amistad')}</h3>
          {friendshipState === 'loading' ? (
            <button type="button" className="btn mini ghost" disabled>
              {L('CARREGANDO...', 'LOADING...', 'CARGANDO...')}
            </button>
          ) : friendshipState === 'error' ? (
            <p className="player-actions-hint" role="alert">
              {friendshipLoadError}{' '}
              <button type="button" className="link-btn" onClick={() => { void refreshFriendship() }}>
                {L('tentar de novo', 'try again', 'intentar de nuevo')}
              </button>
            </p>
          ) : friendshipProfile?.relation === 'self' ? (
            <p className="player-actions-hint">{L('Este é você.', 'This is you.', 'Este eres tú.')}</p>
          ) : friendshipProfile ? (
            <div className="player-actions-buttons">
              {friendshipProfile.relation === 'none' && (
                <button
                  type="button"
                  className="btn mini green"
                  disabled={friendshipBusyAction !== null}
                  onClick={() => { void runFriendshipMutation('request', (key) => sendFriendRequest(key, 'player_sheet')) }}
                >
                  {L('ADICIONAR AMIGO', 'ADD FRIEND', 'AÑADIR AMIGO')}
                </button>
              )}
              {friendshipProfile.relation === 'outgoing' && (
                <button
                  type="button"
                  className="btn mini ghost"
                  disabled={friendshipBusyAction !== null}
                  onClick={() => { void runFriendshipMutation('cancel', cancelFriendRequest) }}
                >
                  {L('CANCELAR PEDIDO', 'CANCEL REQUEST', 'CANCELAR SOLICITUD')}
                </button>
              )}
              {friendshipProfile.relation === 'incoming' && (
                <>
                  <button
                    type="button"
                    className="btn mini green"
                    disabled={friendshipBusyAction !== null}
                    onClick={() => { void runFriendshipMutation('accept', (key) => acceptFriendRequest(key, 'player_sheet')) }}
                  >
                    {L('ACEITAR', 'ACCEPT', 'ACEPTAR')}
                  </button>
                  <button
                    type="button"
                    className="btn mini ghost"
                    disabled={friendshipBusyAction !== null}
                    onClick={() => { void runFriendshipMutation('decline', declineFriendRequest) }}
                  >
                    {L('RECUSAR', 'DECLINE', 'RECHAZAR')}
                  </button>
                </>
              )}
              {friendshipProfile.relation === 'friends' && (
                <>
                  <small className="player-actions-status">
                    {L('✓ amigos', '✓ friends', '✓ amigos')}
                    {friendshipProfile.presence && (
                      <>
                        {' '}
                        <span
                          className={`presence-dot is-${friendshipProfile.presence}`}
                          role="img"
                          aria-label={presenceLabel(friendshipProfile.presence)}
                        />
                      </>
                    )}
                  </small>
                  <button
                    type="button"
                    className="btn mini ghost"
                    disabled={friendshipBusyAction !== null}
                    onClick={confirmRemoveFriend}
                  >
                    {L('REMOVER', 'REMOVE', 'ELIMINAR')}
                  </button>
                </>
              )}
              {friendshipProfile.relation === 'blocked' && (
                <button
                  type="button"
                  className="btn mini ghost"
                  disabled={friendshipBusyAction !== null}
                  onClick={() => { void runFriendshipMutation('unblock', unblockUser) }}
                >
                  {L('DESBLOQUEAR', 'UNBLOCK', 'DESBLOQUEAR')}
                </button>
              )}
            </div>
          ) : null}
          {friendshipActionError && (
            <p className="player-actions-hint" role="alert">{friendshipActionError}</p>
          )}
        </section>
      )}

      {profileUserKey && onOpenProfile && (
        <section className="player-actions-section">
          <div className="player-actions-buttons is-stacked">
            <button
              type="button"
              className="btn mini ghost"
              onClick={() => {
                onClose()
                onOpenProfile(profileUserKey)
              }}
            >
              {L('Ver perfil e amizade →', 'View profile & friendship →', 'Ver perfil y amistad →')}
            </button>
          </div>
        </section>
      )}

      <section className="player-actions-section">
        <h3>{L('Silenciar', 'Mute', 'Silenciar')}</h3>
        {!target.user_key && (
          <p className="player-actions-hint">
            {L(
              'Este jogador não tem uma identidade disponível para silenciamento.',
              'This player does not have an identity available for muting.',
              'Este jugador no tiene una identidad disponible para silenciarlo.',
            )}
          </p>
        )}
        {targetMute ? (
          <>
            <p className="player-actions-status">
              {targetMute.until === null
                ? L('Silenciado para sempre.', 'Muted forever.', 'Silenciado para siempre.')
                : L(
                    `Silenciado até ${new Date(targetMute.until).toLocaleString(dateLocale)}.`,
                    `Muted until ${new Date(targetMute.until).toLocaleString(dateLocale)}.`,
                    `Silenciado hasta ${new Date(targetMute.until).toLocaleString(dateLocale)}.`,
                  )}
            </p>
            <button type="button" className="btn mini ghost" onClick={removeMute} disabled={!target.user_key}>
              {L('Reativar', 'Unmute', 'Reactivar')}
            </button>
          </>
        ) : (
          <div className="player-actions-buttons">
            {muteDurations.map((duration) => (
              <button
                key={duration.key}
                type="button"
                className="btn mini ghost"
                disabled={!target.user_key}
                onClick={() => applyMute(duration.durationMs)}
              >
                {duration.label()}
              </button>
            ))}
          </div>
        )}
      </section>

      {userId && reportMessage && (
        <section className="player-actions-section">
          <h3>{L('Denunciar', 'Report', 'Denunciar')}</h3>
          <p className="player-actions-hint">“{reportMessage.bodyPreview}”</p>
          <div className="player-actions-report-fields">
            <label>
              <span>{L('Motivo da denúncia', 'Report reason', 'Motivo de la denuncia')}</span>
              <select
                className="paper-select"
                value={reportReason ?? ''}
                disabled={pendingAction !== null}
                onChange={(event) => setReportReason((event.target.value || null) as ChatReportReason | null)}
              >
                <option value="">{L('Escolha um motivo', 'Choose a reason', 'Elige un motivo')}</option>
                {chatReportReasons.map((reason) => (
                  <option key={reason.key} value={reason.key}>{reason.label()}</option>
                ))}
              </select>
            </label>
            <label>
              <span>{L('Detalhes (opcional)', 'Details (optional)', 'Detalles (opcional)')}</span>
              <input
                type="text"
                value={reportReasonDetail}
                maxLength={120}
                disabled={pendingAction !== null}
                placeholder={L(
                  'Conte com suas palavras (opcional)...',
                  'Tell us in your own words (optional)...',
                  'Cuéntalo con tus palabras (opcional)...',
                )}
                onChange={(event) => setReportReasonDetail(event.target.value)}
              />
            </label>
          </div>
          <button
            type="button"
            className="btn mini red"
            disabled={pendingAction !== null || reportReason === null}
            onClick={() => void reportChatMessage()}
          >
            {pendingAction === 'report-message'
              ? L('Enviando denúncia...', 'Sending report...', 'Enviando denuncia...')
              : L('Denunciar esta mensagem', 'Report this message', 'Denunciar este mensaje')}
          </button>
        </section>
      )}

      {(canBan || canResetName) && (
        <section className="player-actions-section is-admin">
          <h3>
            {adminAccess
              ? L('Moderação (admin)', 'Moderation (admin)', 'Moderación (admin)')
              : session
                ? L('Moderação do chat', 'Chat moderation', 'Moderación del chat')
                : L('Moderação', 'Moderation', 'Moderación')}
          </h3>
          {canBan && <div className="player-actions-report-fields">
            <label>
              <span>{L('Motivo do ban (opcional)', 'Ban reason (optional)', 'Motivo del baneo (opcional)')}</span>
              <input
                type="text"
                value={adminBanReason}
                maxLength={200}
                disabled={pendingAction !== null}
                placeholder={L('Motivo do ban...', 'Reason for the ban...', 'Motivo del baneo...')}
                onChange={(event) => setAdminBanReason(event.target.value)}
              />
            </label>
          </div>}
          <div className="player-actions-buttons is-stacked">
            {canResetName && (
              <>
                <button
                  type="button"
                  className="btn mini ghost"
                  disabled={pendingAction !== null}
                  onClick={() => confirmResetName('display_name')}
                >
                  {pendingAction === 'reset-name'
                    ? L('Resetando nome...', 'Resetting name...', 'Restableciendo nombre...')
                    : L('Resetar nome', 'Reset name', 'Restablecer nombre')}
                </button>
                <button
                  type="button"
                  className="btn mini ghost"
                  disabled={pendingAction !== null}
                  onClick={() => confirmResetName('club_name')}
                >
                  {pendingAction === 'reset-club-name'
                    ? L('Resetando nome do clube...', 'Resetting club name...', 'Restableciendo nombre del club...')
                    : L('Resetar nome do clube', 'Reset club name', 'Restablecer nombre del club')}
                </button>
              </>
            )}
            {canBan && adminBanDurations.map((duration) => (
              <button
                key={duration.key}
                type="button"
                className="btn mini red"
                disabled={pendingAction !== null}
                onClick={() => void updateChatBan({ ban_hours: duration.hours, reason: adminBanReason })}
              >
                {duration.label()}
              </button>
            ))}
            {canBan && (
              <>
                <button
                  type="button"
                  className="btn mini red"
                  disabled={pendingAction !== null}
                  onClick={() => void updateChatBan({ ban_permanent: true, reason: adminBanReason })}
                >
                  {L('Banir do chat pra sempre', 'Ban from chat forever', 'Banear del chat para siempre')}
                </button>
                <button
                  type="button"
                  className="btn mini ghost"
                  disabled={pendingAction !== null}
                  onClick={() => void updateChatBan({ unban: true })}
                >
                  {L('Desbanir do chat', 'Unban from chat', 'Desbanear del chat')}
                </button>
              </>
            )}
          </div>
        </section>
      )}

      {feedback && (
        <p className={`player-actions-feedback is-${feedback.kind}`} role={feedback.kind === 'error' ? 'alert' : 'status'}>
          {feedback.text}
        </p>
      )}
    </DialogOverlay>
  )
}
