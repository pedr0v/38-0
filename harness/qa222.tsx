// QA-only page (card 2584, PR #222), copied untracked into the worktree root and served by Vite dev.
// The real FavoriteClubModal over a stub page, with a stub auth value that asks for the prompt, so it
// opens in a browser with no backend (iOS Simulator Safari). A tag at the top shows the focus and the field.
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { AuthCtx, type AuthValue } from './src/authContext'
import { FavoriteClubModal } from './src/components/FavoriteClubModal'
import './src/index.css'

const auth = { ready: true, cloudEnabled: true, isRegistered: true, favoriteClubPrompted: false, setFavoriteClub: async () => ({ ok: true }) } as unknown as AuthValue

const d = (e: Element | null) => !e ? 'null' : e === document.body ? 'BODY' : e.tagName + '.' + String((e as HTMLElement).className).split(' ')[0]
setInterval(() => {
  const tag = document.getElementById('qa-tag'); if (!tag) return
  const i = document.querySelector<HTMLInputElement>('.favorite-club-box input')
  tag.textContent = 'active: ' + d(document.activeElement) + ' | field "' + (i ? i.value : '-') + '" | ' + new URLSearchParams(location.search).get('side')
}, 100)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AuthCtx.Provider value={auth}>
      <div id="qa-tag" style={{ position: 'fixed', top: 0, left: 0, right: 0, zIndex: 2147483647, background: '#000', color: '#ff0', font: '13px monospace', padding: '6px 8px' }} />
      <main style={{ padding: 60 }}><h1>38-0</h1><p>Página de fundo (QA)</p></main>
      <FavoriteClubModal />
    </AuthCtx.Provider>
  </StrictMode>,
)
