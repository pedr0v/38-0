// Payment evidence belongs to the dashboard read model. It never changes access or billing rows.
export interface AdminPaymentAttempt {
  provider?: string | null
  attemptKey?: string | null
  paymentId?: string | null
  checkoutId?: string | null
  subscriptionId?: string | null
  userId?: string | null
  status?: string | null
  providerStatus?: string | null
  eventId?: string | null
  eventType?: string | null
  plan?: string | null
  amount?: number | null
  currency?: string | null
  createdAt?: string | null
  updatedAt?: string | null
  paymentAt?: string | null
  paymentDateSource?: 'grant' | 'recorded' | 'updated'
}

export interface AdminPaymentGrant {
  provider: string | null
  grantKey: string | null
  eventId?: string | null
  eventType?: string | null
  userId?: string | null
  createdAt?: string | null
}

function key(provider: string | null | undefined, id: string): string {
  return `${provider ?? 'unknown'}:${id}`
}

function grantAttemptKey(grant: AdminPaymentGrant): string | null {
  if (grant.eventType === 'CHECKOUT_PAYMENT_ALIAS') return null
  const id = grant.grantKey ?? ''
  if (grant.provider === 'woovi' && /^(charge|installment):/.test(id)) return id.replace(/^[^:]+:/, 'payment:')
  if ((grant.provider === 'asaas' || grant.provider === 'abacatepay') && /^(checkout|payment):/.test(id)) return id
  return null
}

function isPaymentRecord(attempt: AdminPaymentAttempt): boolean {
  const id = attempt.attemptKey ?? ''
  const event = attempt.eventType ?? ''
  if (event === 'CHECKOUT_PAYMENT_ALIAS') return false
  if (/^(subscription|customer|refund|dispute):/.test(id)) return false
  if (event.startsWith('customer.subscription.') || event.startsWith('refund.') || event.startsWith('charge.dispute.')) return false
  if (attempt.provider === 'woovi' && /^(attempt|event):/.test(id)) return false
  return true
}

export function adminPaymentIdentity(attempt: AdminPaymentAttempt): string {
  return key(attempt.provider, attempt.paymentId ? `payment:${attempt.paymentId}` : attempt.attemptKey ?? '')
}

// Grants retain the first approval date. Reconciliation can overwrite both status and updated_at.
export function canonicalAdminPayments(
  attempts: readonly AdminPaymentAttempt[],
  grants: readonly AdminPaymentGrant[] = [],
): AdminPaymentAttempt[] {
  const rows = attempts.map((attempt) => ({ ...attempt }))
  const byAttempt = new Map(rows.map((row) => [key(row.provider, row.attemptKey ?? ''), row]))
  for (const grant of grants) {
    const attemptKey = grantAttemptKey(grant)
    if (!attemptKey || !grant.createdAt) continue
    const mapKey = key(grant.provider, attemptKey)
    let row = byAttempt.get(mapKey)
    if (!row) {
      row = {
        provider: grant.provider, attemptKey, userId: grant.userId,
        paymentId: attemptKey.startsWith('payment:') ? attemptKey.slice(8) : null,
        checkoutId: attemptKey.startsWith('checkout:') ? attemptKey.slice(9) : null,
        eventId: grant.eventId, eventType: grant.eventType,
        createdAt: grant.createdAt,
      }
      rows.push(row)
      byAttempt.set(mapKey, row)
    }
    if (row.userId && grant.userId && row.userId !== grant.userId) continue
    // A later refund or chargeback must not become a new approval.
    if (/REFUND|CHARGEBACK|DELETED|DISPUTE/i.test(`${row.eventType ?? ''} ${row.providerStatus ?? ''}`)) continue
    row.userId ??= grant.userId
    row.status = 'approved'
    if (row.paymentDateSource !== 'grant' || Date.parse(grant.createdAt) < Date.parse(row.paymentAt ?? '')) {
      row.paymentAt = grant.createdAt
      row.paymentDateSource = 'grant'
    }
  }

  const approved = rows.filter((row) => row.status === 'approved' && isPaymentRecord(row))
  const checkoutsWithPayments = new Set(approved.filter((row) => row.checkoutId && row.paymentId)
    .map((row) => key(row.provider, `${row.userId}:checkout:${row.checkoutId}`)))
  const payments = new Map<string, AdminPaymentAttempt>()
  for (const row of approved) {
    if (!row.userId || (!row.paymentId && !row.attemptKey)) continue
    if (!row.paymentId && row.checkoutId && checkoutsWithPayments.has(key(row.provider, `${row.userId}:checkout:${row.checkoutId}`))) continue
    const immutableRecord = /^(payment|charge|installment):/.test(row.attemptKey ?? '')
    const paymentAt = row.paymentAt ?? (immutableRecord ? row.createdAt ?? row.updatedAt : row.updatedAt ?? row.createdAt)
    if (!paymentAt || !Number.isFinite(Date.parse(paymentAt))) continue
    const candidate: AdminPaymentAttempt = {
      ...row,
      paymentAt,
      paymentDateSource: row.paymentDateSource ?? (immutableRecord ? 'recorded' : 'updated'),
    }
    const identity = `${row.userId}:${adminPaymentIdentity(row)}`
    const current = payments.get(identity)
    if (!current) {
      payments.set(identity, candidate)
      continue
    }
    const datePriority = { grant: 3, recorded: 2, updated: 1 }
    const preferCandidate = datePriority[candidate.paymentDateSource!] > datePriority[current.paymentDateSource!] ||
      (candidate.paymentDateSource === current.paymentDateSource && Date.parse(paymentAt) < Date.parse(current.paymentAt!))
    const preferred = preferCandidate ? candidate : current
    const other = preferCandidate ? current : candidate
    payments.set(identity, {
      ...other, ...preferred,
      amount: preferred.amount ?? other.amount,
      currency: preferred.currency ?? other.currency,
      plan: preferred.plan ?? other.plan,
    })
  }
  return [...payments.values()]
}

// Only checkout creation rows belong in the conversion cohort. Renewals and webhooks do not.
export function adminCheckoutAttempts(
  attempts: readonly AdminPaymentAttempt[],
  payments: readonly AdminPaymentAttempt[] = [],
): AdminPaymentAttempt[] {
  const checkoutKey = (row: AdminPaymentAttempt) =>
    JSON.stringify([row.provider, row.userId, row.checkoutId ?? row.attemptKey])
  const paidCheckouts = new Set(payments.filter((row) => row.userId && row.checkoutId).map(checkoutKey))
  const checkouts = new Map<string, AdminPaymentAttempt>()
  for (const attempt of attempts) {
    if (!/^(checkout|attempt):/.test(attempt.attemptKey ?? '')) continue
    const identity = checkoutKey(attempt)
    const current = checkouts.get(identity)
    if (!current || Date.parse(attempt.createdAt ?? '') < Date.parse(current.createdAt ?? '')) {
      checkouts.set(identity, { ...attempt, status: current?.status === 'approved' ? 'approved' : attempt.status })
    } else if (attempt.status === 'approved') current.status = 'approved'
  }
  return [...checkouts.values()].map((attempt) => ({
    ...attempt,
    status: attempt.checkoutId && paidCheckouts.has(checkoutKey(attempt)) ? 'approved' : attempt.status,
  }))
}
