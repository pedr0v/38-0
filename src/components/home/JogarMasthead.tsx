import { useEffect } from 'react'
import { appTabLabel } from '../../appShell'
import { challengeDayIndex, challengeNumber, msUntilNextChallenge } from '../../engine/daily'
import { L } from '../../i18n'
import { serverNow } from '../../serverClock'
import { onTabReturn } from '../../tabReturn'
import { useServerClock } from '../../useServerClock'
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
  const { serverTime, refresh } = useServerClock()
  // Once a minute, and at the rollover itself: the card of the Challenge turns there, to the second.
  // Each reading plans the next one again, so a corrected clock moves the rollover with it. A timer
  // may ring a moment early, hence the wait that starts inside it.
  useEffect(() => {
    let timer = 0
    const wait = () => {
      timer = window.setTimeout(() => {
        refresh()
        wait()
      }, Math.min(60_000, msUntilNextChallenge(serverNow())))
    }
    wait()
    return () => window.clearTimeout(timer)
  }, [serverTime, refresh])
  // The timers of an app in the background stop or run late.
  useEffect(() => onTabReturn(refresh, 0), [refresh])
  const edition = challengeNumber(challengeDayIndex(serverTime))
  return (
    <div className="jogar-masthead">
      <div className="jogar-masthead-row">
        <h1 className="jogar-masthead-logo"><AppLogo /></h1>
        <span className="jogar-masthead-kicker" aria-hidden="true">{appTabLabel('play')}</span>
      </div>
      <p className="jogar-edition">
        <span>{jogarEditionDate(serverTime)}</span>
        <span>{L(`edição nº ${edition}`, `edition no. ${edition}`, `edición n.º ${edition}`)}</span>
      </p>
    </div>
  )
}
