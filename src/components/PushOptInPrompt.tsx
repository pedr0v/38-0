import { useCallback, useEffect, useRef, useState } from 'react'
import { useAuth } from '../authContext'
import { L } from '../i18n'
import { PUSH_MOMENT_TTL_MS, PUSH_PROMPT_DELAY_MS, subscribePushMoments, type PushMoment } from '../pushMoments'
import {
  enablePushNotifications,
  notePushAsk,
  pushAskBlockedBy,
  pushAvailable,
  pushPermission,
  readPushState,
  savePushPreference,
} from '../pushNotifications'
import { setReviewPromptHold } from '../reviewPrompt'
import { OverlaySheet } from './OverlaySheet'
import './PushOptInPrompt.css'

type Phase = 'ask' | 'working' | 'enabled' | 'denied' | 'error'

function momentTitle(moment: PushMoment): string {
  if (moment === 'first_result') return L('Amanhã tem mais: o próximo Desafio abre à meia-noite.', 'More tomorrow: the next Challenge opens at midnight.', 'Mañana hay más: el próximo Desafío abre a medianoche.')
  if (moment === 'friend_accept') return L('Agora vocês são amigos.', 'You are friends now.', 'Ahora son amigos.')
  if (moment === 'league_join') return L('Você está na liga.', 'You are in the league.', 'Estás en la liga.')
  return L('Time montado!', 'Squad set!', '¡Equipo armado!')
}

/**
 * The in-app question before the OS permission prompt ("Quer ser avisado quando…?"), at the moments
 * of src/pushMoments.ts. Only in a store app with the push plugin, for a signed-in account that has
 * not said yes on this device, at most every 21 days and 3 times (src/pushNotifications.ts). The OS
 * prompt comes only after "Quero ser avisado". `blocked`: something is on screen that the question
 * would interrupt (a live match, the account sheet); the moment waits for it to end.
 *
 * The store review request (src/reviewPrompt.ts) yields to this question: it is held from the
 * moment that makes the question wait until the sheet closes or the moment is dropped. A completed
 * draft can announce both (the 5th draft of the device, the first of the account), and the store
 * sheet would open over this one. A moment that cannot end in the question holds it only until
 * the phone tells the permission.
 */
interface Props {
  blocked: boolean
  // The first open (onboarding_v1) follows its `first_result` moment: when the sheet opens, and
  // when the moment ends (answered, closed, or dropped without a question).
  onMomentOpen?: (moment: PushMoment) => void
  onMomentEnd?: (moment: PushMoment) => void
}

