import { useId, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Player, Squad } from '../data/types'
import {
  eligibleSlotsFor, isDraftDone, reroll, pickPlayer, type DraftState, type PickedPlayer,
} from '../engine/draft'
import { L } from '../i18n'
import { DialogOverlay } from '../components/DialogOverlay'
import { DraftAlbumPage, DraftDock, DraftLineup, DraftMemberPerk, DraftRerollLabel, DraftRerollNotice, DraftStatus } from '../components/DraftAlbum'
import { baseRerollCount, draftAverage, draftSlotLabel, noOtherSquadText, useMemberRerollGrant, useShowLineupWhenDone } from '../draftUi'
import { trackEvent } from '../analytics'
import { useNativeBackHandler } from '../nativeBack'
import type { DailyTraceStage } from '../dailyLeaderboard'
import { AD_SIZES, AD_SLOTS } from '../ads'
import { PaperInsert } from '../components/PaperInsert'
import type { MemberUpsell } from '../memberCallPrice'
import { useAppShell, useAppShellRail, useShellPageUnits } from '../appShell'
import { AppBottomBar } from '../components/appShell/AppBottomBar'
import { OverlaySheet } from '../components/OverlaySheet'
import { PitchMap } from '../components/PitchMap'
import { haptic } from '../haptics'
import { draftSwapTable, swapDraftSlots } from '../pitchSwap'
import { trackSheetOpen } from '../shellEvents'
import { useSlotSwap } from '../slotSwap'
import { DraftCoach } from '../components/onboarding/DraftCoach'
import { draftCoachTip, type DraftCoachTip } from '../components/onboarding/draftCoachTip'
import { trackOnboardingStep } from '../shellEvents'
import './DraftShell.css'

const NO_SWAP_TARGETS: readonly (readonly number[])[] = []
const NO_SLOTS: readonly number[] = []

interface Props {
  draft: DraftState
  teamName: string
  encyclopedia: boolean
  onChange: (d: DraftState) => void
  onDone: (d?: DraftState) => void
  onUpsell?: MemberUpsell // opens the member offer (App's openBenefitsScreen)
  clock?: string | null // a room's draft time left ("2:10"); the phone dock keeps it in view
  disableMemberBonus?: boolean // competitive rooms keep the same reroll budget for everyone
  autoDoneOnComplete?: boolean // rooms can confirm immediately after the 11th pick
  // "Drag to swap": a signed player moves to another slot he can hold. Where a server replays the
  // draft (a Daily run, a room) every move is an op of the trace (`onTraceSwap`).
  allowSwap?: boolean
  // The trace has no room for another move (src/draftTraceSwaps.ts). The gesture stays as it is,
  // so the player is never left with a slot that stopped answering: the move is refused when it is
  // made, nothing changes, nothing goes to the trace, and the line of the hint says why.
  swapLimitReached?: boolean
  // The draft is drawn inside a dialog (the World Cup call-up of a long season): it keeps the dock
  // and its own dialog in the app shell too. A tray fixed to the screen belongs to a page.
  inDialog?: boolean
  // Beside the side rail the pitch card and the ad are one side column (`draft-side`). A screen
  // that hosts the draft under a head of its own (a room) gives a node of its side column here,
  // and the draft draws that column in it, from the top of the page: under the head the pitch
  // would start in the strip of the anchor ad. `null` is a host that is not on the page yet.
  sideHost?: HTMLElement | null
  // The ad of the draft is in another place beside the rail (the side column) than on the site
  // (after the line-up), so a window that crosses 1024px mounts it again, a new request each time.
  // The unit is of the page that mounted it (`useShellPageUnits`). A host that mounts the whole
  // draft again at a crossing (a room, at 640px too) keeps that rule itself and gives the answer here.
  adUnits?: boolean
  traceStage?: DailyTraceStage
  onTraceReroll?: (stage: DailyTraceStage) => void
  onTracePick?: (playerIndex: number, slotIndex: number, stage: DailyTraceStage) => void
  onTraceSwap?: (fromSlot: number, toSlot: number, stage: DailyTraceStage) => void
  onSuggestPlayerOverall?: (player: Player, squad: Squad) => void
  // The guided Daily of the first open (onboarding_v1): three tips, the duel, the first signing and
  // the team being built.
  coach?: boolean
}

