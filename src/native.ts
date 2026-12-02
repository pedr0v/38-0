import { Capacitor } from '@capacitor/core'

export const NATIVE_AUTH_REDIRECT = 'zero38://auth/callback'
export const NATIVE_AUTH_REDIRECT_ALLOWLIST = NATIVE_AUTH_REDIRECT
export const NATIVE_BACK_REQUEST = '38-0:native-back'
export const NATIVE_APP_BUILD = import.meta.env.VITE_NATIVE_APP === '1'
const NATIVE_SCREENSHOT_PLATFORM = import.meta.env.VITE_NATIVE_SCREENSHOT_PLATFORM

export type NativePlatform = 'ios' | 'android' | 'web'

function nativeScreenshotPlatform(): Exclude<NativePlatform, 'web'> | null {
  if (!NATIVE_APP_BUILD) return null
  return NATIVE_SCREENSHOT_PLATFORM === 'ios' || NATIVE_SCREENSHOT_PLATFORM === 'android'
    ? NATIVE_SCREENSHOT_PLATFORM
    : null
}

export function nativePlatform(): NativePlatform {
  const screenshotPlatform = nativeScreenshotPlatform()
  if (screenshotPlatform) return screenshotPlatform
  const platform = Capacitor.getPlatform()
  return platform === 'ios' || platform === 'android' ? platform : 'web'
}

export function isNativeApp(): boolean {
  return Capacitor.isNativePlatform()
}

export function isNativeStorePreview(): boolean {
  return !!nativeScreenshotPlatform()
}

export function isNativeExperience(): boolean {
  return NATIVE_APP_BUILD || isNativeApp()
}

export function nativeStoreProvider(): 'apple' | 'google' | null {
  const platform = nativePlatform()
  if (platform === 'ios') return 'apple'
  if (platform === 'android') return 'google'
  return null
}

export function nativePlatformClass(): string | null {
  const platform = nativePlatform()
  return platform === 'web' ? null : `native-${platform}`
}
