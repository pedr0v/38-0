// The charges Asaas still holds for card subscriptions their owner canceled (asaas-admin-reconcile,
// service role). Asaas generates a charge up to 40 days before it is due and pausing the
// subscription does not stop it, so a cancel made before asaas-cancel removed them can still bill
// the card. Without `apply` it only reads. With it, the subscription is paused and its open charges
// removed, as asaas-cancel does. It never writes to the database, so nobody's access changes.
//
// Only short md5 digests, statuses, due dates, values and fixed codes leave this module.
import { createHash } from 'node:crypto'
import { asaasFailure, isOpenAsaasCharge, removeOpenAsaasCharges, updateAsaasSubscription } from './asaasPause.ts'
import { asaasText, listAsaasPayments, type AsaasPayment } from './asaasPayments.ts'
import type { BillingDbClient } from './billing.ts'
import { asaasGet } from './doubleCharge.ts'
import { dbRows, type PagedSelect } from './trialCheckoutReport.ts'

/** No account starts after this long: what is left goes to the next call, which starts at `next`. */
const START_BUDGET_MS = 60_000

const SUBSCRIPTION_STATUSES = ['ACTIVE', 'INACTIVE', 'EXPIRED', 'DELETED', 'NOT_FOUND', 'OTHER'] as const
type SubscriptionStatus = typeof SUBSCRIPTION_STATUSES[number]
/** These generate no more charges, so there is nothing to pause. */
const ENDED = new Set<SubscriptionStatus>(['EXPIRED', 'DELETED', 'NOT_FOUND'])

interface AsaasState {
  status: SubscriptionStatus
  openCharges: { status: string; dueDate: string | null; value: number | null }[]
}

/**
 * `removed`: paused, open charges removed, and a new read shows it. `already`: nothing was left to
 * do. `not-canceled`: the profile changed before anything was done, so nothing was. `changed`: it
 * changed while this ran, or could not be read after, so a person should look at the subscription.
 * `unconfirmed`: Asaas accepted everything and the new read does not show it.
 */
export type CanceledChargesResult = 'removed' | 'already' | 'not-canceled' | 'changed' | 'unconfirmed' | 'failed'

export interface CanceledChargesEntry {
  account: string
  subscription: string
  /** Null when Asaas could not be read: `failure` says why. */
  before: AsaasState | null
  result?: CanceledChargesResult
  after?: AsaasState | null
  failure?: string
}

export interface CanceledChargesReport {
  canceledCharges: true
  apply: boolean
  entries: CanceledChargesEntry[]
  /** Where the next call starts, or null when every account was looked at. */
  next: string | null
}

const md5 = (value: string) => createHash('md5').update(value).digest('hex')

/** A code of ours or a fixed word. Any other text could carry an address or an id. */
function failureCode(error: unknown): string {
  if (error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name)) return 'asaas-timeout'
  const message = error instanceof Error ? error.message : ''
  return /^[a-z]+(-[a-z]+)+(-\d{3})?$/.test(message) ? message : 'call-failed'
}

async function readSubscription(apiKey: string, id: string): Promise<{ status: SubscriptionStatus; nextDueDate?: string }> {
  const found = await asaasGet({ deps: { asaasApiKey: apiKey } }, `/subscriptions/${encodeURIComponent(id)}`)
  if (!found) return { status: 'NOT_FOUND' }
  if (found.id !== id) throw new Error('asaas-subscription-unreadable')
  const known = SUBSCRIPTION_STATUSES.find((status) => status === found.status)
  return { status: found.deleted === true ? 'DELETED' : known ?? 'OTHER', nextDueDate: asaasText(found.nextDueDate) }
}

async function readState(apiKey: string, id: string): Promise<AsaasState> {
  const { status } = await readSubscription(apiKey, id)
  const open = (await listAsaasPayments(apiKey, { subscription: id })).filter(isOpenAsaasCharge)
  return {
    status,
    openCharges: open.map((charge: AsaasPayment) => ({
      status: String(charge.status),
      dueDate: /^\d{4}-\d{2}-\d{2}/.exec(asaasText(charge.dueDate) ?? '')?.[0] ?? null,
      value: typeof charge.value === 'number' ? charge.value : null,
    })),
  }
}

/** Nothing can bill the card any more. */
const stopped = (state: AsaasState) => (state.status === 'INACTIVE' || ENDED.has(state.status)) && !state.openCharges.length

/** `resumed`: a profile holds this subscription uncanceled. `moved`: the person's profile no longer holds it. */
async function ownership(db: BillingDbClient, userId: string, subscriptionId: string): Promise<'canceled' | 'resumed' | 'moved'> {
  const { data, error } = await db.from('profiles').select('id,asaas_canceled').eq('asaas_subscription_id', subscriptionId)
  if (error || !data) {
    console.error('[asaas-canceled-charges] profile not read', error?.code ?? 'unknown')
    throw new Error('profile-read-failed')
  }
  if (data.some((row) => row.asaas_canceled !== true)) return 'resumed'
  return data.some((row) => row.id === userId) ? 'canceled' : 'moved'
}

