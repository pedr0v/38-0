import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.108.2'
import { asBillingDbClient } from '../_shared/billing.ts'
import { isServiceRoleRequest, json, timingSafeEqual } from '../_shared/discord.ts'
import {
  buildFocusInvoice, createFocusClient, fiscalRecord, FOCUS_CREDENTIAL_REFUSED, FocusCredentialError,
  FocusInvoiceError, focusResultStatus,
  loadFocusPaymentProof, reconcileFocusInvoice, validateFiscalTemplate, type FocusEnvironment, type FocusPayment,
} from '../_shared/focusInvoice.ts'
import { wooviApiBaseUrl, wooviApiRequest, WooviApiError, wooviRecurringStartOf } from '../_shared/woovi.ts'
import { findWooviCheckoutAttempt } from '../_shared/wooviBilling.ts'
import { withFailureCategory, withSentry } from '../_shared/sentry.ts'

interface InvoiceRow extends FocusPayment {
  id: string
  reference: string
  environment: FocusEnvironment
  payload: Record<string, unknown> | null
  status: string
  attempts: number
}

Deno.serve(withSentry('focus-invoice-reconcile', async req => {
  if (req.method !== 'POST') return json({ error: 'method-not-allowed' }, 405)
  const serviceRole = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
  const cronSecret = Deno.env.get('FOCUS_NFE_CRON_SECRET') ?? ''
  const authorized = isServiceRoleRequest(req, serviceRole)
    || (!!cronSecret && timingSafeEqual(req.headers.get('x-cron-secret') ?? '', cronSecret))
  if (!authorized) return json({ error: 'unauthorized' }, 401)
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, serviceRole)
  const input = fiscalRecord(await req.json().catch(() => ({})))
  const { data: config, error: configError } = await admin.from('focus_invoice_config').select('*').eq('id', true).single()
  if (configError) {
    console.error('[focus-invoice] configuration read failed', configError.code)
    return json({ error: 'focus-config-read-failed' }, 503)
  }
  const environment = config.environment as FocusEnvironment
  const token = Deno.env.get(environment === 'production' ? 'FOCUS_NFE_PRODUCTION_TOKEN' : 'FOCUS_NFE_HOMOLOG_TOKEN') ?? ''
  const wooviUrl = wooviApiBaseUrl(Deno.env.get('WOOVI_API_URL'))
  const wooviAppId = Deno.env.get('WOOVI_APP_ID') ?? ''
  let template: Record<string, unknown>
  try {
    template = validateFiscalTemplate(config.fiscal_template)
  } catch (error) {
    const reason = error instanceof FocusInvoiceError ? error.message : 'focus-config-invalid'
    console.warn('[focus-invoice] configuration incomplete', reason)
    return json({ enabled: config.enabled, environment, ready: false, error: reason }, 503)
  }
  if (!token || !wooviUrl || !wooviAppId) {
    console.error('[focus-invoice] provider credentials missing')
    return json({ error: 'focus-provider-credentials-missing' }, 503)
  }
  if (!config.reviewed_at || !config.external_history_reviewed || !config.eligible_since) {
    return json({ enabled: config.enabled, ready: false, error: 'focus-fiscal-review-required' }, 503)
  }
  const loadProof = async (payment: FocusPayment, subscriptionId: string | null) => {
    const attempt = subscriptionId ? await findWooviCheckoutAttempt(asBillingDbClient(admin), payment.checkout_id) : null
    return loadFocusPaymentProof(payment, subscriptionId,
      path => wooviApiRequest(wooviUrl, wooviAppId, path), wooviRecurringStartOf(attempt?.context))
  }
  if (input.preview_payment === true) {
    const { data: payment, error } = await admin.from('billing_attempts')
      .select('payment_id,checkout_id,amount,created_at,subscription_id').eq('provider', 'woovi').eq('status', 'approved')
      .like('attempt_key', 'payment:%').gte('created_at', config.eligible_since)
      .order('created_at', { ascending: true }).limit(1).maybeSingle()
    if (error || !payment) return json({ error: 'focus-preview-payment-missing' }, 404)
    let response: Record<string, unknown> = {}
    try {
      response = await loadProof({ ...payment, paid_at: payment.created_at }, payment.subscription_id)
      const payload = buildFocusInvoice(template, { ...payment, paid_at: payment.created_at }, response)
      return json({ ready: true, environment, amount: payload.valor_servico,
        competence: payload.data_competencia, payload_fields: Object.keys(payload) })
    } catch (error) {
      const reason = error instanceof FocusInvoiceError ? error.message : 'focus-preview-provider-failed'
      console.warn('[focus-invoice] payment preview failed', reason.split(':')[0])
      const shape = (value: unknown, depth = 0): unknown => {
        if (depth > 4) return typeof value
        if (Array.isArray(value)) return value.slice(0, 1).map(item => shape(item, depth + 1))
        if (value && typeof value === 'object') return Object.fromEntries(
          Object.entries(value).map(([key, item]) => [key, shape(item, depth + 1)]),
        )
        return value === null ? 'null' : typeof value
      }
      return json({ ready: false, error: reason, provider_shape: shape(response) }, 422)
    }
  }
  // A preview never inserts a queue entry or sends a document to Focus.
  if (input.dry_run === true || !config.enabled) {
    const { data, error } = await admin.from('focus_invoices')
      .select('status').eq('environment', environment)
    if (error) {
      console.error('[focus-invoice] preview failed', error.code)
      return json({ error: 'focus-preview-failed' }, 500)
    }
    const counts: Record<string, number> = {}
    for (const row of data ?? []) counts[row.status] = (counts[row.status] ?? 0) + 1
    return json({ enabled: config.enabled, environment, ready: true, counts })
  }
  const { data: enqueued, error: enqueueError } = await admin.rpc('enqueue_focus_invoices')
  if (enqueueError) {
    console.error('[focus-invoice] enqueue failed', enqueueError.code)
    return json({ error: 'focus-enqueue-failed' }, 500)
  }
  const lease = crypto.randomUUID()
  const { data: claimed, error: claimError } = await admin.rpc('claim_focus_invoices', {
    p_lease_token: lease,
    p_limit: Number.isInteger(input.limit) ? Math.max(1, Math.min(Number(input.limit), 5)) : 3,
  })
  if (claimError) {
    console.error('[focus-invoice] claim failed', claimError.code)
    return json({ error: 'focus-claim-failed' }, 500)
  }
  const counts = { enqueued, claimed: claimed?.length ?? 0, authorized: 0, processing: 0, blocked: 0, canceled: 0, retry: 0 }
  const refusals: number[] = []
  const client = createFocusClient(environment, token)
  await Promise.all((claimed as InvoiceRow[]).map(async row => {
    const update = async (values: Record<string, unknown>) => {
      const { data, error } = await admin.from('focus_invoices')
        .update({ ...values, updated_at: new Date().toISOString() })
        .eq('id', row.id).eq('lease_token', lease).gt('lease_until', new Date().toISOString())
        .select('id').maybeSingle()
      if (error || !data) throw new FocusInvoiceError('focus-lease-write-failed')
    }
    try {
      const result = await reconcileFocusInvoice({
        reference: row.reference,
        savedPayload: row.payload,
        client,
        retryRejected: typeof input.retry_reference === 'string' && input.retry_reference === row.reference,
        prepare: async () => {
          const { data: payment, error } = await admin.from('billing_attempts').select('subscription_id,status')
            .eq('provider', 'woovi').eq('attempt_key', `payment:${row.payment_id}`).single()
          if (error || !payment || payment.status !== 'approved') throw new FocusInvoiceError('focus-payment-read-failed')
          const charge = await loadProof(row, payment.subscription_id)
          return buildFocusInvoice(template, row, charge)
        },
        savePayload: payload => update({ payload, status: 'processing' }),
      })
      const status = focusResultStatus(result)
      await update({
        status, provider_result: result,
        last_error: status === 'blocked' ? JSON.stringify(result).slice(0, 4000) : null,
        next_attempt_at: new Date(Date.now() + 5 * 60_000).toISOString(),
        lease_token: null, lease_until: null,
      })
      if (status === 'blocked') console.warn('[focus-invoice] provider rejected invoice', row.id)
      counts[status]++
    } catch (error) {
      const permanent = error instanceof FocusInvoiceError && error.permanent
      const reason = error instanceof FocusInvoiceError ? error.message
        : error instanceof WooviApiError ? error.diagnostic : 'focus-worker-error'
      const delay = Math.min(360, 2 ** Math.min(row.attempts, 9)) * 60_000
      try {
        await update({
          status: permanent ? 'blocked' : row.payload ? 'processing' : 'pending',
          last_error: reason, next_attempt_at: new Date(Date.now() + delay).toISOString(),
          lease_token: null, lease_until: null,
        })
      } catch {
        console.error('[focus-invoice] could not persist failure', row.id)
      }
      // The private queue stores detailed diagnostics. Logs expose only the category.
      if (error instanceof FocusCredentialError) refusals.push(error.status)
      else console.warn('[focus-invoice] invoice failed', row.id, reason.split(':')[0])
      if (permanent) counts.blocked++
      else counts.retry++
    }
  }))
  if (refusals.length) {
    // One alert for the whole run: every invoice was refused for the same reason, our credential.
    const statuses = [...new Set(refusals)].sort().join(',')
    console.error(`[focus-invoice] ${FOCUS_CREDENTIAL_REFUSED}: Focus answered ${statuses} in ${environment}, `
      + `${refusals.length} invoice(s) kept in the queue`)
    return withFailureCategory(
      json({ ok: false, error: FOCUS_CREDENTIAL_REFUSED, environment, ...counts }, 503), FOCUS_CREDENTIAL_REFUSED)
  }
  return json({ ok: true, environment, ...counts })
}))
