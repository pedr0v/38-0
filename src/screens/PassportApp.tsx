import { useId, useState, type ReactNode } from 'react'
import { appTabLabel } from '../appShell'
import { fmtNum, L } from '../i18n'
import { AppDeskAside, AppDeskCols, AppDeskHead } from '../components/appShell/AppDesk'
import { AppEmpty, AppErrorCard, AppGroup, AppPill, AppRow, AppSection, AppSectionLink, AppSkeleton } from '../components/appShell/AppKit'
import { AppSegments, type AppSegment } from '../components/appShell/AppSegments'
import { appSegmentPanel } from '../components/appShell/appSegmentPanel'
import { MembershipBadge } from '../components/MembershipBadge'
import { OverlaySheet } from '../components/OverlaySheet'
import { PassportMilesGoals, PassportMilesRules, PassportMilesStatus, PassportTrail } from '../components/PassportMiles'
import {
  isPassportBonusCompetition,
  PASSPORT_STYLES,
  passportCompetitionLabel,
  passportStampGlyph,
  passportStampLit,
} from '../multiplayerPassport'
import {
  passLevelLabel,
  passMilesLabel,
  passTierLabel,
  passTrailLegs,
  type MultiplayerPassMark,
  type MultiplayerPassProgressMark,
  type MultiplayerPassStatus,
  type PassRules,
} from '../multiplayerPass'
import { passNextMarkLine, passSealLabel, passTierBonusLabel } from '../multiplayerPassLabels'
import { passNow } from '../multiplayerPassLive'
import {
  multiplayerSeriesLabel,
  multiplayerSeriesOrdinal,
  multiplayerSeriesPositionLabel,
  multiplayerSeriesStatusKind,
  multiplayerSeriesStatusLabel,
  multiplayerSeriesStatusLine,
  type MultiplayerSeriesStanding,
} from '../multiplayerSeries'
import type { MultiplayerPassportRow } from '../overallRanking'
import { trackSheetOpen } from '../shellEvents'
import { PassportRanking } from './PassportRanking'
import { pagePerkNote, pageStatus, passportSeasonClosesLabel, type PagePerk } from './passportPageText'
import './PassportApp.css'
import './PassportDesk.css'

// The Passaporte tab in the app shell of a phone (mobile rework, phase 4): the season card with the
// série and the miles, Carimbos · Ranking in segments, the pages of the competitions as a grid of
// cards that open their detail sheet. It draws the state of Passport.tsx and keeps none of its own
// but the segment on view and the "how it works" sheet.
// Beside the side rail of a desktop (`desk`, desktop rework D3) the same blocks stand under the head
// of the page in two columns: the season card and the stamps at the left, the ranking and the season
// reward at the right. The segments are gone there: both columns are on view.

type PassSegment = 'stamps' | 'ranking'

interface Props {
  signedIn: boolean
  userId: string | null
  member: boolean
  /** The stamps, the série or the miles are on their way: the card and the pages hold their place. */
  loading: boolean
  /** The stamps did not load. */
  failed: boolean
  onRetry: () => void
  /** The season counts miles. */
  milesMode: boolean
  /** The miles of the player, when the server sent them. */
  milesPass: MultiplayerPassStatus | null
  passMarks: readonly MultiplayerPassMark[]
  /** The marks of the Passport after level 30 (progress only). */
  passProgressMarks: readonly MultiplayerPassProgressMark[]
  /** The last level of the Passport. */
  passTopLevel: number
  passRules: PassRules
  passRequired: readonly string[]
  /** The competitions the seal still asks for, by name. */
  sealMissing: readonly string[]
  seasonNumber: number | null
  seasonEndsAt: string | null | undefined
  standing: MultiplayerSeriesStanding | null
  /** The season points of the player. */
  points: number | null
  rows: MultiplayerPassportRow[]
  perks: PagePerk[]
  stampsReady: boolean
  totals: { stamps: number; total: number }
  stampShare: number
  /** The next step (a room, or the sign-in of a visitor): the action of the old fixed bar. */
  stepLabel: string
  onStep?: () => void
  /** What the Passport is and gives, in one paragraph. */
  lead: string
  /** The season reward with the member call. */
  prize: ReactNode
  achievementHead?: ReactNode
  achievementCollection?: ReactNode
  onDetail: (row: MultiplayerPassportRow) => void
  onMultiplayer?: () => void
  onOpenProfile?: (userKey: string) => void
  onRanking?: () => void
  /** Beside the side rail of a desktop: two columns in place of the segments. */
  desk?: boolean
}

