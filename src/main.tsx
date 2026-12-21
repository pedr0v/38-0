import './nativeCompetitionBranding'
import { captureEmailAttribution, recordEmailFunnelEvent } from './emailAttribution'
import { Component, StrictMode, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { reloadForStaleChunk, type ChunkReloadStorage } from './lazyScreen'
import { AuthProvider } from './auth.tsx'
import { installGa4 } from './ga4.ts'
import { installPosthog } from './posthog.ts'
import { captureSentryException, installSentry } from './sentry.ts'
import { installRemoteFlags, selectCareerAtBoot } from './remoteFlags.ts'
import { installNativeAnalytics } from './nativeAnalytics.ts'
import { loadNativeBinaryVersion } from './nativeBinary.ts'
import { initializeAnalytics, reportFatalAnalyticsError } from './analytics.ts'
import { nativePlatformClass } from './native.ts'
import { configureNativeChrome } from './nativeChrome.ts'
import { initializeOta } from './ota.ts'
import { L } from './i18n.ts'
import { captureReferralLink } from './referrals.ts'
import { initializeBillingRegion } from './billingRegion'
import { installFocusClearance } from './focusClearance'
import { clearBootReload } from './lazyScreen'
import { scalarText } from './scalarText'

clearBootReload()
installSentry()
captureEmailAttribution()
captureReferralLink()
installGa4()
installPosthog()
// Pin Career before starting a request, even when this entry runs without the split bootstrap.
selectCareerAtBoot()
installRemoteFlags()
installNativeAnalytics()
// The store binary decides which competitions the app offers (src/competitionLaunch.ts).
void loadNativeBinaryVersion()
initializeAnalytics(reloadForStaleChunk)
void recordEmailFunnelEvent('visited')
// Tab inside a sheet never leaves the focused control behind its sticky head or foot.
installFocusClearance()

const nativeClass = nativePlatformClass()
if (nativeClass) {
  document.documentElement.classList.add('native-app', nativeClass)
}
document.documentElement.dataset.build = '20260710-cache-purge'

type RootErrorBoundaryProps = {
  children: ReactNode
  reloadPage?: () => void
  chunkReloadStorage?: ChunkReloadStorage
}

type RootErrorBoundaryState = {
  crashed: boolean
  error: unknown
}

const RUNTIME_ERROR_DETAILS_MAX_LENGTH = 600

function formatRuntimeError(error: unknown): string {
  if (!error || typeof error !== 'object') {
    const text = typeof error === 'symbol' || typeof error === 'function'
      ? error.toString()
      : scalarText(error) ?? 'Unknown error'
    return text.slice(0, RUNTIME_ERROR_DETAILS_MAX_LENGTH)
  }
  const { name, message, stack } = error as { name?: unknown; message?: unknown; stack?: unknown }
  const errorName = typeof name === 'string' && name ? name : 'Error'
  // An object thrown without a message: an Error says its name, anything else its tag.
  const errorMessage = typeof message === 'string' && message
    ? message
    : error instanceof Error ? error.toString() : Object.prototype.toString.call(error)
  const heading = `${errorName}: ${errorMessage}`
  const stackLines = typeof stack === 'string'
    ? stack.split(/\r?\n/).slice(1, 5)
    : []
  const details = [heading, ...stackLines].join('\n')
  return details.length > RUNTIME_ERROR_DETAILS_MAX_LENGTH
    ? `${details.slice(0, RUNTIME_ERROR_DETAILS_MAX_LENGTH - 1)}…`
    : details
}

export class RootErrorBoundary extends Component<RootErrorBoundaryProps, RootErrorBoundaryState> {
  state: RootErrorBoundaryState = { crashed: false, error: null }

  static getDerivedStateFromError(error: unknown) {
    return { crashed: true, error }
  }

  componentDidCatch(error: unknown) {
    console.error('[38-0] app crashed before render', error)
    reportFatalAnalyticsError(error)
    captureSentryException(error)
    reloadForStaleChunk(error, this.props.reloadPage, this.props.chunkReloadStorage)
  }

  render() {
    if (!this.state.crashed) return this.props.children
    return (
      <div className="app">
        <div className="runtime-error" role="alert">
          <h1>{L('Falha ao carregar o jogo', 'Failed to load the game', 'No se pudo cargar el juego')}</h1>
          <p>{L(
            'Atualize a página. Se continuar, limpe o cache do navegador e tente de novo.',
            'Refresh the page. If it continues, clear your browser cache and try again.',
            'Actualiza la página. Si continúa, borra la caché del navegador e inténtalo de nuevo.',
          )}</p>
          <details className="runtime-error-details">
            <summary>{L('Detalhes técnicos', 'Technical details', 'Detalles técnicos')}</summary>
            <pre>{formatRuntimeError(this.state.error)}</pre>
          </details>
          <button className="btn green" type="button" onClick={() => location.reload()}>
            {L('Recarregar', 'Reload', 'Recargar')}
          </button>
        </div>
      </div>
    )
  }
}

async function renderApp() {
  await initializeBillingRegion()
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <RootErrorBoundary>
        <AuthProvider>
          <App />
        </AuthProvider>
      </RootErrorBoundary>
    </StrictMode>,
  )

  configureNativeChrome()

  // After the render call on purpose. initializeOta() arms a watchdog that reverts the bundle if no
  // real screen ever commits, so it must not start before the render that is supposed to satisfy it.
  // No-ops off-device, so the web build and the jsdom suite never arm a timer.
  initializeOta()
}

void renderApp()
