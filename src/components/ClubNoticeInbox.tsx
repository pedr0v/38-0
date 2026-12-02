import { useEffect, useRef } from 'react'
import type { CheckoutPlan } from '../billing'
import { L } from '../i18n'
import { BlackFridayNotice } from './BlackFridayNotice'
import './ClubNoticeInbox.css'

// What Notificações draws for the club notices in the app shell (src/clubNoticeInbox.ts).

/** The mark of a notice the player has not opened yet. */
export function ClubNoticeNew() {
  return <span className="club-notice-new">{L('NOVO', 'NEW', 'NUEVO')}</span>
}

/**
 * The Black Friday notice, opened from its item. The notice has no "closed" callback and no manual
 * mode: it is driven through `eligible`, and its box tells when its dialog has left the page.
 */
export function BlackFridayInboxNotice({ onDone, onBuy, onOffers }: {
  onDone: () => void
  onBuy: (plan: CheckoutPlan) => void
  onOffers: () => void
}) {
  const box = useRef<HTMLDivElement>(null)
  const doneRef = useRef(onDone)
  useEffect(() => {
    doneRef.current = onDone
  }, [onDone])
  useEffect(() => {
    const node = box.current
    if (!node) return
    let opened = false
    const observer = new MutationObserver(() => {
      if (node.querySelector('dialog')) opened = true
      else if (opened) doneRef.current()
    })
    observer.observe(node, { childList: true })
    return () => observer.disconnect()
  }, [])
  return (
    <div ref={box} className="club-notice-box">
      <BlackFridayNotice eligible onBuy={onBuy} onOffers={onOffers} />
    </div>
  )
}