/**
 * The marks of the trail as short bars: how much of each leg the level covers. Up to level 30 the
 * three marks of the bonus; from there on, the marks of the Passport after 30.
 */
function CardTrail({
  marks,
  progressMarks,
  level,
}: {
  marks: readonly MultiplayerPassMark[]
  progressMarks: readonly MultiplayerPassProgressMark[]
  level: number
}) {
  const lastMark = marks[marks.length - 1]
  const beyond = lastMark !== undefined && progressMarks.length > 0 && level >= lastMark.level
  const legs = beyond
    ? passTrailLegs(progressMarks, level, lastMark.level)
      .map((leg) => ({ ...leg, name: passLevelLabel(leg.mark.level), detail: passMilesLabel(leg.mark.miles) }))
    : passTrailLegs(marks, level)
      .map((leg) => ({ ...leg, name: leg.mark.tier ? passTierLabel(leg.mark.tier) : passLevelLabel(leg.mark.level), detail: passLevelLabel(leg.mark.level) }))
  return (
    <ol className="pass-card-trail" aria-label={L('Trilha da temporada', 'Season trail', 'Ruta de la temporada')}>
      {legs.map(({ mark, steps, done, reached, name, detail }) => (
        <li key={mark.level} className={`pass-card-leg${reached ? ' is-reached' : ''}`}>
          <span className="pass-card-leg-bar" aria-hidden="true"><i style={{ width: `${Math.round((done / steps) * 100)}%` }} /></span>
          <span className="pass-card-leg-name">
            {reached && '✓ '}{name}
          </span>
          <span className="pass-card-leg-level">{detail}</span>
        </li>
      ))}
    </ol>
  )
}

/** A page of the Passport as a card: the three stamps, and the tier its room asks for. A tap opens the detail. */
function StampCard({
  row,
  page,
  perk,
  signedIn,
  seal,
  onDetail,
}: {
  row: MultiplayerPassportRow
  page: number
  perk: PagePerk
  signedIn: boolean
  /** As on the page of the site: null in a season of the stamps, where a page says when it is outside the bonus. */
  seal: boolean | null
  onDetail: (row: MultiplayerPassportRow) => void
}) {
  const statusId = useId()
  const label = passportCompetitionLabel(row.family)
  const mastered = signedIn && row.mastered
  const note = seal === null
    ? isPassportBonusCompetition(row.family) ? null : L('fora do bônus', 'outside the bonus', 'fuera del bono')
    : seal ? L('vale o selo', 'for the seal', 'vale el sello') : null
  return (
    <li className={`pass-stamp-page${mastered ? ' is-mastered' : ''}${perk ? ' is-locked' : ''}`}>
      <button
        type="button"
        className="pass-stamp-open"
        aria-haspopup="dialog"
        aria-label={L(`Ver os carimbos de ${label}`, `See the stamps of ${label}`, `Ver los sellos de ${label}`)}
        aria-describedby={statusId}
        onClick={() => onDetail(row)}
      >
        <span className="pass-stamp-top">
          <span className="pass-stamp-kicker">
            {String(page).padStart(2, '0')}{note && ` · ${note}`}
          </span>
          <span className="pass-stamp-title">{label}</span>
        </span>
        <span className="pass-stamp-foot">
          <span className="pass-stamp-row" aria-hidden="true">
            {PASSPORT_STYLES.map((style) => (
              <span key={style} className={`pass-stamp is-${style}${signedIn && passportStampLit(row, style) ? ' is-on' : ''}`}>
                {passportStampGlyph(row.family, style)}
              </span>
            ))}
          </span>
          <span id={statusId} className="pass-stamp-status">{pageStatus(row, signedIn)}</span>
          {perk === 'member' && <AppPill kind="member">★ {L('membro', 'member', 'miembro')}</AppPill>}
          {perk === 'patron' && <span className="pass-stamp-patron"><MembershipBadge tier="patron" className="passport-patron-mark" /></span>}
        </span>
      </button>
    </li>
  )
}

