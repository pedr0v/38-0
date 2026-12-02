import { useEffect, useState } from 'react'
import { useAuth } from '../authContext'
import { L } from '../i18n'
import { fetchMyGifts, markGiftSeen, type MembershipGift } from '../membershipGifts'

// The recipient of a gift learns about it here. The bar shows one gift at a time and marks it seen
// on dismiss, so the server never sends the same notice twice.

export function giftNoticeText(gift: MembershipGift): string {
  const tier = gift.tier === 'patron' ? L('Patrono', 'Patron', 'Patrono') : L('Membro', 'Member', 'Miembro')
  const days = gift.days > 0 ? gift.days : 30
  return L(
    `🎁 Você ganhou ${days} dias de ${tier} de ${gift.payerName}!`,
    `🎁 ${gift.payerName} gave you ${days} days of ${tier}!`,
    `🎁 ¡${gift.payerName} te regaló ${days} días de ${tier}!`,
  )
}

export function GiftNotice() {
  const auth = useAuth()
  const registered = auth.isRegistered && auth.cloudEnabled
  const userId = auth.userId
  const [gifts, setGifts] = useState<MembershipGift[]>([])

  useEffect(() => {
    if (!registered) {
      setGifts([])
      return
    }
    let cancelled = false
    void fetchMyGifts().then((rows) => {
      if (cancelled) return
      setGifts(rows.filter((gift) => !gift.seenAt))
    })
    return () => { cancelled = true }
  }, [registered, userId])

  const gift = gifts[0]
  if (!gift) return null

  const dismiss = () => {
    setGifts((current) => current.filter((row) => row.id !== gift.id))
    void markGiftSeen(gift.id)
  }

  return (
    <div className="gift-notice" role="status">
      <div className="gift-notice-text">
        <strong>{giftNoticeText(gift)}</strong>
        {gift.message && <em>“{gift.message}”</em>}
      </div>
      <button
        type="button"
        className="gift-notice-x"
        onClick={dismiss}
        aria-label={L('fechar aviso do presente', 'dismiss gift notice', 'cerrar aviso del regalo')}
      >
        ×
      </button>
    </div>
  )
}
