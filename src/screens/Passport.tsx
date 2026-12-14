import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { useAppShell, useAppShellPhone, useAppShellRail } from '../appShell'
import { useAppRefresh } from '../appRefresh'
import { PullToRefresh } from '../components/appShell/PullToRefresh'
import { useAuth } from '../authContext'
import { trackEvent } from '../analytics'
import { priceLabel } from '../billing'
import { memberCallPromise, useMemberCallPrice, type MemberUpsell } from '../memberCallPrice'
import { nativeBillingUnavailable } from '../nativeBillingUnavailable'
import { fmtNum, L } from '../i18n'
import { AchievementNotice } from '../components/AchievementNotice'
import { AchievementsNav, PassportAchievements } from '../components/PassportAchievements'
import { usePassportAchievements } from './usePassportAchievements'
import { BackButton } from '../components/BackButton'
import { OverlaySheet } from '../components/OverlaySheet'
import { MembershipBadge } from '../components/MembershipBadge'
import { clubTitle } from '../components/ClubIdentity'
import { MultiplayerSeriesStatus } from '../components/MultiplayerSeriesStatus'
import { PassportMilesGoals, PassportMilesRules, PassportMilesStatus, PassportTrail } from '../components/PassportMiles'
import { PlayerFrame } from '../components/PlayerFrame'
import { multiplayerCreateUpsellSurface } from '../membershipCopy'
import type { MultiplayerCompetition } from '../multiplayer'
import { useMultiplayerCreateLocks } from '../multiplayerCreateLock'
import {
  MULTIPLAYER_SERIES_FRAMES_FIRST_SEASON,
  multiplayerMedalLabel,
  multiplayerPassLevelMedal,
  multiplayerSeriesParticipantMedalKey,
  multiplayerSeriesRewardMedalKey,
} from '../multiplayerMedals'
import {
  emptyPassportRows,
  MULTIPLAYER_PASSPORT_COMPETITIONS,
  PASSPORT_STYLES,
  PASSPORT_STYLES_PER_COMPETITION,
  isPassportBonusCompetition,
  passportBonusRows,
  passportCompetitionLabel,
  passportBonusExcludedNote,
  passportComplete,
  passportCountsRooms,
  passportMilesMissingPages,
  passportMilesNextPage,
  passportMissingStamps,
  passportNextPage,
  passportPagePerk,
  passportPageStamps,
  passportStampGlyph,
  passportStampLabel,
  passportStampLit,
  passportStyleLabel,
  passportTitleMissingNote,
  passportTotals,
} from '../multiplayerPassport'
import {
  defaultPassMarks,
  fetchMultiplayerPass,
  PASS_MAX_LEVEL,
  PASS_REQUIRED_FAMILIES,
  passBonusStepsText,
  passLevelLabel,
  type MultiplayerPassStatus,
} from '../multiplayerPass'
import { passSeasonLive } from '../multiplayerPassLive'
import { PASS_RULES } from '../../supabase/functions/_shared/multiplayerPassMiles'
import {
  fetchMultiplayerSeriesTable,
  MULTIPLAYER_SERIES_D_LIMIT,
  multiplayerSeasonLastDay,
  multiplayerSeriesLabel,
  multiplayerSeriesStanding,
  multiplayerSeriesText,
  type MultiplayerSeriesTable,
} from '../multiplayerSeries'
import { fetchMultiplayerPassport, type MultiplayerPassportRow } from '../overallRanking'
import { trackSheetOpen } from '../shellEvents'
import { PassportApp } from './PassportApp'
import { pagePerkNote, pageStatus, type PagePerk } from './passportPageText'
import './Passport.css'
import './PassportStampSheet.css'

// The season Passport. Each competition is one page with three stamps: Normal, Enciclopédia and
// Estrelas. The Weekend League page gives one stamp for each room. A page without its stamps offers
// a room. A page whose room the account does not create carries the mark of the tier it lacks, by
// the rule of the lobby and of the server (src/multiplayerCreateLock.ts): for a free player a member
// competition opens the member offer, and for anyone but a Patrono a competition whose rooms only a
// Patrono creates now opens the Patrono plans, as the lock of the lobby does. The bar of the next
// step names a page the account creates a room of; with none left, it sends the player to the lobby
// to join an open room. The server owns every stamp and every gate.
// In the app shell the screen is the Passaporte tab: the same state drawn by PassportApp.tsx (the
// season card, Carimbos · Ranking), with no fixed bar. A phone has it as the tab of the mobile rework
// (phase 4); beside the side rail of a desktop it stands in two columns (desktop rework, D3). A tap
// on a page opens its detail: a sheet on a phone, a drawer at the right of a desktop.
//
// Until season 6 the stamps are the goal: the twelve bonus pages stamped give ×1.10, a page outside
// that bonus says so, and the hero names those pages. From season 7 the Passport counts miles
// (src/multiplayerPass.ts): the hero shows the level, the trail of 30 levels, the week goal, the
// "Passaporte completo" seal and the rule come above the pages, and a page says whether it counts
// for the seal. The screen is in that mode when the server says the season counts miles; a visitor
// without an account, and a player whose answer has not come, follow the date of the first season.

/** The membership CTA surface of the "unlock everything" band. */
export const PASSPORT_UPSELL_SURFACE = 'passport'

