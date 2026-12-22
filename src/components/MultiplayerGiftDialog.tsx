import { useState } from 'react'
import { trackEvent, trackMembershipPurchasedOnce } from '../analytics'
import { useAuth } from '../authContext'
import { startCheckout, type CheckoutPlan, type CheckoutResult } from '../billing'
import { SESSION_UNAVAILABLE, sessionOnScreen } from '../confirmedRequest'
import { L } from '../i18n'
import { GIFT_MESSAGE_LIMIT } from '../membershipGifts'
import {
  giftPlanFor,
  membershipPlanPriceLabel,
  membershipTierLabel,
  type MembershipTier,
} from '../membershipTiers'
import { offerErrorMessage } from '../offerErrors'
import type { WooviPlan } from '../wooviBilling'
import { DialogOverlay } from './DialogOverlay'
import { WooviPixCheckout } from './WooviPixCheckout'

/** The analytics surface of every gift event that this dialog sends. */
export const MULTIPLAYER_GIFT_SURFACE = 'multiplayer_gift'

type InlineCheckout = NonNullable<CheckoutResult['inline']>

/** What this dialog did for one account. Another account on screen sees none of it. */
interface GiftRun {
  userId: string | null
  busy?: boolean
  error?: string
  checkout?: InlineCheckout
  paid?: boolean
}

interface Props {
  tier: MembershipTier
  recipient: { userKey: string; displayName: string }
  /** The room that announces the gift. It is null when the viewer holds no seat in the room. */
  roomCode: string | null
  onClose: () => void
  onSignIn: () => void
  /** The checkout answered paid (a Durable Object room then asks for its gifts: mpRoomGiftSync). */
  onPaid?: () => void
}

function checkoutErrorMessage(code: string | undefined): string {
  if (code === 'not-signed-in') {
    return L('Entre na sua conta para presentear.', 'Sign in to send a gift.', 'Inicia sesión para regalar.')
  }
  if (code === SESSION_UNAVAILABLE) return offerErrorMessage(code)
  return L('Não consegui abrir o pagamento agora.', 'Couldn\'t open checkout right now.', 'No pude abrir el pago ahora.')
}

