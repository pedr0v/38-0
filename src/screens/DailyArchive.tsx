import { useEffect, useMemo, useRef, useState } from 'react'
import { useAuth } from '../authContext'
import { BackButton } from '../components/BackButton'
import { MembershipBadge } from '../components/MembershipBadge'
import { PatronPerkCall } from '../components/PatronPerkCall'
import {
  DAILY_ARCHIVE_PAGE_SIZE,
  confirmDailyArchiveDay,
  dailyArchiveConfig,
  dailyArchiveDays,
  dailyReplayTeamName,
  loadDailyArchiveResults,
  type DailyArchiveResult,
} from '../dailyArchive'
import { DAILY_RANKED_DAYS_BACK } from '../dailyLeaderboard'
import { loadDailyDuelNames, scheduledDailyDuelNames, type DailyDuelNames } from '../dailyDuelNames'
import { challengeDateLabel, type DailyChallenge } from '../engine/daily'
import { competitionName } from '../engine/sim'
import { L } from '../i18n'
import { PATRON_DAILY_ARCHIVE_SURFACE } from '../patronOffer'
import { useServerClock } from '../useServerClock'
import type { GameConfig } from './Home'
import './DailyArchive.css'

interface Props {
  onBack: () => void
  /** Starts the run (App's `handleStart`, which reads the tier again). */
  onStart: (config: GameConfig) => void | Promise<void>
  /** Opens the plans page for a CTA surface (App's `openBenefitsScreen`). */
  onUpsell?: (surface: string) => void
  onSignIn?: () => void
}

// A day enters the archive the day after the ranking stops taking it.
const ARCHIVE_DELAY_DAYS = DAILY_RANKED_DAYS_BACK + 1

function resultLine(result: DailyArchiveResult): string {
  const record = L(
    `${result.wins}V ${result.draws}E ${result.losses}D`,
    `${result.wins}W ${result.draws}D ${result.losses}L`,
    `${result.wins}G ${result.draws}E ${result.losses}P`,
  )
  const points = L(`${result.points} pts`, `${result.points} pts`, `${result.points} pts`)
  return `${record} · ${points}`
}

function ArchiveRow({
  challenge,
  names,
  result,
  action,
  note = null,
}: {
  challenge: DailyChallenge
  names: DailyDuelNames | null
  result: DailyArchiveResult | undefined
  action: React.ReactNode
  /** Why the day has no action. It takes the place of the action cell. */
  note?: string | null
}) {
  return (
    <li className={`daily-archive-row ${result ? 'is-done' : ''}`.trim()}>
      <div className="daily-archive-day">
        <span className="daily-archive-number">#{challenge.number}</span>
        <span className="daily-archive-date">{challengeDateLabel(challenge.number)}</span>
      </div>
      <div className="daily-archive-what">
        <strong className="daily-archive-comp">{competitionName(challenge.league, challenge.mode)}</strong>
        {/* The names of an unscheduled duel come from the squad pool, a lazy chunk: the line keeps
            its room while they load, so the list never moves. */}
        {challenge.duel && (
          <span className="daily-archive-duel">{names ? `${names.A} × ${names.B}` : '\u00a0'}</span>
        )}
        <span className="daily-archive-meta">
          {challenge.formationId}
          {challenge.stars && <> · ⭐ {L('Estrelas', 'Stars', 'Estrellas')}</>}
          {challenge.encyclopedia !== null && <> · {challenge.encyclopedia
            ? <>📖 {L('Enciclopédia', 'Encyclopedia', 'Enciclopedia')}</>
            : L('Clássico', 'Classic', 'Clásico')}</>}
        </span>
        {result && (
          <span className="daily-archive-result">
            ✓ {L('seu melhor no arquivo', 'your best in the archive', 'tu mejor en el archivo')}: {resultLine(result)}
            {result.wonTitle && ' · 🏆'}
          </span>
        )}
      </div>
      {/* The reason is a cell of the row, not a child of the action cell: on a phone the stylesheet
          gives it the whole line under the day, and `grid-column` only places a cell of the grid. */}
      {note
        ? <p className="daily-archive-differs" role="status">{note}</p>
        : <div className="daily-archive-action">{action}</div>}
    </li>
  )
}

