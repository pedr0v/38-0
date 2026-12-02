import { useEffect, useState, type ReactNode } from 'react'
import {
  autoPickLineup, isAvailable, ratingInSlot, type RosterPlayer,
} from '../engine/roster'
import { FORMATIONS, type Formation } from '../engine/formations'
import { L, posLabel, posList, nationName } from '../i18n'
import { unavailableReason } from './lockerRoomRules'
import { useNativeBackHandler } from '../nativeBack'
import { useAppShell } from '../appShell'
import { lineupSwapTargets, swapLineupSlots } from '../pitchSwap'
import { trackSheetOpen } from '../shellEvents'
import { slotSwapHint, useSlotSwap } from '../slotSwap'
import { DialogOverlay } from './DialogOverlay'
import { OverlaySheet } from './OverlaySheet'

const slotLabel = (slot: { pos: string; label: string }) => slot.label.replace(slot.pos, posLabel(slot.pos))

interface Props {
  roster: RosterPlayer[]
  formation: Formation
  lineup: (number | null)[]
  encyclopedia: boolean
  // Hot/cold streak bonus per player name (±3); folded into displayed ratings.
  form?: (name: string) => number
  onFormation: (f: Formation) => void
  onLineup: (l: (number | null)[]) => void
}

interface SeasonDialogProps {
  /** The slug of the sheet, for `sheet_open`. */
  sheet: string
  /** The id of the heading inside `children` that names the sheet. Give the heading that id in the shell only. */
  titleId: string
  ariaLabel: string
  overlayClassName?: string
  panelClassName: string
  /** Missing: the dialog only closes through one of its own buttons. */
  onClose?: () => void
  closeOnBackdrop?: boolean
  /** The gap above the sheet on a phone (OverlaySheet): 0 is a full-screen sheet. */
  mobileTop?: number
  children: ReactNode
}

const keepOpen = () => {}

/**
 * A dialog of the season screen and of its dressing room: the DialogOverlay it always was on the
 * site, and a sheet (OverlaySheet) in the app shell, with the same content. Mount it only while
 * the dialog is open: the mount is what `sheet_open` counts.
 */
export function SeasonDialog({
  sheet, titleId, ariaLabel, overlayClassName, panelClassName, onClose, closeOnBackdrop, mobileTop, children,
}: SeasonDialogProps) {
  const shell = useAppShell()
  useEffect(() => {
    if (shell) trackSheetOpen(sheet, 'season')
  }, [shell, sheet])
  if (!shell) {
    return (
      <DialogOverlay
        overlayClassName={overlayClassName}
        panelClassName={panelClassName}
        ariaLabel={ariaLabel}
        onClose={onClose}
        closeOnBackdrop={closeOnBackdrop}
      >
        {children}
      </DialogOverlay>
    )
  }
  return (
    <OverlaySheet
      open
      onClose={onClose ?? keepOpen}
      desktop="modal"
      labelledBy={titleId}
      mobileTop={mobileTop}
      className={`season-sheet season-sheet-${sheet.replace(/_/g, '-')}${onClose ? '' : ' is-required'}`}
    >
      <div className={panelClassName}>{children}</div>
    </OverlaySheet>
  )
}

// Energy indicator (100 − fatigue): green rested, yellow worn, red running on fumes.
export function EnergyBadge({ fatigue }: { fatigue: number }) {
  const e = Math.max(0, Math.round(100 - fatigue))
  const cls = e > 65 ? 'high' : e > 40 ? 'mid' : 'low'
  return (
    <span className={`energy ${cls}`} title={L(`Energia ${e}% — rodízio recupera`, `Energy ${e}% — rotation restores it`, `Energía ${e}% — la rotación la recupera`)}>
      ⚡{e}
    </span>
  )
}

