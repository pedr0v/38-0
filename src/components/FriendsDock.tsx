import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { useAuth } from '../authContext'
import {
  acceptFriendRequest,
  cancelFriendRequest,
  declineFriendRequest,
  fetchFriendsOverview,
  friendDisplayName,
  isValidUserKey,
  type FriendRequestSummary,
  type FriendSummary,
  type FriendsOverview,
} from '../friends'
import { setFriendsStoreSession, subscribeFriends } from '../friendsStore'
import { fmtNum, getLang, L } from '../i18n'
import { DmThread } from './DmThread'

export type FriendsDockTab = 'friends' | 'room'

export interface FriendsDockProps {
  myUserKey: string | null
  onOpenProfile?: (userKey: string) => void
  onSignIn?: () => void
  roomContent?: ReactNode
  roomUnread?: number
  open?: boolean
  activeTab?: FriendsDockTab
  onOpenChange?: (open: boolean) => void
  onTabChange?: (tab: FriendsDockTab) => void
}

type FriendMutation = (userKey: string) => ReturnType<typeof acceptFriendRequest>
type OpenFriend = { userKey: string; displayName: string }

const presenceOrder: Record<FriendSummary['presence'], number> = {
  online: 0,
  afk: 1,
  offline: 2,
}

function parsedTime(value: string | null): number | null {
  if (!value) return null
  const time = Date.parse(value)
  return Number.isFinite(time) ? time : null
}

export function sortFriendsForDock(friends: FriendSummary[]): FriendSummary[] {
  return [...friends].sort((a, b) => {
    const presenceDifference = presenceOrder[a.presence] - presenceOrder[b.presence]
    if (presenceDifference !== 0) return presenceDifference
    if (a.presence === 'offline') {
      const aLastSeen = parsedTime(a.lastSeenAt)
      const bLastSeen = parsedTime(b.lastSeenAt)
      if (aLastSeen === null && bLastSeen !== null) return 1
      if (aLastSeen !== null && bLastSeen === null) return -1
      if (aLastSeen !== null && bLastSeen !== null && aLastSeen !== bLastSeen) return bLastSeen - aLastSeen
    }
    return friendDisplayName(a).localeCompare(friendDisplayName(b))
  })
}

function friendErrorMessage(error: string): string {
  if (error === 'blocked') return L('Um bloqueio impede esta ação.', 'A block prevents this action.', 'Un bloqueo impide esta acción.')
  if (error === 'already-friends') return L('Vocês já são amigos.', 'You are already friends.', 'Ya son amigos.')
  if (error === 'already-requested') return L('O pedido já foi enviado.', 'The request was already sent.', 'Ya se envió la solicitud.')
  if (error === 'friend-request-rate-limited') {
    return L('Muitos pedidos hoje. Tente novamente mais tarde.', 'Too many requests today. Try again later.', 'Demasiadas solicitudes hoy. Inténtalo más tarde.')
  }
  if (error === 'not-found') return L('Jogador não encontrado.', 'Player not found.', 'Jugador no encontrado.')
  if (error === 'network') return L('Sem conexão. Tente novamente.', 'No connection. Try again.', 'Sin conexión. Inténtalo de nuevo.')
  return L('Não foi possível concluir agora.', 'Could not complete that right now.', 'No se pudo completar ahora.')
}

function MemberCrown() {
  return (
    <span className="friends-dock-member" role="img" aria-label={L('membro', 'member', 'miembro')}>
      👑
    </span>
  )
}

function RequestName({ person }: { person: FriendRequestSummary }) {
  return (
    <span className="friends-dock-person-name">
      <strong>{friendDisplayName(person)}</strong>
      {person.isMember && <MemberCrown />}
    </span>
  )
}

function presenceLabel(presence: FriendSummary['presence']): string {
  if (presence === 'online') return L('Online', 'Online', 'En línea')
  if (presence === 'afk') return L('Ausente', 'Away', 'Ausente')
  return L('Offline', 'Offline', 'Desconectado')
}

function formatLastMessageTime(value: string | null): string | null {
  if (!value) return null
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return null
  const locale = getLang() === 'pt' ? 'pt-BR' : getLang() === 'es' ? 'es-MX' : 'en-US'
  return new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' }).format(date)
}

