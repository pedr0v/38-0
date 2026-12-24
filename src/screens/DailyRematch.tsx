import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAuth } from '../authContext'
import { BackButton } from '../components/BackButton'
import { MembershipBadge } from '../components/MembershipBadge'
import { PatronPerkCall } from '../components/PatronPerkCall'
import { confirmDailyArchiveDay, dailyReplayChallenge, dailyReplayTeamName } from '../dailyArchive'
import {
  DAILY_REMATCH_LIMIT,
  createDailyRematch,
  dailyRematchConfig,
  dailyRematchErrorText,
  dailyRematchLimitText,
  dailyRematchLockText,
  dailyRematchNoScoreText,
  dailyRematchOutcome,
  dailyRematchOutcomeLine,
  dailyRematchResultLine,
  dailyRematchRivalName,
  dailyRematchShareText,
  dailyRematchWaitText,
  dailyRematchWaitsForRanked,
  declineDailyRematch,
  fetchDailyRematches,
  type DailyRematch as Rematch,
  type DailyRematchDay,
  type DailyRematchError,
} from '../dailyRematch'
import { challengeDateLabel, challengeDayFromNumber, challengeDayIndex, dailyChallengeFor } from '../engine/daily'
import { competitionName } from '../engine/sim'
import { fetchFriendsOverview, friendDisplayName, type FriendSummary } from '../friends'
import { L } from '../i18n'
import { isNativeApp } from '../native'
import { PATRON_DAILY_REMATCH_SURFACE } from '../patronOffer'
import { nativeShareText, prefersShareSheet, shareOrigin, webShareText } from '../share'
import { useServerClock } from '../useServerClock'
import type { GameConfig } from './Home'
import './DailyArchive.css'
import './DailyRematch.css'

interface Props {
  onBack: () => void
  /** Starts the run (App's `handleStart`, which checks the rematch again). */
  onStart: (config: GameConfig) => void | Promise<void>
  /** Opens the plans page for a CTA surface (App's `openBenefitsScreen`). */
  onUpsell?: (surface: string) => void
  onSignIn?: () => void
  /** Opens the Friends screen, where a friend is added. */
  onFriends?: () => void
  /** Opens the Home, where the ranked Daily of today is played. */
  onHome?: () => void
}

function dailyLine(rematch: Rematch, now: number): string {
  const challenge = dailyReplayChallenge(challengeDayFromNumber(rematch.dailyNumber), now)
  const day = `#${rematch.dailyNumber} (${challengeDateLabel(rematch.dailyNumber)})`
  return challenge ? `${day} · ${competitionName(challenge.league, challenge.mode)}` : day
}

/** Both results of a finished rematch, from this account's side, and who took it. */
function FinishedLines({ rematch, name }: { rematch: Rematch; name: string }) {
  if (!rematch.mine || !rematch.theirs) return null
  return (
    <>
      <strong className={`daily-rematch-outcome is-${dailyRematchOutcome(rematch.mine, rematch.theirs)}`}>
        {dailyRematchOutcomeLine(rematch.mine, rematch.theirs, name)}
      </strong>
      <span className="daily-rematch-result">
        {L('Você', 'You', 'Tú')}: {dailyRematchResultLine(rematch.mine)}
      </span>
      <span className="daily-rematch-result">
        {name}: {dailyRematchResultLine(rematch.theirs)}
      </span>
    </>
  )
}

/** A Daily the challenge section offers: today's, and yesterday's while the server takes it. */
interface OfferedDay {
  dailyNumber: number
  today: boolean
  /** False only when the server said so. Today's is offered either way: it can still be played. */
  hasScore: boolean
  /** Rematches already sent for it, by the largest count this screen knows. */
  sent: number
}

/**
 * The Daily rematches of an account. Section 1 sends one: a Patrono challenges a friend on the
 * Daily of today, or on yesterday's while the server still takes it (after midnight, the Daily
 * just played is yesterday's), and everybody else sees it locked with the call for the tier. The
 * lists below it belong to any signed-in account: a free friend plays the rematch received, as a
 * replay that counts for nothing (src/dailyReplayRun.ts).
 */
