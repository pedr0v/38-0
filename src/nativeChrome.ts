import { isNativeApp } from './native'

export type NativeChromeTheme = 'light' | 'dark'

const STATUS_BAR_BACKGROUNDS: Record<NativeChromeTheme, string> = {
  light: '#f1e7d3',
  dark: '#16130d',
}

let nativeSplashHideRequested = false

function initialNativeChromeTheme(): NativeChromeTheme {
  if (typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark') return 'dark'
  try {
    if (localStorage.getItem('38-0:theme') === 'dark') return 'dark'
  } catch { /* use the device preference */ }
  return typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

export function updateNativeChromeTheme(theme: NativeChromeTheme) {
  if (!isNativeApp()) return

  void import('@capacitor/status-bar')
    .then(({ StatusBar, Style }) => Promise.allSettled([
      StatusBar.setBackgroundColor({ color: STATUS_BAR_BACKGROUNDS[theme] }),
      StatusBar.setStyle({ style: theme === 'dark' ? Style.Dark : Style.Light }),
    ]))
    .catch((e: unknown) => console.warn('[native] status bar theme update failed:', e))
}

export function hideNativeSplashAfterBootLoaderMount() {
  if (!isNativeApp() || nativeSplashHideRequested) return
  nativeSplashHideRequested = true

  void import('@capacitor/splash-screen')
    .then(({ SplashScreen }) => SplashScreen.hide({ fadeOutDuration: 180 }))
    .catch((e: unknown) => console.warn('[native] splash screen hide failed:', e))
}

export function configureNativeChrome() {
  if (!isNativeApp()) return

  updateNativeChromeTheme(initialNativeChromeTheme())

  void import('@capacitor/status-bar')
    .then(async ({ StatusBar }) => {
      await Promise.allSettled([
        StatusBar.setOverlaysWebView({ overlay: false }),
        StatusBar.show(),
      ])
    })
    .catch((e: unknown) => console.warn('[native] status bar setup failed:', e))
}