/**
 * The archive of past Daily Challenges. Everybody sees the list; only a Patrono plays a day, as a
 * replay that counts for nothing (src/dailyReplayRun.ts). Anyone else gets the lock and the call
 * for the tier.
 */
export function DailyArchive({ onBack, onStart, onUpsell, onSignIn }: Props) {
  const auth = useAuth()
  const { now, serverTime } = useServerClock()
  const days = useMemo(() => dailyArchiveDays(now, serverTime), [now, serverTime])
  const [shown, setShown] = useState(DAILY_ARCHIVE_PAGE_SIZE)
  const visible = useMemo(() => days.slice(0, shown), [days, shown])
  const [results] = useState(() => loadDailyArchiveResults(auth.userId))
  const [loadedNames, setLoadedNames] = useState<Record<number, DailyDuelNames>>({})
  const [starting, setStarting] = useState<number | null>(null)
  // Days the server published with another deal than this build derives: not replayable as they were.
  const [differing, setDiffering] = useState<ReadonlySet<number>>(() => new Set())
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  // Until the profile of a signed-in account is in, it reads as "not a Patrono": no lock and no
  // play button yet, so a Patrono never sees the lock for an instant.
  const tierResolved = auth.ready && auth.paidResolved
  const patron = tierResolved && auth.patron
  const locked = tierResolved && !auth.patron

  // The duel names the plan does not carry, one pool at a time, for the rows on the page. A day is
  // asked for once and its load belongs to the page, not to one run of the effect: the effect runs
  // again when the list grows ("Ver mais") and twice at a StrictMode mount, and a load its cleanup
  // gave up would leave the row without names, since the next run skips a day already asked for.
  const requestedNames = useRef(new Set<number>())
  const namesQueue = useRef<Promise<void>>(Promise.resolve())
  useEffect(() => {
    for (const challenge of visible) {
      if (!challenge.duel || scheduledDailyDuelNames(challenge) || requestedNames.current.has(challenge.dayIndex)) continue
      requestedNames.current.add(challenge.dayIndex)
      namesQueue.current = namesQueue.current.then(async () => {
        // The page left before the turn of this day: nothing was read, so it can be asked for again.
        if (!mounted.current) {
          requestedNames.current.delete(challenge.dayIndex)
          return
        }
        const names = await loadDailyDuelNames(challenge).catch(() => null)
        if (names && mounted.current) setLoadedNames((previous) => ({ ...previous, [challenge.dayIndex]: names }))
      })
    }
  }, [visible])

  const play = async (challenge: DailyChallenge) => {
    if (starting !== null) return
    // The button exists only for a Patrono; the tier is read again at the click, and App reads it
    // once more before the draft.
    if (!auth.patron) {
      onUpsell?.(PATRON_DAILY_ARCHIVE_SURFACE)
      return
    }
    setStarting(challenge.number)
    try {
      if (await confirmDailyArchiveDay(challenge) === 'differs') {
        if (mounted.current) setDiffering((previous) => new Set(previous).add(challenge.number))
        return
      }
      await onStart(dailyArchiveConfig(challenge, dailyReplayTeamName(auth.userId, auth.displayName)))
    } finally {
      if (mounted.current) setStarting(null)
    }
  }

  const oldest = days[days.length - 1]?.number
  const signIn = () => { auth.wakeAuth(); onSignIn?.() }

  return (
    <main className="daily-archive-screen">
      <BackButton className="daily-archive-back" onClick={onBack} />
      <header className="daily-archive-head">
        <p className="daily-archive-kicker">{L('Desafio do Dia', 'Daily Challenge', 'Desafío del Día')}</p>
        <h1 className="display daily-archive-title">{L('Arquivo de Desafios', 'Challenge archive', 'Archivo de Desafíos')}</h1>
        <p className="daily-archive-lead">
          {oldest === undefined
            ? L(
                `Um Desafio do Dia entra aqui ${ARCHIVE_DELAY_DAYS} dias depois do seu dia. Ainda não há nenhum.`,
                `A Daily Challenge lands here ${ARCHIVE_DELAY_DAYS} days after its day. There is none yet.`,
                `Un Desafío del Día entra aquí ${ARCHIVE_DELAY_DAYS} días después de su día. Todavía no hay ninguno.`,
              )
            : L(
                `Os Desafios do Dia antigos, desde o #${oldest}: o mesmo sorteio e os mesmos adversários do dia. É treino: não vale ranking, sequência nem troféu. Um Desafio entra aqui ${ARCHIVE_DELAY_DAYS} dias depois do seu dia.`,
                `The past Daily Challenges, since #${oldest}: the same draw and the same opponents as on the day. It is practice: no ranking, streak or trophy. A Challenge lands here ${ARCHIVE_DELAY_DAYS} days after its day.`,
                `Los Desafíos del Día anteriores, desde el #${oldest}: el mismo sorteo y los mismos rivales del día. Es práctica: no cuenta para ranking, racha ni trofeo. Un Desafío entra aquí ${ARCHIVE_DELAY_DAYS} días después de su día.`,
              )}
        </p>
      </header>

      {locked && (
        <section className="daily-archive-lock" aria-label={L('Benefício do Patrono', 'Patron perk', 'Beneficio del Patrono')}>
          <p className="daily-archive-lock-text">
            <MembershipBadge tier="patron" className="daily-archive-lock-badge" />
            {L(
              'Só o Patrono joga os Desafios antigos, sem ranking.',
              'Only a Patron plays the past Challenges, with no ranking.',
              'Solo el Patrono juega los Desafíos anteriores, sin ranking.',
            )}
          </p>
          <div className="daily-archive-lock-actions">
            <PatronPerkCall surface={PATRON_DAILY_ARCHIVE_SURFACE} onUpsell={onUpsell} />
            {auth.cloudEnabled && !auth.isRegistered && (
              <button type="button" className="link-btn daily-archive-signin" onClick={signIn}>
                {L('Já é Patrono? Entre na sua conta.', 'Already a Patron? Sign in.', '¿Ya eres Patrono? Inicia sesión.')}
              </button>
            )}
          </div>
        </section>
      )}

      {visible.length > 0 && (
        <ol className="daily-archive-list">
          {visible.map((challenge) => {
            const result = results[challenge.number]
            const cannotReplay = differing.has(challenge.number)
            return (
              <ArchiveRow
                key={challenge.number}
                challenge={challenge}
                names={scheduledDailyDuelNames(challenge) ?? loadedNames[challenge.dayIndex] ?? null}
                result={result}
                note={patron && cannotReplay ? L(
                  'Publicado com outro sorteio: esta versão do jogo não repete este dia igual.',
                  'Published with another draw: this version of the game cannot replay this day as it was.',
                  'Publicado con otro sorteo: esta versión del juego no repite este día igual.',
                ) : null}
                action={patron ? (
                  <button
                    type="button"
                    className="btn mini green daily-archive-play"
                    disabled={starting !== null}
                    aria-label={L(`Jogar o Desafio #${challenge.number}`, `Play Challenge #${challenge.number}`, `Jugar el Desafío #${challenge.number}`)}
                    onClick={() => { void play(challenge) }}
                  >
                    {result ? L('Jogar de novo', 'Play again', 'Jugar otra vez') : L('Jogar', 'Play', 'Jugar')}
                  </button>
                ) : locked ? (
                  <span className="daily-archive-locked">
                    <span aria-hidden="true">🔒</span>
                    <MembershipBadge tier="patron" />
                  </span>
                ) : null}
              />
            )
          })}
        </ol>
      )}

      {shown < days.length && (
        <button type="button" className="btn ghost daily-archive-more" onClick={() => setShown((count) => count + DAILY_ARCHIVE_PAGE_SIZE)}>
          {L('Ver mais', 'See more', 'Ver más')}
        </button>
      )}
    </main>
  )
}
