import { isNativeExperience } from './native'

export function onlineNow(): boolean {
  return typeof navigator === 'undefined' || navigator.onLine !== false
}

export function nativeOffline(): boolean {
  return isNativeExperience() && !onlineNow()
}
