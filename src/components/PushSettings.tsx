import { useEffect, useState } from 'react'
import { useAuth } from '../authContext'
import { L } from '../i18n'
import {
  enablePushNotifications,
  fetchPushPreferences,
  pushAvailable,
  pushPermission,
  readPushState,
  savePushPreference,
  type PushCategory,
  type PushPermission,
  type PushPreferences,
} from '../pushNotifications'

const CATEGORIES: PushCategory[] = ['invites', 'weekend', 'daily', 'account']

function categoryLabel(category: PushCategory): string {
  if (category === 'invites') return L('Convites e pedidos de amizade', 'Invitations and friend requests', 'Invitaciones y solicitudes de amistad')
  if (category === 'weekend') return L('Liga do Fim de Semana', 'Weekend League', 'Liga del Fin de Semana')
  if (category === 'account') return L('Minha assinatura', 'My subscription', 'Mi suscripción')
  return L('Duelo diário', 'Daily Duel', 'Duelo diario')
}

/**
 * "Avisos no celular" in the settings of the ≡ menu: one switch per category, stored on the
 * account (push_preference_set). Only in a store app with the push plugin and a signed-in account.
 * Before the device is on it offers "Ativar avisos" (the OS prompt comes from that tap); with the
 * permission refused it points to the phone's settings.
 */
export function PushSettings() {
  const auth = useAuth()
  const userId = auth.isRegistered ? auth.userId : null
  const available = !!userId && pushAvailable()
  const [permission, setPermission] = useState<PushPermission | null>(null)
  const [optedIn, setOptedIn] = useState(() => (userId ? readPushState(userId).optedIn : false))
  const [preferences, setPreferences] = useState<PushPreferences | null>(null)
  const [busy, setBusy] = useState<PushCategory | 'enable' | null>(null)
  const [failed, setFailed] = useState(false)
  const [loadFailed, setLoadFailed] = useState(false)

  useEffect(() => {
    if (!available || !userId) return
    let cancelled = false
    setOptedIn(readPushState(userId).optedIn)
    void pushPermission().then((value) => { if (!cancelled) setPermission(value) })
    void fetchPushPreferences().then((value) => {
      if (cancelled) return
      setPreferences(value)
      setLoadFailed(!value)
    })
    return () => { cancelled = true }
  }, [available, userId])

  if (!available || permission === null || permission === 'unavailable') return null
  const on = optedIn && permission === 'granted'

  const enable = async () => {
    setBusy('enable')
    setFailed(false)
    const result = await enablePushNotifications(userId)
    setBusy(null)
    if (result === 'denied') setPermission('denied')
    else if (result === 'enabled') {
      setPermission('granted')
      setOptedIn(true)
      if (!preferences) {
        const loaded = await fetchPushPreferences()
        setPreferences(loaded)
        setLoadFailed(!loaded)
      }
    } else setFailed(true)
  }
  const toggle = async (category: PushCategory) => {
    if (!preferences) return
    const before = preferences
    setBusy(category)
    setFailed(false)
    setPreferences({ ...before, [category]: !before[category] })
    const saved = await savePushPreference(category, !before[category])
    setBusy(null)
    if (saved) setPreferences(saved)
    else {
      setPreferences(before)
      setFailed(true)
    }
  }

  return (
    <div className="site-menu-push" role="group" aria-labelledby="site-menu-push-label">
      <span id="site-menu-push-label" className="site-menu-push-title">{L('Avisos no celular', 'Phone alerts', 'Avisos en el celular')}</span>
      {permission === 'denied' ? (
        <p className="site-menu-push-note">
          {L('As notificações do 38-0 estão desligadas nos ajustes do celular. Ative por lá para receber os avisos.',
            'Notifications for 38-0 are off in your phone settings. Turn them on there to get alerts.',
            'Las notificaciones de 38-0 están desactivadas en los ajustes del celular. Actívalas ahí para recibir avisos.')}
        </p>
      ) : !on ? (
        <button type="button" className="site-menu-push-enable" disabled={busy !== null} onClick={() => void enable()}>
          {busy === 'enable' ? L('Ativando…', 'Turning on…', 'Activando…') : L('Ativar avisos', 'Turn on alerts', 'Activar avisos')}
        </button>
      ) : (
        CATEGORIES.map((category) => (
          <button
            key={category}
            type="button"
            className="site-menu-setting site-menu-theme site-menu-push-switch"
            role="switch"
            aria-checked={preferences ? preferences[category] : false}
            aria-busy={preferences ? undefined : true}
            disabled={!preferences || busy !== null}
            data-push-category={category}
            onClick={() => void toggle(category)}
          >
            <span>{categoryLabel(category)}</span>
            <span className="site-menu-switch" aria-hidden="true"><span /></span>
          </button>
        ))
      )}
      {failed && <p className="site-menu-push-note" role="alert">{L('Não deu para salvar agora. Tente de novo.', 'Could not save now. Try again.', 'No se pudo guardar ahora. Inténtalo de nuevo.')}</p>}
      {on && loadFailed && <p className="site-menu-push-note" role="alert">{L('Não deu para carregar os avisos. Abra o menu de novo.', 'Could not load your alerts. Open the menu again.', 'No se pudieron cargar tus avisos. Abre el menú de nuevo.')}</p>}
      {permission !== 'denied' && (
        <p className="site-menu-push-note">{L('No máximo 2 por dia, nunca entre 23h e 8h (Brasília).', 'At most 2 a day, never between 11 PM and 8 AM (Brasília).', 'Como máximo 2 por día, nunca entre las 23 h y las 8 h (Brasilia).')}</p>
      )}
    </div>
  )
}