export function DailyRematch({ onBack, onStart, onUpsell, onSignIn, onFriends, onHome }: Props) {
  const auth = useAuth()
  const { now, serverTime } = useServerClock()
  // From the Duel on there is one Daily a day, and the group asked for is ignored.
  const today = useMemo(() => dailyChallengeFor('br', challengeDayIndex(serverTime)), [serverTime])
  const [rematches, setRematches] = useState<Rematch[] | null>(null)
  const [listError, setListError] = useState<DailyRematchError | null>(null)
  const [friends, setFriends] = useState<FriendSummary[] | null>(null)
  const [friendsFailed, setFriendsFailed] = useState(false)
  // The Dailies open to a rematch as the server last answered them, and its allowance per Daily.
  const [serverDays, setServerDays] = useState<DailyRematchDay[] | null>(null)
  const [limit, setLimit] = useState(DAILY_REMATCH_LIMIT)
  // The Daily the player picked. Until then: the first one with a result to challenge on.
  const [pickedDay, setPickedDay] = useState<number | null>(null)
  // Dailies the server refused for the allowance. It counts rows this list does not show.
  const [limitHit, setLimitHit] = useState<ReadonlySet<number>>(() => new Set())
  const [sendError, setSendError] = useState<{ error: DailyRematchError; today: boolean } | null>(null)
  const [rowError, setRowError] = useState<DailyRematchError | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [copied, setCopied] = useState<string | null>(null)
  // Days the server published with another deal than this build derives: not replayable as they were.
  const [differing, setDiffering] = useState<ReadonlySet<number>>(() => new Set())
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  // Until the profile of a signed-in account is in, it reads as "not a Patrono": no lock and no
  // challenge button yet, so a Patrono never sees the lock for an instant.
  const tierResolved = auth.ready && auth.paidResolved
  const patron = tierResolved && auth.patron
  const locked = tierResolved && !auth.patron
  const signedIn = auth.ready && auth.isRegistered
  const signIn = () => { auth.wakeAuth(); onSignIn?.() }

  const loadRematches = useCallback(async () => {
    const result = await fetchDailyRematches()
    if (!mounted.current) return
    if (result.ok) {
      setRematches(result.rematches)
      setServerDays(result.days ?? null)
      setLimit(result.limit ?? DAILY_REMATCH_LIMIT)
      setListError(null)
    } else {
      setListError(result.error)
    }
  }, [])
  useEffect(() => {
    if (!signedIn) return
    void loadRematches()
  }, [signedIn, auth.userId, loadRematches])

  const loadFriends = useCallback(async () => {
    const result = await fetchFriendsOverview()
    if (!mounted.current) return
    setFriendsFailed(!result.ok)
    if (result.ok) setFriends(result.friends)
  }, [])
  useEffect(() => {
    if (!signedIn || !patron) return
    void loadFriends()
  }, [signedIn, patron, auth.userId, loadFriends])

  const received = useMemo(() => (rematches ?? []).filter((rematch) => rematch.role === 'opponent'), [rematches])
  const sent = useMemo(() => (rematches ?? []).filter((rematch) => rematch.role === 'challenger'), [rematches])
  // The days come with the list. Until it answers (or fails), the section names no Daily: a
  // Patrono who opens it after midnight never sees today's for an instant before yesterday's.
  const daysSettled = rematches !== null || listError !== null
  // The Dailies to challenge on. The server says which two are open and where this account has a
  // result; without its word (an answer this build cannot read, a list that did not load) it is
  // today's by this device. Yesterday's shows only with a result: it cannot be played any more.
  const offeredDays = useMemo<OfferedDay[]>(() => {
    const listed = (dailyNumber: number) => sent.filter((rematch) => rematch.dailyNumber === dailyNumber).length
    const days = serverDays
      ? serverDays.filter((day, index) => index === 0 || day.hasScore)
      : [{ dailyNumber: today.number, hasScore: true, sent: 0 }]
    return days.map((day, index) => ({
      dailyNumber: day.dailyNumber,
      today: index === 0,
      hasScore: day.hasScore,
      sent: Math.max(day.sent, listed(day.dailyNumber), limitHit.has(day.dailyNumber) ? limit : 0),
    }))
  }, [serverDays, sent, today.number, limitHit, limit])
  const sendDay = offeredDays.find((offered) => offered.dailyNumber === pickedDay)
    ?? offeredDays.find((offered) => offered.hasScore)
    ?? offeredDays[0]
  const sendChallenge = useMemo(() => dailyChallengeFor('br', challengeDayFromNumber(sendDay.dailyNumber)), [sendDay.dailyNumber])
  const dayLabel = (offered: OfferedDay) => offered.today
    ? L('Desafio de hoje', "Today's Challenge", 'Desafío de hoy')
    : L('Desafio de ontem', "Yesterday's Challenge", 'Desafío de ayer')
  // The allowance of the Daily is used up: nothing more to send on it.
  const limitReached = sendDay.sent >= limit
  // The rematch of the Daily in view already sent to each friend.
  const sentOnDay = useMemo(() => new Map(
    sent.filter((rematch) => rematch.dailyNumber === sendDay.dailyNumber).map((rematch) => [rematch.rival.userKey, rematch]),
  ), [sent, sendDay.dailyNumber])

  const pickDay = (offered: OfferedDay) => {
    setPickedDay(offered.dailyNumber)
    setSendError(null)
  }

  const challenge = async (friend: FriendSummary) => {
    if (busy !== null || limitReached) return
    // The button exists only for a Patrono; the tier is read again at the click, and the server
    // reads it once more.
    if (!auth.patron) {
      onUpsell?.(PATRON_DAILY_REMATCH_SURFACE)
      return
    }
    const on = sendDay
    setBusy(`send:${friend.userKey}`)
    setSendError(null)
    const result = await createDailyRematch(friend.userKey, on.dailyNumber)
    if (!mounted.current) return
    setBusy(null)
    if (!result.ok) {
      if (result.error === 'limit') {
        // The sentence of the limit takes the place of the buttons; no alert repeats it.
        setLimitHit((previous) => new Set(previous).add(on.dailyNumber))
        return
      }
      setSendError({ error: result.error, today: on.today })
      // The day turned with the screen open, or yesterday's result is gone: ask which Dailies are open now.
      if (result.error === 'invalid-day' || (result.error === 'no-score' && !on.today)) void loadRematches()
      return
    }
    if (result.created) {
      setServerDays((previous) => previous && previous.map((open) => (
        open.dailyNumber === on.dailyNumber ? { ...open, sent: open.sent + 1 } : open
      )))
    }
    setRematches((previous) => [result.rematch, ...(previous ?? []).filter((rematch) => rematch.id !== result.rematch.id)])
  }

  const share = async (rematch: Rematch) => {
    const link = `${shareOrigin()}/revanches`
    const text = dailyRematchShareText(rematch.dailyNumber, link)
    // The share sheet opens inside the tap (iOS drops it after an await); a computer copies.
    if (isNativeApp()) {
      if (await nativeShareText(text, link)) return
    } else if (prefersShareSheet() && webShareText(text)) {
      return
    }
    try {
      await navigator.clipboard.writeText(text)
      if (!mounted.current) return
      setCopied(rematch.id)
      window.setTimeout(() => { if (mounted.current) setCopied((current) => (current === rematch.id ? null : current)) }, 2400)
    } catch { /* no clipboard: the rematch is on the friend's screen anyway */ }
  }

  const play = async (rematch: Rematch) => {
    if (busy !== null) return
    const at = Date.now()
    const day = dailyReplayChallenge(challengeDayFromNumber(rematch.dailyNumber), at)
    if (!day || dailyRematchWaitsForRanked(day, auth.paid, auth.userId, at)) return
    setBusy(`play:${rematch.id}`)
    setRowError(null)
    try {
      if (await confirmDailyArchiveDay(day) === 'differs') {
        if (mounted.current) setDiffering((previous) => new Set(previous).add(rematch.dailyNumber))
        return
      }
      await onStart(dailyRematchConfig(rematch, day, dailyReplayTeamName(auth.userId, auth.displayName)))
    } finally {
      if (mounted.current) setBusy(null)
    }
  }

  const decline = async (rematch: Rematch) => {
    if (busy !== null) return
    setBusy(`decline:${rematch.id}`)
    setRowError(null)
    const result = await declineDailyRematch(rematch.id)
    if (!mounted.current) return
    setBusy(null)
    if (!result.ok) {
      setRowError(result.error)
      return
    }
    setRematches((previous) => (previous ?? []).filter((row) => row.id !== rematch.id))
  }

  const cannotReplay = (
    <span className="daily-rematch-reason" role="status">
      {L(
        'Esta versão do jogo não repete este Desafio igual ao do dia.',
        'This version of the game cannot replay this Challenge as it was on the day.',
        'Esta versión del juego no repite este Desafío igual al del día.',
      )}
    </span>
  )

  const receivedAction = (rematch: Rematch) => {
    // The attempt count follows the tier: wait for the profile before saying what the row can do.
    if (rematch.status !== 'pending' || !tierResolved) return null
    const day = dailyReplayChallenge(challengeDayFromNumber(rematch.dailyNumber), now)
    const declineButton = (
      <button
        type="button"
        className="btn mini ghost daily-rematch-decline"
        disabled={busy !== null}
        onClick={() => { void decline(rematch) }}
      >
        {L('Recusar', 'Decline', 'Rechazar')}
      </button>
    )
    if (!day || differing.has(rematch.dailyNumber)) return <>{cannotReplay}{declineButton}</>
    if (dailyRematchWaitsForRanked(day, auth.paid, auth.userId, now)) {
      return (
        <>
          <span className="daily-rematch-reason" role="status">{dailyRematchWaitText()}</span>
          {onHome && (
            <button type="button" className="btn mini green daily-rematch-home" onClick={onHome}>
              {L('Ir para o Desafio', 'Go to the Challenge', 'Ir al Desafío')}
            </button>
          )}
          {declineButton}
        </>
      )
    }
    const name = dailyRematchRivalName(rematch)
    return (
      <>
        <button
          type="button"
          className="btn mini green daily-rematch-play"
          disabled={busy !== null}
          aria-label={L(`Jogar a revanche contra ${name}`, `Play the rematch against ${name}`, `Jugar la revancha contra ${name}`)}
          onClick={() => { void play(rematch) }}
        >
          {L('Jogar', 'Play', 'Jugar')}
        </button>
        {declineButton}
      </>
    )
  }

  const sentState = (rematch: Rematch) => {
    const name = dailyRematchRivalName(rematch)
    if (rematch.status === 'declined') return L(`${name} recusou`, `${name} declined`, `${name} la rechazó`)
    return L(`Aguardando ${name}`, `Waiting for ${name}`, `Esperando a ${name}`)
  }

  return (
    <main className="daily-archive-screen daily-rematch-screen">
      <BackButton className="daily-archive-back" onClick={onBack} />
      <header className="daily-archive-head">
        <p className="daily-archive-kicker">{L('Desafio do Dia', 'Daily Challenge', 'Desafío del Día')}</p>
        <h1 className="display daily-archive-title">{L('Revanches', 'Rematches', 'Revanchas')}</h1>
        <p className="daily-archive-lead">
          {L(
            'Um amigo joga o mesmo draft e os mesmos adversários do seu Desafio do Dia. O resultado fica só entre vocês dois: não vale ranking, sequência nem troféu.',
            'A friend plays the same draft and the same opponents as your Daily Challenge. The result stays between the two of you: it counts for no ranking, streak or trophy.',
            'Un amigo juega el mismo draft y los mismos rivales de tu Desafío del Día. El resultado queda solo entre ustedes dos: no cuenta para ranking, racha ni trofeo.',
          )}
        </p>
      </header>

      <section className="daily-rematch-section" aria-labelledby="daily-rematch-send-title">
        <h2 id="daily-rematch-send-title" className="daily-rematch-heading">
          {L('Desafiar um amigo', 'Challenge a friend', 'Retar a un amigo')}
        </h2>
        {locked && (
          <div className="daily-archive-lock daily-rematch-lock">
            <p className="daily-archive-lock-text">
              <MembershipBadge tier="patron" className="daily-archive-lock-badge" />
              {dailyRematchLockText()}
            </p>
            <div className="daily-archive-lock-actions">
              <PatronPerkCall surface={PATRON_DAILY_REMATCH_SURFACE} onUpsell={onUpsell} />
              {auth.cloudEnabled && !auth.isRegistered && (
                <button type="button" className="link-btn daily-archive-signin" onClick={signIn}>
                  {L('Já é Patrono? Entre na sua conta.', 'Already a Patron? Sign in.', '¿Ya eres Patrono? Inicia sesión.')}
                </button>
              )}
            </div>
          </div>
        )}
        {patron && !daysSettled && (
          <p className="daily-rematch-empty">{L('Carregando...', 'Loading...', 'Cargando...')}</p>
        )}
        {patron && daysSettled && (
          <>
            {offeredDays.length > 1 && (
              <div className="segmented daily-rematch-days" role="group" aria-label={L('Qual Desafio', 'Which Challenge', 'Qué Desafío')}>
                {offeredDays.map((offered) => (
                  <button
                    type="button"
                    key={offered.dailyNumber}
                    className={offered.dailyNumber === sendDay.dailyNumber ? 'active' : undefined}
                    aria-pressed={offered.dailyNumber === sendDay.dailyNumber}
                    onClick={() => pickDay(offered)}
                  >
                    {offered.today ? L('Hoje', 'Today', 'Hoy') : L('Ontem', 'Yesterday', 'Ayer')} · #{offered.dailyNumber}
                  </button>
                ))}
              </div>
            )}
            <p className="daily-rematch-today">
              {dayLabel(sendDay)}:{' '}
              <strong>#{sendDay.dailyNumber} · {competitionName(sendChallenge.league, sendChallenge.mode)}</strong>
            </p>
            {limitReached && (
              <p className="daily-rematch-note" role="status">{dailyRematchLimitText(limit)}</p>
            )}
            {sendError && (
              <p className="daily-rematch-message" role="alert">
                {sendError.error === 'no-score' ? dailyRematchNoScoreText(sendError.today) : dailyRematchErrorText(sendError.error)}{' '}
                {sendError.error === 'no-score' && sendError.today && onHome && (
                  <button type="button" className="link-btn" onClick={onHome}>
                    {L('Ir para o Desafio', 'Go to the Challenge', 'Ir al Desafío')}
                  </button>
                )}
              </p>
            )}
            {friendsFailed && !friends ? (
              <p className="daily-rematch-message" role="alert">
                {dailyRematchErrorText('network')}{' '}
                <button type="button" className="link-btn" onClick={() => { void loadFriends() }}>
                  {L('tentar de novo', 'try again', 'intentar de nuevo')}
                </button>
              </p>
            ) : !friends ? (
              <p className="daily-rematch-empty">{L('Carregando amigos...', 'Loading friends...', 'Cargando amigos...')}</p>
            ) : friends.length === 0 ? (
              <div className="daily-rematch-empty">
                <p>{L('Sua lista de amigos ainda está vazia.', 'Your friends list is still empty.', 'Tu lista de amigos todavía está vacía.')}</p>
                {onFriends && (
                  <button type="button" className="btn mini ghost" onClick={onFriends}>
                    {L('Adicionar amigos', 'Add friends', 'Añadir amigos')}
                  </button>
                )}
              </div>
            ) : (
              <ul className="daily-rematch-list">
                {friends.map((friend) => {
                  const name = friendDisplayName(friend)
                  const existing = sentOnDay.get(friend.userKey)
                  return (
                    <li className="daily-rematch-row is-friend" key={friend.userKey}>
                      <div className="daily-rematch-what">
                        <strong className="daily-rematch-rival">{name}</strong>
                        {existing && (
                          <span className="daily-rematch-sent" role="status">
                            {existing.status === 'pending'
                              ? `✓ ${L('Revanche enviada', 'Rematch sent', 'Revancha enviada')}`
                              : existing.status === 'declined'
                                ? L('Revanche recusada', 'Rematch declined', 'Revancha rechazada')
                                : L('Revanche concluída', 'Rematch finished', 'Revancha terminada')}
                          </span>
                        )}
                      </div>
                      <div className="daily-rematch-actions">
                        {!existing ? (
                          <button
                            type="button"
                            className="btn mini green daily-rematch-send"
                            disabled={busy !== null || limitReached}
                            aria-label={L(`Desafiar ${name}`, `Challenge ${name}`, `Retar a ${name}`)}
                            onClick={() => { void challenge(friend) }}
                          >
                            {L('Desafiar', 'Challenge', 'Retar')}
                          </button>
                        ) : existing.status === 'pending' ? (
                          <button
                            type="button"
                            className="btn mini ghost daily-rematch-share"
                            aria-live="polite"
                            onClick={() => { void share(existing) }}
                          >
                            {copied === existing.id
                              ? `✔ ${L('Copiado', 'Copied', 'Copiado')}`
                              : L('Avisar o amigo', 'Tell your friend', 'Avisar al amigo')}
                          </button>
                        ) : null}
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
          </>
        )}
      </section>

      {signedIn ? (
        <>
          {listError && (
            <p className="daily-rematch-message" role="alert">
              {dailyRematchErrorText(listError)}{' '}
              <button type="button" className="link-btn" onClick={() => { void loadRematches() }}>
                {L('tentar de novo', 'try again', 'intentar de nuevo')}
              </button>
            </p>
          )}
          {rowError && <p className="daily-rematch-message" role="alert">{dailyRematchErrorText(rowError)}</p>}

          <section className="daily-rematch-section" aria-labelledby="daily-rematch-received-title">
            <h2 id="daily-rematch-received-title" className="daily-rematch-heading">{L('Recebidas', 'Received', 'Recibidas')}</h2>
            {!rematches ? (
              !listError && <p className="daily-rematch-empty">{L('Carregando revanches...', 'Loading rematches...', 'Cargando revanchas...')}</p>
            ) : received.length === 0 ? (
              <p className="daily-rematch-empty">
                {L('Nenhum amigo te desafiou nos últimos 30 dias.', 'No friend challenged you in the last 30 days.', 'Ningún amigo te retó en los últimos 30 días.')}
              </p>
            ) : (
              <ul className="daily-rematch-list">
                {received.map((rematch) => {
                  const name = dailyRematchRivalName(rematch)
                  return (
                    <li className={`daily-rematch-row is-${rematch.status}`} key={rematch.id}>
                      <div className="daily-rematch-what">
                        <strong className="daily-rematch-rival">{name}</strong>
                        <span className="daily-rematch-daily">{dailyLine(rematch, now)}</span>
                        {rematch.status === 'finished' ? (
                          <FinishedLines rematch={rematch} name={name} />
                        ) : rematch.theirs && (
                          <span className="daily-rematch-result">
                            {L(`${name} fez`, `${name} made`, `${name} hizo`)} {dailyRematchResultLine(rematch.theirs)}
                          </span>
                        )}
                      </div>
                      <div className="daily-rematch-actions">{receivedAction(rematch)}</div>
                    </li>
                  )
                })}
              </ul>
            )}
          </section>

          <section className="daily-rematch-section" aria-labelledby="daily-rematch-sent-title">
            <h2 id="daily-rematch-sent-title" className="daily-rematch-heading">{L('Enviadas', 'Sent', 'Enviadas')}</h2>
            {!rematches ? (
              !listError && <p className="daily-rematch-empty">{L('Carregando revanches...', 'Loading rematches...', 'Cargando revanchas...')}</p>
            ) : sent.length === 0 ? (
              <p className="daily-rematch-empty">
                {L('Nenhuma revanche enviada nos últimos 30 dias.', 'No rematch sent in the last 30 days.', 'Ninguna revancha enviada en los últimos 30 días.')}
              </p>
            ) : (
              <ul className="daily-rematch-list">
                {sent.map((rematch) => {
                  const name = dailyRematchRivalName(rematch)
                  return (
                    <li className={`daily-rematch-row is-${rematch.status}`} key={rematch.id}>
                      <div className="daily-rematch-what">
                        <strong className="daily-rematch-rival">{name}</strong>
                        <span className="daily-rematch-daily">{dailyLine(rematch, now)}</span>
                        {rematch.status === 'finished' ? (
                          <FinishedLines rematch={rematch} name={name} />
                        ) : (
                          <>
                            <span className="daily-rematch-state">{sentState(rematch)}</span>
                            {rematch.mine && (
                              <span className="daily-rematch-result">
                                {L('Você fez', 'You made', 'Tú hiciste')} {dailyRematchResultLine(rematch.mine)}
                              </span>
                            )}
                          </>
                        )}
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
          </section>
        </>
      ) : auth.ready && (
        <section className="daily-rematch-section daily-rematch-gate">
          <p>
            {L(
              'Entre na sua conta para ver e jogar as revanches que um amigo te enviou. Jogar a revanche é grátis.',
              'Sign in to see and play the rematches a friend sent you. Playing a rematch is free.',
              'Inicia sesión para ver y jugar las revanchas que te envió un amigo. Jugar la revancha es gratis.',
            )}
          </p>
          {auth.cloudEnabled && (
            <button type="button" className="btn mini green" onClick={signIn}>
              {L('Entrar ou criar conta', 'Sign in or create account', 'Entrar o crear cuenta')}
            </button>
          )}
        </section>
      )}
    </main>
  )
}
