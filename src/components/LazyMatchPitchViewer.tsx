import { lazy, Suspense, type ComponentProps, type ReactNode } from 'react'

type Props = ComponentProps<typeof import('./MatchPitchViewer').MatchPitchViewer>

const Viewer = import.meta.env.DEV ? lazy<(props: Props) => ReactNode>(() => import('./MatchPitchViewer').then(
  ({ MatchPitchViewer }) => ({ default: MatchPitchViewer }),
  (error: unknown) => {
    console.warn('[match-3d] Could not load the pitch viewer. Continuing on radio.', error)
    return { default: () => null }
  },
)) : null

export function LazyMatchPitchViewer(props: Props) {
  if (!Viewer) return null
  return <Suspense fallback={null}><Viewer {...props} /></Suspense>
}
