import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { appTabLabel, useAppShellRail } from '../appShell'
import { fmtNum, L } from '../i18n'
import { dailyRetryCallCopy } from '../membershipCopy'
import {
  AppAvatars, AppChips, AppGroup, AppMark, AppPill, AppRow, AppSection, AppSectionLink, AppSkeleton,
} from '../components/appShell/AppKit'
import { AppDeskAside, AppDeskCols, AppDeskHead } from '../components/appShell/AppDesk'
import { appAvatarInitials } from '../components/appShell/appKitAvatar'
import { MembershipBadge } from '../components/MembershipBadge'
import { OverlaySheet } from '../components/OverlaySheet'
import { normalizeRoomCode } from '../multiplayer'
import { freeDraftName } from '../practiceRun'
import { useQuickPlayLive } from '../quickPlayLaunch'
import { jogarRoomDetail, jogarRoomState, jogarStreakLabel, useJogarRooms, type JogarStreak } from './jogarData'
import './HomeJogar.css'
import './HomeJogarDesk.css'

// The Jogar tab of the app shell (mobile rework, phase 4): another render of the state of the Home.
// The Home keeps the state, the effects and the handlers, and hands them over here; the Home draws
// the root of the page (`app-page jogar-page`) and the setup sheet.
// - On a phone the sections stand one under the other, and the shell draws the masthead above
//   (JogarMasthead).
// - Beside the side rail of a desktop (desktop rework, D3) the same sections stand in two columns,
//   under the head of the page: "Hoje" and "Com os amigos", then "Nova campanha" and the half page.
// Outside the shell the Home renders its own page and nothing of this file.

export interface JogarDaily {
  /** "Desafio do dia #158". */
  kicker: string
  /** "novo em" / "libera em", before the countdown. */
  timerLabel: string
  countdown: ReactNode
  /** The two names of a duel. Null on a day without one, and while the names load. */
  duel: { a: string; b: string } | null
  /** The competition: the title of a day without the names of a duel. */
  competition: string
  namesPending: boolean
  /** The top of the ranking and "N jogaram" arrive after the card. */
  board: 'loading' | 'ready' | 'error'
  played: number | null
  leader: { name: string; points: number } | null
  /** The top 3 of the challenge on view, which the hero card of a desktop lists at its side. */
  top: { name: string; points: number }[]
  streak: JogarStreak
  /** `time`: the extra challenge before its hour. `member`: members only. `soon`: not released. */
  state: 'play' | 'done' | 'member' | 'soon' | 'time'
  /** The extra challenge is on view. */
  extra: boolean
  perfect: boolean
  attemptsUsed: number
  attemptsLine: string
  ownPoints: number | null
  /** A free player who used the attempt: the second one is a member perk. */
  retryOffer: boolean
  /** Why the challenge refused to start, when it did. */
  agendaBlocked: string | null
  /** The setup of the challenge ("Copa do Mundo · Cartola · 4-3-3 · Equilibrado"). */
  setup: ReactNode
  /** The top 3, the full ranking and the details. */
  more: ReactNode
}

// The handlers are props of their own, not fields of the objects above: the React compiler lint
// takes a function inside an object for one that render may call.
interface JogarDailyHandlers {
  onDailyPlay: () => void
  onDailyPreload: () => void
  /** Opens the member offer of a members-only challenge. Absent where no membership sells: the card says whose it is, with no button. */
  onDailyUnlock?: () => void
  onDailyRetryOffer: () => void
  onRanking?: () => void
}

export interface JogarOtherDaily {
  title: string
  detail: string
  state: 'open' | 'done' | 'member' | 'soon' | 'time'
}

export interface JogarCompetition {
  id: string
  name: string
  /** One line under the name, on the cards of a desktop ("36 clubes, fase de liga"). */
  description: string
  member: boolean
  isNew: boolean
  selected: boolean
}

