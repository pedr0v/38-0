import { fmtNum, L } from '../i18n'
import type { MultiplayerLeagueSummary } from '../multiplayerLeagues'
import {
  emptyPassportRows,
  PASSPORT_STYLES_PER_COMPETITION,
  passportCompetitionLabel,
  passportPageStamps,
  passportTotals,
} from '../multiplayerPassport'
import {
  passLevelLabel,
  passMilesLabel,
  passProgressInLevel,
  type MultiplayerPassStatus,
} from '../multiplayerPass'
import { passNextMarkLine, passSealLabel, passTierBonusLabel } from '../multiplayerPassLabels'
import type { MultiplayerPassportRow } from '../overallRanking'
import type { MultiplayerSeriesStanding } from '../multiplayerSeries'
import { MultiplayerSeriesStatus } from './MultiplayerSeriesStatus'

// The side column of the Ranking: the player's place, the Passport and the leagues.
// On a phone the column comes after the board.

type LoadStatus = 'idle' | 'loading' | 'ready' | 'error'

export function RankingOwnCard({
  signedIn,
  showsPlace,
  rank,
  score,
  unit,
  seriesStanding,
  onSignIn,
}: {
  signedIn: boolean
  /** False on a board that ranks no player, like Retrospecto or the club board. */
  showsPlace: boolean
  rank: number | null
  score: string | null
  unit: string
  /** The série of the player: position, title or zone. Null hides the série block. */
  seriesStanding: MultiplayerSeriesStanding | null
  onSignIn?: () => void
}) {
  // A signed-in player on a board without a place sees the card only when it has a série.
  if (signedIn && !showsPlace && !seriesStanding) return null
  return (
    <section className="ranking-side-card ranking-own-card" aria-label={L('Sua posição', 'Your place', 'Tu posición')}>
      <p className="ranking-own-card-kicker">{L('Sua posição', 'Your place', 'Tu posición')}</p>
      {showsPlace && (
        <div className="ranking-own-card-place">
          <span className="ranking-own-card-rank">{rank !== null ? `#${fmtNum(rank)}` : '—'}</span>
          {rank !== null && score !== null && <span className="ranking-own-card-score">{score} {unit}</span>}
        </div>
      )}
      {!signedIn ? (
        onSignIn && (
          <button type="button" className="link-btn ranking-own-card-signin" onClick={onSignIn}>
            {L('Entre para ver sua posição.', 'Sign in to see your place.', 'Entra para ver tu posición.')}
          </button>
        )
      ) : showsPlace && rank === null && (
        <p className="ranking-own-card-hint">
          {L('Você ainda não aparece neste ranking.', 'You are not on this board yet.', 'Todavía no apareces en este ranking.')}
        </p>
      )}
      {seriesStanding && (
        // The place row above already shows the points, so the série block leaves them out.
        <MultiplayerSeriesStatus className="ranking-own-card-series" standing={seriesStanding} />
      )}
    </section>
  )
}

/** "até 20 de dez." */
function seasonEndNote(seasonEnd: string | null): string | null {
  return seasonEnd ? L(`até ${seasonEnd}`, `until ${seasonEnd}`, `hasta ${seasonEnd}`) : null
}

/** The Passport card in a season of the miles: the level, the way to the next one and the bonus. */
function RankingPassCard({
  pass,
  seasonEnd,
  onOpen,
}: {
  pass: MultiplayerPassStatus
  seasonEnd: string | null
  onOpen?: () => void
}) {
  // The level the Passport shows, past 30 too; the tier and the bonus stay the ones of the season.
  const level = pass.progressLevel
  const progress = passProgressInLevel(pass)
  const lastLevel = pass.progressNextLevelMiles === null
  const nextMark = passNextMarkLine(pass)
  return (
    <button type="button" className="ranking-side-card ranking-passport-card is-miles" onClick={onOpen}>
      <span className="ranking-passport-card-head">
        <span className="ranking-passport-card-title">{L('Passaporte', 'Passport', 'Pasaporte')}</span>
        <span className="ranking-passport-card-count">{passLevelLabel(level)}</span>
      </span>
      <span
        className="ranking-passport-card-progress"
        role="progressbar"
        aria-label={lastLevel
          ? L('Último nível do Passaporte', 'Last Passport level', 'Último nivel del Pasaporte')
          : L(
            `Progresso para o nível ${fmtNum(level + 1)}`,
            `Progress to level ${fmtNum(level + 1)}`,
            `Progreso hacia el nivel ${fmtNum(level + 1)}`,
          )}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={progress.share}
        aria-valuetext={lastLevel
          ? passMilesLabel(pass.miles)
          : L(
            `${fmtNum(progress.into)} de ${passMilesLabel(progress.span)}`,
            `${fmtNum(progress.into)} of ${passMilesLabel(progress.span)}`,
            `${fmtNum(progress.into)} de ${passMilesLabel(progress.span)}`,
          )}
      >
        <span style={{ width: `${progress.share}%` }} />
      </span>
      <span className="ranking-passport-card-note">
        {[passMilesLabel(pass.miles), passTierBonusLabel(pass.level, pass.marks), seasonEndNote(seasonEnd)].filter(Boolean).join(' · ')}
      </span>
      {nextMark && <span className="ranking-passport-card-note ranking-passport-card-next">{nextMark}</span>}
      {pass.allCompetitions && <span className="ranking-passport-card-seal">★ {passSealLabel()}</span>}
      <span className="ranking-passport-card-cta">{L('Abrir passaporte →', 'Open passport →', 'Abrir pasaporte →')}</span>
    </button>
  )
}

