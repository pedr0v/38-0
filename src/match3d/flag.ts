import { remoteFlag } from '../remoteFlags'

// The 3D Manager broadcast: on where the remote flag `match_3d` is on (the cut by platform and
// environment is made in PostHog), and in development with VITE_MATCH_3D=1. Off, or with no answer,
// the radio is the only broadcast and the Three.js chunks are never requested. The first read of
// the flag in a page load pins it (src/remoteFlags.ts), so a match never switches mid-broadcast.
export function match3dEnabled(): boolean {
  if (import.meta.env.DEV && import.meta.env.VITE_MATCH_3D === '1') return true
  return remoteFlag('match_3d')
}

// The experimental multiplayer 3D broadcast stays in development.
export const MATCH_3D_ENABLED = import.meta.env.DEV && import.meta.env.VITE_MATCH_3D === '1'
