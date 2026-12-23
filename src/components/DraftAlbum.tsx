import { useRef, type KeyboardEvent, type ReactNode } from 'react'
import type { Player, Squad } from '../data/types'
import { trackEvent } from '../analytics'
import { useAuth } from '../authContext'
import { memberCallPromise, useMemberCallPrice, type MemberUpsell } from '../memberCallPrice'
import { nativeBillingUnavailable } from '../nativeBillingUnavailable'
import type { DraftState } from '../engine/draft'
import { DRAFT_REROLL_UPSELL_SURFACE, draftFromLabel, draftSectors, draftSlotLabel, noOtherSquadText } from '../draftUi'
import { ovrTier } from '../ovrTier'
import { slotSwapHint, type SlotSwap } from '../slotSwap'
import { L } from '../i18n'
import { squadClubText, squadCuriosityText, squadTitleText } from '../squadText'
// Side effect: the squad loader registers the resolver that tr() needs for a drawn squad's title and
// curiosity, which are references into the loader's language chunks (also inside a saved draft). A
// draft restored after a reload can render this album before anything else has imported the loader:
// tr() then reads the empty placeholders, and a later registration does not re-render the album.
import '../data/squads'
import { StickerCard } from './StickerCard'
import './DraftAlbum.css'

// The shared parts of the draft album (redesign "Direção 1A", design 3D). The XI draft (Draft) and
// the manager-mode roster draft (RosterDraft) render them inside a `.draft-screen` layout.
// The helpers without markup live in src/draftUi.ts.

// Football convention: Pot 1 = the giants (best), Pot 4 = the minnows. The engine counts the pots
// from the weakest (index 0), so the display number is flipped. A phone shows only the number.
const potLabel = (pot: number): { short: string; nickname: string } =>
  pot === 3 ? { short: L('Pote 1', 'Pot 1', 'Bombo 1'), nickname: L('gigantes', 'giants', 'gigantes') }
    : pot === 2 ? { short: L('Pote 2', 'Pot 2', 'Bombo 2'), nickname: L('fortes', 'strong', 'fuertes') }
      : pot === 1 ? { short: L('Pote 3', 'Pot 3', 'Bombo 3'), nickname: L('medianos', 'mid-table', 'medios') }
        : { short: L('Pote 4', 'Pot 4', 'Bombo 4'), nickname: L('zebras', 'minnows', 'equipos chicos') }

interface DraftStatusProps {
  label: string
  done: boolean
  pot?: number // an old saved roster draft has no pot
  stars?: boolean
  rerolls: number
  rerollsTotal: number
  baseRerolls: number
}

/** The pick count, the pot badge and one pip per re-roll. The member's extra re-roll is the yellow pip. */
export function DraftStatus({ label, done, pot, stars = false, rerolls, rerollsTotal, baseRerolls }: DraftStatusProps) {
  const spent = rerollsTotal - rerolls
  const potText = pot === undefined ? null : potLabel(pot)
  return (
    <div className="draft-status">
      <span className="draft-count">{label}</span>
      {!done && (stars
        ? <span className="pot-badge pot-3">⭐ {L('Craques', 'All-stars', 'Estrellas')}</span>
        : potText && (
          <span className={`pot-badge pot-${pot}`}>
            {potText.short}<span className="draft-wide-only"> · {potText.nickname}</span>
          </span>
        ))}
      {!done && rerollsTotal > 0 && (
        <span className="reroll-pips" title={L('Sorteios de elenco restantes', 'Re-rolls left', 'Sorteos restantes')}>
          {Array.from({ length: rerollsTotal }, (_, i) => (
            <span key={i} className={['pip', i >= baseRerolls && 'member', i < spent && 'used'].filter(Boolean).join(' ')} />
          ))}
        </span>
      )}
    </div>
  )
}

interface DraftMemberPerkProps {
  onUpsell?: MemberUpsell
  enabled?: boolean // false where every player has the same re-roll count
}