export function FriendsDock({
  myUserKey,
  onOpenProfile,
  onSignIn,
  roomContent,
  roomUnread = 0,
  open = true,
  activeTab,
  onOpenChange,
  onTabChange,
}: FriendsDockProps) {
  const auth = useAuth()
  const hasRoom = roomContent !== undefined
  const isPopup = onOpenChange !== undefined
  const [localTab, setLocalTab] = useState<FriendsDockTab>(hasRoom ? 'room' : 'friends')
  const selectedTab = hasRoom ? (activeTab ?? localTab) : 'friends'
  const [overview, setOverview] = useState<FriendsOverview | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [openFriend, setOpenFriend] = useState<OpenFriend | null>(null)
  const requestSerial = useRef(0)
  const tabsId = useId()

  const refreshOverview = useCallback(async (force = false) => {
    if (!auth.isRegistered) return
    const serial = ++requestSerial.current
    setLoading(true)
    const result = await fetchFriendsOverview({ force })
    if (serial !== requestSerial.current) return
    setLoading(false)
    if (!result.ok) {
      setError(friendErrorMessage(result.error))
      return
    }
    setOverview(result)
    setError(null)
  }, [auth.isRegistered])

  useEffect(() => {
    if (!auth.isRegistered) {
      setFriendsStoreSession(null)
      requestSerial.current += 1
      setOverview(null)
      setLoading(false)
      setError(null)
      setOpenFriend(null)
      return
    }
    setOverview(null)
    setOpenFriend(null)
    setFriendsStoreSession(auth.userId)
    const unsubscribe = subscribeFriends((nextOverview) => {
      setOverview(nextOverview)
      setLoading(false)
      setError(null)
    })
    void refreshOverview()
    return () => {
      requestSerial.current += 1
      unsubscribe()
    }
  }, [auth.isRegistered, auth.userId, refreshOverview])

  const liveUserKey = isValidUserKey(myUserKey) ? myUserKey : overview?.me.userKey ?? null

  const runMutation = async (action: string, mutate: FriendMutation, userKey: string) => {
    const busyKey = `${action}:${userKey}`
    setBusyAction(busyKey)
    setError(null)
    const result = await mutate(userKey)
    if (!result.ok) {
      setError(friendErrorMessage(result.error))
      setBusyAction(null)
      return
    }
    await refreshOverview(true)
    setBusyAction(null)
  }

  const selectTab = (tab: FriendsDockTab) => {
    setLocalTab(tab)
    onTabChange?.(tab)
  }

  const totalUnread = overview?.friends.reduce((sum, friend) => sum + friend.unread, 0) ?? 0
  const sortedFriends = overview ? sortFriendsForDock(overview.friends) : []
  const friendsTabId = `${tabsId}-friends-tab`
  const friendsPanelId = `${tabsId}-friends-panel`
  const roomTabId = `${tabsId}-room-tab`
  const roomPanelId = `${tabsId}-room-panel`

  if (isPopup && !open) {
    const unread = hasRoom ? roomUnread : totalUnread
    return (
      <button
        type="button"
        className="chat-fab"
        onClick={() => {
          selectTab(hasRoom ? 'room' : 'friends')
          onOpenChange?.(true)
        }}
      >
        {L('Chat', 'Chat', 'Chat')}
        {unread > 0 && (
          <span className="chat-unread-dot" aria-label={L(`${fmtNum(unread)} mensagens novas`, `${fmtNum(unread)} new messages`, `${fmtNum(unread)} mensajes nuevos`)}>
            {fmtNum(unread)}
          </span>
        )}
      </button>
    )
  }

  return (
    <section
      className={`chat-panel friends-chat-panel ${isPopup ? '' : 'is-inline'}`}
      role="region"
      aria-label={selectedTab === 'room'
        ? L('Chat da sala', 'Room chat', 'Chat de sala')
        : L('Amigos', 'Friends', 'Amigos')}
    >
      {hasRoom && (
        <div
          id={roomPanelId}
          role="tabpanel"
          aria-labelledby={roomTabId}
          className="friends-chat-room"
          hidden={selectedTab !== 'room'}
        >
          {roomContent}
        </div>
      )}

      <div
        id={friendsPanelId}
        role="tabpanel"
        aria-labelledby={friendsTabId}
        className="friends-dock-panel"
        hidden={selectedTab !== 'friends'}
      >
        <header className="friends-dock-head">
          {openFriend ? (
            <button type="button" className="friends-dock-back" onClick={() => setOpenFriend(null)}>
              ← {L('Amigos', 'Friends', 'Amigos')}
            </button>
          ) : (
            <div>
              <span aria-hidden="true">👥</span>
              <h2>{L('Amigos', 'Friends', 'Amigos')}</h2>
            </div>
          )}
          {isPopup && (
            <button
              type="button"
              className="chat-collapse"
              onClick={() => onOpenChange?.(false)}
              aria-label={L('recolher chat', 'collapse chat', 'colapsar chat')}
            >
              –
            </button>
          )}
        </header>

        {!auth.isRegistered ? (
          <section className="friends-dock-gate">
            <h2>{L('Entre no vestiário', 'Enter the locker room', 'Entra al vestuario')}</h2>
            <p>{L('Crie ou acesse sua conta para adicionar amigos e trocar mensagens diretas.', 'Create or access your account to add friends and exchange direct messages.', 'Crea o accede a tu cuenta para añadir amigos e intercambiar mensajes directos.')}</p>
            <button
              type="button"
              className="btn green"
              onClick={() => { auth.wakeAuth(); onSignIn?.() }}
            >
              {L('ENTRAR OU CRIAR CONTA →', 'SIGN IN OR CREATE ACCOUNT →', 'ENTRAR O CREAR CUENTA →')}
            </button>
          </section>
        ) : openFriend && isValidUserKey(liveUserKey) ? (
          <div className="friends-dock-dm">
            <div className="friends-dock-dm-person">
              <strong>{openFriend.displayName}</strong>
              {onOpenProfile && (
                <button type="button" className="link-btn" onClick={() => onOpenProfile(openFriend.userKey)}>
                  {L('ver perfil', 'view profile', 'ver perfil')}
                </button>
              )}
            </div>
            <DmThread
              userKey={openFriend.userKey}
              displayName={openFriend.displayName}
              myUserKey={liveUserKey}
              active={selectedTab === 'friends'}
            />
          </div>
        ) : (
          <div className="friends-dock-body">
            {error && (
              <div className="friends-dock-error" role="alert">
                <span>{error}</span>
                <button type="button" className="link-btn" onClick={() => { void refreshOverview() }}>
                  {L('tentar de novo', 'try again', 'intentar de nuevo')}
                </button>
              </div>
            )}

            {loading && !overview ? (
              <p className="friends-dock-loading">{L('Carregando amigos...', 'Loading friends...', 'Cargando amigos...')}</p>
            ) : overview ? (
              <>
                {overview.incoming.length > 0 && (
                  <section className="friends-dock-section" aria-labelledby={`${tabsId}-incoming-title`}>
                    <h3 id={`${tabsId}-incoming-title`}>{L('Pedidos recebidos', 'Incoming requests', 'Solicitudes recibidas')}</h3>
                    <ul className="friends-dock-list">
                      {overview.incoming.map((person) => (
                        <li className="friends-dock-request" key={person.userKey}>
                          <RequestName person={person} />
                          <div className="friends-dock-actions">
                            <button
                              type="button"
                              className="btn mini green"
                              disabled={busyAction !== null}
                              onClick={() => { void runMutation('accept', (key) => acceptFriendRequest(key, 'friends_dock'), person.userKey) }}
                            >
                              {L('ACEITAR', 'ACCEPT', 'ACEPTAR')}
                            </button>
                            <button
                              type="button"
                              className="btn mini ghost"
                              disabled={busyAction !== null}
                              onClick={() => { void runMutation('decline', declineFriendRequest, person.userKey) }}
                            >
                              {L('RECUSAR', 'DECLINE', 'RECHAZAR')}
                            </button>
                          </div>
                        </li>
                      ))}
                    </ul>
                  </section>
                )}

                <section className="friends-dock-section" aria-labelledby={`${tabsId}-list-title`}>
                  <div className="friends-dock-section-head">
                    <h3 id={`${tabsId}-list-title`}>{L('Conversas', 'Conversations', 'Conversaciones')}</h3>
                    <span>{fmtNum(sortedFriends.length)}</span>
                  </div>
                  {sortedFriends.length === 0 ? (
                    <p className="friends-dock-empty">{L('Sua lista ainda está vazia.', 'Your list is still empty.', 'Tu lista todavía está vacía.')}</p>
                  ) : (
                    <ul className="friends-dock-list">
                      {sortedFriends.map((friend) => {
                        const displayName = friendDisplayName(friend)
                        const lastMessageTime = formatLastMessageTime(friend.lastMessageAt)
                        return (
                          <li key={friend.userKey}>
                            <button
                              type="button"
                              className="friends-dock-friend"
                              aria-label={L(`Abrir conversa com ${displayName}`, `Open chat with ${displayName}`, `Abrir conversación con ${displayName}`)}
                              onClick={() => setOpenFriend({ userKey: friend.userKey, displayName })}
                            >
                              <span
                                className={`presence-dot is-${friend.presence}`}
                                role="img"
                                aria-label={presenceLabel(friend.presence)}
                              />
                              <span className="friends-dock-person-name">
                                <strong>{displayName}</strong>
                                {friend.isMember && <MemberCrown />}
                              </span>
                              <span className="friends-dock-friend-meta">
                                {lastMessageTime && <time dateTime={friend.lastMessageAt ?? undefined}>{lastMessageTime}</time>}
                                {friend.unread > 0 && (
                                  <span className="friends-dock-badge friends-dock-unread" aria-label={L(`${fmtNum(friend.unread)} não lidas`, `${fmtNum(friend.unread)} unread`, `${fmtNum(friend.unread)} sin leer`)}>
                                    {fmtNum(friend.unread)}
                                  </span>
                                )}
                              </span>
                            </button>
                          </li>
                        )
                      })}
                    </ul>
                  )}
                </section>

                {overview.outgoing.length > 0 && (
                  <section className="friends-dock-section" aria-labelledby={`${tabsId}-outgoing-title`}>
                    <h3 id={`${tabsId}-outgoing-title`}>{L('Pedidos enviados', 'Outgoing requests', 'Solicitudes enviadas')}</h3>
                    <ul className="friends-dock-list">
                      {overview.outgoing.map((person) => (
                        <li className="friends-dock-request" key={person.userKey}>
                          <RequestName person={person} />
                          <button
                            type="button"
                            className="btn mini ghost"
                            disabled={busyAction !== null}
                            onClick={() => { void runMutation('cancel', cancelFriendRequest, person.userKey) }}
                          >
                            {L('CANCELAR', 'CANCEL', 'CANCELAR')}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
              </>
            ) : null}
          </div>
        )}
      </div>

      <div className="friends-chat-tabs" role="tablist" aria-label={L('Conversas', 'Chats', 'Conversaciones')}>
        <button
          type="button"
          role="tab"
          id={friendsTabId}
          aria-controls={friendsPanelId}
          aria-selected={selectedTab === 'friends'}
          className={selectedTab === 'friends' ? 'is-active' : ''}
          onClick={() => selectTab('friends')}
        >
          {L('amigos', 'friends', 'amigos')}
          {totalUnread > 0 && (
            <span className="friends-chat-tab-badge" aria-label={L(`${fmtNum(totalUnread)} mensagens diretas não lidas`, `${fmtNum(totalUnread)} unread direct messages`, `${fmtNum(totalUnread)} mensajes directos sin leer`)}>
              {fmtNum(totalUnread)}
            </span>
          )}
        </button>
        {hasRoom && (
          <button
            type="button"
            role="tab"
            id={roomTabId}
            aria-controls={roomPanelId}
            aria-selected={selectedTab === 'room'}
            className={selectedTab === 'room' ? 'is-active' : ''}
            onClick={() => selectTab('room')}
          >
            {L('sala', 'room', 'sala')}
            {roomUnread > 0 && (
              <span className="friends-chat-tab-badge" aria-label={L(`${fmtNum(roomUnread)} mensagens novas na sala`, `${fmtNum(roomUnread)} new room messages`, `${fmtNum(roomUnread)} mensajes nuevos en la sala`)}>
                {fmtNum(roomUnread)}
              </span>
            )}
          </button>
        )}
      </div>
    </section>
  )
}