interface Props {
  onBack: () => void
  onSignIn?: () => void
  onUpsell?: MemberUpsell
  onMultiplayer?: () => void
  /** The Passaporte tab: a row of its Ranking opens the profile of the player. */
  onOpenProfile?: (userKey: string) => void
  /** The Passaporte tab: the Ranking screen, for the boards the tab does not show. */
  onRanking?: () => void
}

type Load<T> = { status: 'idle' | 'loading' | 'ready' | 'error'; value: T }

// The three reads of the screen. `quiet` is the pull to refresh: what is on screen stays until the
// answer comes, and stays when the read fails. `live` says the answer still belongs to the screen.
interface Read { live: () => boolean; quiet: boolean }

async function readPassportRows(set: Dispatch<SetStateAction<Load<MultiplayerPassportRow[]>>>, { live, quiet }: Read): Promise<void> {
  let next: Load<MultiplayerPassportRow[]>
  try {
    const result = await fetchMultiplayerPassport()
    next = result.ok
      ? { status: 'ready', value: result.rows }
      : { status: result.error === 'cloud-disabled' ? 'ready' : 'error', value: [] }
  } catch {
    next = { status: 'error', value: [] }
  }
  if (live()) set((current) => (quiet && next.status === 'error' && current.status === 'ready' ? current : next))
}

async function readPass(
  set: Dispatch<SetStateAction<MultiplayerPassStatus | null>>,
  settle: (settled: boolean) => void,
  { live, quiet }: Read,
): Promise<void> {
  let next: MultiplayerPassStatus | null
  try {
    const result = await fetchMultiplayerPass()
    next = result.ok ? result.pass : null
  } catch {
    next = null
  }
  if (!live()) return
  set((current) => (quiet && next === null ? current : next))
  settle(true)
}

async function readSeries(userId: string, set: Dispatch<SetStateAction<Load<MultiplayerSeriesTable | null>>>, { live, quiet }: Read): Promise<void> {
  let next: Load<MultiplayerSeriesTable | null>
  try {
    const result = await fetchMultiplayerSeriesTable(null, userId, MULTIPLAYER_SERIES_D_LIMIT)
    next = result.ok ? { status: 'ready', value: result.table } : { status: 'error', value: null }
  } catch {
    next = { status: 'error', value: null }
  }
  if (live()) set((current) => (quiet && next.status === 'error' && current.status === 'ready' ? current : next))
}

function isPassportCompetition(family: string): family is MultiplayerCompetition {
  return (MULTIPLAYER_PASSPORT_COMPETITIONS as string[]).includes(family)
}

/** The marks before the word on a button that plays a page: the Patrono badge, the member star. */
function PagePerkMark({ perk }: { perk: PagePerk }) {
  if (perk === 'patron') return <><MembershipBadge tier="patron" className="passport-patron-mark" />{' '}</>
  return perk === 'member' ? <>★ </> : null
}

/** What a page still needs, for its detail sheet. */
function pageDetailLead(row: MultiplayerPassportRow, signedIn: boolean): string {
  const left = PASSPORT_STYLES.filter((style) => !(signedIn && passportStampLit(row, style)))
  if (left.length === 0) {
    return L('Página completa. Os três carimbos estão no passaporte.', 'Page complete. All three stamps are in the passport.', 'Página completa. Los tres sellos están en el pasaporte.')
  }
  if (passportCountsRooms(row.family)) {
    return left.length === 1
      ? L('Falta 1 carimbo. Cada sala da Liga do Fim de Semana vale um.', '1 stamp left. Each Weekend League room is worth one.', 'Falta 1 sello. Cada sala de la Liga del Fin de Semana vale uno.')
      : L(`Faltam ${left.length} carimbos. Cada sala da Liga do Fim de Semana vale um.`, `${left.length} stamps left. Each Weekend League room is worth one.`, `Faltan ${left.length} sellos. Cada sala de la Liga del Fin de Semana vale uno.`)
  }
  const styles = left.map((style) => passportStyleLabel(style)).join(' · ')
  return left.length === 1
    ? L(`Falta 1 carimbo: ${styles}. Jogue uma sala nesse estilo.`, `1 stamp left: ${styles}. Play a room in that style.`, `Falta 1 sello: ${styles}. Juega una sala en ese estilo.`)
    : L(`Faltam ${left.length} carimbos: ${styles}. Jogue uma sala em cada estilo.`, `${left.length} stamps left: ${styles}. Play a room in each style.`, `Faltan ${left.length} sellos: ${styles}. Juega una sala en cada estilo.`)
}

/**
 * The detail of a page, in a sheet (the app shell only): the three stamps with their names, what is
 * left, and the way to a room.
 */