/** Free players can open the membership offer. Members already have the bonus in their re-roll count. */
export function DraftMemberPerk({ onUpsell, enabled = true }: DraftMemberPerkProps) {
  const { paid } = useAuth()
  // The one price of the membership. Null in the app store builds: they name no web price (store
  // rule), and the offer screen shows the store price.
  const callPrice = useMemberCallPrice()
  const price = callPrice?.label ?? null
  // A phone drops the price from the button (DraftAlbum.css): a button without it promises none.
  const priceRef = useRef<HTMLSpanElement | null>(null)
  if (!enabled || paid) return null
  // Without a handler the click could do nothing, so the offer stays out. So it does in a native
  // bundle without a store, where no membership sells.
  if (!onUpsell || nativeBillingUnavailable()) return null
  return (
    <button
      type="button"
      className="btn draft-perk"
      onClick={() => {
        trackEvent('membership_cta_clicked', { surface: DRAFT_REROLL_UPSELL_SURFACE })
        onUpsell(DRAFT_REROLL_UPSELL_SURFACE, memberCallPromise(callPrice, priceRef.current))
      }}
      title={L('Membros ganham +1 chance de sortear outro elenco em todo draft (e zero anúncios).', 'Members get +1 re-roll every draft (and zero ads).', 'Los miembros reciben +1 sorteo extra en cada draft (y cero anuncios).')}
    >
      <span aria-hidden="true">★</span> {L('+1 sorteio', '+1 re-roll', '+1 sorteo')}
      {price && <> <span ref={priceRef} className="draft-wide-only">· {price}</span></>}
    </button>
  )
}

/** The re-roll button label: "Sortear (2)" on a phone, "Sortear outro elenco (2)" on a wider screen. */
export function DraftRerollLabel({ rerolls }: { rerolls: number }) {
  // English needs no detail: "Re-roll (2)".
  const detail = L('outro elenco', '', 'otro elenco')
  return (
    <>
      {L('Sortear', 'Re-roll', 'Sortear')}
      {detail && <> <span className="draft-wide-only">{detail}</span></>}
      {` (${rerolls})`}
    </>
  )
}

/** Why the re-roll button is off while the player still has re-rolls. A phone shows no `title`. */
export function DraftRerollNotice({ id }: { id: string }) {
  return <p id={id} className="draft-reroll-notice" aria-live="polite">{noOtherSquadText()}</p>
}

interface DraftDockProps {
  count: number
  total: number
  note: string // the average, or a hint before the first pick
  clock?: string | null // a room's draft time left
  notice?: ReactNode // why a button is off
  children: ReactNode // the draft buttons
}

/**
 * The draft buttons with the XI progress. A wide screen shows only the buttons, at the end of the
 * header row. A narrow screen fixes the dock to the bottom edge, with the progress bar on top.
 */
export function DraftDock({ count, total, note, clock = null, notice, children }: DraftDockProps) {
  return (
    <div className="draft-dock">
      <div className="draft-dock-progress">
        <span className="draft-dock-count">{count}/{total}</span>
        <span className="draft-dock-bar" aria-hidden="true">
          <span className="draft-dock-fill" style={{ width: `${Math.min(100, (count / total) * 100)}%` }} />
        </span>
        {clock && <span className="draft-dock-clock">⏱ {clock}</span>}
        <span className="draft-dock-note">{note}</span>
      </div>
      {notice}
      <div className="draft-dock-actions">{children}</div>
    </div>
  )
}

interface DraftAlbumPageProps {
  squad: Squad
  encyclopedia: boolean
  note?: ReactNode // an extra line under the squad story
  isDisabled: (player: Player) => boolean
  onPick: (player: Player) => void
  onSuggestOverall?: (player: Player) => void
  /** The player under the mouse or the keyboard focus, and null when it leaves (a desktop lights his slots). */
  onHover?: (player: Player | null) => void
}

