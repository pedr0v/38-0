import { useId } from 'react'
import type { PixAutoOfferCopy } from '../pixAutoRenewal'
import './PixAutoRenewalOffer.css'

interface Props {
  copy: PixAutoOfferCopy
  disabled?: boolean
  /**
   * The offer is the main action of its screen: its button is the site's yellow stamp, and the host
   * keeps every other action of the screen lighter than it. Otherwise the button is green.
   */
  mainAction?: boolean
  onAccept: () => void
}

/**
 * The offer made to a one-off PIX payer: PIX Automático of the same tier, starting when the period
 * already paid ends. One block for the paid screen of the PIX checkout and for "Minha assinatura";
 * the words come from `pixAutoOfferCopy` (src/pixAutoRenewal.ts). The host decides whether to show
 * it: website only, and only where PIX Automático is sold.
 */
export function PixAutoRenewalOffer({ copy, disabled = false, mainAction = false, onAccept }: Props) {
  const titleId = useId()
  return (
    <aside className="pix-auto-offer" aria-labelledby={titleId}>
      <strong id={titleId} className="pix-auto-offer-title">{copy.title}</strong>
      <p className="pix-auto-offer-body">{copy.body}</p>
      <button type="button" className={`btn${mainAction ? '' : ' green'} pix-auto-offer-cta`} disabled={disabled} onClick={onAccept}>
        {copy.cta}
      </button>
    </aside>
  )
}
