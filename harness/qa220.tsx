// QA-only page (card 2569, PR #220), copied untracked into the worktree root and served by Vite dev.
// A panel without its own tabindex on the real hook (like the Home campaign sheet), with a real
// DialogOverlay opened over it. ?sc=stack keeps the lower trap on; ?sc=held turns it off while the
// layer is up (enabled: false), the "held behind" path.
import { StrictMode, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { DialogOverlay } from './src/components/DialogOverlay'
import { useDialogFocusTrap } from './src/components/useDialogFocusTrap'
import './src/index.css'

const w = window as unknown as { __log: string[] }
w.__log = []

function App() {
  const sc = new URLSearchParams(location.search).get('sc') ?? 'stack'
  const [open, setOpen] = useState(false)
  const [layer, setLayer] = useState(false)
  const ref = useRef<HTMLElement | null>(null)
  useDialogFocusTrap(ref, { open, enabled: sc === 'held' ? !layer : true, onEscape: () => setOpen(false), initialFocus: 'none' })
  return (
    <div style={{ padding: 40 }}>
      <input id="qa-behind" placeholder="Campo atrás" />
      <button type="button" id="qa-opener" onClick={() => setOpen(true)}>Abrir painel</button>
      {open && (
        <section ref={ref} id="qa-lower" role="dialog" aria-modal="true" aria-label="Painel de baixo" style={{ position: 'fixed', inset: '80px 40px auto 40px', background: '#fff', color: '#000', padding: 24, border: '2px solid #333' }}>
          <h2 id="qa-lower-title">Painel sem tabindex próprio</h2>
          <p id="qa-lower-text">Texto do painel de baixo.</p>
          <input id="qa-lower-input" placeholder="Nome" />
          <button type="button" id="qa-lower-a">Opção A</button>
          <button type="button" id="qa-layer-opener" onClick={() => setLayer(true)}>Abrir camada</button>
          <button type="button" id="qa-lower-close" onClick={() => setOpen(false)}>Fechar</button>
        </section>
      )}
      {layer && (
        <DialogOverlay ariaLabel="Camada de cima" onClose={() => { w.__log.push('layer-close'); setLayer(false) }}>
          <h2 id="qa-top-title">Camada de cima</h2>
          <p id="qa-top-text">Texto da camada de cima.</p>
          <input id="qa-top-input" placeholder="Campo de cima" />
          <button type="button" id="qa-top-ok">Ok de cima</button>
        </DialogOverlay>
      )}
    </div>
  )
}
createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)