function PassportStampSheet({
  row,
  page,
  perk,
  signedIn,
  seal,
  drawer,
  onClose,
  onPlay,
}: {
  row: MultiplayerPassportRow
  page: number
  perk: PagePerk
  signedIn: boolean
  /** As on the page: null in a season of the stamps, the only one where the ×1.10 bonus exists. */
  seal: boolean | null
  /** Beside the side rail of a desktop: a drawer at the right, the page in view beside it. */
  drawer: boolean
  onClose: () => void
  onPlay: (row: MultiplayerPassportRow) => void
}) {
  const label = passportCompetitionLabel(row.family)
  const mastered = signedIn && row.mastered
  const countsRooms = passportCountsRooms(row.family)
  return (
    <OverlaySheet open onClose={onClose} desktop={drawer ? 'drawer' : 'modal'} labelledBy="passport-stamp-sheet-title" className={`passport-stamp-sheet ${mastered ? 'is-mastered' : ''}`.trim()}>
      <header className="stamp-sheet-head">
        <div>
          <p className="stamp-sheet-kicker">{L('pág.', 'p.', 'pág.')} {String(page).padStart(2, '0')} · {pageStatus(row, signedIn)}</p>
          <h2 id="passport-stamp-sheet-title">{label}</h2>
        </div>
        <button type="button" className="stamp-sheet-close" onClick={onClose} aria-label={L('Fechar', 'Close', 'Cerrar')}>×</button>
      </header>
      <ul
        className="stamp-sheet-stamps"
        aria-label={countsRooms
          ? L('Salas carimbadas', 'Stamped rooms', 'Salas selladas')
          : L('Estilos carimbados', 'Stamped styles', 'Estilos sellados')}
      >
        {PASSPORT_STYLES.map((style) => {
          const stamped = signedIn && passportStampLit(row, style)
          return (
            <li key={style} className={`stamp-sheet-stamp is-${style} ${stamped ? 'is-stamped' : ''}`.trim()}>
              <span className="stamp-sheet-seal" aria-hidden="true">{passportStampGlyph(row.family, style)}</span>
              <span className="stamp-sheet-name">{countsRooms ? passportStampLabel(row.family, style) : passportStyleLabel(style)}</span>
              <span className="stamp-sheet-state">{stamped ? L('carimbado', 'stamped', 'sellado') : L('sem carimbo', 'not stamped', 'sin sello')}</span>
            </li>
          )
        })}
      </ul>
      <p className="stamp-sheet-lead">{pageDetailLead(row, signedIn)}</p>
      {signedIn && row.rooms_played > 0 && (
        <p className="stamp-sheet-facts">
          {L(`Salas jogadas: ${fmtNum(row.rooms_played)}`, `Rooms played: ${fmtNum(row.rooms_played)}`, `Salas jugadas: ${fmtNum(row.rooms_played)}`)}
          {' · '}
          {L(`Títulos: ${fmtNum(row.titles)}`, `Titles: ${fmtNum(row.titles)}`, `Títulos: ${fmtNum(row.titles)}`)}
        </p>
      )}
      {seal === null && !isPassportBonusCompetition(row.family) && (
        <p className="stamp-sheet-note">{L('Esta página fica fora do bônus ×1,10.', 'This page is outside the ×1.10 bonus.', 'Esta página queda fuera del bono ×1,10.')}</p>
      )}
      {perk && !mastered && <p className="stamp-sheet-note">{pagePerkNote(perk)}</p>}
      {!mastered && (
        <button type="button" className={`btn stamp-sheet-play ${perk ? 'is-locked' : 'green'}`} onClick={() => { onClose(); onPlay(row) }}>
          <PagePerkMark perk={perk} />
          {L('Jogar esta competição', 'Play this competition', 'Jugar esta competición')}{perk ? '' : ' →'}
        </button>
      )}
    </OverlaySheet>
  )
}

function PassportPage({
  row,
  page,
  perk,
  signedIn,
  seal,
  onPlay,
}: {
  row: MultiplayerPassportRow
  page: number
  /** The tier the viewer lacks to create a room of the competition now; null when the viewer creates it. */
  perk: PagePerk
  signedIn: boolean
  /**
   * In a season of the miles: whether the page is one of the competitions "Passaporte completo"
   * asks for. Null in a season of the stamps, where the page says when it is outside the bonus.
   */
  seal: boolean | null
  onPlay: (row: MultiplayerPassportRow) => void
}) {
  const stamps = signedIn ? passportPageStamps(row) : 0
  const mastered = signedIn && row.mastered
  const countsRooms = passportCountsRooms(row.family)
  const label = passportCompetitionLabel(row.family)
  const status = pageStatus(row, signedIn)
  const locked = perk !== null
  const classes = [
    'passport-page',
    mastered ? 'is-mastered' : '',
    perk === 'member' ? 'is-member-only' : '',
    perk === 'patron' ? 'is-patron-only' : '',
  ].filter(Boolean).join(' ')
  return (
    <article className={classes} aria-label={label}>
      <header className="passport-page-head">
        <div className="passport-page-title">
          <span className="passport-page-number">
            {L('pág.', 'p.', 'pág.')} {String(page).padStart(2, '0')}
            {seal === null
              ? !isPassportBonusCompetition(row.family) && ` · ${L('fora do bônus', 'outside the bonus', 'fuera del bono')}`
              : seal && ` · ${L('vale o selo', 'for the seal', 'vale el sello')}`}
          </span>
          <h2 className="passport-page-name">{label}</h2>
        </div>
        <span className="passport-page-mark" aria-hidden="true">
          {mastered ? '★' : stamps > 0 ? `${stamps}/${PASSPORT_STYLES_PER_COMPETITION}` : '○'}
        </span>
      </header>
      <ul
        className="passport-stamps"
        aria-label={countsRooms
          ? L('Salas carimbadas', 'Stamped rooms', 'Salas selladas')
          : L('Estilos carimbados', 'Stamped styles', 'Estilos sellados')}
      >
        {PASSPORT_STYLES.map((style) => {
          const stamped = signedIn && passportStampLit(row, style)
          return (
            <li key={style} className={`passport-stamp is-${style} ${stamped ? 'is-stamped' : ''}`.trim()}>
              <span className="passport-stamp-seal" aria-hidden="true">{passportStampGlyph(row.family, style)}</span>
              <span className="passport-stamp-name">{passportStampLabel(row.family, style)}</span>
              <span className="passport-visually-hidden">
                {stamped ? L('carimbado', 'stamped', 'sellado') : L('sem carimbo', 'not stamped', 'sin sello')}
              </span>
            </li>
          )
        })}
      </ul>
      <footer className="passport-page-foot">
        <span className="passport-page-status">{status}</span>
        {mastered ? (
          <span className="passport-page-done" aria-hidden="true">✓</span>
        ) : (
          <button
            type="button"
            className={`passport-page-play ${locked ? 'is-locked' : ''}`.trim()}
            aria-label={perk === 'patron'
              ? L(`Jogar ${label}: competição de Patrono`, `Play ${label}: Patron competition`, `Jugar ${label}: competición de Patrono`)
              : perk === 'member'
                ? L(`Jogar ${label}: competição de membro`, `Play ${label}: member competition`, `Jugar ${label}: competición de miembro`)
                : L(`Jogar ${label}`, `Play ${label}`, `Jugar ${label}`)}
            onClick={() => onPlay(row)}
          >
            {perk === 'patron' && <MembershipBadge tier="patron" className="passport-patron-mark" />}
            {perk === 'patron' ? ` ${L('jogar', 'play', 'jugar')}` : perk === 'member' ? `★ ${L('jogar', 'play', 'jugar')}` : `${L('jogar', 'play', 'jugar')} →`}
          </button>
        )}
      </footer>
    </article>
  )
}

