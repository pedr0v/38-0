import { remoteFlag } from '../remoteFlags'

// Enable the web broadcast with the remote flag, or with VITE_MATCH_3D=1 in development.
// Remote flags apply surface and consent rules, and pin the first decision for the page load.
export function match3dEnabled(): boolean {
  if (import.meta.env.DEV && import.meta.env.VITE_MATCH_3D === '1') return true
  return remoteFlag('match_3d')
}
