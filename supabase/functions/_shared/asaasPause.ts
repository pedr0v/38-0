import { asaasText, listAsaasPayments, type AsaasPayment } from './asaasPayments.ts'
import { errorMessage, errorName } from './errorLabel.ts'
import { asaasErrorDetail } from './membershipRails.ts'

const ASAAS_API = 'https://api.asaas.com/v3'
const OPEN_STATUSES = new Set(['PENDING', 'OVERDUE'])

/** Asaas answered, and the answer is not the one asked for. `description` is its text for the player's screen. */
export class AsaasRefusal extends Error {
  constructor(reason: string, readonly detail?: string, readonly description?: string) {
    super(reason)
  }
}

/** What a log line says of a failed call. A code of ours as it is; a runtime message can carry the address called, so only its name. */
export function asaasFailure(error: unknown): string {
  if (error instanceof AsaasRefusal) return [error.message, error.detail].filter(Boolean).join(' | ')
  const message = errorMessage(error)
  return /\s/.test(message) ? errorName(error) : message
}

/** Changes a subscription and answers the date of its next charge as Asaas now holds it. Throws when refused. */
export async function updateAsaasSubscription(
  apiKey: string,
  subscriptionId: string,
  change: { status: 'ACTIVE' | 'INACTIVE'; nextDueDate?: string },
): Promise<string | undefined> {
  const response = await fetch(`${ASAAS_API}/subscriptions/${encodeURIComponent(subscriptionId)}`, {
    method: 'PUT',
    headers: { access_token: apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify(change),
    signal: AbortSignal.timeout(15_000),
  })
  if (!response.ok) {
    const detail = await asaasErrorDetail(response.clone())
    const body = await response.json().catch(() => null)
    throw new AsaasRefusal(`asaas-subscription-update-http-${response.status}`, detail, asaasText(body?.errors?.[0]?.description))
  }
  const body = await response.json().catch(() => null)
  return asaasText(body?.nextDueDate)
}

/** The day of a moment in the calendar Asaas bills by, `YYYY-MM-DD`. */
export const billingDay = (at: Date) => new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(at)

/** A charge nobody paid yet that can still bill the card. */
export function isOpenAsaasCharge(charge: AsaasPayment): boolean {
  return charge.deleted !== true && OPEN_STATUSES.has(String(charge.status))
}

/**
 * Removes every charge of a subscription that nobody paid yet. Asaas generates a charge up to 40
 * days before it is due, and pausing the subscription does not stop it: the card is still billed on
 * the due date. A paid charge is never touched, and one that is already gone (404) counts as
 * removed. Throws when the list or a removal fails; running it again finishes what is left.
 * `listed`: the charges a caller already read, to remove none that appeared since.
 */
export async function removeOpenAsaasCharges(
  apiKey: string, subscriptionId: string, listed?: readonly AsaasPayment[],
): Promise<void> {
  const charges = listed ?? await listAsaasPayments(apiKey, { subscription: subscriptionId })
  for (const charge of charges.filter(isOpenAsaasCharge)) {
    const response = await fetch(`${ASAAS_API}/payments/${encodeURIComponent(String(charge.id))}`, {
      method: 'DELETE',
      headers: { access_token: apiKey },
      signal: AbortSignal.timeout(15_000),
    })
    if (!response.ok && response.status !== 404) {
      throw new AsaasRefusal(`asaas-payment-delete-http-${response.status}`, await asaasErrorDetail(response))
    }
  }
}

/**
 * Pauses a subscription that a resume may have left active, and removes the charges Asaas can
 * generate as soon as it is active. Never throws: a failure is logged under the name of the function.
 */
export async function pauseAsaasAgain(
  apiKey: string,
  subscriptionId: string,
  caller: 'asaas-cancel' | 'asaas-reactivate' | 'trial-restart',
): Promise<{ paused: boolean; chargesRemoved: boolean }> {
  try {
    await updateAsaasSubscription(apiKey, subscriptionId, { status: 'INACTIVE' })
  } catch (error) {
    console.error(`[${caller}] subscription may still charge: not paused again`, asaasFailure(error))
    return { paused: false, chargesRemoved: false }
  }
  try {
    await removeOpenAsaasCharges(apiKey, subscriptionId)
  } catch (error) {
    console.error(`[${caller}] subscription may still charge: paused again, open charges not removed`, asaasFailure(error))
    return { paused: true, chargesRemoved: false }
  }
  return { paused: true, chargesRemoved: true }
}
