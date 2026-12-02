import { useEffect, useState } from 'react'
import { appTabLabel } from '../../appShell'
import { challengeDayIndex, challengeNumber } from '../../engine/daily'
import { L } from '../../i18n'
import { AppLogo } from '../appShell/AppHeader'
import { jogarEditionDate } from './jogarEdition'
import './JogarMasthead.css'

/**
 * The masthead of the Jogar tab in the app shell of a phone: the 38–0 wordmark with the name of
 * the tab on a heavy rule, and the edition line under it (the date and the number of the Daily
 * Challenge of the day). The shell draws it, not the Home: it is there while the Home loads, and
 * the app header shows its compact copy once the page scrolls.
 */
export function JogarMasthead() {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [])
  const edition = challengeNumber(challengeDayIndex(now))
  return (
    <div className="jogar-masthead">
      <div className="jogar-masthead-row">
        <h1 className="jogar-masthead-logo"><AppLogo /></h1>
        <span className="jogar-masthead-kicker" aria-hidden="true">{appTabLabel('play')}</span>
      </div>
      <p className="jogar-edition">
        <span>{jogarEditionDate(now)}</span>
        <span>{L(`edição nº ${edition}`, `edition no. ${edition}`, `edición n.º ${edition}`)}</span>
      </p>
    </div>
  )
}