async function stopCharging(
  db: BillingDbClient, apiKey: string, userId: string, subscriptionId: string, before: AsaasState,
): Promise<{ result: CanceledChargesResult; failure?: string }> {
  if (await ownership(db, userId, subscriptionId) !== 'canceled') return { result: 'not-canceled' }
  if (stopped(before)) return { result: 'already' }
  const pauses = before.status !== 'INACTIVE' && !ENDED.has(before.status)
  let failure: string | undefined
  try {
    if (pauses) await updateAsaasSubscription(apiKey, subscriptionId, { status: 'INACTIVE' })
    // The list comes before the profile read, so a charge of a resume saved after it is never removed.
    const listed = await listAsaasPayments(apiKey, { subscription: subscriptionId })
    if (await ownership(db, userId, subscriptionId) === 'canceled') await removeOpenAsaasCharges(apiKey, subscriptionId, listed)
  } catch (error) {
    console.error('[asaas-canceled-charges] subscription may still charge', asaasFailure(error))
    failure = failureCode(error)
  }
  try {
    const owner = await ownership(db, userId, subscriptionId)
    if (owner === 'canceled') return failure ? { result: 'failed', failure } : { result: 'removed' }
    // asaas-reactivate saves the profile after it makes the card active, so the pause above may have
    // undone a resume the app already shows. Only that pause is undone, never one of someone else.
    if (owner === 'resumed' && pauses) {
      const held = await readSubscription(apiKey, subscriptionId)
      if (held.status === 'INACTIVE') {
        if (!held.nextDueDate) throw new Error('asaas-next-due-date-missing')
        await updateAsaasSubscription(apiKey, subscriptionId, { status: 'ACTIVE', nextDueDate: held.nextDueDate })
      }
    }
  } catch (error) {
    console.error('[asaas-canceled-charges] resumed subscription may be paused', asaasFailure(error))
    failure = failureCode(error)
  }
  return failure ? { result: 'changed', failure } : { result: 'changed' }
}

async function visit(
  db: BillingDbClient, apiKey: string, userId: string, subscriptionId: string, apply: boolean,
): Promise<CanceledChargesEntry> {
  const entry: CanceledChargesEntry = {
    account: md5(userId).slice(0, 8), subscription: md5(subscriptionId).slice(0, 6), before: null,
  }
  try {
    entry.before = await readState(apiKey, subscriptionId)
    if (!apply) return entry
    Object.assign(entry, await stopCharging(db, apiKey, userId, subscriptionId, entry.before))
  } catch (error) {
    console.error('[asaas-canceled-charges] account not finished', entry.account, asaasFailure(error))
    entry.failure = failureCode(error)
    if (!apply) return entry
    entry.result = 'failed'
  }
  if (!entry.before || entry.result === 'already' || entry.result === 'not-canceled') return entry
  try {
    entry.after = await readState(apiKey, subscriptionId)
    if (entry.result === 'removed' && !stopped(entry.after)) entry.result = 'unconfirmed'
  } catch (error) {
    entry.after = null
    entry.failure ??= failureCode(error)
    if (entry.result === 'removed') entry.result = 'unconfirmed'
  }
  return entry
}

/** One call looks at the accounts that come after `after`, in the order of the md5 of their ids. */
export async function canceledChargesReport(
  db: BillingDbClient, apiKey: string, options: { apply: boolean; after?: string },
): Promise<CanceledChargesReport> {
  const stopStartingAt = Date.now() + START_BUDGET_MS
  const profiles = await dbRows(
    () => (db.from('profiles').select('id,asaas_subscription_id') as unknown as PagedSelect).eq('asaas_canceled', true),
    'id', 'canceled-profiles',
  )
  const pending = profiles.flatMap((row) => {
    const subscriptionId = asaasText(row.asaas_subscription_id)
    return subscriptionId ? [{ userId: String(row.id), subscriptionId, position: md5(String(row.id)) }] : []
  }).filter(({ position }) => position > (options.after ?? '')).sort((a, b) => a.position < b.position ? -1 : 1)
  const entries: CanceledChargesEntry[] = []
  for (const { userId, subscriptionId } of pending) {
    if (entries.length && Date.now() >= stopStartingAt) break
    entries.push(await visit(db, apiKey, userId, subscriptionId, options.apply))
  }
  return {
    canceledCharges: true, apply: options.apply, entries,
    next: entries.length < pending.length ? pending[entries.length - 1].position : null,
  }
}
