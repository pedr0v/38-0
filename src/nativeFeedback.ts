import { Haptics, ImpactStyle, NotificationType } from '@capacitor/haptics'
import { hapticsEnabled } from './hapticsPreference'
import { isNativeApp } from './native'

export { ImpactStyle, NotificationType }

export async function nativeImpact(style: ImpactStyle = ImpactStyle.Light): Promise<void> {
  if (!isNativeApp() || !hapticsEnabled()) return
  await Haptics.impact({ style }).catch(() => {})
}

export async function nativeNotify(type: NotificationType = NotificationType.Success): Promise<void> {
  if (!isNativeApp() || !hapticsEnabled()) return
  await Haptics.notification({ type }).catch(() => {})
}