/** The album page of the drawn squad: the club ribbon, the title and one sticker row per sector. */
export function DraftAlbumPage({ squad, encyclopedia, note, isDisabled, onPick, onSuggestOverall, onHover }: DraftAlbumPageProps) {
  const curiosity = squadCuriosityText(squad)
  return (
    <div className="album-page">
      <div
        className="album-ribbon"
        aria-hidden="true"
        style={{
          background: `repeating-linear-gradient(90deg, ${squad.colors.primary} 0 26px, ${squad.colors.secondary} 26px 52px)`,
        }}
      />
      <div className="album-header">
        <div className="album-title">
          <h2>
            {squadClubText(squad)}{squad.year !== 2026 ? <> <span className="album-year">{squad.year}</span></> : null}
          </h2>
          <span className="title-stamp">★ {squadTitleText(squad)}</span>
        </div>
        {curiosity && <p className="trivia">{curiosity}</p>}
        {note && <p className="album-note">{note}</p>}
      </div>
      {draftSectors().map((sector) => {
        const players = squad.players
          .filter((p) => sector.pos.includes(p.pos[0]))
          .sort((a, b) => (encyclopedia ? a.name.localeCompare(b.name) : b.overall - a.overall))
        if (players.length === 0) return null
        return (
          <div key={sector.name} className="sector">
            <h4 className="sector-title">{sector.name}</h4>
            <div className="sticker-grid">
              {players.map((p) => (
                <StickerCard
                  key={p.name}
                  player={p}
                  hidden={encyclopedia}
                  disabled={isDisabled(p)}
                  onClick={() => onPick(p)}
                  onSuggestOverall={onSuggestOverall ? () => onSuggestOverall(p) : undefined}
                  onHover={onHover ? (on) => onHover(on ? p : null) : undefined}
                />
              ))}
            </div>
          </div>
        )
      })}
    </div>
  )
}

interface DraftLineupProps {
  draft: DraftState
  teamName: string
  encyclopedia: boolean
  avgLabel: string | null // the average of the XI so far, when ratings are on view
  // "Drag to swap" on the rows: given only where the rows take the gesture (the drawn draft outside
  // the app shell). Without it the rows are plain text.
  swap?: SlotSwap
  // A move was refused because the trace has no room for another one: the line of the hint says so,
  // even when no row can move.
  swapNotice?: string | null
}

/** The XI being built, one row per slot of the formation: the drawn draft and the free draft share it. */
export function DraftLineup({ draft, teamName, encyclopedia, avgLabel, swap, swapNotice = null }: DraftLineupProps) {
  const rowsCanMove = !!swap && draft.formation.slots.some((_, i) => swap.canMove(i))
  const pickedBySwap = swap && swap.mode === 'tap' && swap.active !== null ? draft.picks[swap.active] : null
  return (
    <aside className="lineup-panel" ref={swap?.containerRef}>
      <h3>
        <span className="team-name">{teamName}</span>
        {avgLabel && <span className="avg">{avgLabel}</span>}
      </h3>
      {draft.formation.slots.map((slot, i) => {
        const p = draft.picks[i]
        const from = p ? draftFromLabel(p.club, p.year) : ''
        const swapProps = swap ? swap.slotProps(i) : null
        const movable = !!swap && swap.canMove(i)
        // The path without a drag: a tap (or Enter / Space) on the player, then on the destination.
        const tappable = movable || (!!swap && swap.mode === 'tap' && swap.targets.includes(i))
        return (
          <div
            key={i}
            className={swapProps ? `slot-row ${swapProps.className}` : 'slot-row'}
            data-swap-slot={swapProps?.['data-swap-slot']}
            {...(swap && tappable ? {
              role: 'button',
              tabIndex: 0,
              'aria-pressed': movable ? swap.mode === 'tap' && swap.active === i : undefined,
              onClick: () => { swap.tap(i) },
              onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
                if (event.key !== 'Enter' && event.key !== ' ') return
                event.preventDefault()
                swap.tap(i)
              },
            } : {})}
          >
            <span className="slot-pos">{draftSlotLabel(slot)}</span>
            {p ? (
              <>
                <span className="slot-name">{p.name}</span>
                <span className="slot-from" title={from}>{from}</span>
                {!encyclopedia && <span className={`slot-rating ${ovrTier(p.overall)}`}>{p.overall}</span>}
              </>
            ) : (
              <span className="slot-name empty">{L('— a contratar —', '— to sign —', '— por fichar —')}</span>
            )}
          </div>
        )
      })}
      {swap && (rowsCanMove || swapNotice) && (
        <p className={swapNotice ? 'lineup-swap-hint is-notice' : 'lineup-swap-hint'} aria-live="polite">
          {swapNotice ?? slotSwapHint(pickedBySwap?.name)}
        </p>
      )}
    </aside>
  )
}
