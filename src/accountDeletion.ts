// The question before an account is deleted, and what to say when it was not. The account drawer
// and the profile hub of the app shell both use them: one place for what deleting does not do to a
// subscription, and for the refusals of auth.deleteAccount.

import type { DeletionResult } from './authContext'
import { failureMessage, unavailableMessage } from './backendStatus'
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

/**
 * What the player reads when auth.deleteAccount did not delete: a sentence for each of its own
 * refusals, never their code. Any other cause reads as in every failed action.
 */
export function accountDeletionFailure(error?: string): string {
  if (error === 'account-changed') {
    return L(
      'Você entrou em outra conta. Nada foi apagado.',
      'You are signed in to another account now. Nothing was deleted.',
      'Ahora estás en otra cuenta. No se borró nada.',
    )
  }
  if (error === 'session-ended') {
    return L(
      'Sua sessão terminou. Nada foi apagado. Entre de novo para apagar a conta.',
      'Your session ended. Nothing was deleted. Sign in again to delete the account.',
      'Tu sesión terminó. No se borró nada. Entra de nuevo para borrar la cuenta.',
    )
  }
  const base = L('Não consegui apagar a conta agora.', 'Couldn\'t delete the account right now.', 'No pude borrar la cuenta ahora.')
  return error === 'session-unavailable' ? unavailableMessage(base) : failureMessage(base, error)
}

/** The refusals that say the account asked about is no longer the one on this device. */
export function accountDeletionLostAccount(error?: string): boolean {
  return error === 'account-changed' || error === 'session-ended'
}

// A refusal that explains a lost account must survive the profile remount.
export function reportDeletion(result: DeletionResult, isCurrent: () => boolean): boolean {
  if (result.stale) return false
  if (isCurrent()) return true
  return result.ok ? result.signedOut?.() === true : accountDeletionLostAccount(result.error)
}
