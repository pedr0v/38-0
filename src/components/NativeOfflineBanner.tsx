import { useEffect, useState } from 'react'
import { L } from '../i18n'
import { isNativeExperience } from '../native'
import { onlineNow } from '../network'
import { connectionBarRef } from '../publishHeight'

export function NativeOfflineBanner() {
  const nativeExperience = isNativeExperience()
  const [online, setOnline] = useState(onlineNow)

  useEffect(() => {
    if (!nativeExperience || typeof window === 'undefined') return
    const update = () => setOnline(onlineNow())
    window.addEventListener('online', update)
    window.addEventListener('offline', update)
    update()
    return () => {
      window.removeEventListener('online', update)
      window.removeEventListener('offline', update)
    }
  }, [nativeExperience])

  if (!nativeExperience || online) return null

  return (
    <div ref={connectionBarRef} className="native-offline-banner" role="status" aria-live="polite">
      {L(
        'Sem internet. O jogo continua; login, sync e compras voltam quando a conexão retornar.',
        'Offline. You can keep playing; login, sync and purchases return when the connection is back.',
        'Sin internet. El juego sigue; login, sync y compras vuelven cuando regrese la conexión.',
      )}
    </div>
  )
}
