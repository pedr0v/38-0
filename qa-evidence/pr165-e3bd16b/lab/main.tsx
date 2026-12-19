import { StrictMode, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../src/index.css'
import { ManagerMatchPitch } from '../src/components/ManagerMatchPitch'
import { FORMATIONS } from '../src/engine/formations'

const formation = FORMATIONS.find((entry) => entry.id === '4-3-3')!
const props = {
  clock: 10, paused: false, home: true, formation, style: 'balanced' as const,
  lineup: formation.slots.map((_, index) => index), events: [{ minute: 7, team: 'user' } as never], incidents: [],
  userName: 'Fixture XI', opponentName: 'Away XI',
}

function Lab() {
  const [open, setOpen] = useState(false)
  return (
    <main style={{ padding: 12 }}>
      <button type="button" id="qa-toggle-match" onClick={() => setOpen(!open)}>{open ? 'Close match' : 'Open match'}</button>
      {open && <div id="qa-match"><p>Radio 10′</p><ManagerMatchPitch {...props} /></div>}
    </main>
  )
}

const strict = new URLSearchParams(location.search).get('strict') === '1'
createRoot(document.getElementById('root')!).render(strict ? <StrictMode><Lab /></StrictMode> : <Lab />)
