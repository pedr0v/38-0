import { useEffect, useRef, useState } from 'react'
import type { Player } from '../data/types'
import { posList, L, tr } from '../i18n'
import { ovrTier } from '../ovrTier'
import './StickerCard.css'

interface Props {
  player: Player
  hidden: boolean // encyclopedia mode: hides the rating
  disabled: boolean
  onClick: () => void
  onSuggestOverall?: () => void
  /** The mouse or the keyboard focus is on the sticker (true) or left it (false). */
  onHover?: (on: boolean) => void
}

export function StickerCard({ player, hidden, disabled, onClick, onSuggestOverall, onHover }: Props) {
  const ov = player.overall
  // Hidden mode must not show the tier: a color would tell the rating.
  const tier = hidden ? '' : ovrTier(ov)
  const [flipped, setFlipped] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const shellRef = useRef<HTMLDivElement>(null)
  const legacy = !hidden && player.facts.legado ? tr(player.facts.legado) : ''
  const hasLegacy = !!legacy
  const hasOverallMenu = !hidden && !!onSuggestOverall
  // Touch devices have no hover, so the legacy blurb was invisible there.
  // 1st tap flips the sticker (shows the story + CTA); 2nd tap picks the player.
  // On mouse (hover: hover) the click picks straight away, like before.
  const touch = typeof window !== 'undefined' && window.matchMedia('(hover: none)').matches
  const handle = () => {
    if (disabled) return
    if (touch && hasLegacy && !flipped) { setFlipped(true); return }
    onClick()
  }

  useEffect(() => {
    if (!menuOpen) return
    const closeOutside = (event: PointerEvent) => {
      if (!shellRef.current?.contains(event.target as Node)) setMenuOpen(false)
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      // A dialog over the album closes on the same Escape and marks it handled.
      if (event.key === 'Escape' && !event.defaultPrevented) setMenuOpen(false)
    }
    document.addEventListener('pointerdown', closeOutside)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOutside)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [menuOpen])

  const stickerClass = [
    'sticker',
    tier && `is-${tier}`,
    flipped && 'flipped',
    hasOverallMenu && 'has-overall-menu',
  ].filter(Boolean).join(' ')

  return (
    <div ref={shellRef} className="sticker-shell">
      <button
        type="button"
        className={stickerClass}
        disabled={disabled}
        onClick={handle}
        onMouseEnter={onHover && !disabled ? () => onHover(true) : undefined}
        onMouseLeave={() => {
          setFlipped(false)
          onHover?.(false)
        }}
        onFocus={onHover && !disabled ? () => onHover(true) : undefined}
        onBlur={onHover ? () => onHover(false) : undefined}
        title={legacy || undefined}
      >
        <span className="sticker-head">
          <span className={`sticker-rating ${tier}`}>{hidden ? '?' : ov}</span>
          <span className="sticker-pos">{posList(player.pos)}</span>
        </span>
        <span className="sticker-name">{player.name}</span>
        {hasLegacy && (
          <span className="sticker-cta">{flipped ? L('✓ Escalar', '✓ Pick', '✓ Alinear') : L('tocar ⤿', 'tap ⤿', 'tocar ⤿')}</span>
        )}
        {legacy && <span className="sticker-legacy">{legacy}</span>}
      </button>
      {hasOverallMenu && onSuggestOverall && (
        <>
          <button
            type="button"
            className="sticker-more"
            aria-label={L(`Opções para ${player.name}`, `Options for ${player.name}`, `Opciones para ${player.name}`)}
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((open) => !open)}
          >
            ⋯
          </button>
          {menuOpen && (
            <div className="sticker-menu" role="menu">
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false)
                  onSuggestOverall()
                }}
              >
                {L('Sugerir alteração de OVR', 'Suggest an OVR change', 'Sugerir cambio de OVR')}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  )
}
