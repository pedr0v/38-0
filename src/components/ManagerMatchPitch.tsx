import { Component, lazy, Suspense, type ReactNode } from 'react'
import type { ManagerMatchPitchProps } from './ManagerMatchPitchScene'

const PitchScene = import.meta.env.DEV
  ? lazy(() => import('./ManagerMatchPitchScene'))
  : null

class PitchBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  render() {
    return this.state.failed ? null : this.props.children
  }
}

export function ManagerMatchPitch(props: ManagerMatchPitchProps) {
  if (!PitchScene || import.meta.env.VITE_MATCH_3D !== '1') return null
  return (
    <PitchBoundary>
      <Suspense fallback={null}>
        <PitchScene {...props} />
      </Suspense>
    </PitchBoundary>
  )
}
