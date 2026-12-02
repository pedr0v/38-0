import { useEffect, useState } from 'react'
import { useAuth } from './authContext'
import { GIFT_MESSAGE_LIMIT, giftRecipientInvalidText, giftSelfText, parseGiftRecipient } from './membershipGifts'
import { fetchMyMultiplayerPublicProfile } from './multiplayerProfile'

/** The recipient and note a gift form read, ready for the server. */
export interface GiftRecipientInput {
  recipient: string
  message?: string
}

export interface GiftRecipientForm {
  recipient: string
  message: string
  error: string | null
  setRecipient: (value: string) => void
  setMessage: (value: string) => void
  setError: (value: string | null) => void
  /** Checks the two rules the server applies first (a readable identifier, not the player's own
   * profile) and returns the cleaned input, or null with the error on screen. */
  read: () => GiftRecipientInput | null
}

/**
 * The recipient field, the note and their checks, shared by every gift form: the paid gift
 * (MembershipGiftForm) and the Patrono monthly gift (PatronMonthlyGift). The server resolves the
 * recipient and rejects a self gift; this only stops a request that cannot succeed.
 */
export function useGiftRecipientForm(): GiftRecipientForm {
  const auth = useAuth()
  const [recipient, setRecipientValue] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [me, setMe] = useState<{ slug: string | null; userKey: string | null } | null>(null)

  useEffect(() => {
    if (!auth.isRegistered || !auth.cloudEnabled) return
    let cancelled = false
    void fetchMyMultiplayerPublicProfile().then((result) => {
      if (cancelled || !result.ok || !result.profile) return
      setMe({ slug: result.profile.slug, userKey: result.profile.userKey })
    })
    return () => { cancelled = true }
  }, [auth.isRegistered, auth.cloudEnabled, auth.userId])

  const read = (): GiftRecipientInput | null => {
    const parsed = parseGiftRecipient(recipient)
    if (!parsed) {
      setError(giftRecipientInvalidText())
      return null
    }
    if (me && (parsed === me.slug || parsed === me.userKey)) {
      setError(giftSelfText())
      return null
    }
    setError(null)
    const note = message.trim().slice(0, GIFT_MESSAGE_LIMIT)
    return { recipient: parsed, ...(note ? { message: note } : {}) }
  }

  return {
    recipient,
    message,
    error,
    setRecipient: (value) => { setRecipientValue(value); setError(null) },
    setMessage,
    setError,
    read,
  }
}
