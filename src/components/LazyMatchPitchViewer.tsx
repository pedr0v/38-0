import { lazy, Suspense, type ComponentProps, type ReactNode } from 'react'

type Props = ComponentProps<typeof import('./MatchPitchViewer').MatchPitchViewer>

// The calling broadcast mounts this only when its own 3D gate is on.
const Viewer = lazy<(props: Props) => ReactNode>(() => import('./MatchPitchViewer').then(
  ({ MatchPitchViewer }) => ({ default: MatchPitchViewer }),
  (error: unknown) => {
    console.warn('[match-3d] Could not load the pitch viewer. Continuing on radio.', error)
    return { default: () => null }
  },
))

export function LazyMatchPitchViewer(props: Props) {
  return <Suspense fallback={null}><Viewer {...props} /></Suspense>
}