interface HomeJogarProps extends JogarDailyHandlers {
  userId: string | null
  /** The name of the account, for the avatar of the player on a room. */
  playerName: string | null
  daily: JogarDaily
  /** The other challenge of the day (the extra one, or the main one while the extra is on view). */
  otherDaily: JogarOtherDaily | null
  onOtherDaily: () => void
  /** Opens the archive of past Daily Challenges. Without it the row stays out. */
  onDailyArchive?: () => void
  onMultiplayer: (code?: string) => void
  onQuickPlay?: () => void
  save: { competition: string; teamName: string; detail: string } | null
  onContinue: () => void
  competitions: JogarCompetition[]
  onPickCompetition: (id: string) => void
  /** The format on view and the other choices of the setup sheet, as text. */
  campaign: { format: string; options: string }
  onCampaignOptions: () => void
  onCampaignPreload: () => void
  onCampaignStart: () => void
  /** Opens the practice run of the Patrono ("Draft livre (treino)"). Without it the row stays out. */
  onFreeDraft?: () => void
  /** Opens the first local prototype of Manager Career. */
  onCareer?: () => void
  /** What closes the tab: the guides of the site, the notice of a member, the ad. */
  children?: ReactNode
  /** Beside the side rail of a desktop: the edition line under the head of the page. */
  edition?: ReactNode
  /** Beside the side rail: the band between the two rows of the page, and the unit at the right of
      "Nova campanha". The phone has neither. */
  band?: ReactNode
  aside?: ReactNode
}

function Arrow() {
  return <span className="app-btn-arrow" aria-hidden="true">→</span>
}

// The side of the hero card of a desktop: the top 3 of the challenge, and the way to the ranking.
function DailyTop({ daily, onRanking }: { daily: JogarDaily; onRanking?: () => void }) {
  const title = daily.extra ? L('Top 3 do extra', 'Extra top 3', 'Top 3 del extra') : L('Top 3 de hoje', "Today's top 3", 'Top 3 de hoy')
  return (
    <div className="jogar-hero-side">
      <span className="jogar-hero-kicker">{title}</span>
      {daily.board === 'error' ? (
        <p className="jogar-hero-side-note">{L('Ranking indisponível agora.', 'Leaderboard unavailable right now.', 'Ranking no disponible ahora.')}</p>
      ) : daily.board === 'loading' ? (
        // Three rows of the height of the list, so nothing moves when it lands.
        <>
          <span className="app-sr">{L('Carregando ranking...', 'Loading leaderboard...', 'Cargando ranking...')}</span>
          <ol className="jogar-top3" aria-hidden="true">
            {[1, 2, 3].map((rank) => (
              <li key={rank}><span className="jogar-top3-n">{rank}</span><AppSkeleton height={14} className="jogar-top3-sk" /></li>
            ))}
          </ol>
        </>
      ) : daily.top.length === 0 ? (
        <p className="jogar-hero-side-note">{L('Ninguém no ranking ainda.', 'No one is ranked yet.', 'Nadie en el ranking todavía.')}</p>
      ) : (
        <ol className="jogar-top3">
          {daily.top.slice(0, 3).map((row, index) => (
            <li key={index}>
              <span className="jogar-top3-n">{index + 1}</span>
              <span className="jogar-top3-name">{row.name}</span>
              <span className="jogar-top3-pts">{row.points} pts</span>
            </li>
          ))}
        </ol>
      )}
      {onRanking && (
        <button type="button" className="jogar-hero-side-link" onClick={onRanking}>
          {L('Ranking completo', 'Full leaderboard', 'Ranking completo')} <span aria-hidden="true">→</span>
        </button>
      )}
    </div>
  )
}

