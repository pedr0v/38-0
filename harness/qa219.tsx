// QA-only page (card 2558, PR #219), copied untracked into the worktree root and served by Vite dev.
// The real ClubPicker and DialogOverlay of the tree, in StrictMode, in a real browser.
import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ClubPicker } from './src/components/ClubPicker'
import { DialogOverlay } from './src/components/DialogOverlay'
import './src/index.css'

const w = window as unknown as { __log: string[]; __qaLayer?: (v: boolean) => void }
w.__log = []

function App() {
  const sc = new URLSearchParams(location.search).get('sc') ?? ''
  const [club, setClub] = useState<string | null>(null)
  const [layer, setLayer] = useState(sc === 'mirror' || sc === 'inside-layer')
  const [outer, setOuter] = useState(sc.startsWith('inside'))
  useEffect(() => { w.__qaLayer = setLayer }, [])
  const picker = <ClubPicker value={club} onChange={(c) => { w.__log.push('change:' + c); setClub(c) }} label="Time do coração" />
  return (
    <div style={{ padding: 40 }}>
      <button type="button" id="qa-before">Antes</button>
      {!sc.startsWith('inside') && picker}
      {sc.startsWith('inside') && outer && (
        <DialogOverlay ariaLabel="Camada de baixo" onClose={() => { w.__log.push('outer-close'); setOuter(false) }}>
          <h2>Camada de baixo</h2>
          {picker}
          <button type="button">Ok de baixo</button>
        </DialogOverlay>
      )}
      {layer && (
        <DialogOverlay ariaLabel="Camada de cima" onClose={() => { w.__log.push('layer-close'); setLayer(false) }}>
          <h2>Camada de cima</h2>
          <button type="button" id="qa-inside">Dentro</button>
        </DialogOverlay>
      )}
    </div>
  )
}
createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)
