import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react'
import { openBenefits, openMembership } from '../adblock'
import {
  adSizeAtMount,
  paymentScreenOpen,
  subscribePaymentScreen,
  type AdSlotKey,
  type AdUnitSize,
  type ResponsiveAdUnitSize,
} from '../ads'
import { OWN_CLICK_ATTRIBUTE, trackPosthogEvent } from '../analytics'
import { getLang, L } from '../i18n'
import { paperInsertDestination, paperInsertUrl } from '../paperInsertLink'
import {
  drawPiece,
  insertFormatForWidth,
  insertFormatOfSize,
  insertFormatSize,
  pieceImage,
  type InsertFormat,
} from '../paperInsertPieces'
import './DrawnInsert.css'

// The paper insert of the website with `paper_insert_estalo` on, in place of AdSense. No class, URL
// or text attribute here may match a blocklist: the piece would leave with the ads it replaces.
// The member call asks for no turn in `memberCallSlot`: half of the inserts of a screen show it,
// whatever other member call the screen has (Pedro, 01/01).

interface DrawnInsertProps {
  box: RefObject<HTMLDivElement | null>
  /** The flag has no answer yet: the insert holds its room and shows nothing. */
  waiting: boolean
  slotKey: AdSlotKey
  className?: string
  size?: AdUnitSize | ResponsiveAdUnitSize
  tall?: boolean
  onRemoveAds?: () => void
}

export function DrawnInsert({ box, waiting, slotKey, className = '', size, tall, onRemoveAds }: DrawnInsertProps) {
  const [piece] = useState(() => drawPiece())
  const [format, setFormat] = useState<InsertFormat | null>(() => {
    const fixed = adSizeAtMount(size)
    return fixed && insertFormatOfSize(fixed)
  })
  // Before the first paint. The format stays while the insert is on the page, like a unit of AdSense.
  useLayoutEffect(() => {
    if (format) return
    setFormat(insertFormatForWidth(box.current?.clientWidth || document.documentElement.clientWidth, tall))
  }, [box, format, tall])

  const paying = useSyncExternalStore(subscribePaymentScreen, paymentScreenOpen, () => false)
  const hidden = waiting || paying
  const [loaded, setLoaded] = useState(false)
  const member = piece.side === 'member'
  const creative = member ? 'membership' : piece.id
  const destination = member ? 'membership' : paperInsertDestination()
  const follow = () => trackPosthogEvent('paper_insert_clicked', { slot_key: slotKey, creative, destination })

  const shown = useRef<HTMLDivElement | null>(null)
  const seen = useRef(false)
  useEffect(() => {
    const element = shown.current
    if (!element || hidden || !loaded || seen.current) return
    const report = () => {
      if (seen.current) return
      seen.current = true
      trackPosthogEvent('paper_insert_viewed', { slot_key: slotKey, creative, destination })
    }
    if (typeof IntersectionObserver === 'undefined') {
      report()
      return
    }
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return
      report()
      observer.disconnect()
    }, { threshold: 0.5 })
    observer.observe(element)
    return () => observer.disconnect()
  }, [hidden, loaded, slotKey, creative, destination])

  const dimensions = format && insertFormatSize(format)
  const lang = getLang()
  const image = format && !waiting && (
    <picture>
      {piece.animated && <source media="(prefers-reduced-motion: reduce)" srcSet={pieceImage(piece, format, lang, true)} />}
      <img
        src={pieceImage(piece, format, lang)}
        alt={piece.name[lang]}
        loading="lazy"
        decoding="async"
        onLoad={() => setLoaded(true)}
      />
    </picture>
  )

  return (
    <div
      ref={box}
      className={`paper-insert${waiting ? ' is-waiting' : ''} ${className}`}
      style={{ maxWidth: dimensions ? `${dimensions.width}px` : undefined, visibility: hidden ? 'hidden' : undefined }}
    >
      <div className="paper-insert-head">
        <span>{L('publicidade', 'advertisement', 'publicidad')}</span>
        {onRemoveAds && (
          <button type="button" className="paper-insert-remove" onClick={() => onRemoveAds()}>
            {L('Remover anúncios →', 'Remove ads →', 'Quitar anuncios →')}
          </button>
        )}
      </div>
      {dimensions && (
        <div ref={shown} className="paper-insert-piece" style={{ aspectRatio: `${dimensions.width} / ${dimensions.height}` }}>
          {image && (member ? (
            <button
              type="button"
              className="paper-insert-link"
              onClick={() => {
                follow()
                if (onRemoveAds) onRemoveAds()
                else openMembership()
              }}
            >
              {image}
            </button>
          ) : (
            <a
              className="paper-insert-link"
              href={paperInsertUrl(paperInsertDestination(), slotKey)}
              target="_blank"
              rel="noopener"
              {...{ [OWN_CLICK_ATTRIBUTE]: '' }}
              onClick={follow}
              // The middle button opens the link too, and sends no click.
              onAuxClick={(event) => { if (event.button === 1) follow() }}
            >
              {image}
            </a>
          ))}
        </div>
      )}
      {/* Both sides keep its line, so the draw never changes the height of the insert. */}
      {!onRemoveAds && (
        <button
          type="button"
          className="paper-insert-line"
          style={{ visibility: member ? 'hidden' : undefined }}
          onClick={() => openBenefits('filled_ad')}
        >
          {L(
            'Não quer ver anúncios? Vire membro',
            "Don't want to see ads? Become a member",
            '¿No quieres ver anuncios? Hazte miembro',
          )}
        </button>
      )}
    </div>
  )
}
