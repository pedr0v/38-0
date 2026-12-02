import { useState, useSyncExternalStore } from 'react'
import { L } from '../i18n'
import { applyLatestOtaUpdateNow, getPendingOtaUpdate, subscribeOtaUpdate } from '../ota'
import './NativeUpdateNotice.css'

export function NativeUpdateNotice({ onHome }: { onHome: boolean }) {
  const pending = useSyncExternalStore(subscribeOtaUpdate, getPendingOtaUpdate, () => null)
  const [applying, setApplying] = useState(false)
  const [failed, setFailed] = useState(false)
  if (!pending) return null

  const apply = async () => {
    setApplying(true)
    setFailed(false)
    const applied = await applyLatestOtaUpdateNow()
    if (!applied) {
      setFailed(true)
      setApplying(false)
    }
  }

  return (
    <aside className="native-update-notice" aria-label={L('Atualização do app', 'App update', 'Actualización de la app')}>
      <div role="status" aria-live="polite">
        <strong>{L('Tem novidade no 38-0!', 'An update is ready!', '¡Hay novedades en 38-0!')}</strong>
        <p>{onHome
          ? L('Atualização pronta. Toque para recarregar o app.', 'Update ready. Tap to reload the app.', 'Actualización lista. Toca para recargar la app.')
          : L('Quando terminar, volte ao início para atualizar.', 'When you finish, return home to update.', 'Cuando termines, vuelve al inicio para actualizar.')}</p>
        {failed && <p>{L('Não foi possível atualizar agora. Conclua qualquer login ou compra e tente novamente.', 'Could not update now. Finish any sign-in or purchase and try again.', 'No se pudo actualizar ahora. Termina cualquier inicio de sesión o compra e inténtalo de nuevo.')}</p>}
      </div>
      {onHome && <button className="chip" type="button" disabled={applying} onClick={() => { void apply() }}>
        {applying
          ? L('Atualizando…', 'Updating…', 'Actualizando…')
          : L('Atualizar agora', 'Update now', 'Actualizar ahora')}
      </button>}
    </aside>
  )
}