function DailyHero({ daily, onDailyPlay, onDailyPreload, onDailyUnlock, onDailyRetryOffer, onRanking, desk = false }: { daily: JogarDaily; desk?: boolean } & JogarDailyHandlers) {
  const { state } = daily
  const doneLabel = daily.ownPoints !== null
    ? L(`Você fez ${daily.ownPoints} pts · ver ranking`, `You made ${daily.ownPoints} pts · see the ranking`, `Hiciste ${daily.ownPoints} pts · ver ranking`)
    : daily.perfect
      ? L('Perfeito hoje · ver ranking', 'Perfect today · see the ranking', 'Perfecto hoy · ver ranking')
      : daily.extra
        ? L('Extra feito · ver ranking', 'Extra done · see the ranking', 'Extra hecho · ver ranking')
        : L('Feito hoje · ver ranking', 'Done today · see the ranking', 'Hecho hoy · ver ranking')
  const doneNote = daily.perfect
    ? daily.extra
      ? L('extra perfeito — volta às 12h', 'perfect extra — come back at 12:00', 'extra perfecto — vuelve a las 12h')
      : L('perfeito hoje — volta amanhã', 'perfect today — come back tomorrow', 'perfecto hoy — vuelve mañana')
    : daily.extra
      ? L('extra feito — volta às 12h', 'extra done — come back at 12:00', 'extra hecho — vuelve a las 12h')
      : L('feito hoje — volta amanhã', 'done today — come back tomorrow', 'hecho hoy — vuelve mañana')
  const body = (
    <DailyHeroBody
      daily={daily}
      desk={desk}
      doneLabel={doneLabel}
      doneNote={doneNote}
      onDailyPlay={onDailyPlay}
      onDailyPreload={onDailyPreload}
      onDailyUnlock={onDailyUnlock}
      onDailyRetryOffer={onDailyRetryOffer}
      onRanking={onRanking}
    />
  )
  return (
    <section
      id="home-daily"
      tabIndex={-1}
      className={`jogar-hero${desk ? ' is-desk' : ''}${state === 'done' ? ' is-done' : ''}${state === 'play' ? '' : ' is-closed'}`}
      aria-labelledby="home-daily-title"
    >
      {desk ? (
        <>
          <div className="jogar-hero-main">{body}</div>
          <DailyTop daily={daily} onRanking={onRanking} />
        </>
      ) : body}
    </section>
  )
}

