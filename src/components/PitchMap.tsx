import type { ReactNode } from 'react'
import { draftSlotLabel } from '../draftUi'
import type { Formation } from '../engine/formations'
import { L } from '../i18n'
import { pitchLines } from '../pitchLayout'
import { slotSwapHint, type SlotSwap } from '../slotSwap'
import './PitchMap.css'

// The pitch map ("campinho"): the eleven slots of a formation laid out as on a pitch, the attack at
// the top and the keeper at the bottom, each formation in its own lines (src/pitchLayout.ts). The
// draft shows it in its tray, the match in its line-up tab. With a `swap` (src/slotSwap.ts) a player
// is moved by dragging his slot onto another one, or by a tap on him and a tap on the destination.

export interface PitchMapSlot {
  /** The position of the slot, already localized ("ZAG 1"). An open slot shows it. */
  label: string
  /** The player in the slot. Null or missing: the slot is open. */
  name?: string | null
  /** What the marker carries (the overall). */
  mark?: ReactNode
  /** Small extras next to the name (out of position, tired). */
  note?: ReactNode
  /** The slot needs the manager (a player who must leave). */
  alert?: boolean
  /** The slot was filled just now: the marker pops once. */
  fresh?: boolean
  /** The slot takes the player the mouse is on (the draft of a desktop lights his slots). */
  lit?: boolean
}

interface Props {
  formation: Formation
  /** One entry per slot of the formation, in its order. */
  slots: readonly PitchMapSlot[]
  ariaLabel: string
  swap?: SlotSwap
  /** A tap on a slot the swap had no use for (open the substitute dialog). */
  onSlot?: (slot: number) => void
  className?: string
  /** The hint of the swap speaks of a mouse (a desktop) instead of a finger. */
  mouse?: boolean
  /** What the line of the hint says instead, when the swap has something to tell (a move it refused). */
  swapNotice?: string | null
}

export function PitchMap({ formation, slots, ariaLabel, swap, onSlot, className, mouse = false, swapNotice = null }: Props) {
  const interactive = !!onSlot || !!swap?.enabled
  const picked = swap && swap.mode === 'tap' && swap.active !== null ? slots[swap.active] : null
  const lines = pitchLines(formation)
  return (
    <div className={`pitch-map${className ? ` ${className}` : ''}`}>
      <div className={lines.length > 4 ? 'pitch-map-rows is-tall' : 'pitch-map-rows'} ref={swap?.containerRef} role="group" aria-label={ariaLabel}>
        {lines.map((line, lineIndex) => (
          <div key={lineIndex} className={[
            'pitch-map-row',
            line.some((cell) => cell.back) ? 'has-step' : '',
            // These midfielders have less width for their names once the wing-backs join the line.
            lineIndex === 1 && (formation.id === '3-5-2' || formation.id === '3-4-3') ? 'wrap-names' : '',
          ].filter(Boolean).join(' ')}>
            {line.map(({ slot: index, back }) => {
              const slot = slots[index] ?? { label: draftSlotLabel(formation.slots[index]) }
              const filled = !!slot.name
              const swapProps = swap?.slotProps(index)
              const classes = [
                'pitch-slot',
                filled ? 'is-filled' : 'is-open',
                slot.alert ? 'is-alert' : '',
                slot.fresh ? 'is-fresh' : '',
                slot.lit ? 'is-lit' : '',
                back ? 'is-back' : '',
                swapProps?.className ?? '',
              ].filter(Boolean).join(' ')
              const body = (
                <>
                  <span className="pitch-slot-mark" aria-hidden="true">{filled ? slot.mark : null}</span>
                  <span className="pitch-slot-name">{filled ? slot.name : slot.label}{filled && slot.note}</span>
                </>
              )
              const label = filled ? `${slot.label}: ${slot.name}` : `${slot.label}: ${L('vaga aberta', 'open slot', 'puesto libre')}`
              if (!interactive) {
                return <div key={index} className={classes} role="img" aria-label={label}>{body}</div>
              }
              const selected = swap?.mode === 'tap' && swap.active === index
              return (
                <button
                  key={index}
                  type="button"
                  className={classes}
                  data-swap-slot={swapProps?.['data-swap-slot']}
                  aria-label={label}
                  aria-pressed={swap?.enabled && swap.canMove(index) ? selected : undefined}
                  onClick={() => {
                    if (swap?.tap(index)) return
                    onSlot?.(index)
                  }}
                >
                  {body}
                </button>
              )
            })}
          </div>
        ))}
      </div>
      {swap?.enabled && (
        <p className={swapNotice ? 'pitch-map-hint is-notice' : 'pitch-map-hint'} aria-live="polite">
          {swapNotice || (picked?.name || formation.slots.some((_, index) => swap.canMove(index)) ? slotSwapHint(picked?.name, mouse) : '')}
        </p>
      )}
    </div>
  )
}
