import { SESSION_UNAVAILABLE } from './confirmedRequest'
import { L } from './i18n'
import { storeSubscriptionCopy } from './storeSubscription'

/**
 * The checkouts refuse every website plan for the account itself while its App Store or Google Play
 * subscription renews (0184): `woovi-checkout`, `asaas-checkout` and `create-checkout` answer 409.
 */
export const STORE_SUBSCRIPTION_ACTIVE = 'billing-store-subscription-active'

/**
 * `asaas-checkout` needs the payer's full name and CPF/CNPJ to create the Asaas customer of a card
 * offer (409). It answers so only to a caller that sent `payerForm: true`.
 */
export const PAYER_REQUIRED = 'billing-payer-required'

/** `asaas-checkout` refused the payer's name or CPF/CNPJ (400). The server checks the digits. */
export const PAYER_INVALID = 'billing-payer-invalid'

/**
 * `asaas-checkout` found an open card checkout of the account that it could not close (409): a payment
 * on its way, a webhook still to come, or Asaas not answering the cancel. Nothing new is opened, and a
 * later try can pass.
 */
export const CARD_CHECKOUT_PENDING = 'billing-card-checkout-pending'

/** Not a refusal: the visitor went back on the sheet before a trial checkout. There is nothing to say. */
export const CHECKOUT_LEFT = 'checkout-left'

/**
 * The refusals of the 7-day trial (`asaas-checkout` with `trial: true`, docs/member-trial.md): the
 * window closed, the account is in the control arm, already had a trial or a membership, the payer
 * already had one, or the plan has no trial. `billing-trial-check-failed`: the server could not check.
 */
export const TRIAL_REFUSAL_PREFIX = 'billing-trial-'
export type TrialRefusalCode = `billing-trial-${string}`

export function isTrialRefusal(code: string | undefined | null): code is TrialRefusalCode {
  return typeof code === 'string' && code.startsWith(TRIAL_REFUSAL_PREFIX)
}

function trialRefusalMessage(code: TrialRefusalCode): string {
  if (code === 'billing-trial-closed') {
    return L(
      'O teste grátis terminou. Você pode assinar normalmente.',
      'The free trial is over. You can still subscribe as usual.',
      'La prueba gratis terminó. Puedes suscribirte normalmente.',
    )
  }
  if (code === 'billing-trial-payer-used') {
    return L(
      'Esse CPF ou CNPJ já usou o teste grátis. Você pode assinar normalmente.',
      'This CPF or CNPJ already used the free trial. You can still subscribe as usual.',
      'Este CPF o CNPJ ya usó la prueba gratis. Puedes suscribirte normalmente.',
    )
  }
  if (code === 'billing-trial-plan') {
    return L(
      'O teste grátis vale só para o plano mensal no cartão. Os outros planos você assina normalmente.',
      'The free trial is only for the monthly card plan. You can subscribe to the other plans as usual.',
      'La prueba gratis vale solo para el plan mensual con tarjeta. Los otros planes los suscribes normalmente.',
    )
  }
  if (code === 'billing-trial-check-failed') {
    return L(
      'Não consegui confirmar o teste grátis agora. Tente de novo em alguns minutos ou assine normalmente.',
      'Could not confirm the free trial right now. Try again in a few minutes or subscribe as usual.',
      'No pude confirmar la prueba gratis ahora. Inténtalo en unos minutos o suscríbete normalmente.',
    )
  }
  // `-not-offered`, `-used`, `-not-new` and any later code: the account gets no trial.
  return L(
    'O teste grátis não vale para esta conta. Você pode assinar normalmente.',
    'The free trial is not available for this account. You can still subscribe as usual.',
    'La prueba gratis no está disponible para esta cuenta. Puedes suscribirte normalmente.',
  )
}

/**
 * Why `asaas-reactivate` will not resume the paused card, whatever the number of tries (409): the paid
 * period is over or ends today, or the access is for life. `memberContinues`: only the Patrono period
 * is over, the Membro days go on. Null for any other failure.
 */
export function reactivationRefusal(code: string | undefined, memberContinues = false): string | null {
  if (code === 'access-lapsed' && memberContinues) {
    return L(
      'Seu período de Patrono já acabou ou acaba hoje, então não dá para reativar essa assinatura. Seus dias de Membro continuam valendo.',
      'Your Patron period is over or ends today, so this subscription can\'t be reactivated. Your Member days continue.',
      'Tu período de Patrono ya terminó o termina hoy, así que no se puede reactivar esta suscripción. Tus días de Miembro continúan.',
    )
  }
  if (code === 'access-lapsed') {
    return L(
      'O período pago dessa assinatura já acabou ou acaba hoje, então não dá para reativar. Para continuar, assine de novo.',
      'The paid period of this subscription is over or ends today, so it can\'t be reactivated. To continue, subscribe again.',
      'El período pagado de esta suscripción ya terminó o termina hoy, así que no se puede reactivar. Para continuar, suscríbete de nuevo.',
    )
  }
  if (code === 'access-lifetime') {
    return L(
      'Seu acesso é vitalício: não precisa reativar a assinatura.',
      'Your access is for life: there is no need to reactivate the subscription.',
      'Tu acceso es vitalicio: no hace falta reactivar la suscripción.',
    )
  }
  return null
}