export function Draft({
  draft,
  teamName,
  encyclopedia,
  onChange,
  onDone,
  onUpsell,
  clock = null,
  disableMemberBonus = false,
  autoDoneOnComplete = false,
  allowSwap = false,
  swapLimitReached = false,
  inDialog = false,
  sideHost,
  adUnits,
  traceStage = 'draft',
  onTraceReroll,
  onTracePick,
  onTraceSwap,
  onSuggestPlayerOverall,
  coach = false,
}: Props) {
  // In the app shell the XI is a pitch map in a tray fixed to the bottom, and the position choice
  // is a sheet. Outside it the screen is the page with the dock and the dialog.
  const appShell = useAppShell()
  const shell = appShell && !inDialog
  // Beside the side rail of a desktop the tray is a card in a column of its own, at the right of
  // the album, and the pitch is always open: the mouse lights the slots of the sticker it is on.
  const rail = useAppShellRail() && shell
  // The draft keeps the rule of its unit when no host does: only across 1024px, since the phone
  // shell leaves the unit where the site has it. In a dialog the unit has one place at every width,
  // so there is nothing to keep.
  const ownAdUnits = useShellPageUnits(adUnits === undefined && !inDialog, 'rail')
  const showAd = adUnits ?? ownAdUnits
  const [hovered, setHovered] = useState<Player | null>(null)
  const [choosing, setChoosing] = useState<Player | null>(null)
  useNativeBackHandler(choosing !== null, () => setChoosing(null))
  // The tray: the pitch can be folded away, and the slot signed last pops once.
  const [trayOpen, setTrayOpen] = useState(true)
  const [freshSlot, setFreshSlot] = useState<number | null>(null)
  const trayPitchId = useId()
  const positionTitleId = useId()
  // Where each signed player may go, worked out once per state of the draft: every slot asks
  // several times in a render. A draft with the swap off asks nothing.
  const swapTargets = useMemo(() => (allowSwap ? draftSwapTable(draft) : NO_SWAP_TARGETS), [allowSwap, draft])
  // A move was refused for the limit of the trace: the line of the hint says so from then on. The
  // limit never comes back within a draft; a screen that gets another draft starts without it.
  const [swapRefused, setSwapRefused] = useState(false)
  if (swapRefused && !swapLimitReached) setSwapRefused(false)
  const swapNotice = swapRefused && swapLimitReached
    ? L('Limite de trocas de posição atingido.', 'Position swap limit reached.', 'Límite de cambios de posición alcanzado.')
    : null
  // A move changes the picks only. It goes to the trace as its own op, and only when the draft
  // took it: the server replays the trace with the same rule and refuses a move it would not offer.
  const swap = useSlotSwap({
    targetsFor: (from) => swapTargets[from] ?? NO_SLOTS,
    onSwap: (from, to) => {
      if (swapLimitReached) {
        setSwapRefused(true)
        return false
      }
      const next = swapDraftSlots(draft, from, to)
      if (next === draft) return
      setFreshSlot(null)
      onTraceSwap?.(from, to, traceStage)
      onChange(next)
    },
    enabled: allowSwap,
  })
  // The tips of the guided Daily: the one of this step of the draft, until the player hides it.
  const [coachHidden, setCoachHidden] = useState<ReadonlySet<DraftCoachTip>>(() => new Set())
  const coachTip = coach ? draftCoachTip(draft, coachHidden) : null
  const hideCoachTip = (tip: DraftCoachTip) => setCoachHidden((hidden) => new Set(hidden).add(tip))
  // Becoming a member mid-draft grants the member's extra re-roll on the spot.
  useMemberRerollGrant(draft, onChange, encyclopedia, !disableMemberBonus)

  // The engine gives the same draft back when the pot has no other squad. That is no re-roll: the
  // server counts the ones in the trace, so it must not go there.
  const rerolled = useMemo(() => reroll(draft), [draft])
  const canReroll = rerolled !== draft
  const doReroll = () => {
    if (!canReroll) return
    onTraceReroll?.(traceStage)
    onChange(rerolled)
  }
  const done = isDraftDone(draft)
  const noOtherSquad = !done && draft.rerolls > 0 && !canReroll
  const rerollNoticeId = useId()
  // A room confirms the XI on the last pick and leaves this screen: nothing to show there.
  const screenRef = useShowLineupWhenDone(done && !autoDoneOnComplete)
  const picked = draft.picks.filter((p): p is PickedPlayer => p !== null)
  const slotCount = draft.formation.slots.length
  const pickNumber = picked.length + 1
  const squad = draft.current
  const avgRating = draftAverage(draft.picks)
  const avgLabel = avgRating !== null && !encyclopedia ? `${L('média', 'avg', 'prom')} ${avgRating}` : null

  // Commit a pick (no player name sent — just the pick position in the draft).
  const commitPick = (next: DraftState, player: Player, slotIndex: number) => {
    trackEvent('draft_pick', { round: pickNumber })
    const playerIndex = draft.current.players.indexOf(player)
    if (playerIndex >= 0) onTracePick?.(playerIndex, slotIndex, traceStage)
    if (coach) {
      const step = draftCoachTip(draft, new Set())
      if (step === 'duel') trackOnboardingStep('duel', 'done')
      else if (step === 'sign') trackOnboardingStep('first_signing', 'done')
    }
    // The app shell answers every signing with a tap of the phone.
    if (appShell) haptic('sign')
    if (shell) setFreshSlot(slotIndex)
    onChange(next)
    if (autoDoneOnComplete && isDraftDone(next)) onDone(next)
  }

  const handlePick = (player: Player) => {
    const slots = eligibleSlotsFor(player, draft)
    if (slots.length === 0) return
    if (slots.length === 1) {
      commitPick(pickPlayer(draft, player, slots[0]), player, slots[0])
    } else {
      if (shell) trackSheetOpen('draft_position', 'draft')
      setChoosing(player)
    }
  }

  const rerollButton = (
    <button
      type="button"
      className="btn red draft-reroll"
      disabled={!canReroll}
      onClick={doReroll}
      aria-describedby={noOtherSquad ? rerollNoticeId : undefined}
      title={noOtherSquad ? noOtherSquadText() : L('Não curtiu o elenco sorteado? Sorteie outro elenco.', 'Don\'t fancy the drawn squad? Re-roll for another.', '¿No te gustó el plantel sorteado? Sortea otro elenco.')}
    >
      <DraftRerollLabel rerolls={draft.rerolls} />
    </button>
  )
  const rerollNotice = noOtherSquad && <DraftRerollNotice id={rerollNoticeId} />
  const memberPerk = <DraftMemberPerk onUpsell={onUpsell} enabled={!disableMemberBonus} />
  const startButton = done && !autoDoneOnComplete && (
    <button type="button" className="btn green draft-start" onClick={() => onDone(draft)}>
      {L('Começar o campeonato →', 'Start the season →', 'Empezar el torneo →')}
    </button>
  )
  const positionQuestion = choosing
    ? L(`${choosing.name} joga onde?`, `Where does ${choosing.name} play?`, `¿Dónde juega ${choosing.name}?`)
    : ''
  // One button per slot that takes the player. `className` is the look of the place it is drawn in.
  const positionButtons = (className: string) => choosing && eligibleSlotsFor(choosing, draft).map((i) => (
    <button
      key={i}
      className={className}
      onClick={() => {
        commitPick(pickPlayer(draft, choosing, i), choosing, i)
        setChoosing(null)
      }}
    >
      {draftSlotLabel(draft.formation.slots[i])}
    </button>
  ))

  // Outside the shell the rows of the line-up take the swap gesture; in it the pitch of the tray does.
  const rowSwap = !shell && swap.enabled
  // The slots the player under the mouse may take. A sticker that is gone (signed, a new draw)
  // lights nothing.
  const litSlots = rail && hovered && squad.players.includes(hovered) ? eligibleSlotsFor(hovered, draft) : NO_SLOTS
  const pitchOpen = trayOpen || rail

  // Keep the double top margin from .insert-draft: it prevents accidental ad clicks next to the
  // tappable pick grid, the line-up and the pitch card, and must not be reduced.
  const adInsert = showAd && (
    <PaperInsert
      slot={AD_SLOTS.draft}
      format="rectangle"
      size={AD_SIZES.draft}
      className="insert-draft"
      label={L('Publicidade', 'Advertisement', 'Publicidad')}
    />
  )
  const tray = shell && (
    <AppBottomBar className="draft-tray" ariaLabel={L('Meu time', 'My team', 'Mi equipo')}>
      <div className="draft-tray-head">
        <span className="draft-tray-count">{picked.length}/{slotCount}</span>
        <span className="draft-tray-team">{teamName}</span>
        <span className="draft-tray-meta">
          {avgLabel && <span className="draft-tray-avg">{avgLabel}</span>}
          <span className="draft-tray-formation">{draft.formation.id}</span>
        </span>
        {clock && <span className="draft-tray-clock">⏱ {clock}</span>}
        {!rail && <button
          type="button"
          className="draft-tray-toggle"
          aria-expanded={trayOpen}
          aria-controls={trayPitchId}
          aria-label={trayOpen
            ? L('Recolher o campinho', 'Fold the pitch away', 'Plegar la cancha')
            : L('Mostrar o campinho', 'Show the pitch', 'Mostrar la cancha')}
          onClick={() => {
            setFreshSlot(null)
            setTrayOpen((open) => !open)
          }}
        >
          <span aria-hidden="true">{trayOpen ? '▾' : '▴'}</span>
        </button>}
      </div>
      <div id={trayPitchId} className="draft-tray-pitch" hidden={!pitchOpen}>
        {pitchOpen && (
          <PitchMap
            formation={draft.formation}
            slots={draft.formation.slots.map((slot, i) => {
              const p = draft.picks[i]
              return {
                label: draftSlotLabel(slot),
                name: p?.name ?? null,
                mark: p && !encyclopedia ? p.overall : null,
                fresh: !!p && freshSlot === i,
                ...(rail ? { lit: litSlots.includes(i) } : null),
              }
            })}
            ariaLabel={L('Escalação', 'Line-up', 'Alineación')}
            swap={allowSwap ? swap : undefined}
            mouse={rail}
            swapNotice={swapNotice}
          />
        )}
      </div>
      {startButton}
    </AppBottomBar>
  )
  // The side column beside the rail: the pitch card follows the scroll in its track, and the ad
  // is the last block of the column, level with the end of the album. So the ad is no lower than
  // it was under a full-width album, and nothing of the pitch card ever covers it.
  const sideColumn = rail && (
    <div className={`draft-side${done ? ' is-done' : ''}`}>
      <div className="draft-side-track">{tray}</div>
      {adInsert}
    </div>
  )

  return (
    <div ref={screenRef} className={`draft-layout draft-screen${shell ? ' has-tray' : ''}${rail && sideHost !== undefined ? ' has-side-host' : ''}${done ? ' is-done' : ''}`}>
      <div className="draft-controls">
        <DraftStatus
          label={done
            ? L('Escalação fechada!', 'Lineup complete!', '¡Alineación lista!')
            : L(`Contratação ${pickNumber}/${slotCount}`, `Signing ${pickNumber}/${slotCount}`, `Fichaje ${pickNumber}/${slotCount}`)}
          done={done}
          pot={draft.pot}
          stars={draft.stars}
          rerolls={draft.rerolls}
          rerollsTotal={draft.rerollsTotal}
          baseRerolls={baseRerollCount(encyclopedia)}
        />
        {/* In the shell the tray took the place of the dock: the buttons of the draw stay at the top of the page. */}
        {shell ? !done && (
          <>
            <div className="draft-shell-actions">
              {rerollButton}
              {memberPerk}
            </div>
            {rerollNotice}
          </>
        ) : (
          <DraftDock
            count={picked.length}
            total={slotCount}
            note={avgLabel ?? L('escale seu time', 'build your XI', 'arma tu once')}
            clock={clock}
            notice={rerollNotice}
          >
            {!done && (
              <>
                {rerollButton}
                {memberPerk}
              </>
            )}
            {startButton}
          </DraftDock>
        )}
      </div>

      <div className="draft-main">
        {!done && coachTip && (
          <DraftCoach key={coachTip} tip={coachTip} shell={shell} onDismiss={() => hideCoachTip(coachTip)} />
        )}
        {!done && (
          <DraftAlbumPage
            squad={squad}
            encyclopedia={encyclopedia}
            isDisabled={(p) => eligibleSlotsFor(p, draft).length === 0}
            onPick={handlePick}
            onSuggestOverall={!encyclopedia && onSuggestPlayerOverall
              ? (p) => onSuggestPlayerOverall(p, squad)
              : undefined}
            onHover={rail ? setHovered : undefined}
          />
        )}

      </div>

      {/* In the shell the tray shows the XI being built; the list comes with the complete XI. */}
      {(!shell || done) && (
        <DraftLineup draft={draft} teamName={teamName} encyclopedia={encyclopedia} avgLabel={avgLabel} swap={rowSwap ? swap : undefined} swapNotice={swapNotice} />
      )}

      {/* The rectangle comes after the line-up on a phone: nothing stands between the stickers and
          the XI being built. Beside the rail it is in the side column, under the pitch card. */}
      {!rail && adInsert}
      {!rail && tray}
      {sideColumn && (sideHost === undefined ? sideColumn : sideHost && createPortal(sideColumn, sideHost))}

      {shell ? (
        <OverlaySheet
          open={choosing !== null}
          onClose={() => setChoosing(null)}
          desktop="modal"
          labelledBy={positionTitleId}
          className="draft-position-sheet"
        >
          <div className="draft-position-head">
            <h2 id={positionTitleId} className="draft-position-title">{positionQuestion}</h2>
            <button
              type="button"
              className="draft-position-close"
              aria-label={L('Fechar', 'Close', 'Cerrar')}
              onClick={() => setChoosing(null)}
            >
              ×
            </button>
          </div>
          <div className="draft-position-slots">{positionButtons('btn draft-position-slot')}</div>
        </OverlaySheet>
      ) : choosing && (
        <DialogOverlay
          overlayClassName="choice-overlay"
          panelClassName="choice-box"
          ariaLabel={L('Escolher posição do jogador', 'Choose player position', 'Elegir posición del jugador')}
          onClose={() => setChoosing(null)}
        >
            <h4>{positionQuestion}</h4>
            <div className="slots">{positionButtons('btn mini')}</div>
        </DialogOverlay>
      )}
    </div>
  )
}