function DailyHeroBody({ daily, onDailyPlay, onDailyPreload, onDailyUnlock, onDailyRetryOffer, onRanking, desk, doneLabel, doneNote }: { daily: JogarDaily; desk: boolean; doneLabel: string; doneNote: string } & JogarDailyHandlers) {
  const { state } = daily
  return (
    <>
      <div className="jogar-hero-top">
        <span className="jogar-hero-kicker">{daily.kicker}</span>
        <span className="jogar-hero-timer">{daily.timerLabel} <b>{daily.countdown}</b></span>
      </div>

      <h3 id="home-daily-title" className="jogar-hero-duel">
        {daily.duel ? (
          <>{daily.duel.a} <em>×</em> {daily.duel.b}</>
        ) : daily.namesPending ? (
          <>
            {/* Read out while the names are on their way. */}
            <span className="app-sr">{daily.competition}</span>
            <span className="jogar-hero-pending" aria-hidden="true"><i /> <em>×</em> <i /></span>
          </>
        ) : daily.competition}
      </h3>

      {/* One line, always there: what arrives later never moves the button. */}
      {desk ? (
        // A desktop: the leader is the first of the top 3 at the side, and the side says when the
        // ranking is loading or failed.
        <>
          <p className="jogar-hero-meta">
            <span className="jogar-hero-leader">{L('Mesmo sorteio pra todo mundo', 'Same draw for everyone', 'El mismo sorteo para todos')}</span>
            {daily.board === 'ready' && daily.played !== null && (
              <span>{L(`${fmtNum(daily.played)} jogaram hoje`, `${fmtNum(daily.played)} played today`, `${fmtNum(daily.played)} jugaron hoy`)}</span>
            )}
          </p>
          <p className="jogar-hero-setup">{daily.setup}</p>
        </>
      ) : (
      <p className="jogar-hero-meta" aria-busy={daily.board === 'loading' || undefined}>
        {daily.board === 'loading' ? (
          <span className="app-sr">{L('Carregando ranking...', 'Loading leaderboard...', 'Cargando ranking...')}</span>
        ) : daily.board === 'error' ? (
          <span>{L('Ranking indisponível agora.', 'Leaderboard unavailable right now.', 'Ranking no disponible ahora.')}</span>
        ) : (
          <>
            {daily.played !== null && (
              <span>{L(`${fmtNum(daily.played)} jogaram`, `${fmtNum(daily.played)} played`, `${fmtNum(daily.played)} jugaron`)}</span>
            )}
            {daily.leader ? (
              <span className="jogar-hero-leader">
                {L('Líder', 'Leader', 'Líder')}: {daily.leader.name} · {daily.leader.points} pts
              </span>
            ) : (
              <span className="jogar-hero-leader">{L('Ninguém no ranking ainda.', 'No one is ranked yet.', 'Nadie en el ranking todavía.')}</span>
            )}
          </>
        )}
      </p>
      )}


      <div
        className="jogar-streak"
        role="img"
        aria-label={L(
          `Sequência no Desafio: ${jogarStreakLabel(daily.streak.length)}`,
          `Challenge streak: ${jogarStreakLabel(daily.streak.length)}`,
          `Racha en el Desafío: ${jogarStreakLabel(daily.streak.length)}`,
        )}
      >
        <span className="jogar-streak-days" aria-hidden="true">
          {daily.streak.days.map((day, index) => <span key={index} data-state={day.state}>{day.label}</span>)}
        </span>
        <b aria-hidden="true">{jogarStreakLabel(daily.streak.length)}</b>
      </div>

      <div className="jogar-hero-action">
        {state === 'time' ? (
          <p className="jogar-hero-status">🔒 {L('Libera às 12h de Brasília', 'Unlocks at 12:00 Brasília', 'Se abre a las 12h de Brasilia')}</p>
        ) : state === 'soon' ? (
          <p className="jogar-hero-status">{L('Em breve', 'Coming soon', 'Próximamente')}</p>
        ) : state === 'member' ? (
          onDailyUnlock ? (
            <button type="button" className="app-btn" onClick={onDailyUnlock}>
              ★ {L('Liberar desafio', 'Unlock challenge', 'Liberar desafío')} <Arrow />
            </button>
          ) : (
            <p className="jogar-hero-status">★ {L('Só pra membros', 'Members only', 'Solo para miembros')}</p>
          )
        ) : state === 'done' ? (
          onRanking ? (
            <button type="button" className="app-btn" onClick={onRanking}>{doneLabel} <Arrow /></button>
          ) : (
            <p className="jogar-hero-status">✓ {doneNote}</p>
          )
        ) : (
          <button type="button" className="app-btn" onPointerEnter={onDailyPreload} onFocus={onDailyPreload} onClick={onDailyPlay}>
            {daily.attemptsUsed > 0
              ? L('Jogar de novo', 'Play again', 'Jugar de nuevo')
              : L('Jogar o Desafio', 'Play the Challenge', 'Jugar el Desafío')} <Arrow />
          </button>
        )}

        {state === 'play' && <p className="jogar-hero-note">{daily.attemptsLine}</p>}
        {state === 'done' && onRanking && <p className="jogar-hero-note">✓ {doneNote}</p>}
        {state === 'member' && (
          <p className="jogar-hero-note">
            {L(
              'Temporadas completas são exclusivas pra membros.',
              'Complete seasons are exclusive to members.',
              'Las temporadas completas son exclusivas para miembros.',
            )}
          </p>
        )}
        {state === 'done' && daily.retryOffer && (
          // A free player who used the attempt meets the second-attempt offer here.
          <button type="button" className="jogar-hero-retry" onClick={onDailyRetryOffer}>
            <span className="jogar-hero-retry-title"><span aria-hidden="true">★ </span>{L('2ª tentativa', '2nd attempt', '2º intento')}</span>
            <span className="jogar-hero-retry-sub">
              {dailyRetryCallCopy()}
            </span>
          </button>
        )}
        {daily.agendaBlocked && <p className="jogar-hero-note" role="alert">{daily.agendaBlocked}</p>}
      </div>
    </>
  )
}

