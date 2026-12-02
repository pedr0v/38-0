import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { useAuth } from '../authContext'
import { BackButton } from '../components/BackButton'
import {
  acceptFriendRequest,
  cancelFriendRequest,
  declineFriendRequest,
  fetchFriendsOverview,
  friendDisplayName,
  isValidUserKey,
  unblockUser,
  type FriendRequestSummary,
  type FriendsOverview,
} from '../friends'
import { setFriendsStoreSession, subscribeFriends } from '../friendsStore'
import { fmtNum, getLang, L } from '../i18n'
import { MembershipBadge } from '../components/MembershipBadge'
import { AppLoadingNote } from '../components/appShell/AppKit'

interface Props {
  onBack: () => void
  onOpenProfile: (userKey: string) => void
  onSignIn?: () => void
  myUserKey?: string | null
  onLeagues?: () => void
  /** Opens the Daily rematches screen. */
  onRematches?: () => void
}

type FriendMutation = (userKey: string) => ReturnType<typeof acceptFriendRequest>

function friendErrorMessage(error: string): string {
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

function formatMessageTime(value: string | null): string | null {
  if (!value) return null
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return null
  const locale = getLang() === 'pt' ? 'pt-BR' : getLang() === 'es' ? 'es-MX' : 'en-US'
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(date)
}

function MemberBadge() {
  // The friends overview rows carry isMember only; is_patron is missing there.
  return <MembershipBadge tier="member" crown />
}

function PersonButton({ person, onOpenProfile }: {
  person: FriendRequestSummary
  onOpenProfile: (userKey: string) => void
}) {
  const name = friendDisplayName(person)
  return (
    <button
      type="button"
      className="friends-person-button"
      onClick={() => onOpenProfile(person.userKey)}
      aria-label={L(`Abrir perfil de ${name}`, `Open ${name}'s profile`, `Abrir el perfil de ${name}`)}
    >
      <strong>{name}</strong>
      {person.isMember && <MemberBadge />}
    </button>
  )
}

export function Friends({ onBack, onOpenProfile, onSignIn, onLeagues, onRematches }: Props) {
  const auth = useAuth()
  const [overview, setOverview] = useState<FriendsOverview | null>(null)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [keyInput, setKeyInput] = useState('')
  const requestSerial = useRef(0)

  const refreshOverview = useCallback(async (force = false) => {
    const serial = ++requestSerial.current
    setLoading(true)
    const result = await fetchFriendsOverview({ force })
    if (serial !== requestSerial.current) return
    setLoading(false)
    if (!result.ok) {
      setLoadError(friendErrorMessage(result.error))
      return
    }
    setOverview(result)
    setLoadError(null)
  }, [])

  useEffect(() => {
    if (!auth.isRegistered) {
      setFriendsStoreSession(null)
      requestSerial.current += 1
      setOverview(null)
      setLoading(false)
      setLoadError(null)
      return
    }
    setOverview(null)
    setFriendsStoreSession(auth.userId)
    const unsubscribe = subscribeFriends((nextOverview) => {
      setOverview(nextOverview)
      setLoading(false)
      setLoadError(null)
    })
    void refreshOverview()
    return () => {
      requestSerial.current += 1
      unsubscribe()
    }
  }, [auth.isRegistered, auth.userId, refreshOverview])

  const runMutation = async (action: string, mutate: FriendMutation, userKey: string) => {
    const busyKey = `${action}:${userKey}`
    setBusyAction(busyKey)
    setMessage(null)
    const result = await mutate(userKey)
    if (!result.ok) {
      setMessage(friendErrorMessage(result.error))
      setBusyAction(null)
      return
    }
    await refreshOverview(true)
    setBusyAction(null)
  }

  const openPastedKey = (event: FormEvent) => {
    event.preventDefault()
    const userKey = keyInput.trim()
    if (!isValidUserKey(userKey)) {
      setMessage(L('Cole uma chave de jogador válida.', 'Paste a valid player key.', 'Pega una clave de jugador válida.'))
      return
    }
    setMessage(null)
    onOpenProfile(userKey)
  }

  return (
    <main className="friends-screen">
      <BackButton onClick={onBack} className="friends-back" />
      <header className="friends-head">
        <div>
          <p className="friends-kicker">👥 {L('CONEXÕES', 'CONNECTIONS', 'CONEXIONES')}</p>
          <h1 className="display friends-title">{L('Amigos', 'Friends', 'Amigos')}</h1>
        </div>
        <p>{L('Pedidos, conversas e rivais num só lugar.', 'Requests, conversations, and rivals in one place.', 'Solicitudes, conversaciones y rivales en un solo lugar.')}</p>
        {onLeagues && (
          <button type="button" className="btn mini ghost friends-leagues-link" onClick={onLeagues}>
            🏆 {L('Minhas ligas', 'My leagues', 'Mis ligas')}
          </button>
        )}
        {onRematches && (
          <button type="button" className="btn mini ghost friends-rematches-link" onClick={onRematches}>
            🤝 {L('Revanches', 'Rematches', 'Revanchas')}
          </button>
        )}
      </header>

      {!auth.isRegistered ? (
        <section className="paper-panel friends-gate">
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
      ) : (
        <>
          {message && <p className="friends-message" role="alert">{message}</p>}
          {loadError && (
            <div className="friends-message" role="alert">
              <span>{loadError}</span>
              <button type="button" className="link-btn" onClick={() => { void refreshOverview() }}>
                {L('tentar de novo', 'try again', 'intentar de nuevo')}
              </button>
            </div>
          )}

          {loading && !overview ? (
            <AppLoadingNote rows={5} className="friends-loading">{L('Carregando amigos...', 'Loading friends...', 'Cargando amigos...')}</AppLoadingNote>
          ) : overview ? (
            <div className="friends-layout">
              <div className="friends-main-column">
                {overview.incoming.length > 0 && (
                  <section className="paper-panel friends-section" aria-labelledby="friends-incoming-title">
                    <h2 id="friends-incoming-title">{L('Pedidos recebidos', 'Incoming requests', 'Solicitudes recibidas')}</h2>
                    <ul className="friends-list">
                      {overview.incoming.map((person) => (
                        <li className="friends-row" key={person.userKey}>
                          <PersonButton person={person} onOpenProfile={onOpenProfile} />
                          <div className="friends-row-actions">
                            <button
                              type="button"
                              className="btn mini green"
                              disabled={busyAction !== null}
                              onClick={() => { void runMutation('accept', (key) => acceptFriendRequest(key, 'friends'), person.userKey) }}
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

                <section className="paper-panel friends-section" aria-labelledby="friends-list-title">
                  <div className="friends-section-head">
                    <h2 id="friends-list-title">{L('Seus amigos', 'Your friends', 'Tus amigos')}</h2>
                    <span>{fmtNum(overview.friends.length)}</span>
                  </div>
                  {overview.friends.length === 0 ? (
                    <div className="friends-empty">
                      <strong>{L('Sua lista ainda está vazia.', 'Your list is still empty.', 'Tu lista todavía está vacía.')}</strong>
                      <p>{L('Clique em jogadores nos rankings ou no multiplayer para adicioná-los.', 'Click players in rankings or multiplayer to add them.', 'Haz clic en jugadores de los rankings o del multijugador para añadirlos.')}</p>
                    </div>
                  ) : (
                    <ul className="friends-list">
                      {overview.friends.map((friend) => {
                        const lastMessageTime = formatMessageTime(friend.lastMessageAt)
                        return (
                          <li className="friends-row friends-row-friend" key={friend.userKey}>
                            <PersonButton person={friend} onOpenProfile={onOpenProfile} />
                            <div className="friends-row-meta">
                              {lastMessageTime && (
                                <time dateTime={friend.lastMessageAt ?? undefined}>
                                  {L(`última mensagem ${lastMessageTime}`, `last message ${lastMessageTime}`, `último mensaje ${lastMessageTime}`)}
                                </time>
                              )}
                              {friend.unread > 0 && (
                                <span className="friends-unread-badge" aria-label={L(`${fmtNum(friend.unread)} não lidas`, `${fmtNum(friend.unread)} unread`, `${fmtNum(friend.unread)} sin leer`)}>
                                  {fmtNum(friend.unread)}
                                </span>
                              )}
                            </div>
                          </li>
                        )
                      })}
                    </ul>
                  )}
                </section>
              </div>

              <aside className="friends-side-column">
                {overview.outgoing.length > 0 && (
                  <section className="paper-panel friends-section" aria-labelledby="friends-outgoing-title">
                    <h2 id="friends-outgoing-title">{L('Pedidos enviados', 'Outgoing requests', 'Solicitudes enviadas')}</h2>
                    <ul className="friends-list">
                      {overview.outgoing.map((person) => (
                        <li className="friends-row" key={person.userKey}>
                          <PersonButton person={person} onOpenProfile={onOpenProfile} />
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

                {overview.blocked.length > 0 && (
                  <section className="paper-panel friends-section friends-blocked" aria-labelledby="friends-blocked-title">
                    <h2 id="friends-blocked-title">{L('Bloqueados', 'Blocked', 'Bloqueados')}</h2>
                    <ul className="friends-list">
                      {overview.blocked.map((person) => (
                        <li className="friends-row" key={person.userKey}>
                          <PersonButton person={{ ...person, isMember: false }} onOpenProfile={onOpenProfile} />
                          <button
                            type="button"
                            className="btn mini ghost"
                            disabled={busyAction !== null}
                            onClick={() => { void runMutation('unblock', unblockUser, person.userKey) }}
                          >
                            {L('DESBLOQUEAR', 'UNBLOCK', 'DESBLOQUEAR')}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </section>
                )}

                <section className="paper-panel friends-add-key" aria-labelledby="friends-key-title">
                  <h2 id="friends-key-title">{L('Abrir por chave', 'Open by key', 'Abrir por clave')}</h2>
                  <p>{L('Cole a chave pública de um jogador.', 'Paste a player’s public key.', 'Pega la clave pública de un jugador.')}</p>
                  <form onSubmit={openPastedKey}>
                    <input
                      value={keyInput}
                      onChange={(event) => setKeyInput(event.target.value)}
                      aria-label={L('Chave do jogador', 'Player key', 'Clave del jugador')}
                      placeholder={L('64 caracteres', '64 characters', '64 caracteres')}
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                    />
                    <button type="submit" className="btn mini ghost">
                      {L('ABRIR', 'OPEN', 'ABRIR')}
                    </button>
                  </form>
                </section>
              </aside>
            </div>
          ) : null}
        </>
      )}
    </main>
  )
}