export function PassportApp({
  signedIn,
  userId,
  member,
  loading,
  failed,
  onRetry,
  milesMode,
  milesPass,
  passMarks,
  passProgressMarks,
  passTopLevel,
  passRules,
  passRequired,
  sealMissing,
  seasonNumber,
  seasonEndsAt,
  standing,
  points,
  rows,
  perks,
  stampsReady,
  totals,
  stampShare,
  stepLabel,
  onStep,
  lead,
  prize,
  achievementHead,
  achievementCollection,
  onDetail,
  onMultiplayer,
  onOpenProfile,
  onRanking,
  desk = false,
}: Props) {
  const [segment, setSegment] = useState<PassSegment>('stamps')
  // The ranking is read when its segment first opens, and stays as the player left it.
  const [rankingSeen, setRankingSeen] = useState(false)
  const [infoOpen, setInfoOpen] = useState(false)

  const segments: AppSegment<PassSegment>[] = [
    { key: 'stamps', label: L('Carimbos', 'Stamps', 'Sellos') },
    { key: 'ranking', label: L('Ranking', 'Ranking', 'Ranking') },
  ]
  const pick = (key: PassSegment) => {
    setSegment(key)
    if (key === 'ranking') setRankingSeen(true)
  }
  const openInfo = () => {
    trackSheetOpen('passport_info', 'passport')
    setInfoOpen(true)
  }
  const infoTitle = milesMode
    ? L('Trilha, metas e regras', 'Trail, goals and rules', 'Ruta, metas y reglas')
    : L('Como funciona', 'How it works', 'Cómo funciona')

  // "Temporada 7 · fecha em 9 dias"
  const closes = passportSeasonClosesLabel(seasonEndsAt, passNow())
  const season = seasonNumber ? L(`Temporada ${seasonNumber}`, `Season ${seasonNumber}`, `Temporada ${seasonNumber}`) : L('Passaporte da temporada', 'Season passport', 'Pasaporte de temporada')
  const kicker = [season, closes].filter(Boolean).join(' · ')
  const zone = standing ? multiplayerSeriesStatusKind(standing) : null
  const zoneLine = standing ? multiplayerSeriesStatusLine(standing) : null
  // The série is the game's own name: it joins the place outside L() (NATIVE_COMPETITION_NAMES.md).
  const headline = !standing
    ? L('Seu passaporte', 'Your passport', 'Tu pasaporte')
    : standing.position === null
      ? multiplayerSeriesLabel(standing.series)
      : `${multiplayerSeriesLabel(standing.series)} · ${multiplayerSeriesOrdinal(standing.position)}`
  const stampsLeft = Math.max(0, totals.total - totals.stamps)
  const tierBonus = milesPass ? passTierBonusLabel(milesPass.level, [...passMarks]) : ''
  const nextMark = milesPass ? passNextMarkLine(milesPass) : null
  const required = milesPass?.requiredCompetitions.length ?? 0
  // Nothing stamped and no mile yet: the page says where the first stamp comes from.
  const blank = signedIn && stampsReady && totals.stamps === 0 && !(milesPass && milesPass.miles > 0)

  const infoLink = (
    <button type="button" className="pass-card-info" aria-haspopup="dialog" onClick={openInfo}>
      {infoTitle} <span aria-hidden="true">›</span>
    </button>
  )
  // Beside the level, where the card of the miles has no line to spare. Its name is the text it shows.
  const trailLink = (
    <button type="button" className="pass-card-info is-inline" aria-haspopup="dialog" onClick={openInfo}>
      {L('Trilha e metas', 'Trail and goals', 'Ruta y metas')} <span aria-hidden="true">›</span>
    </button>
  )
  // The next step, where the old screen had its fixed bar: the "próximo" line of the card.
  const stepButton = (
    <button type="button" className="pass-card-step" onClick={onStep}>{stepLabel}</button>
  )
  // "17 de 39 carimbos": the card of a season of the stamps, and the edition line of a desktop.
  const stampsCount = stampsReady
    ? L(`${fmtNum(totals.stamps)} de ${fmtNum(totals.total)} carimbos`, `${fmtNum(totals.stamps)} of ${fmtNum(totals.total)} stamps`, `${fmtNum(totals.stamps)} de ${fmtNum(totals.total)} sellos`)
    : L(`—/${fmtNum(totals.total)} carimbos`, `—/${fmtNum(totals.total)} stamps`, `—/${fmtNum(totals.total)} sellos`)

  // The parts of the season card. A phone stacks them; a desktop puts the série and the step at the
  // left of the card and the miles (or the stamps) at its right.
  const cardTop = (
    <div className="pass-card-top">
      {/* A desktop says the end of the season in the edition line, over the card. */}
      <p className="pass-card-kicker">{desk ? season : kicker}</p>
      {zone && zone !== 'safe' && (
        <span className={`pass-card-zone is-${zone}`}><AppPill kind="outline">{multiplayerSeriesStatusLabel(zone)}</AppPill></span>
      )}
    </div>
  )
  const cardMain = (
    <div className="pass-card-main">
      <p className="pass-card-headline">{headline}</p>
      {standing && (
        <p className="pass-card-points">
          {standing.position === null
            ? multiplayerSeriesPositionLabel(standing)
            : points !== null && `${fmtNum(points)} ${L('pts', 'pts', 'pts')}`}
        </p>
      )}
    </div>
  )
  const cardLine = zoneLine && <p className="pass-card-line">{zoneLine}</p>
  const cardBody = milesMode ? milesPass && (
    <div className="pass-card-miles">
      <div className="pass-card-rank">
        <p>
          <strong>{passLevelLabel(milesPass.progressLevel)}</strong>
          {tierBonus && <span>{tierBonus}</span>}
        </p>
        {trailLink}
      </div>
      <PassportMilesStatus pass={milesPass} />
      <CardTrail marks={passMarks} progressMarks={milesPass.progressMarks} level={milesPass.progressLevel} />
      <p className="pass-card-next">
        <b>{L('Próximo marco', 'Next milestone', 'Próximo hito')}</b>{' '}
        {nextMark
          ?? (milesPass.allCompetitions
            ? L('nível máximo e Passaporte completo', 'top level and Passport complete', 'nivel máximo y Pasaporte completo')
            : `${passSealLabel()} · ${fmtNum(milesPass.requiredPlayed)}/${fmtNum(required)}`)}
      </p>
      <div className="pass-card-facts">
        <span>
          {milesPass.weekGoalReached && '✓ '}
          {L('Meta da semana', 'Week goal', 'Meta de la semana')} {fmtNum(Math.min(milesPass.weekMiles, milesPass.rules.weekGoal))}/{fmtNum(milesPass.rules.weekGoal)}
        </span>
        <span>
          {milesPass.allCompetitions ? `★ ${passSealLabel()}` : `${L('Selo', 'Seal', 'Sello')} ${fmtNum(milesPass.requiredPlayed)}/${fmtNum(required)}`}
        </span>
      </div>
    </div>
  ) : (
    <>
      <div
        className="pass-card-bar"
        role="progressbar"
        aria-label={L('Carimbos da temporada', 'Season stamps', 'Sellos de la temporada')}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={stampShare}
      >
        <i style={{ width: `${stampShare}%` }} />
      </div>
      <div className="pass-card-facts">
        <span>{stampsCount}</span>
        {stampsReady && stampsLeft > 0 && (
          <span>{stampsLeft === 1 ? L('falta 1', '1 left', 'falta 1') : L(`faltam ${fmtNum(stampsLeft)}`, `${fmtNum(stampsLeft)} left`, `faltan ${fmtNum(stampsLeft)}`)}</span>
        )}
      </div>
    </>
  )
  // The empty page has the same step as its own button. The long explanation is the last row of Carimbos.
  const cardStep = !blank && stepButton

  const card = !signedIn ? (
    // One call to sign in: the card.
    <section className="pass-card is-guest" aria-label={L('Passaporte da temporada', 'Season passport', 'Pasaporte de temporada')}>
      <p className="pass-card-kicker">{kicker}</p>
      <p className="pass-card-headline">{headline}</p>
      <p className="pass-card-line">
        {milesMode
          ? L(
            'Cada sala multiplayer rende milhas, sobe o nível do seu Passaporte e carimba a competição.',
            'Every multiplayer room earns miles, raises your Passport level and stamps the competition.',
            'Cada sala multijugador da millas, sube el nivel de tu Pasaporte y sella la competición.',
          )
          : L(
            'Cada sala multiplayer carimba a competição: Normal, Enciclopédia e Estrelas.',
            'Every multiplayer room stamps the competition: Normal, Encyclopedia and Stars.',
            'Cada sala multijugador sella la competición: Normal, Enciclopedia y Estrellas.',
          )}
      </p>
      <button type="button" className="app-btn pass-card-signin" onClick={onStep}>{stepLabel}</button>
      {infoLink}
    </section>
  ) : loading ? (
    // As tall as the card it waits for (the série line, the bar, the facts, the step), so the
    // page does not move when it lands.
    desk
      // Wider and shorter on a desktop, where its height follows the width (PassportDesk.css).
      ? <div className="app-sk pass-card-sk is-desk" aria-hidden="true" />
      : <AppSkeleton height={milesMode ? 344 : 215} className="pass-card-sk" />
  ) : desk ? (
    <section className="pass-card is-desk" aria-label={L('Passaporte da temporada', 'Season passport', 'Pasaporte de temporada')}>
      <div className="pass-card-lead">
        {cardTop}
        {cardMain}
        {cardLine}
        {cardStep}
      </div>
      <div className="pass-card-body">{cardBody}</div>
    </section>
  ) : (
    <section className="pass-card" aria-label={L('Passaporte da temporada', 'Season passport', 'Pasaporte de temporada')}>
      {cardTop}
      {cardMain}
      {cardLine}
      {cardBody}
      {cardStep}
    </section>
  )

  // The pages of the competitions, with their states.
  const stamps = failed ? (
    <AppErrorCard title={L('Passaporte indisponível agora.', 'Passport unavailable right now.', 'Pasaporte no disponible ahora.')} onRetry={onRetry} />
  ) : loading ? (
    <div className="pass-stamps" role="status" aria-label={L('Carregando passaporte...', 'Loading passport...', 'Cargando pasaporte...')}>
      {/* One block for each page of the season: the grid is as tall as the one that comes. */}
      {rows.map((row) => <AppSkeleton key={row.family} height={128} />)}
    </div>
  ) : (
    <>
      {blank && (
        <div className="pass-blank">
          <AppEmpty
            glyph="N · E · ★"
            title={L('Passaporte em branco', 'Blank passport', 'Pasaporte en blanco')}
            action={onMultiplayer && (
              <button type="button" className="app-btn is-green" onClick={onMultiplayer}>
                {L('Jogar uma sala', 'Play a room', 'Jugar una sala')}
              </button>
            )}
          >
            {L(
              'Cada sala multiplayer que você termina carimba a competição: Normal, Enciclopédia e Estrelas.',
              'Every multiplayer room you finish stamps the competition: Normal, Encyclopedia and Stars.',
              'Cada sala multijugador que terminas sella la competición: Normal, Enciclopedia y Estrellas.',
            )}
          </AppEmpty>
        </div>
      )}
      {/* A desktop says the count in the edition line of the page. */}
      {milesMode && !desk && (
        <p className="app-section-note pass-stamps-note">
          {stampsReady ? stampsCount : L('um carimbo por estilo', 'one stamp per style', 'un sello por estilo')}
        </p>
      )}
      <ul className="pass-stamps" aria-label={L('Competições da temporada', 'Season competitions', 'Competiciones de la temporada')}>
        {rows.map((row, index) => (
          <StampCard
            key={row.family}
            row={row}
            page={index + 1}
            perk={perks[index]}
            signedIn={stampsReady}
            seal={milesMode ? passRequired.includes(row.family) : null}
            onDetail={onDetail}
          />
        ))}
      </ul>
      {perks.includes('member') && (
        <p className="pass-legend">
          <span aria-hidden="true">★</span>{' '}
          {pagePerkNote('member')}
        </p>
      )}
      {perks.includes('patron') && (
        <p className="pass-legend">
          <MembershipBadge tier="patron" className="passport-patron-mark" />{' '}
          {pagePerkNote('patron')}
        </p>
      )}
    </>
  )
  const how = (
    <AppGroup className="pass-how">
      <AppRow title={infoTitle} sub={L('O que carimba, o que vale e até quando', 'What stamps, what it is worth and until when', 'Qué sella, qué vale y hasta cuándo')} onClick={openInfo} />
    </AppGroup>
  )

  const infoSheet = infoOpen && (
    <OverlaySheet open onClose={() => setInfoOpen(false)} desktop="modal" labelledBy="pass-info-title" className="pass-info-sheet">
      <header className="pass-info-head">
        <h2 id="pass-info-title">{infoTitle}</h2>
        <button type="button" className="pass-info-close" onClick={() => setInfoOpen(false)} aria-label={L('Fechar', 'Close', 'Cerrar')}>×</button>
      </header>
      <p className="pass-info-lead">{lead}</p>
      {milesMode && (
        <>
          {milesPass && <PassportMilesGoals pass={milesPass} missingCompetitions={sealMissing} />}
          <PassportTrail marks={passMarks} progressMarks={passProgressMarks} topLevel={passTopLevel} pass={milesPass} seasonNumber={seasonNumber} isMember={member} />
          <PassportMilesRules rules={passRules} requiredCount={passRequired.length} pass={milesPass} />
        </>
      )}
    </OverlaySheet>
  )

  if (desk) {
    // The edition line: the season and its end, and the count of the stamps once they came.
    const edition = (
      <>
        <span>{kicker}</span>
        <span>{signedIn && !loading && !failed ? stampsCount : ''}</span>
      </>
    )
    return (
      <main className="pass-screen app-page pass-desk">
        <AppDeskHead title={appTabLabel('passport')} edition={edition} />
        {achievementHead}
        <AppDeskCols wide className="pass-desk-cols">
          <div className="pass-desk-main">
            {card}
            <AppSection
              title={L('Carimbos', 'Stamps', 'Sellos')}
              titleId="pass-desk-stamps"
              className="pass-desk-stamps"
              action={<span className="pass-desk-note">{L('Normal · Enciclopédia · Estrelas', 'Normal · Encyclopedia · Stars', 'Normal · Enciclopedia · Estrellas')}</span>}
            >
              {stamps}
              {how}
            </AppSection>
          </div>
          <AppDeskAside className="pass-desk-aside">
            <AppSection
              title={L('Ranking', 'Ranking', 'Ranking')}
              titleId="pass-desk-ranking"
              className="pass-desk-ranking"
              action={onRanking && (
                <AppSectionLink onClick={onRanking}>
                  {L('Completo', 'Full', 'Completo')} <span aria-hidden="true">→</span>
                </AppSectionLink>
              )}
            >
              <PassportRanking userId={userId} onOpenProfile={onOpenProfile} onRanking={onRanking} compact />
            </AppSection>
            {prize}
          </AppDeskAside>
        </AppDeskCols>
        {achievementCollection}
        {infoSheet}
      </main>
    )
  }

  return (
    <main className="pass-screen app-page">
      <div className="app-large-title">
        <h1>{appTabLabel('passport')}</h1>
      </div>

      {card}
      {achievementHead}

      <div className="app-seg-sticky">
        <AppSegments segments={segments} value={segment} onChange={pick} ariaLabel={appTabLabel('passport')} idPrefix="pass" />
      </div>

      <div {...appSegmentPanel('pass', 'stamps')} className="pass-panel" hidden={segment !== 'stamps'}>
        {stamps}
        {prize}
        {how}
      </div>

      <div {...appSegmentPanel('pass', 'ranking')} className="pass-panel" hidden={segment !== 'ranking'}>
        {rankingSeen && <PassportRanking userId={userId} onOpenProfile={onOpenProfile} onRanking={onRanking} onPlay={onMultiplayer} />}
      </div>

      {achievementCollection}
      {infoSheet}
    </main>
  )
}