export function PushOptInPrompt({ blocked, onMomentOpen, onMomentEnd }: Props) {
  const auth = useAuth()
  const userId = auth.isRegistered ? auth.userId : null
  const [pending, setPending] = useState<{ moment: PushMoment; at: number } | null>(null)
  const [open, setOpen] = useState<PushMoment | null>(null)
  const [phase, setPhase] = useState<Phase>('ask')
  const [recheck, setRecheck] = useState(0)
  const userIdRef = useRef(userId)
  // The moment being followed (waiting or on screen), told to onMomentEnd when it is over.
  const followedRef = useRef<PushMoment | null>(null)
  const onMomentEndRef = useRef(onMomentEnd)
  const onMomentOpenRef = useRef(onMomentOpen)
  useEffect(() => {
    onMomentEndRef.current = onMomentEnd
    onMomentOpenRef.current = onMomentOpen
  }, [onMomentEnd, onMomentOpen])
  const endMoment = useCallback((moment: PushMoment) => {
    if (followedRef.current === moment) followedRef.current = null
    try {
      onMomentEndRef.current?.(moment)
    } catch {
      // The listener never breaks the prompt.
    }
  }, [])

  // A moment of another account (sign-out in between) is dropped.
  useEffect(() => {
    userIdRef.current = userId
    setPending(null)
    setOpen(null)
    setReviewPromptHold('push-opt-in', false)
  }, [userId])

  useEffect(() => subscribePushMoments((moment) => {
    const uid = userIdRef.current
    if (!uid || !pushAvailable()) {
      endMoment(moment)
      return
    }
    // "After the first draft": only while this account was never asked on this device.
    if (moment === 'first_draft' && readPushState(uid).asks.length > 0) return
    const taken = { moment, at: Date.now() }
    if (!followedRef.current) followedRef.current = moment
    // Held from the announcement itself, not from the render that follows it: the review request
    // of the same draft is already on its timer.
    setReviewPromptHold('push-opt-in', true)
    setPending((current) => current ?? taken)
    // A moment that cannot end in the question (alerts already on, refused in the phone's
    // settings, asked in the last 21 days) is dropped as soon as the phone answers, well before
    // that timer. An account that turned alerts on in the menu was never asked here, so every
    // draft of it announces a moment: waiting for the beat below, each one would hold the review
    // request of its draft, and the 5th-draft request would never go out.
    void pushPermission().then((permission) => {
      if (permission !== 'unavailable' && !pushAskBlockedBy(readPushState(uid), permission, Date.now())) return
      setPending((current) => (current === taken ? null : current))
    })
  }), [endMoment])

  // A followed moment that is neither waiting nor on screen is over.
  useEffect(() => {
    const followed = followedRef.current
    if (!followed || pending?.moment === followed || open === followed) return
    endMoment(followed)
  }, [pending, open, endMoment])

  // The hold follows the state: on while a moment waits or the sheet is open, off when the sheet
  // closes (any answer) or the moment is dropped, and off when the prompt goes away.
  const holdsReview = pending !== null || open !== null
  useEffect(() => {
    setReviewPromptHold('push-opt-in', holdsReview)
  }, [holdsReview])
  useEffect(() => () => setReviewPromptHold('push-opt-in', false), [])

  // A moment that waited its 10 minutes is dropped on time, even while the screen stays busy (a
  // long multiplayer session): past that it would only keep holding the review request.
  useEffect(() => {
    if (!pending) return
    const timer = window.setTimeout(() => {
      setPending((current) => (current === pending ? null : current))
    }, Math.max(0, pending.at + PUSH_MOMENT_TTL_MS - Date.now()) + 1)
    return () => window.clearTimeout(timer)
  }, [pending])

  useEffect(() => {
    if (!pending || open || blocked || !userId) return
    let cancelled = false
    const timer = window.setTimeout(() => {
      void (async () => {
        const now = Date.now()
        if (now - pending.at > PUSH_MOMENT_TTL_MS) {
          if (!cancelled) setPending(null)
          return
        }
        // A club notice (a <dialog>) is on screen: ask again a little later.
        if (typeof document !== 'undefined' && document.querySelector('dialog[open]')) {
          if (!cancelled) setRecheck((count) => count + 1)
          return
        }
        const permission = await pushPermission()
        if (cancelled) return
        setPending(null)
        if (permission === 'unavailable') return
        if (pushAskBlockedBy(readPushState(userId), permission, now)) return
        // Without the record the 21-day gap could not hold: then nothing is asked.
        if (!notePushAsk(userId, now)) return
        setPhase('ask')
        setOpen(pending.moment)
        onMomentOpenRef.current?.(pending.moment)
      })()
    }, recheck > 0 ? PUSH_PROMPT_DELAY_MS * 3 : PUSH_PROMPT_DELAY_MS)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [pending, open, blocked, userId, recheck])

  if (!open) return null
  const close = () => {
    setOpen(null)
    setPhase('ask')
  }
  const accept = async () => {
    setPhase('working')
    const result = await enablePushNotifications(userId)
    // The question of the first result promised tomorrow's Daily: its alert is turned on too.
    if (result === 'enabled' && open === 'first_result') void savePushPreference('daily', true).catch(() => null)
    setPhase(result === 'enabled' ? 'enabled' : result === 'denied' ? 'denied' : 'error')
  }

  return (
    <OverlaySheet open onClose={close} desktop="modal" labelledBy="push-optin-title" className="push-optin" mobileTop={120}>
      <div className="push-optin-body">
        <p className="push-optin-kicker">38-0 · {L('AVISOS NO CELULAR', 'PHONE ALERTS', 'AVISOS EN EL CELULAR')}</p>
        {phase === 'enabled' ? (
          <>
            <h2 id="push-optin-title">{L('Pronto, você será avisado.', 'Done, we will let you know.', 'Listo, te avisaremos.')}</h2>
            <p>{L('Você escolhe os avisos no menu ≡, em Avisos no celular. O duelo diário também se liga por lá.',
              'Choose your alerts in the ≡ menu, under Phone alerts. The Daily Duel is turned on there too.',
              'Elige tus avisos en el menú ≡, en Avisos en el celular. El duelo diario también se activa ahí.')}</p>
            <button type="button" className="btn push-optin-primary" onClick={close}>{L('Ok', 'Ok', 'Ok')}</button>
          </>
        ) : phase === 'denied' ? (
          <>
            <h2 id="push-optin-title">{L('Tudo bem.', 'No problem.', 'Está bien.')}</h2>
            <p>{L('Se mudar de ideia, ative as notificações do 38-0 nos ajustes do celular.',
              'If you change your mind, turn on notifications for 38-0 in your phone settings.',
              'Si cambias de idea, activa las notificaciones de 38-0 en los ajustes del celular.')}</p>
            <button type="button" className="btn push-optin-primary" onClick={close}>{L('Ok', 'Ok', 'Ok')}</button>
          </>
        ) : phase === 'error' ? (
          <>
            <h2 id="push-optin-title">{L('Não deu para ativar agora.', 'Could not turn alerts on now.', 'No se pudo activar ahora.')}</h2>
            <p>{L('Tente de novo pelo menu ≡, em Avisos no celular.', 'Try again from the ≡ menu, under Phone alerts.', 'Inténtalo de nuevo desde el menú ≡, en Avisos en el celular.')}</p>
            <button type="button" className="btn push-optin-primary" onClick={close}>{L('Ok', 'Ok', 'Ok')}</button>
          </>
        ) : (
          <>
            <h2 id="push-optin-title">{momentTitle(open)} {L('Quer ser avisado quando…', 'Want a heads-up when…', '¿Quieres que te avisemos cuando…')}</h2>
            {open === 'first_result' ? (
              <ul className="push-optin-list">
                <li>{L('o Desafio novo abrir?', 'the new Challenge opens?', 'abra el Desafío nuevo?')}</li>
                <li>{L('a sala dos amigos começar ou alguém te chamar?', 'a friends room starts or someone calls you?', 'empiece la sala de los amigos o alguien te llame?')}</li>
              </ul>
            ) : (
              <ul className="push-optin-list">
                <li>{L('um amigo te pedir amizade ou te chamar para uma liga?', 'a friend sends you a request or invites you to a league?', 'un amigo te pida amistad o te invite a una liga?')}</li>
                <li>{L('a Liga do Fim de Semana abrir e estiver perto de fechar?', 'the Weekend League opens and is about to close?', 'la Liga del Fin de Semana abra y esté por cerrar?')}</li>
              </ul>
            )}
            <p className="push-optin-note">{open === 'first_result'
              ? L('No máximo 2 avisos por dia, nunca entre 23h e 8h (Brasília). Dá para mudar quando quiser no Perfil.',
                'At most 2 alerts a day, never between 11 PM and 8 AM (Brasília). Change it any time in your Profile.',
                'Como máximo 2 avisos por día, nunca entre las 23 h y las 8 h (Brasilia). Puedes cambiarlo cuando quieras en el Perfil.')
              : L('No máximo 2 avisos por dia, nunca entre 23h e 8h (Brasília). O duelo diário você liga no menu.',
                'At most 2 alerts a day, never between 11 PM and 8 AM (Brasília). Turn the Daily Duel on in the menu.',
                'Como máximo 2 avisos por día, nunca entre las 23 h y las 8 h (Brasilia). El duelo diario se activa en el menú.')}</p>
            <div className="push-optin-actions">
              <button type="button" className="btn green push-optin-primary" disabled={phase === 'working'} onClick={() => void accept()}>
                {phase === 'working' ? L('Ativando…', 'Turning on…', 'Activando…') : L('Quero ser avisado', 'Yes, let me know', 'Sí, avísame')}
              </button>
              <button type="button" className="btn ghost push-optin-later" disabled={phase === 'working'} onClick={close}>
                {L('Agora não', 'Not now', 'Ahora no')}
              </button>
            </div>
          </>
        )}
      </div>
    </OverlaySheet>
  )
}
