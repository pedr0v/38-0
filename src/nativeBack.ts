import { useEffect, useRef } from 'react'
import { NATIVE_BACK_REQUEST } from './native'

export function useNativeBackHandler(enabled: boolean, handler: () => void) {
  const handlerRef = useRef(handler)

  useEffect(() => {
    handlerRef.current = handler
  }, [handler])

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return
    const onNativeBack = (event: Event) => {
      event.preventDefault()
      handlerRef.current()
    }
    window.addEventListener(NATIVE_BACK_REQUEST, onNativeBack)
    return () => window.removeEventListener(NATIVE_BACK_REQUEST, onNativeBack)
  }, [enabled])
}
