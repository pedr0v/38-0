import { useEffect, useMemo, useState } from 'react'
import { useAuth } from '../authContext'
import { L } from '../i18n'
import { isNativeExperience } from '../native'
import { PIX_INSTABILITY_NOTICE } from '../billing'
import { blackFridayAccount, blackFridayAccountKey, blackFridayCountdown, blackFridayMoney, blackFridayOfferVisible, useBlackFridayOffers, type BlackFridayOffer } from '../blackFriday'
import { showAnnouncementForHost } from './announceLogic'
import { pixNoticeText } from './pixNoticeText'
import './BlackFridayBand.css'

// The top bar of the site. Add a notice here to show it. Without an active notice the bar does not
// render. The notices are Brazilian (38zero.com.br only), except the Black Friday in US dollars,
// which sells outside Brazil and so shows on every host of the site.
const ALL_NOTICES = ['black_friday', 'pix_incident'] as const
type Notice = (typeof ALL_NOTICES)[number]

function activeNotices(blackFriday: boolean, pixIncident: boolean): readonly Notice[] {
  return ALL_NOTICES.filter((notice) => notice === 'black_friday' ? blackFriday : pixIncident)
}

function nextNotice(notices: readonly Notice[], current: Notice): Notice {
  return notices[(notices.indexOf(current) + 1) % notices.length] ?? current
}

function prevNotice(notices: readonly Notice[], current: Notice): Notice {
  return notices[(notices.indexOf(current) - 1 + notices.length) % notices.length] ?? current
}

/**
 * "BLACK FRIDAY 38-0 · Membro anual R$59 · Patrono anual R$179 · termina em 3d 04:12:33", or the
 * same with `US$29` and `US$89` outside Brazil.
 */
function blackFridayBarText(offers: readonly BlackFridayOffer[], now: number): string {
  const prices = offers.filter((offer) => offer.key !== 'patron-upgrade').map((offer) => {
    const price = blackFridayMoney(offer, offer.price)
    return offer.key === 'member-annual'
      ? L(`Membro anual ${price}`, `Yearly Member ${price}`, `Miembro anual ${price}`)
      : L(`Patrono anual ${price}`, `Yearly Patron ${price}`, `Patrono anual ${price}`)
  })
  const countdown = blackFridayCountdown(offers[0]?.endsAt ?? null, now)
  return ['BLACK FRIDAY 38-0', ...prices, countdown ? L(`termina em ${countdown}`, `ends in ${countdown}`, `termina en ${countdown}`) : null]
    .filter(Boolean).join(' · ')
}

export function AnnounceBar({ onBlackFriday }: { onBlackFriday?: () => void }) {
  const auth = useAuth()
  const account = blackFridayAccount(auth)
  // Keyed by the account, so the per-account answer is read again on sign-in, sign-out or a purchase
  // even when the bar is the only reader on screen.
  const { offers: openOffers, now } = useBlackFridayOffers(blackFridayAccountKey({ ...account, userId: auth.userId }))
  // A signed-in account that can no longer take an offer (bought it, or the server refuses it) is
  // not invited to it. Visitors get no per-account answer and see every open offer. While the window
  // is open the bar still announces the Black Friday to everyone (Pedro, 13/11): an account with
  // nothing left to buy sees every open offer, as an announcement.
  const mine = openOffers.filter((offer) => blackFridayOfferVisible(offer, account, now))
  const offers = mine.length > 0 ? mine : openOffers
  // The Brazilian notices keep to the Brazilian host. The USD offers are for visitors outside Brazil,
  // who mostly arrive on the other hosts of the site.
  const brazilianHost = typeof location !== 'undefined' && showAnnouncementForHost(location.hostname)
  const blackFriday = offers.length > 0 && !!onBlackFriday && (brazilianHost || offers[0].currency === 'USD')
  const pixIncident = PIX_INSTABILITY_NOTICE && brazilianHost
  const notices = useMemo(() => activeNotices(blackFriday, pixIncident), [blackFriday, pixIncident])
  const [picked, setPicked] = useState<Notice | undefined>(undefined)
  const [rotationEpoch, setRotationEpoch] = useState(0)
  const shouldShow = !isNativeExperience() && notices.length > 0
  const rotates = notices.length > 1
  // A notice that closed (the Black Friday window ended on the server) drops out at once.
  const notice = picked && notices.includes(picked) ? picked : notices[0]

  useEffect(() => {
    if (!shouldShow || !rotates) return undefined
    const id = window.setInterval(() => {
      setPicked((current) => nextNotice(notices, current && notices.includes(current) ? current : notices[0]))
    }, 15000)
    return () => window.clearInterval(id)
  }, [shouldShow, rotates, rotationEpoch, notices])

  if (!shouldShow || !notice) return null

  const advanceNotice = () => {
    setPicked(nextNotice(notices, notice))
    setRotationEpoch((epoch) => epoch + 1)
  }

  const rewindNotice = () => {
    setPicked(prevNotice(notices, notice))
    setRotationEpoch((epoch) => epoch + 1)
  }

  return (
    <div className={notice === 'black_friday' ? 'announce-bar announce-black-friday' : 'announce-bar'} role="status" aria-live="polite">
      {rotates && (
        <button
          className="announce-prev"
          type="button"
          onClick={rewindNotice}
          aria-label={L('anúncio anterior', 'previous announcement', 'anuncio anterior')}
        >
          ‹
        </button>
      )}
      <div className="announce-message">
        {notice === 'black_friday'
          ? (
            <button type="button" className="announce-link" onClick={onBlackFriday}>
              {blackFridayBarText(offers, now)} · {L('ver ofertas →', 'see offers →', 'ver ofertas →')}
            </button>
          )
          : <span className="announce-status">{pixNoticeText()}</span>}
      </div>
      {rotates && (
        <button
          className="announce-next"
          type="button"
          onClick={advanceNotice}
          aria-label={L('próximo anúncio', 'next announcement', 'siguiente anuncio')}
        >
          ›
        </button>
      )}
    </div>
  )
}