function otherDailyPill(state: JogarOtherDaily['state']): ReactNode {
  switch (state) {
    case 'time': return <AppPill kind="soft">🔒 {L('12h', '12:00', '12h')}</AppPill>
    case 'member': return <AppPill kind="member">★ {L('membro', 'member', 'miembro')}</AppPill>
    case 'soon': return <AppPill kind="soft">{L('em breve', 'soon', 'pronto')}</AppPill>
    case 'done': return <AppPill kind="soft">✓ {L('feito', 'done', 'hecho')}</AppPill>
    case 'open': return null
  }
}

// The form of the code sheet. The sheet mounts it only while open, so the code typed lives as long
// as one opening: sent or left behind, the next opening starts empty.
function RoomCodeForm({ titleId, onClose, onJoin }: { titleId: string; onClose: () => void; onJoin: (code?: string) => void }) {
  const [code, setCode] = useState('')
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const clean = normalizeRoomCode(code)
    onClose()
    // Without a code the lobby opens, as the code field of the Home does on the site.
    onJoin(clean || undefined)
  }
  return (
    <form className="jogar-code-form" onSubmit={submit}>
      <h2 id={titleId}>{L('Entrar com um código', 'Join with a code', 'Entrar con un código')}</h2>
      <p>{L('Quem criou a sala tem o código dela.', 'Whoever created the room has its code.', 'Quien creó la sala tiene su código.')}</p>
      <input
        value={code}
        onChange={(event) => setCode(normalizeRoomCode(event.target.value))}
        placeholder={L('CÓDIGO', 'CODE', 'CÓDIGO')}
        aria-label={L('Código da sala', 'Room code', 'Código de la sala')}
        autoCapitalize="characters"
        autoComplete="off"
        spellCheck={false}
        maxLength={8}
      />
      <button type="submit" className="app-btn is-green">{L('Entrar na sala', 'Join the room', 'Entrar a la sala')} <Arrow /></button>
      <button type="button" className="app-btn is-plain" onClick={onClose}>{L('Agora não', 'Not now', 'Ahora no')}</button>
    </form>
  )
}

/** "Tenho um código": the code of a room, then the lobby joins it. */
function RoomCodeSheet({ open, onClose, onJoin }: { open: boolean; onClose: () => void; onJoin: (code?: string) => void }) {
  const titleId = useId()
  return (
    <OverlaySheet open={open} onClose={onClose} desktop="modal" labelledBy={titleId} className="jogar-code-sheet">
      {open && <RoomCodeForm titleId={titleId} onClose={onClose} onJoin={onJoin} />}
    </OverlaySheet>
  )
}

function Friends({ userId, playerName, onMultiplayer, onQuickPlay }: Pick<HomeJogarProps, 'userId' | 'playerName' | 'onMultiplayer' | 'onQuickPlay'>) {
  const rooms = useJogarRooms(userId).slice(0, 2)
  const quickPlay = useQuickPlayLive() && !!onQuickPlay
  const [codeOpen, setCodeOpen] = useState(false)
  const actions = (
    <div className="app-btn-pair">
      <button type="button" className="app-btn is-small is-green" onClick={() => onMultiplayer()}>{L('Criar sala', 'Create room', 'Crear sala')}</button>
      <button type="button" className="app-btn is-small is-ghost" onClick={() => setCodeOpen(true)}>{L('Tenho um código', 'I have a code', 'Tengo un código')}</button>
    </div>
  )
  return (
    <AppSection
      title={L('Com os amigos', 'With friends', 'Con los amigos')}
      titleId="jogar-friends-title"
      action={<AppSectionLink onClick={() => onMultiplayer()}>{L('Ver salas', 'See rooms', 'Ver salas')}</AppSectionLink>}
    >
      {rooms.length > 0 || quickPlay ? (
        <AppGroup>
          {rooms.map((room) => {
            const state = jogarRoomState(room.status)
            return (
              <AppRow
                key={room.code}
                leading={<AppAvatars names={[playerName?.trim() || room.code]} />}
                title={L(`Sala ${room.code}`, `Room ${room.code}`, `Sala ${room.code}`)}
                sub={jogarRoomDetail(room)}
                trailing={state && <AppPill kind={state.kind}>{state.label}</AppPill>}
                onClick={() => onMultiplayer(room.code)}
              />
            )
          })}
          {quickPlay && (
            // "Jogar agora": one queue for everyone, the server picks the competition.
            <AppRow
              leading={<AppMark tone="red">▶</AppMark>}
              title={L('Jogar agora', 'Play now', 'Jugar ahora')}
              sub={L('Uma fila só: o servidor escolhe a competição.', 'One queue: the server picks the competition.', 'Una sola fila: el servidor elige la competición.')}
              onClick={() => onQuickPlay?.()}
            />
          )}
          <div className="jogar-friends-actions">{actions}</div>
        </AppGroup>
      ) : actions}
      <RoomCodeSheet open={codeOpen} onClose={() => setCodeOpen(false)} onJoin={onMultiplayer} />
    </AppSection>
  )
}