export function Passport({ onBack, onSignIn, onUpsell, onMultiplayer, onOpenProfile, onRanking }: Props) {
  const auth = useAuth()
  const shell = useAppShell()
  // The Passaporte tab of the mobile rework (a phone) and of the desktop rework (beside the side
  // rail): the same state, drawn by PassportApp.
  const phone = useAppShellPhone()
  const rail = useAppShellRail()
  // The page whose detail sheet is open (the app shell).
  const [detailFamily, setDetailFamily] = useState<string | null>(null)
  const billingUnavailable = nativeBillingUnavailable()
  // The store apps keep their own wording; without store billing, never use a web fallback.
  const callPrice = useMemberCallPrice()
  const memberPrice = billingUnavailable ? null : callPrice?.label ?? priceLabel()
  const signedIn = auth.isRegistered
  const member = auth.paid
  // The marks follow the launch locks: the screen draws again at the moment one starts or ends.
  useMultiplayerCreateLocks()
  // Who would create the room, as the lobby reads it: a member who is not a Patrono lacks the
  // Patrono tier while a launch lock lasts.
  const viewer = { paid: member, patron: auth.patron }
  const pagePerk = (family: string): PagePerk => passportPagePerk(family, viewer)
  const [passport, setPassport] = useState<Load<MultiplayerPassportRow[]>>({ status: 'idle', value: [] })
  const [series, setSeries] = useState<Load<MultiplayerSeriesTable | null>>({ status: 'idle', value: null })
  // The miles of the season. Null until the answer comes, for a visitor and when the read fails.
  const [pass, setPass] = useState<MultiplayerPassStatus | null>(null)
  // The answer about the miles came, or failed: the season card of the tab waits for it, so it
  // never shows the stamps and then turns into the level.
  const [passSettled, setPassSettled] = useState(false)
  // "Tentar de novo" of the tab reads everything again.
  const [reload, setReload] = useState(0)
  const [achievementRefresh, setAchievementRefresh] = useState(0)
  const achievements = usePassportAchievements(signedIn ? auth.userId : null, reload + achievementRefresh)

  useEffect(() => {
    let active = true
    if (!signedIn) {
      setPassport({ status: 'idle', value: [] })
      return () => { active = false }
    }
    setPassport({ status: 'loading', value: [] })
    void readPassportRows(setPassport, { live: () => active, quiet: false })
    return () => { active = false }
  }, [signedIn, auth.userId, reload])

  useEffect(() => {
    let active = true
    setPass(null)
    setPassSettled(false)
    if (!signedIn) return () => { active = false }
    void readPass(setPass, setPassSettled, { live: () => active, quiet: false })
    return () => { active = false }
  }, [signedIn, auth.userId, reload])

  // The série table gives the season number, the season end and the season points of the player.
  useEffect(() => {
    let active = true
    if (!signedIn || !auth.userId) {
      setSeries({ status: 'idle', value: null })
      return () => { active = false }
    }
    setSeries({ status: 'loading', value: null })
    void readSeries(auth.userId, setSeries, { live: () => active, quiet: false })
    return () => { active = false }
  }, [signedIn, auth.userId, reload])

  // Pull to refresh (and "Tentar" of the offline bar) on the Passaporte tab: the three reads again,
  // over what is on screen. An answer that comes after the account changed is dropped.
  const account = useRef(0)
  useEffect(() => {
    account.current += 1
    return () => { account.current += 1 }
  }, [signedIn, auth.userId])
  const refreshTab = async () => {
    const run = account.current
    const read = { live: () => account.current === run, quiet: true }
    const userId = auth.userId
    setAchievementRefresh((current) => current + 1)
    await Promise.all([
      readPassportRows(setPassport, read),
      readPass(setPass, setPassSettled, read),
      userId ? readSeries(userId, setSeries, read) : null,
    ])
  }
  useAppRefresh(phone && signedIn ? refreshTab : null)

  const rows = signedIn && passport.value.length > 0 ? passport.value : emptyPassportRows()
  const totals = passportTotals(signedIn ? passport.value : [])
  const stampsReady = signedIn && passport.status === 'ready'
  const bonusRows = passportBonusRows(rows)
  const bonusCompetitions = bonusRows.length
  // The pages on screen that have stamps but stay out of the ×1.10 bonus.
  const outsideBonus = passportBonusExcludedNote(rows.map((row) => row.family))
  const perks = rows.map((row) => pagePerk(row.family))
  const table = series.value
  // The season of the miles: the server's word when it came, the date of the first season until then.
  const milesMode = pass ? pass.active : passSeasonLive()
  // The numbers of the player, when the server sent them.
  const milesPass = milesMode && pass?.active ? pass : null
  const passMarks = pass?.marks ?? defaultPassMarks()
  // The last level of the season (30): the bonus, the frames and the title.
  const passMaxLevel = pass?.maxLevel ?? PASS_MAX_LEVEL
  // The last level of the Passport and its marks after 30: the server's word only. A server before
  // them, and a page with no answer (a visitor, a failed read), stop at 30 as before.
  const passTopLevel = pass?.topLevel ?? PASS_MAX_LEVEL
  const passProgressMarks = pass?.progressMarks ?? []
  const passRequired: readonly string[] = pass?.requiredCompetitions ?? PASS_REQUIRED_FAMILIES
  const seasonNumber = table?.seasonNumber ?? pass?.seasonNumber ?? null
  const seasonEndsAt = table?.seasonEndsAt ?? pass?.seasonEndsAt ?? passport.value[0]?.season_ends_at
  const seasonEnd = multiplayerSeasonLastDay(seasonEndsAt, 'short')
  // Before the séries draw the table has no caller, so the card shows the stamps only.
  const standing = table ? multiplayerSeriesStanding(table) : null
  const milesNext = milesMode && stampsReady ? passportMilesNextPage(rows, passRequired, viewer) : null
  const next = milesMode ? milesNext?.row ?? null : stampsReady ? passportNextPage(rows, viewer) : null
  // The account creates a room of no page left: the step is a seat in a room somebody else opened.
  const nextJoin = next !== null && pagePerk(next.family) !== null
  const nextName = next ? passportCompetitionLabel(next.family) : ''
  const nextMiles = !milesNext ? ''
    : fmtNum(milesNext.step === 'competition' ? (pass?.rules ?? PASS_RULES).competitionMiles : (pass?.rules ?? PASS_RULES).styleMiles)
  const nextLabel = !next ? ''
    : nextJoin
      ? milesNext
        ? L(
          `${nextName}: entre numa sala aberta · +${nextMiles} →`,
          `${nextName}: join an open room · +${nextMiles} →`,
          `${nextName}: entra en una sala abierta · +${nextMiles} →`,
        )
        : L(
          `${nextName}: entre numa sala aberta →`,
          `${nextName}: join an open room →`,
          `${nextName}: entra en una sala abierta →`,
        )
      : !milesNext
        ? L(`Próximo carimbo: ${nextName} →`, `Next stamp: ${nextName} →`, `Próximo sello: ${nextName} →`)
        : milesNext.step === 'competition'
          ? L(
            `Competição nova: ${nextName} · +${nextMiles} →`,
            `New competition: ${nextName} · +${nextMiles} →`,
            `Competición nueva: ${nextName} · +${nextMiles} →`,
          )
          : L(
            `Estilo novo: ${nextName} · +${nextMiles} →`,
            `New style: ${nextName} · +${nextMiles} →`,
            `Estilo nuevo: ${nextName} · +${nextMiles} →`,
          )
  // The required competitions the player has no room in yet, by name, for the seal.
  const sealMissing = milesPass && stampsReady
    ? passportMilesMissingPages(rows, passRequired).map((row) => passportCompetitionLabel(row.family))
    : []
  const stampShare = totals.total > 0 ? Math.round((totals.stamps / totals.total) * 100) : 0
  const playerName = auth.displayName?.trim() || null

  // The season reward. From Season 4 on it is the frame of the série, in the tier of the final place
  // (migration 0157). Seasons 1 to 3 had no séries and gave the Passport frame, so they keep it here.
  const divisionReward = seasonNumber === null || seasonNumber >= MULTIPLAYER_SERIES_FRAMES_FIRST_SEASON
  const rewardToday = divisionReward && standing ? multiplayerSeriesRewardMedalKey(standing) : null
  // A player without points is not in the table yet: the first points give the participant frame.
  const rewardFrameKey = seasonNumber === null ? null
    : !divisionReward ? `passport_s${seasonNumber}_participant`
      : standing ? rewardToday ?? multiplayerSeriesParticipantMedalKey(seasonNumber, standing.series)
        : null
  const rewardTitle = !divisionReward
    ? L(`Prêmio: moldura Passaporte ${seasonNumber}`, `Reward: Passport ${seasonNumber} frame`, `Premio: marco Pasaporte ${seasonNumber}`)
    : standing
      ? multiplayerSeriesText('Prêmio: moldura da {serie}', 'Reward: {serie} frame', 'Premio: marco de la {serie}', {
        serie: multiplayerSeriesLabel(standing.series),
      })
      : L('Prêmio: moldura da sua Série', 'Reward: your Division frame', 'Premio: marco de tu División')
  const rewardCopy = divisionReward
    ? L(
      'Quem pontua na temporada ganha a moldura da Série em que jogou, conforme o lugar final. Ela aparece no seu card em toda sala e no ranking.',
      'Everyone who scores this season gets the frame of the Division they played in, according to the final place. It shows on your card in every room and on the Ranking.',
      'Quien suma puntos en la temporada gana el marco de la División en la que jugó, según el lugar final. Aparece en tu tarjeta en cada sala y en el ranking.',
    )
    : L(
      'Quem pontua na temporada ganha a moldura, na cor do lugar final. Ela aparece no seu card em toda sala e no ranking.',
      'Everyone who scores this season gets the frame, in the colour of the final place. It shows on your card in every room and on the Ranking.',
      'Quien suma puntos en la temporada gana el marco, en el color del lugar final. Aparece en tu tarjeta en cada sala y en el ranking.',
    )
  // The medal label names a série, so it goes into the sentence after L().
  const rewardFrame = divisionReward && rewardFrameKey ? { moldura: multiplayerMedalLabel(rewardFrameKey) } : null
  const rewardLine = !rewardFrame ? null
    : rewardToday
      ? multiplayerSeriesText('Hoje a sua seria: {moldura}.', 'Today yours would be: {moldura}.', 'Hoy el tuyo sería: {moldura}.', rewardFrame)
      : multiplayerSeriesText('Com seus primeiros pontos, a sua seria: {moldura}.', 'With your first points, yours would be: {moldura}.', 'Con tus primeros puntos, el tuyo sería: {moldura}.', rewardFrame)

  // The one reward of the Passport itself: the club title, for good (migration 0149). Until season
  // 6 it needs the pages of the ×1.10 bonus, so the stamps left count those pages only. In a season
  // of the miles it is the last level.
  const masterTitle = clubTitle('passport_master')
  const missing = passportMissingStamps(bonusRows)
  const lastLevel = fmtNum(passMaxLevel)
  const topLevel = fmtNum(passTopLevel)
  const milesToTitle = milesPass ? Math.max(0, (passMarks[passMarks.length - 1]?.miles ?? 0) - milesPass.miles) : 0
  const titleCopy = milesMode
    ? milesPass && milesPass.level >= passMaxLevel
      ? L(
        `Título ${masterTitle}: nível ${lastLevel} alcançado, ele é seu para sempre.`,
        `${masterTitle} title: level ${lastLevel} reached, it is yours forever.`,
        `Título ${masterTitle}: nivel ${lastLevel} alcanzado, es tuyo para siempre.`,
      )
      : L(
        `Título ${masterTitle}: chegue ao nível ${lastLevel} do Passaporte e ele é seu para sempre.`,
        `${masterTitle} title: reach Passport level ${lastLevel} and it is yours forever.`,
        `Título ${masterTitle}: llega al nivel ${lastLevel} del Pasaporte y es tuyo para siempre.`,
      )
    : stampsReady && passportComplete(rows)
      ? L(
        `Título ${masterTitle}: passaporte completo, ele é seu para sempre.`,
        `${masterTitle} title: passport complete, it is yours forever.`,
        `Título ${masterTitle}: pasaporte completo, es tuyo para siempre.`,
      )
      : L(
        `Título ${masterTitle}: carimbe as ${bonusCompetitions} competições e ele é seu para sempre.`,
        `${masterTitle} title: stamp all ${bonusCompetitions} competitions and it is yours forever.`,
        `Título ${masterTitle}: sella las ${bonusCompetitions} competiciones y es tuyo para siempre.`,
      )
  const missingCopy = milesMode
    ? milesToTitle > 0
      ? milesToTitle === 1
        ? L('Falta 1 milha para o título.', '1 mile left for the title.', 'Falta 1 milla para el título.')
        : L(
          `Faltam ${fmtNum(milesToTitle)} milhas para o título.`,
          `${fmtNum(milesToTitle)} miles left for the title.`,
          `Faltan ${fmtNum(milesToTitle)} millas para el título.`,
        )
      : ''
    : stampsReady
      ? passportTitleMissingNote({ missing: missing.missing, memberOnly: member ? 0 : missing.memberOnly })
      : ''

  // The unlock button also hands over the price it printed; a locked page hands over nothing.
  const upsell = (...call: Parameters<MemberUpsell>) => {
    trackEvent('membership_cta_clicked', { surface: call[0] })
    onUpsell?.(...call)
  }

  const playPage = (row: MultiplayerPassportRow) => {
    const perk = pagePerk(row.family)
    if (perk && isPassportCompetition(row.family)) {
      upsell(multiplayerCreateUpsellSurface(row.family, perk))
      return
    }
    onMultiplayer?.()
  }

  const signIn = () => { auth.wakeAuth(); onSignIn?.() }

  // What the Passport is and what it gives, in one paragraph: the hero of the site, and the
  // "Como funciona" sheet of the tab.
  const lead = milesMode
    ? [
      L(
        `Toda sala válida rende milhas, e as milhas sobem seu Passaporte até o nível ${topLevel}. O bônus dos pontos da temporada vem em degraus: ${passBonusStepsText(passMarks)}.`,
        `Every valid room earns miles, and miles take your Passport up to level ${topLevel}. The bonus on your season points comes in steps: ${passBonusStepsText(passMarks)}.`,
        `Cada sala válida da millas, y las millas suben tu Pasaporte hasta el nivel ${topLevel}. El bono de los puntos de la temporada llega por escalones: ${passBonusStepsText(passMarks)}.`,
      ),
      L(
        'Competição nova vale mais: jogue campeonatos diferentes para subir mais rápido.',
        'A new competition is worth more: play different competitions to level up faster.',
        'Una competición nueva vale más: juega campeonatos distintos para subir más rápido.',
      ),
      // A short month ends in a dot in Portuguese ("20 de dez."): the sentence has its own.
      seasonEnd && L(`A temporada vai até ${seasonEnd.replace(/\.$/, '')}.`, `The season runs until ${seasonEnd}.`, `La temporada va hasta el ${seasonEnd.replace(/\.$/, '')}.`),
    ].filter(Boolean).join(' ')
    : [
      L(
        'Cada competição tem seu próprio passaporte. Jogue Normal, Enciclopédia e Estrelas para ganhar os três carimbos.',
        'Each competition has its own passport. Play Normal, Encyclopedia, and Stars to earn all three stamps.',
        'Cada competición tiene su propio pasaporte. Juega Normal, Enciclopedia y Estrellas para ganar los tres sellos.',
      ),
      seasonEnd
        ? L(
          `Carimbe as ${bonusCompetitions} competições até ${seasonEnd} e seus pontos da temporada recebem ×1,10.`,
          `Stamp all ${bonusCompetitions} competitions by ${seasonEnd} and your season points get ×1.10.`,
          `Sella las ${bonusCompetitions} competiciones hasta el ${seasonEnd} y tus puntos de la temporada reciben ×1,10.`,
        )
        : L(
          `Carimbe as ${bonusCompetitions} competições e seus pontos da temporada recebem ×1,10.`,
          `Stamp all ${bonusCompetitions} competitions and your season points get ×1.10.`,
          `Sella las ${bonusCompetitions} competiciones y tus puntos de la temporada reciben ×1,10.`,
        ),
      outsideBonus,
    ].filter(Boolean).join(' ')

  // The next step: a room. The lobby, never an offer: the account creates the room there, or joins
  // one of the open rooms it lists. A visitor signs in first.
  const stepLabel = next
    ? nextLabel
    : signedIn
      ? L('Jogar multiplayer →', 'Play multiplayer →', 'Jugar multijugador →')
      : L('Entrar e carimbar →', 'Sign in and stamp →', 'Entrar y sellar →')
  const step = next || signedIn ? onMultiplayer : signIn

  const openDetail = (row: MultiplayerPassportRow) => {
    trackSheetOpen('stamp_detail', 'passport')
    setDetailFamily(row.family)
  }
  const detailIndex = shell && detailFamily ? rows.findIndex((row) => row.family === detailFamily) : -1

  // The season reward and the one member call of the screen, in both layouts.
  const prize = (
    <section className="passport-prize" aria-label={L('Prêmio da temporada', 'Season reward', 'Premio de la temporada')}>
      {rewardFrameKey && (
        <PlayerFrame
          className="passport-prize-frame"
          frameKey={rewardFrameKey}
          isMember={member}
          iconVariant="seat"
        />
      )}
      <div className="passport-prize-copy">
        <h2 className="passport-prize-title">{rewardTitle}</h2>
        <p>{[rewardCopy, rewardLine].filter(Boolean).join(' ')}</p>
        <p>{[titleCopy, missingCopy].filter(Boolean).join(' ')}</p>
      </div>
      {!member && !billingUnavailable && (
        <button type="button" className="passport-unlock" onClick={() => upsell(PASSPORT_UPSELL_SURFACE, memberCallPromise(callPrice))}>
          {/* A membership does not open a page of the Patrono, so with one on screen it does not say "everything". */}
          ★ {perks.includes('patron')
            ? L('Virar membro', 'Become a member', 'Hazte miembro')
            : L('Liberar tudo', 'Unlock everything', 'Liberar todo')}{memberPrice ? ` · ${memberPrice}` : ''}
        </button>
      )}
    </section>
  )

  const achievementHead = achievements.data && (
    <>
      <AchievementNotice awards={achievements.notices} onDismiss={achievements.dismiss} />
      <AchievementsNav data={achievements.data} frames={achievements.data.awards.some((award) => multiplayerPassLevelMedal(award.medalKey) !== null) || !!milesPass?.seasonNumber} />
    </>
  )
  const achievementCollection = achievements.data && (
    <PassportAchievements
      data={achievements.data}
      pass={milesPass}
      busy={achievements.busy}
      feedback={achievements.feedback}
      onEquip={achievements.equip}
    />
  )

  const stampSheet = detailIndex >= 0 && (
    <PassportStampSheet
      row={rows[detailIndex]}
      page={detailIndex + 1}
      perk={perks[detailIndex]}
      signedIn={stampsReady}
      seal={milesMode ? passRequired.includes(rows[detailIndex].family) : null}
      drawer={rail}
      onClose={() => setDetailFamily(null)}
      onPlay={playPage}
    />
  )

  if (phone || rail) {
    return (
      <>
        <PullToRefresh />
        <PassportApp
          signedIn={signedIn}
          userId={auth.userId}
          member={member}
          loading={signedIn && (passport.status === 'loading' || series.status === 'loading' || !passSettled)}
          failed={signedIn && passport.status === 'error'}
          onRetry={() => setReload((count) => count + 1)}
          milesMode={milesMode}
          milesPass={milesPass}
          passMarks={passMarks}
          passProgressMarks={passProgressMarks}
          passTopLevel={passTopLevel}
          passRules={pass?.rules ?? PASS_RULES}
          passRequired={passRequired}
          sealMissing={sealMissing}
          seasonNumber={seasonNumber}
          seasonEndsAt={seasonEndsAt}
          standing={standing}
          points={table?.caller?.totalPoints ?? null}
          rows={rows}
          perks={perks}
          stampsReady={stampsReady}
          totals={totals}
          stampShare={stampShare}
          stepLabel={stepLabel}
          onStep={step}
          lead={lead}
          prize={prize}
          achievementHead={achievementHead}
          achievementCollection={achievementCollection}
          onDetail={openDetail}
          onMultiplayer={onMultiplayer}
          onOpenProfile={onOpenProfile}
          onRanking={onRanking}
          desk={rail}
        />
        {stampSheet}
      </>
    )
  }

  return (
    <main className="passport-screen">
      <BackButton className="passport-back" onClick={onBack} />

      <section className="passport-hero">
        <div className="passport-hero-copy">
          <p className="passport-kicker">
            {L('Passaporte da temporada', 'Season passport', 'Pasaporte de temporada')}
            {playerName && ` · ${playerName}`}
          </p>
          <h1 className="display passport-title">
            {milesPass
              ? passLevelLabel(milesPass.progressLevel)
              : stampsReady && !milesMode
                ? L(`${fmtNum(totals.stamps)} de ${fmtNum(totals.total)} carimbos`, `${fmtNum(totals.stamps)} of ${fmtNum(totals.total)} stamps`, `${fmtNum(totals.stamps)} de ${fmtNum(totals.total)} sellos`)
                : L('Seu passaporte', 'Your passport', 'Tu pasaporte')}
          </h1>
          <p className="passport-lead">{lead}</p>
          {!signedIn && auth.cloudEnabled && (
            <button type="button" className="btn green passport-signin" onClick={signIn}>
              {L('Entre para abrir seu passaporte', 'Sign in to open your passport', 'Entra para abrir tu pasaporte')}
            </button>
          )}
        </div>
        {signedIn && (!milesMode || milesPass || standing) && (
          <div className="passport-status-card">
            {standing && (
              <MultiplayerSeriesStatus
                className="passport-series"
                standing={standing}
                points={table?.caller?.totalPoints ?? null}
                showMovement={false}
              />
            )}
            {milesMode ? milesPass && <PassportMilesStatus pass={milesPass} /> : <>
            <div
              className="passport-stamp-bar"
              role="progressbar"
              aria-label={L('Carimbos da temporada', 'Season stamps', 'Sellos de la temporada')}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={stampShare}
            >
              <span style={{ width: `${stampShare}%` }} />
            </div>
            <div className="passport-status-bottom">
              <span>{stampsReady ? `${fmtNum(totals.stamps)}/${fmtNum(totals.total)}` : `—/${fmtNum(totals.total)}`} {L('carimbos', 'stamps', 'sellos')}</span>
            </div>
            </>}
          </div>
        )}
      </section>

      {achievementHead}

      {milesMode && (
        <>
          <PassportTrail
            marks={passMarks}
            progressMarks={passProgressMarks}
            topLevel={passTopLevel}
            pass={milesPass}
            seasonNumber={seasonNumber}
            isMember={member}
          />
          {milesPass && <PassportMilesGoals pass={milesPass} missingCompetitions={sealMissing} />}
          <PassportMilesRules rules={pass?.rules ?? PASS_RULES} requiredCount={passRequired.length} pass={milesPass} />
          <header className="passport-section-head passport-pages-head">
            <h2 className="passport-section-title">{L('Competições da temporada', 'Season competitions', 'Competiciones de la temporada')}</h2>
            <p className="passport-section-note">
              {stampsReady
                ? L(`${fmtNum(totals.stamps)} de ${fmtNum(totals.total)} carimbos`, `${fmtNum(totals.stamps)} of ${fmtNum(totals.total)} stamps`, `${fmtNum(totals.stamps)} de ${fmtNum(totals.total)} sellos`)
                : L('um carimbo por estilo', 'one stamp per style', 'un sello por estilo')}
            </p>
          </header>
        </>
      )}

      {signedIn && passport.status === 'loading' ? (
        <p className="daily-ranking-note passport-note">{L('Carregando passaporte...', 'Loading passport...', 'Cargando pasaporte...')}</p>
      ) : signedIn && passport.status === 'error' ? (
        <p className="daily-ranking-note passport-note">{L('Passaporte indisponível agora.', 'Passport unavailable right now.', 'Pasaporte no disponible ahora.')}</p>
      ) : (
        <>
        {perks.includes('member') && (
          <p className="passport-legend is-member">
            <span aria-hidden="true">★</span>{' '}
            {pagePerkNote('member')}
          </p>
        )}
        {perks.includes('patron') && (
          <p className="passport-legend is-patron">
            <MembershipBadge tier="patron" className="passport-patron-mark" />{' '}
            {pagePerkNote('patron')}
          </p>
        )}
        <div className="passport-pages">
          {rows.map((row, index) => (
            <PassportPage
              key={row.family}
              row={row}
              page={index + 1}
              perk={perks[index]}
              signedIn={stampsReady}
              seal={milesMode ? passRequired.includes(row.family) : null}
              onPlay={playPage}
            />
          ))}
        </div>
        </>
      )}

      {prize}
      {achievementCollection}

      <div className="passport-mobile-bar">
        <button type="button" className="btn green passport-next" onClick={step}>
          {stepLabel}
        </button>
      </div>
    </main>
  )
}