export function RankingPassportCard({
  rows,
  status,
  signedIn,
  seasonEnd,
  pass = null,
  onOpen,
}: {
  rows: MultiplayerPassportRow[]
  status: LoadStatus
  signedIn: boolean
  /** The formatted season end, for example "18 de out.". */
  seasonEnd: string | null
  /**
   * The miles of the caller. A season that counts miles (`active`) shows the level in place of
   * the stamps; null, or a season before the miles, keeps the stamps.
   */
  pass?: MultiplayerPassStatus | null
  onOpen?: () => void
}) {
  // The miles do not need the stamp rows, so a failed read of the stamps does not hide them.
  if (signedIn && status !== 'loading' && pass?.active) {
    return <RankingPassCard pass={pass} seasonEnd={seasonEnd} onOpen={onOpen} />
  }
  const pages = rows.length > 0 ? rows : emptyPassportRows()
  const totals = passportTotals(rows)
  const note = !signedIn
    ? L('Entre para abrir seu passaporte.', 'Sign in to open your passport.', 'Entra para abrir tu pasaporte.')
    : status === 'loading'
      ? L('Carregando passaporte...', 'Loading passport...', 'Cargando pasaporte...')
      : status === 'error'
        ? L('Passaporte indisponível agora.', 'Passport unavailable right now.', 'Pasaporte no disponible ahora.')
        : [
            totals.mastered === 1
              ? L('1 competição carimbada', '1 competition stamped', '1 competición sellada')
              : L(`${fmtNum(totals.mastered)} competições carimbadas`, `${fmtNum(totals.mastered)} competitions stamped`, `${fmtNum(totals.mastered)} competiciones selladas`),
            seasonEndNote(seasonEnd),
          ].filter(Boolean).join(' · ')
  return (
    <button type="button" className="ranking-side-card ranking-passport-card" onClick={onOpen}>
      <span className="ranking-passport-card-head">
        <span className="ranking-passport-card-title">{L('Passaporte', 'Passport', 'Pasaporte')}</span>
        <span className="ranking-passport-card-count">
          {signedIn && status === 'ready' ? `${totals.stamps}/${totals.total}` : `—/${totals.total}`} {L('carimbos', 'stamps', 'sellos')}
        </span>
      </span>
      <span className="ranking-passport-card-bars" aria-hidden="true">
        {pages.map((row) => {
          const stamps = signedIn ? passportPageStamps(row) : 0
          return (
            <span
              key={row.family}
              className={stamps >= PASSPORT_STYLES_PER_COMPETITION ? 'is-full' : stamps > 0 ? 'is-partial' : undefined}
              title={`${passportCompetitionLabel(row.family)} · ${stamps}/${PASSPORT_STYLES_PER_COMPETITION}`}
            />
          )
        })}
      </span>
      <span className="ranking-passport-card-note">{note}</span>
      <span className="ranking-passport-card-cta">{L('Abrir passaporte →', 'Open passport →', 'Abrir pasaporte →')}</span>
    </button>
  )
}

export function RankingLeaguesCard({
  signedIn,
  status,
  leagues,
  onOpen,
}: {
  signedIn: boolean
  status: LoadStatus
  leagues: MultiplayerLeagueSummary[]
  onOpen: () => void
}) {
  const best = leagues
    .filter((league) => league.myRank !== null)
    .sort((first, second) => (first.myRank ?? 0) - (second.myRank ?? 0))[0]
  const line = !signedIn
    ? L('Entre para ver suas ligas.', 'Sign in to see your leagues.', 'Entra para ver tus ligas.')
    : status === 'loading'
      ? L('Carregando ligas...', 'Loading leagues...', 'Cargando ligas...')
      : best && best.myRank !== null
        ? L(`#${fmtNum(best.myRank)} na ${best.name}`, `#${fmtNum(best.myRank)} in ${best.name}`, `#${fmtNum(best.myRank)} en ${best.name}`)
        : leagues.length > 0
          ? L(`${fmtNum(leagues.length)} ligas`, `${fmtNum(leagues.length)} leagues`, `${fmtNum(leagues.length)} ligas`)
          : L('Crie uma liga ou entre numa pelo convite.', 'Create a league or join one with an invite.', 'Crea una liga o entra a una con la invitación.')
  return (
    <button type="button" className="ranking-side-card ranking-leagues-card" onClick={onOpen}>
      <span className="ranking-leagues-card-copy">
        <span className="ranking-leagues-card-title">{L('Minhas ligas', 'My leagues', 'Mis ligas')}</span>
        <span className="ranking-leagues-card-line">{line}</span>
      </span>
      <span className="ranking-leagues-card-arrow" aria-hidden="true">→</span>
    </button>
  )
}
