import { useCallback, useEffect, useRef, useState } from 'react'
import {
  dailyRematchErrorText,
  dailyRematchOutcome,
  dailyRematchOutcomeLine,
  dailyRematchResultLine,
  dailyRematchRivalName,
  finishDailyRematch,
  type DailyRematch,
  type DailyRematchError,
  type DailyRematchResult,
} from '../dailyRematch'
import type { DailyRematchRun } from '../dailyReplayRun'
import { L } from '../i18n'
import './DailyRematchPaper.css'

interface Props {
  /** The rematch the run answers (the config of the run carries it). */
  rematch: DailyRematchRun
  /** The result of the run: the numbers the ranked Daily would submit. */
  result: DailyRematchResult
  /** False until the saved state of the run is in: nothing is sent before. */
  ready: boolean
}

type Sent =
  | { status: 'sending' }
  | { status: 'done'; rematch: DailyRematch }
  | { status: 'failed'; error: DailyRematchError }

/**
 * The end of a rematch run, on its final paper: sends the result once to `daily_rematch_finish`
 * (never to the Daily ranking) and says who took the rematch. A failed send keeps a retry button;
 * the result is the one of the saved campaign, so a reload of the paper sends it again, and the
 * server keeps the first result it got.
 */
export function DailyRematchOutcome({ rematch, result, ready }: Props) {
  const [sent, setSent] = useState<Sent>({ status: 'sending' })
  const sentFor = useRef<string | null>(null)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  // The result is a new object on every render of the campaign screen: its numbers decide.
  const numbers = JSON.stringify([
    result.points, result.wins, result.draws, result.losses, result.goalDifference, result.finalPosition, result.wonTitle,
  ])

  const send = useCallback(async () => {
    const [points, wins, draws, losses, goalDifference, finalPosition, wonTitle] = JSON.parse(numbers) as
      [number, number, number, number, number, number | null, boolean]
    setSent({ status: 'sending' })
    const answer = await finishDailyRematch(rematch.id, { points, wins, draws, losses, goalDifference, finalPosition, wonTitle })
    if (!mounted.current) return
    setSent(answer.ok ? { status: 'done', rematch: answer.rematch } : { status: 'failed', error: answer.error })
  }, [rematch.id, numbers])

  useEffect(() => {
    if (!ready || sentFor.current === rematch.id) return
    sentFor.current = rematch.id
    void send()
  }, [ready, rematch.id, send])

  if (sent.status === 'done' && sent.rematch.mine && sent.rematch.theirs) {
    const { mine, theirs } = sent.rematch
    const name = dailyRematchRivalName(sent.rematch)
    return (
      <div className="daily-rematch-final" role="status">
        <p>
          <strong className={`is-${dailyRematchOutcome(mine, theirs)}`}>{dailyRematchOutcomeLine(mine, theirs, name)}</strong>
        </p>
        <p>{name}: {dailyRematchResultLine(theirs)}</p>
      </div>
    )
  }
  if (sent.status === 'failed') {
    // Only a call the server never answered is worth sending again.
    const retry = sent.error === 'network'
    return (
      <div className="daily-rematch-final is-failed" role="alert">
        <p>
          {retry
            ? L(
                `Não foi possível enviar o resultado da revanche para ${rematch.rivalName}.`,
                `We couldn't send the result of the rematch to ${rematch.rivalName}.`,
                `No pudimos enviar el resultado de la revancha a ${rematch.rivalName}.`,
              )
            : dailyRematchErrorText(sent.error)}
        </p>
        {retry && (
          <button type="button" className="btn mini" onClick={() => { void send() }}>
            {L('Tentar de novo', 'Try again', 'Intentar de nuevo')}
          </button>
        )}
      </div>
    )
  }
  return (
    <div className="daily-rematch-final" role="status">
      <p>
        {L(
          `Enviando o resultado da revanche para ${rematch.rivalName}...`,
          `Sending the result of the rematch to ${rematch.rivalName}...`,
          `Enviando el resultado de la revancha a ${rematch.rivalName}...`,
        )}
      </p>
    </div>
  )
}