/**
 * Player-facing text for the error codes the annual Patrono plan and Black Friday checkouts return
 * (`asaas-checkout`, `woovi-checkout`, `membership_card_offer`, `claim_woovi_checkout_attempt`), and
 * for the store subscription refusal of any plan, the card payer step of `asaas-checkout` and its open
 * card checkout refusal, and for a session that changed under the page.
 * Any other text passes through unchanged, so a provider message still reaches the player.
 */
export function offerErrorMessage(code: string | undefined): string {
  if (code === SESSION_UNAVAILABLE) {
    return L(
      'Sua conta mudou em outra aba. Confira a conta na tela e tente de novo.',
      'Your account changed in another tab. Check the account on screen and try again.',
      'Tu cuenta cambió en otra pestaña. Revisa la cuenta en pantalla e inténtalo de nuevo.',
    )
  }
  if (code === STORE_SUBSCRIPTION_ACTIVE) return storeSubscriptionCopy()
  if (isTrialRefusal(code)) return trialRefusalMessage(code)
  if (code === PAYER_REQUIRED) {
    return L(
      'Informe nome e CPF ou CNPJ para pagar no cartão.',
      'Enter your name and CPF or CNPJ to pay by card.',
      'Indica tu nombre y CPF o CNPJ para pagar con tarjeta.',
    )
  }
  if (code === PAYER_INVALID) {
    return L(
      'Confira o nome e o CPF ou CNPJ informados.',
      'Check the name and the CPF or CNPJ you entered.',
      'Revisa el nombre y el CPF o CNPJ que indicaste.',
    )
  }
  if (code === CARD_CHECKOUT_PENDING) {
    return L(
      'Você já tem um pagamento no cartão em andamento. Aguarde alguns minutos antes de tentar de novo.',
      'You already have a card payment in progress. Please wait a few minutes before trying again.',
      'Ya tienes un pago con tarjeta en curso. Espera unos minutos antes de intentarlo de nuevo.',
    )
  }
  if (code === 'billing-plan-not-eligible') {
    return L(
      'Essa oferta não vale para a sua conta. Confira sua assinatura em Minha assinatura.',
      'This offer is not available for your account. Check My subscription.',
      'Esta oferta no está disponible para tu cuenta. Revisa Mi suscripción.',
    )
  }
  if (code === 'billing-promo-already-used') {
    return L(
      'Você já aproveitou essa oferta da Black Friday nesta conta. Ela vale uma vez por conta.',
      'You already took this Black Friday offer on this account. It is once per account.',
      'Ya aprovechaste esta oferta de Black Friday en esta cuenta. Vale una vez por cuenta.',
    )
  }
  if (code === 'billing-promo-pending' || code === 'woovi-active-checkout') {
    return L(
      'Você já tem um pagamento dessa oferta em andamento. Conclua o pagamento aberto ou aguarde alguns minutos antes de tentar de novo.',
      'You already have a payment of this offer in progress. Finish it or wait a few minutes before trying again.',
      'Ya tienes un pago de esta oferta en curso. Termínalo o espera unos minutos antes de intentarlo de nuevo.',
    )
  }
  if (code === 'billing-promo-attempt-closed') {
    return L('Esse Pix foi encerrado. Abra a oferta de novo para gerar outro.', 'This PIX was closed. Open the offer again to get a new one.', 'Este PIX se cerró. Abre la oferta de nuevo para generar otro.')
  }
  if (code === 'billing-promo-closed' || code === 'billing-promo-sold-out') {
    return L('A Black Friday terminou. Essa oferta não está mais disponível.', 'Black Friday is over. This offer is no longer available.', 'El Black Friday terminó. Esta oferta ya no está disponible.')
  }
  if (code === 'billing-promo-misconfigured' || code === 'billing-offer-check-failed') {
    return L('Não consegui confirmar o preço da oferta agora. Tente de novo em alguns minutos.', 'Could not confirm the offer price right now. Try again in a few minutes.', 'No pude confirmar el precio de la oferta ahora. Inténtalo en unos minutos.')
  }
  if (code === 'woovi-unavailable') {
    return L('Pix indisponível no momento. Tente o cartão ou volte mais tarde.', 'PIX is unavailable right now. Try a card or come back later.', 'PIX no está disponible ahora. Prueba con tarjeta o vuelve más tarde.')
  }
  return code ?? L('Não consegui abrir o pagamento agora.', 'Couldn\'t open checkout right now.', 'No pude abrir el pago ahora.')
}

/** Error codes a checkout of the annual Patrono plan or Black Friday can return on purpose. */
export function isOfferErrorCode(code: string | undefined): boolean {
  return code === 'billing-plan-not-eligible' || code === 'billing-promo-closed' || code === 'billing-promo-sold-out'
    || code === 'billing-promo-misconfigured' || code === 'billing-offer-check-failed'
    || code === 'billing-promo-already-used' || code === 'billing-promo-pending' || code === 'billing-promo-attempt-closed'
    || code === 'woovi-active-checkout'
}