function CompetitionMarks({ item }: { item: JogarCompetition }) {
  if (!item.member && !item.isNew) return null
  return (
    <>
      {item.member && (
        <span className="jogar-chip-star">
          <span aria-hidden="true">★</span>
          <span className="app-sr">{L(' · vantagem de membro', ' · member perk', ' · ventaja de miembro')}</span>
        </span>
      )}
      {item.isNew && <span className="jogar-chip-new">{L('novo', 'new', 'nuevo')}</span>}
    </>
  )
}

// A desktop: the competitions as a grid of cards, the name and one line under it.
function CompetitionCards({ competitions, onPickCompetition }: Pick<HomeJogarProps, 'competitions' | 'onPickCompetition'>) {
  return (
    <div className="jogar-comp-grid" role="group" aria-label={L('Competição', 'Competition', 'Competición')}>
      {competitions.map((item) => (
        <button
          key={item.id}
          type="button"
          className="jogar-comp-card"
          data-competition={item.id}
          aria-pressed={item.selected}
          onClick={() => onPickCompetition(item.id)}
        >
          <span className="jogar-comp-name">
            <span>{item.name}</span>
            <span className="jogar-comp-marks"><CompetitionMarks item={item} /></span>
          </span>
          <span className="jogar-comp-desc">{item.description}</span>
        </button>
      ))}
    </div>
  )
}

export function HomeCareerEntry({ onClick, shell = false }: { onClick: () => void; shell?: boolean }) {
  const title = L('Carreira de técnico', 'Manager career', 'Carrera de entrenador')
  if (shell) {
    return (
      <AppGroup className="jogar-career-entry">
        <AppRow
          title={title}
          sub={L('Crie uma carreira e acompanhe uma temporada por vez', 'Create a career and play one season at a time', 'Crea una carrera y juega una temporada a la vez')}
          onClick={onClick}
        />
      </AppGroup>
    )
  }
  return (
    <button type="button" className="btn ghost" onClick={onClick}>
      {title} <span aria-hidden="true">→</span>
    </button>
  )
}