export function LockerRoom({ roster, formation, lineup, encyclopedia, form, onFormation, onLineup }: Props) {
  const bonus = (name: string) => form?.(name) ?? 0
  const streakIcon = (name: string) => (bonus(name) >= 1 ? ' 🔥' : bonus(name) <= -1 ? ' 🧊' : '')
  const [choosing, setChoosing] = useState<number | null>(null)
  useNativeBackHandler(choosing !== null, () => setChoosing(null))
  const shell = useAppShell()
  // Drag to swap: a player of the line-up takes any other slot, a hole included. A slot whose player
  // cannot play (injured, suspended) takes part in no move: the row has its own button for him.
  const lockedSlots = lineup.flatMap((idx, si) => (idx !== null && idx !== undefined && unavailableReason(roster[idx]) !== null ? [si] : []))
  const { containerRef: swapContainer, slotProps: swapSlotProps, canMove: canSwap } = useSlotSwap({
    targetsFor: (from) => lineupSwapTargets(lineup, from, lockedSlots),
    onSwap: (from, to) => onLineup(swapLineupSlots(lineup, from, to, lockedSlots)),
  })

  const changeFormation = (f: Formation) => {
    onFormation(f)
    onLineup(f.slots.map(() => null)) // new formation, clean slate: the manager rebuilds
  }

  const assign = (slotIndex: number, playerIndex: number) => {
    const next = lineup.map((v) => (v === playerIndex ? null : v)) // remove from wherever they were
    next[slotIndex] = playerIndex
    onLineup(next)
    setChoosing(null)
  }

  const remove = (slotIndex: number) => {
    const next = [...lineup]
    next[slotIndex] = null
    onLineup(next)
  }

  const sidelined = roster
    .map((p, i) => ({ p, i }))
    .filter(({ p }) => !isAvailable(p))

  return (
    <div className="locker-room block">
      <h3>
        {L('Vestiário', 'Dressing room', 'Vestidor')}
        <span style={{ display: 'inline-flex', gap: 6, marginLeft: 10, verticalAlign: 'middle', flexWrap: 'wrap' }}>
          {FORMATIONS.map((f) => (
            <button
              key={f.id}
              className={`chip ${formation.id === f.id ? 'active' : ''}`}
              onClick={() => changeFormation(f)}
            >
              {f.id}
            </button>
          ))}
          <button className="btn mini ghost" onClick={() => onLineup(autoPickLineup(roster, formation))}>
            {L('Preguiça (auto)', 'Auto-pick', 'Auto-alinear')}
          </button>
        </span>
      </h3>

      <div className="locker-grid" ref={swapContainer}>
        {formation.slots.map((slot, si) => {
          const idx = lineup[si]
          const p = idx !== null && idx !== undefined ? roster[idx] : null
          const reason = p ? unavailableReason(p) : null
          const outOfPosition = p ? !p.pos.includes(slot.pos) : false
          const swapProps = swapSlotProps(si)
          if (p && reason) {
            return (
              <div key={si} className={`slot-row slot-alert ${swapProps.className}`} data-swap-slot={swapProps['data-swap-slot']}>
                <span className="slot-pos">{slotLabel(slot)}</span>
                <span className="slot-name">
                  ⚠ {p.name} <span className="alert-reason">{reason}</span>
                </span>
                <button className="alert-x" title={L('Tirar da escalação', 'Remove from lineup', 'Quitar de la alineación')} onClick={() => remove(si)}>
                  ✕
                </button>
              </div>
            )
          }
          return (
            <button key={si} className={`slot-row slot-btn ${swapProps.className}`} data-swap-slot={swapProps['data-swap-slot']} onClick={() => setChoosing(si)}>
              <span className="slot-pos">{slotLabel(slot)}</span>
              {p ? (
                <>
                  <span className="slot-name">
                    {p.name}
                    {streakIcon(p.name)} {outOfPosition && <span className="out-of-position" title={L('Fora de posição', 'Out of position', 'Fuera de posición')}>⚠</span>}
                  </span>
                  <EnergyBadge fatigue={p.fatigue ?? 0} />
                  <span className="slot-from">{nationName(p.club)}{p.year === 2026 ? '' : ` ${String(p.year).slice(2)}`}</span>
                  {!encyclopedia && (
                    <span className="slot-rating">{Math.max(20, ratingInSlot(p, slot.pos) + bonus(p.name))}</span>
                  )}
                </>
              ) : (
                <span className="slot-name empty">{L('— escalar —', '— pick —', '— alinear —')}</span>
              )}
            </button>
          )
        })}
      </div>
      {formation.slots.some((_, si) => canSwap(si)) && (
        <p className="sidelined-strip at-risk locker-swap-hint">
          {slotSwapHint()}
        </p>
      )}

      {sidelined.length > 0 && (
        <div className="sidelined-strip">
          {sidelined.map(({ p, i }) => (
            <span key={i} className="sidelined-item">
              {p.injuredGames > 0 ? `🚑 ${p.name} (${p.injuredGames}${L('j', 'g', 'p')})` : `⛔ ${p.name} (${p.suspendedGames}${L('j', 'g', 'p')})`}
            </span>
          ))}
        </div>
      )}
      <div className="sidelined-strip at-risk">
        {roster
          .map((p, i) => ({ p, i }))
          .filter(({ p }) => p.yellowCards === 2)
          .map(({ p, i }) => (
            <span key={i} className="sidelined-item">{L(`🟨 ${p.name} pendurado (2/3)`, `🟨 ${p.name} one booking from a ban (2/3)`, `🟨 ${p.name} a una amarilla de la suspensión (2/3)`)}</span>
          ))}
      </div>

      {choosing !== null && (
        <SeasonDialog
          sheet="lineup_player"
          titleId="locker-choose-title"
          overlayClassName="choice-overlay"
          panelClassName="choice-box"
          ariaLabel={L('Escolher jogador', 'Choose player', 'Elegir jugador')}
          onClose={() => setChoosing(null)}
        >
            <h4 id={shell ? 'locker-choose-title' : undefined}>{L(`Quem joga de ${slotLabel(formation.slots[choosing])}?`, `Who plays at ${slotLabel(formation.slots[choosing])}?`, `¿Quién juega de ${slotLabel(formation.slots[choosing])}?`)}</h4>
            <div className="choice-list">
              {roster
                .map((p, i) => ({ p, i }))
                .filter(({ p }) => isAvailable(p))
                .sort((a, b) => {
                  const ea = a.p.pos.includes(formation.slots[choosing].pos) ? 1 : 0
                  const eb = b.p.pos.includes(formation.slots[choosing].pos) ? 1 : 0
                  return eb - ea || ratingInSlot(b.p, formation.slots[choosing].pos) - ratingInSlot(a.p, formation.slots[choosing].pos)
                })
                .map(({ p, i }) => {
                  const pos = formation.slots[choosing].pos
                  const outOfPosition = !p.pos.includes(pos)
                  const alreadyOn = lineup.includes(i)
                  return (
                    <button key={i} className="slot-row slot-btn" onClick={() => assign(choosing, i)}>
                      <span className="slot-pos">{posList(p.pos)}</span>
                      <span className="slot-name">
                        {p.name} {outOfPosition && <span className="out-of-position">⚠</span>}
                        {alreadyOn && <span className="already-on">{L(' · já escalado', ' · already in', ' · ya alineado')}</span>}
                        {p.yellowCards === 2 && ' 🟨'}
                      </span>
                      <EnergyBadge fatigue={p.fatigue ?? 0} />
                      {!encyclopedia && <span className="slot-rating">{ratingInSlot(p, pos)}</span>}
                    </button>
                  )
                })}
            </div>
        </SeasonDialog>
      )}
    </div>
  )
}