// The gift checkout inside a multiplayer room: an optional note, then the inline PIX checkout.
export function MultiplayerGiftDialog({ tier, recipient, roomCode, onClose, onSignIn, onPaid }: Props) {
  const auth = useAuth()
  const plan = giftPlanFor(tier)
  const [message, setMessage] = useState('')
  const [run, setRun] = useState<GiftRun | null>(null)
  const shown: Partial<GiftRun> = run?.userId === auth.userId ? run : {}
  const { busy = false, error, checkout, paid } = shown
  const tierName = membershipTierLabel(tier)
  const price = plan ? membershipPlanPriceLabel(plan) : '—'
  const name = recipient.displayName

  const start = async () => {
    if (!plan || busy) return
    if (!auth.isRegistered) {
      onSignIn()
      return
    }
    const owner = sessionOnScreen(auth)
    const attempt: GiftRun = { userId: owner.userId, busy: true }
    // A late answer never replaces what another account did here since.
    const settle = (next: GiftRun | null) => setRun((current) => current === attempt ? next : current)
    setRun(attempt)
    const note = message.trim().slice(0, GIFT_MESSAGE_LIMIT)
    const result = await startCheckout(plan.key as CheckoutPlan, {
      owner,
      recipient: recipient.userKey,
      ...(note ? { message: note } : {}),
      ...(roomCode ? { context: { roomCode } } : {}),
    })
    if (!owner.isCurrent()) {
      settle(null)
      return
    }
    if (!result.ok || !result.inline) {
      settle({ userId: owner.userId, error: checkoutErrorMessage(result.code ?? result.error) })
      return
    }
    trackEvent('gift_started', { tier, surface: MULTIPLAYER_GIFT_SURFACE })
    settle({ userId: owner.userId, checkout: result.inline })
  }

  const markPaid = () => {
    setRun((current) => current && { ...current, paid: true })
    trackEvent('gift_paid', { tier, surface: MULTIPLAYER_GIFT_SURFACE })
    trackMembershipPurchasedOnce()
    onPaid?.()
  }

  return (
    <DialogOverlay
      overlayClassName="choice-overlay"
      panelClassName="player-actions-sheet multiplayer-gift-dialog"
      ariaLabel={L(`Presentear ${name}`, `Gift for ${name}`, `Regalo para ${name}`)}
      onClose={onClose}
    >
      <div className="player-actions-head">
        <div>
          <p className="kicker">{L('presente', 'gift', 'regalo')}</p>
          <h2 className="multiplayer-gift-title">
            {L(`🎁 Presentear ${tierName}`, `🎁 Gift ${tierName}`, `🎁 Regalar ${tierName}`)}
          </h2>
          <p className="multiplayer-gift-recipient">{L(`para ${name}`, `for ${name}`, `para ${name}`)}</p>
        </div>
        <button type="button" className="btn mini ghost" onClick={onClose} aria-label={L('Fechar', 'Close', 'Cerrar')}>✕</button>
      </div>

      {checkout ? (
        <div className="multiplayer-gift-checkout">
          <WooviPixCheckout
            plan={checkout.plan as WooviPlan}
            attemptId={checkout.attemptId}
            recipient={checkout.recipient}
            recipientName={name}
            message={checkout.message}
            context={checkout.context}
            owner={sessionOnScreen(auth)}
            backLabel={L('voltar ao presente', 'back to the gift', 'volver al regalo')}
            doneLabel={L('Voltar para a sala', 'Back to the room', 'Volver a la sala')}
            onPaid={markPaid}
            onBack={() => {
              if (paid) onClose()
              else setRun(null)
            }}
          />
        </div>
      ) : (
        <div className="multiplayer-gift-compose">
          <p className="multiplayer-gift-lead">
            {L(
              `${name} ganha 30 dias de ${tierName}. Você paga ${price} no PIX, uma vez só. Sem assinatura.`,
              `${name} gets 30 days of ${tierName}. You pay ${price} by PIX, once. No subscription.`,
              `${name} recibe 30 días de ${tierName}. Pagas ${price} por PIX, una sola vez. Sin suscripción.`,
            )}
          </p>
          <label className="gift-form-field">
            <span>{L('Recado (opcional)', 'Note (optional)', 'Nota (opcional)')}</span>
            <textarea
              value={message}
              maxLength={GIFT_MESSAGE_LIMIT}
              rows={3}
              disabled={busy}
              onChange={(event) => setMessage(event.target.value)}
            />
            <small>{message.length}/{GIFT_MESSAGE_LIMIT}</small>
          </label>
          {roomCode && (
            <p className="multiplayer-gift-note">
              {L(
                'Quando o pagamento entrar, o chat da sala anuncia o presente.',
                'When the payment clears, the room chat announces the gift.',
                'Cuando entre el pago, el chat de la sala anuncia el regalo.',
              )}
            </p>
          )}
          {error && <p className="gift-form-error" role="alert">{error}</p>}
          <div className="multiplayer-gift-actions">
            <button type="button" className="btn multiplayer-gift-cta" disabled={busy || !plan} onClick={() => void start()}>
              {busy
                ? L('Abrindo…', 'Opening…', 'Abriendo…')
                : auth.isRegistered
                  ? L(`Gerar PIX · ${price}`, `Create PIX · ${price}`, `Generar PIX · ${price}`)
                  : L('Entrar para presentear', 'Sign in to gift', 'Entrar para regalar')}
            </button>
            <button type="button" className="link-btn" onClick={onClose}>
              {L('cancelar', 'cancel', 'cancelar')}
            </button>
          </div>
        </div>
      )}
    </DialogOverlay>
  )
}