function NewCampaign({
  competitions, onPickCompetition, campaign, onCampaignOptions, onCampaignPreload, onCampaignStart, onFreeDraft, onCareer, minor, desk = false,
}: Pick<HomeJogarProps, 'competitions' | 'onPickCompetition' | 'campaign' | 'onCampaignOptions' | 'onCampaignPreload' | 'onCampaignStart' | 'onFreeDraft' | 'onCareer'> & { minor: boolean; desk?: boolean }) {
  const chipsRef = useRef<HTMLDivElement | null>(null)
  const selected = competitions.find((item) => item.selected)?.id ?? ''
  // The chosen competition starts in view. Only the row of chips moves, never the page.
  useEffect(() => {
    const row = chipsRef.current?.querySelector<HTMLElement>('.app-chips')
    const chip = row?.querySelector<HTMLElement>('[aria-pressed="true"]')
    if (!row || !chip) return
    const left = chip.offsetLeft - row.offsetLeft
    if (left < row.scrollLeft || left + chip.offsetWidth > row.scrollLeft + row.clientWidth) row.scrollLeft = Math.max(0, left - 16)
  }, [selected])
  const options = (
    <AppGroup className="jogar-campaign-options">
      <AppRow
        title={campaign.format}
        sub={campaign.options}
        trailing={<span className="jogar-campaign-edit">{L('Opções', 'Options', 'Opciones')}</span>}
        onClick={onCampaignOptions}
      />
    </AppGroup>
  )
  const start = (
    <button
      type="button"
      className={`app-btn is-green jogar-campaign-start${desk ? ' is-auto' : ''}`}
      onPointerEnter={onCampaignPreload}
      onFocus={onCampaignPreload}
      onClick={onCampaignStart}
    >
      {L('Rolar o sorteio', 'Roll the draft', 'Tirar el sorteo')} <Arrow />
    </button>
  )
  // The practice run of the Patrono: the same row for every account, and what it opens decides by
  // the plan (FreeDraftEntry), so nothing moves when the account lands.
  const freeDraft = onFreeDraft && (
    <AppGroup className="jogar-free-draft">
      <AppRow
        title={freeDraftName()}
        sub={L('monte qualquer time, sem sorteio', 'build any team, no draw', 'arma cualquier equipo, sin sorteo')}
        trailing={<MembershipBadge tier="patron" />}
        onClick={onFreeDraft}
      />
    </AppGroup>
  )
  return (
    <div id="campeonatos" tabIndex={-1} className={`jogar-anchor${minor ? ' is-minor' : ''}`}>
      <AppSection
        title={L('Nova campanha', 'New campaign', 'Nueva campaña')}
        titleId="jogar-new-title"
        minor={minor}
        action={desk ? <span className="jogar-section-note">{L('escolha o campeonato', 'pick the competition', 'elige el campeonato')}</span> : undefined}
      >
        {desk ? (
          <>
            <CompetitionCards competitions={competitions} onPickCompetition={onPickCompetition} />
            {/* The setup of the campaign and its button, in one card under the grid. */}
            <div className="jogar-campaign-bar">
              {options}
              {start}
            </div>
            {freeDraft}
            {onCareer && <HomeCareerEntry onClick={onCareer} shell />}
          </>
        ) : (
          <>
            <div ref={chipsRef}>
              <AppChips
                ariaLabel={L('Competição', 'Competition', 'Competición')}
                value={selected}
                onChange={onPickCompetition}
                options={competitions.map((item) => ({
                  key: item.id,
                  label: item.name,
                  mark: item.member || item.isNew ? <CompetitionMarks item={item} /> : undefined,
                }))}
              />
            </div>
            {options}
            {start}
            {freeDraft}
            {onCareer && <HomeCareerEntry onClick={onCareer} shell />}
          </>
        )}
      </AppSection>
    </div>
  )
}

