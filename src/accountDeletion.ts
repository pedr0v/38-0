// The question before an account is deleted, outside the account drawer: the profile hub of the app
// shell asks it. The drawer (AccountModal, pinned by the release gate) prints the same three texts;
// when it is next opened for a store version it should read them from here.

import { L } from './i18n'
import { nativeBillingConfigured } from './nativeBilling'

interface DeletionAccount {
  provider: string | null
  subscriptionActive: boolean
}

/** What deleting does and does not do, given the subscription of the account. */
export function accountDeletionWarning(account: DeletionAccount): string {
  const activeStoreSubscription = (account.provider === 'apple' || account.provider === 'google') && account.subscriptionActive
  if (activeStoreSubscription) {
    return L(
      'Sua assinatura Apple/Google ainda está ativa. Use "Gerenciar / cancelar assinatura" para parar futuras cobranças na loja. Apagar a conta agora remove só os dados do 38-0. Continuar?',
      'Your Apple/Google subscription is still active. Use "Manage / cancel subscription" to stop future store billing. Deleting now only removes 38-0 app data. Continue?',
      'Tu suscripción Apple/Google sigue activa. Usa "Gestionar / cancelar suscripción" para parar futuros cobros de la tienda. Borrar ahora solo elimina los datos de 38-0. ¿Continuar?',
    )
  }
  return nativeBillingConfigured()
    ? L(
        'Apagar sua conta e sala de troféus do 38-0? Essa ação não cancela assinaturas ativas na Apple/Google.',
        'Delete your 38-0 account and trophy room? This does not cancel active Apple/Google subscriptions.',
        '¿Borrar tu cuenta y sala de trofeos de 38-0? Esto no cancela suscripciones activas de Apple/Google.',
      )
    : L(
        'Apagar sua conta e sala de troféus do 38-0? Essa ação não cancela assinaturas ativas nos provedores de pagamento.',
        'Delete your 38-0 account and trophy room? This does not cancel active subscriptions with payment providers.',
        '¿Borrar tu cuenta y sala de trofeos de 38-0? Esto no cancela suscripciones activas con proveedores de pago.',
      )
}
