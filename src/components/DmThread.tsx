import { useCallback, useEffect, useState, type FormEvent } from 'react'
import {
  fetchDmPage,
  isValidUserKey,
  markDmRead,
  sendDm,
  type DmMessage,
} from '../friends'
import { setFriendsStoreUserKey, subscribeDm } from '../friendsStore'
import { fmtNum, getLang, L } from '../i18n'

type DmState = {
  status: 'idle' | 'loading' | 'ready' | 'error'
  messages: DmMessage[]
  nextCursor: string | null
}

function dmErrorMessage(error: string): string {
  if (error === 'dm-rate-limited') {
    return L('Muitas mensagens em pouco tempo. Aguarde um instante.', 'Too many messages in a short time. Wait a moment.', 'Demasiados mensajes en poco tiempo. Espera un momento.')
  }
  if (error === 'not-found') return L('Jogador não encontrado.', 'Player not found.', 'Jugador no encontrado.')
  if (error === 'blocked') return L('Um bloqueio impede esta ação.', 'A block prevents this action.', 'Un bloqueo impide esta acción.')
  if (error === 'network') return L('Sem conexão. Tente novamente.', 'No connection. Try again.', 'Sin conexión. Inténtalo de nuevo.')
  return L('Não foi possível concluir agora.', 'Could not complete that right now.', 'No se pudo completar ahora.')
}

function locale(): string {
  return getLang() === 'pt' ? 'pt-BR' : getLang() === 'es' ? 'es-MX' : 'en-US'
}

function messageTime(value: string): string {
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return ''
  return new Intl.DateTimeFormat(locale(), { dateStyle: 'medium', timeStyle: 'short' }).format(date)
}

export function DmThread({
  userKey,
  displayName,
  myUserKey,
  active = true,
}: {
  userKey: string
  displayName: string
  myUserKey: string | null
  active?: boolean
}) {
  const [dm, setDm] = useState<DmState>({ status: 'idle', messages: [], nextCursor: null })
  const [dmText, setDmText] = useState('')
  const [sending, setSending] = useState(false)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const refreshDm = useCallback(async () => {
    if (!active) return
    setDm((current) => ({ ...current, status: 'loading' }))
    const result = await fetchDmPage(userKey)
    if (!result.ok) {
      setDm((current) => ({ ...current, status: 'error' }))
      setError(dmErrorMessage(result.error))
      return
    }
    setDm({ status: 'ready', messages: result.messages, nextCursor: result.nextCursor })
    const newestId = result.messages[0]?.id
    if (newestId) void markDmRead(userKey, newestId)
  }, [active, userKey])

  useEffect(() => {
    if (!active) return
    setError(null)
    void refreshDm()
  }, [active, refreshDm, userKey])

  useEffect(() => {
    if (!active || !isValidUserKey(myUserKey)) return
    setFriendsStoreUserKey(myUserKey)
    return subscribeDm(userKey, () => { void refreshDm() })
  }, [active, myUserKey, refreshDm, userKey])

  const loadOlder = async () => {
    if (!active || !dm.nextCursor || loadingOlder) return
    setLoadingOlder(true)
    setError(null)
    const result = await fetchDmPage(userKey, dm.nextCursor)
    if (!result.ok) {
      setError(dmErrorMessage(result.error))
      setLoadingOlder(false)
      return
    }
    setDm((current) => {
      const known = new Set(current.messages.map((message) => message.id))
      return {
        status: 'ready',
        messages: [...current.messages, ...result.messages.filter((message) => !known.has(message.id))],
        nextCursor: result.nextCursor,
      }
    })
    const newestId = dm.messages[0]?.id ?? result.messages[0]?.id
    if (newestId) void markDmRead(userKey, newestId)
    setLoadingOlder(false)
  }

  const submitDm = async (event: FormEvent) => {
    event.preventDefault()
    const body = dmText.trim()
    if (!userKey || !body || sending) return
    setSending(true)
    setError(null)
    const result = await sendDm(userKey, body)
    if (!result.ok) {
      setError(dmErrorMessage(result.error))
      setSending(false)
      return
    }
    setDm((current) => ({
      ...current,
      status: 'ready',
      messages: [result.message, ...current.messages.filter((message) => message.id !== result.message.id)],
    }))
    setDmText('')
    setSending(false)
  }

  return (
    <section className="paper-panel profile-dm" aria-labelledby="profile-dm-title">
      <div className="profile-dm-head">
        <div>
          <p className="profile-kicker">{L('MENSAGEM DIRETA', 'DIRECT MESSAGE', 'MENSAJE DIRECTO')}</p>
          <h2 id="profile-dm-title">{L(`Conversa com ${displayName}`, `Chat with ${displayName}`, `Conversación con ${displayName}`)}</h2>
        </div>
        <span>🔒 {L('só entre amigos', 'friends only', 'solo entre amigos')}</span>
      </div>

      {error && <p className="profile-action-error" role="alert">{error}</p>}

      {dm.nextCursor && (
        <button type="button" className="link-btn profile-load-older" disabled={loadingOlder} onClick={() => { void loadOlder() }}>
          {loadingOlder
            ? L('carregando...', 'loading...', 'cargando...')
            : L('carregar anteriores', 'load older', 'cargar anteriores')}
        </button>
      )}

      <div className="profile-dm-messages" aria-live="polite">
        {dm.status === 'loading' && dm.messages.length === 0 ? (
          <p>{L('Carregando conversa...', 'Loading conversation...', 'Cargando conversación...')}</p>
        ) : dm.status === 'error' && dm.messages.length === 0 ? (
          <button type="button" className="link-btn" onClick={() => { void refreshDm() }}>
            {L('recarregar conversa', 'reload conversation', 'recargar conversación')}
          </button>
        ) : dm.messages.length === 0 ? (
          <p>{L('Nenhuma mensagem ainda. Puxe o papo.', 'No messages yet. Start the conversation.', 'Todavía no hay mensajes. Empieza la conversación.')}</p>
        ) : [...dm.messages].reverse().map((message) => {
          const mine = message.senderKey !== userKey
          return (
            <article className={`profile-dm-message ${mine ? 'is-mine' : 'is-theirs'}`} key={message.id}>
              <strong>{mine ? L('você', 'you', 'tú') : displayName}</strong>
              <p>{message.body}</p>
              <time dateTime={message.createdAt}>{messageTime(message.createdAt)}</time>
            </article>
          )
        })}
      </div>

      <form className="profile-dm-form" onSubmit={submitDm}>
        <textarea
          value={dmText}
          maxLength={500}
          enterKeyHint="send"
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return
            event.preventDefault()
            event.currentTarget.form?.requestSubmit()
          }}
          disabled={sending}
          onChange={(event) => setDmText(event.target.value)}
          aria-label={L('Mensagem', 'Message', 'Mensaje')}
          placeholder={L('Escreva uma mensagem...', 'Write a message...', 'Escribe un mensaje...')}
          rows={3}
        />
        <div className="profile-dm-compose-meta">
          <span className={dmText.length >= 450 ? 'is-near-limit' : ''}>
            {fmtNum(dmText.length)}/{fmtNum(500)}
          </span>
          <button type="submit" className="btn green" disabled={sending || dmText.trim().length === 0}>
            {sending ? L('ENVIANDO...', 'SENDING...', 'ENVIANDO...') : L('ENVIAR', 'SEND', 'ENVIAR')}
          </button>
        </div>
      </form>
    </section>
  )
}