export function HomeJogar({
  onDailyArchive,
  userId, playerName, daily, onDailyPlay, onDailyPreload, onDailyUnlock, onDailyRetryOffer, onRanking, otherDaily, onOtherDaily, onMultiplayer, onQuickPlay, save, onContinue, competitions, onPickCompetition, campaign,
  onCampaignOptions, onCampaignPreload, onCampaignStart, onFreeDraft, onCareer, children, edition, band, aside,
}: HomeJogarProps) {
  const [moreOpen, setMoreOpen] = useState(false)
  // Beside the side rail of a desktop: the same sections, in two columns.
  const desk = useAppShellRail()
  const today = (
    <AppSection title={L('Hoje', 'Today', 'Hoy')} titleId="jogar-today-title">
      <DailyHero
        daily={daily}
        desk={desk}
        onDailyPlay={onDailyPlay}
        onDailyPreload={onDailyPreload}
        onDailyUnlock={onDailyUnlock}
        onDailyRetryOffer={onDailyRetryOffer}
        onRanking={onRanking}
      />
      <AppGroup className={`jogar-daily-rows${desk && otherDaily ? ' is-pair' : ''}`}>
        {otherDaily && (
          <AppRow title={otherDaily.title} sub={otherDaily.detail} trailing={otherDailyPill(otherDaily.state)} onClick={onOtherDaily} />
        )}
        <AppRow
          className={`jogar-more-toggle${moreOpen ? ' is-open' : ''}`}
          title={desk
            ? L('Ranking completo e como funciona', 'Full leaderboard and how it works', 'Ranking completo y cómo funciona')
            : L('Top 3, ranking e como funciona', 'Top 3, leaderboard and how it works', 'Top 3, ranking y cómo funciona')}
          // A desktop prints the setup in the hero card, and the row keeps one line.
          sub={desk ? undefined : daily.setup}
          expanded={moreOpen}
          controls="jogar-daily-more"
          onClick={() => setMoreOpen((open) => !open)}
        />
        <div id="jogar-daily-more" className="jogar-daily-more" hidden={!moreOpen}>
          {moreOpen && daily.more}
        </div>
      </AppGroup>
      {/* The archive of past Dailies, a Patrono perk: the same row for every account, so nothing
          moves when the account lands. The screen holds the lock and the call for the tier. */}
      {onDailyArchive && (
        <AppGroup className="jogar-daily-archive">
          <AppRow
            title={L('Arquivo de Desafios', 'Challenge archive', 'Archivo de Desafíos')}
            sub={L('jogue os Desafios antigos, sem ranking', 'play the past Challenges, no ranking', 'juega los Desafíos anteriores, sin ranking')}
            trailing={<MembershipBadge tier="patron" />}
            onClick={onDailyArchive}
          />
        </AppGroup>
      )}
    </AppSection>
  )
  const friends = <Friends userId={userId} playerName={playerName} onMultiplayer={onMultiplayer} onQuickPlay={onQuickPlay} />
  const saved = save && (
    <AppSection title={L('Sua campanha', 'Your campaign', 'Tu campaña')} titleId="jogar-campaign-title">
      <AppGroup>
        <AppRow
          leading={<AppMark tone="blue">{appAvatarInitials(save.competition)}</AppMark>}
          title={save.competition}
          sub={`${save.teamName} · ${save.detail}`}
          trailing={desk ? <span className="jogar-continue" aria-hidden="true">{L('Continuar', 'Continue', 'Continuar')}</span> : undefined}
          ariaLabel={L(
            `Continuar: ${save.competition} · ${save.teamName} · ${save.detail}`,
            `Continue: ${save.competition} · ${save.teamName} · ${save.detail}`,
            `Continuar: ${save.competition} · ${save.teamName} · ${save.detail}`,
          )}
          onClick={onContinue}
        />
      </AppGroup>
    </AppSection>
  )
  const newCampaign = (
    <NewCampaign
      competitions={competitions}
      onPickCompetition={onPickCompetition}
      campaign={campaign}
      onCampaignOptions={onCampaignOptions}
      onCampaignPreload={onCampaignPreload}
      onCampaignStart={onCampaignStart}
      onFreeDraft={onFreeDraft}
      onCareer={onCareer}
      minor={!!save}
      desk={desk}
    />
  )

  if (desk) {
    return (
      <>
        <AppDeskHead title={appTabLabel('play')} edition={edition} />
        <AppDeskCols className="jogar-desk-top">
          {today}
          <AppDeskAside ariaLabel={L('Com os amigos', 'With friends', 'Con los amigos')}>{friends}</AppDeskAside>
        </AppDeskCols>
        {band}
        <AppDeskCols className="jogar-desk-lower" single={!aside}>
          <div className="jogar-desk-main">
            {saved}
            {newCampaign}
          </div>
          {aside && <AppDeskAside className="jogar-desk-ad">{aside}</AppDeskAside>}
        </AppDeskCols>
        <div className="jogar-tail">{children}</div>
      </>
    )
  }

  return (
    <>
      {today}
      {friends}
      {saved}
      {newCampaign}
      <div className="jogar-tail">{children}</div>
    </>
  )
}
