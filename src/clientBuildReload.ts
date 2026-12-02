import { CLIENT_BUILD_ID } from './clientBuild'

const CACHE_BUST_PARAM = '__client_build'
const RELOAD_NONCE_PARAM = '__client_reload'

export function currentClientBuildReloadUrl(
  href: string,
  serverBuildId: string | null = null,
  nonce = Date.now(),
): string {
  const url = new URL(href)
  url.searchParams.set(CACHE_BUST_PARAM, serverBuildId || CLIENT_BUILD_ID)
  url.searchParams.set(RELOAD_NONCE_PARAM, String(nonce))
  return url.toString()
}

export async function reloadForCurrentClientBuild(serverBuildId: string | null = null): Promise<void> {
  // There is no service worker in the current web build. Unregistering any legacy registration
  // prevents an old, already-installed worker from serving a stale navigation after the reload.
  if ('serviceWorker' in navigator) {
    const registrations = await navigator.serviceWorker.getRegistrations().catch(() => [])
    await Promise.all(registrations.map(async (registration) => {
      await registration.update().catch(() => undefined)
      await registration.unregister().catch(() => false)
    }))
  }
  window.location.replace(currentClientBuildReloadUrl(window.location.href, serverBuildId))
}
