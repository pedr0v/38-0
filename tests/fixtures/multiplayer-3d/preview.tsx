import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { MultiplayerBroadcast } from '../../../src/components/MultiplayerBroadcast'
import { setLang } from '../../../src/i18n'
import { refreshRemoteFlags } from '../../../src/remoteFlags'
import '../../../src/index.css'
import { broadcastProps, green, white } from './fixture'

const frames = [
  { clock: 100, clockLabel: '100′', score: { home: 1, away: 0 }, shownKicks: 0, penaltyScore: { home: 0, away: 0 }, final: false },
  { clock: 101, clockLabel: '101′', score: { home: 1, away: 1 }, shownKicks: 0, penaltyScore: { home: 0, away: 0 }, final: false },
  { clock: 124, clockLabel: 'PENALTIES', score: { home: 1, away: 1 }, shownKicks: 1, penaltyScore: { home: 1, away: 0 }, final: false },
  { clock: 128, clockLabel: 'PENALTIES', score: { home: 1, away: 1 }, shownKicks: 2, penaltyScore: { home: 1, away: 0 }, final: true },
]

export function Preview() {
  const [frame, setFrame] = useState(0)
  const [homePatron, setHomePatron] = useState(false)
  const [awayPatron, setAwayPatron] = useState(false)
  const [showBroadcast, setShowBroadcast] = useState(true)

  return (
    <main style={{ width: 'min(100% - 24px, 760px)', margin: '12px auto' }}>
      <div>
        <label><input type="checkbox" checked={homePatron} onChange={event => setHomePatron(event.target.checked)} /> Home Patron</label>
        <label><input type="checkbox" checked={awayPatron} onChange={event => setAwayPatron(event.target.checked)} /> Away Patron</label>
        <button type="button" onClick={() => setShowBroadcast(!showBroadcast)}>{showBroadcast ? 'Leave broadcast' : 'Open broadcast'}</button>
        <button type="button" disabled={frame === frames.length - 1} onClick={() => setFrame(frame + 1)}>Advance clock</button>
      </div>
      {showBroadcast && (
        <MultiplayerBroadcast {...broadcastProps} {...frames[frame]}
          homeIdentity={homePatron ? white : undefined} awayIdentity={awayPatron ? green : undefined}
          homePatron={homePatron} awayPatron={awayPatron} />
      )}
    </main>
  )
}

setLang('en')
void refreshRemoteFlags().then(() => createRoot(document.getElementById('root')!).render(<Preview />))
