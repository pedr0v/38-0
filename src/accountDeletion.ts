// The question before an account is deleted. The account drawer and the profile hub of the app
// shell both ask it: one place for what deleting does not do to a subscription.

import { L } from './i18n'
import { nativeBillingConfigured } from './nativeBilling'

interface DeletionAccount {
  provider: string | null
  subscriptionActive: boolean
}

/** The question, and what deleting does and does not do given the subscription of the account. */
export function accountDeletionQuestion(account: DeletionAccount): { title: string; text: string } {
  const title = L(
    'Apagar sua conta e sala de troféus do 38-0?',
    'Delete your 38-0 account and trophy room?',
    '¿Borrar tu cuenta y sala de trofeos de 38-0?',
  )
  const activeStoreSubscription = (account.provider === 'apple' || account.provider === 'google') && account.subscriptionActive
  if (activeStoreSubscription) {
    return {
      title,
      text: L(
        'Sua assinatura Apple/Google ainda está ativa. Use "Gerenciar / cancelar assinatura" para parar futuras cobranças na loja. Apagar a conta agora remove só os dados do 38-0.',
        'Your Apple/Google subscription is still active. Use "Manage / cancel subscription" to stop future store billing. Deleting now only removes 38-0 app data.',
        'Tu suscripción Apple/Google sigue activa. Usa "Gestionar / cancelar suscripción" para parar futuros cobros de la tienda. Borrar ahora solo elimina los datos de 38-0.',
      ),
    }
  }
  return {
    title,
    text: nativeBillingConfigured()
      ? L(
          'Essa ação não cancela assinaturas ativas na Apple/Google.',
          'This does not cancel active Apple/Google subscriptions.',
          'Esto no cancela suscripciones activas de Apple/Google.',
        )
      : L(
          'Essa ação não cancela assinaturas ativas nos provedores de pagamento.',
          'This does not cancel active subscriptions with payment providers.',
          'Esto no cancela suscripciones activas con proveedores de pago.',
        ),
  }
}
