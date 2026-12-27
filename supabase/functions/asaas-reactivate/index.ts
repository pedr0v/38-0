// Reactivate a PAUSED Asaas subscription in one click — no re-checkout, no new payment. Called by the
// client (src/billing.ts) with the user's JWT; sets the subscription status back to ACTIVE with
// nextDueDate on the day the access it pays for ends. Asaas asks for a new nextDueDate on every
// reactivation (https://docs.asaas.com/reference/atualizar-assinatura-existente). An access that ended,
// or ends today, is refused: the card could be billed at once, and the button does not say so.
// Deploy: `supabase functions deploy asaas-reactivate`.
// Secrets needed: ASAAS_API_KEY.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.108.2'
import { AsaasRefusal, asaasFailure, removeOpenAsaasCharges, updateAsaasSubscription } from '../_shared/asaasPause.ts'
import { asBillingDbClient } from '../_shared/billing.ts'
import { brPlanFromKey } from '../_shared/brPlans.ts'
import { isLifetimeUntil } from '../_shared/membership.ts'
import { recordedRailTier, reopenRenewalPriceStep } from '../_shared/membershipRails.ts'
import { withSentry } from '../_shared/sentry.ts'

const ASAAS_KEY = Deno.env.get('ASAAS_API_KEY')!

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

/** The day of a moment in the calendar Asaas bills by, `YYYY-MM-DD`. */
const billingDay = (at: Date) => new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(at)

/** Undoes a resume that did not finish. Asaas can generate a charge as soon as the subscription is active, so that goes too. */
async function pauseAgain(subscriptionId: string): Promise<{ paused: boolean; chargesRemoved: boolean }> {
  try {
    await updateAsaasSubscription(ASAAS_KEY, subscriptionId, { status: 'INACTIVE' })
  } catch (error) {
    console.error('[asaas-reactivate] subscription may still charge: not paused again', asaasFailure(error))
    return { paused: false, chargesRemoved: false }
  }
  try {
    await removeOpenAsaasCharges(ASAAS_KEY, subscriptionId)
  } catch (error) {
    console.error('[asaas-reactivate] subscription may still charge: paused again, open charges not removed', asaasFailure(error))
    return { paused: true, chargesRemoved: false }
  }
  return { paused: true, chargesRemoved: true }
}

Deno.serve(withSentry('asaas-reactivate', async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  try {
    const supa = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_ANON_KEY')!,
      { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } },
    )
    const { data: { user } } = await supa.auth.getUser()
    if (!user) return json({ error: 'unauthorized' }, 401)

    const { data: profile } = await supa.from('profiles')
      .select('asaas_subscription_id,woovi_subscription_id,woovi_canceled,abacatepay_subscription_id,abacatepay_canceled')
      .eq('id', user.id)
      .maybeSingle()
    const subId = profile?.asaas_subscription_id as string | undefined
    if (!subId) return json({ error: 'no-subscription' }, 400)
    // No card subscription resumes next to another recurring rail that still charges the account: a live
    // PIX Automático authorization (the card -> PIX switch, #140) or an AbacatePay subscription. Same
    // rule as the account drawer (`liveRecurringRail`, src/profileBilling.ts) and as SQL
    // `membership_subscription_rail` (0118), held here for a direct call or a page from before it.
    const otherRail = profile?.woovi_subscription_id && profile.woovi_canceled !== true ? 'woovi'
      : profile?.abacatepay_subscription_id && profile.abacatepay_canceled !== true ? 'abacatepay'
        : null
    if (otherRail) return json({ error: 'other-rail-active', rail: otherRail }, 409)

    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
    const { data: access, error: accessError } = await admin.from('profiles')
      .select('paid,paid_until,patron_until,asaas_plan').eq('id', user.id).maybeSingle()
    if (accessError) {
      console.error('[asaas-reactivate] access not read', accessError.code ?? 'unknown')
      return json({ error: 'reactivate-check-failed' }, 503)
    }
    // An access that was taken away can leave its date behind, and the date alone gives no access.
    if (access?.paid !== true) return json({ error: 'access-lapsed' }, 409)
    // asaas_plan follows a price changed in place but can outlive its subscription; the billing rows
    // name the subscription but not such a change. Patrono runs its own clock, never past the member
    // one, so it counts only when neither says Membro: a wrong guess bills later, not sooner.
    let recordedTier: string | null
    try {
      recordedTier = await recordedRailTier(asBillingDbClient(admin), 'asaas', user.id, subId)
    } catch (error) {
      console.error('[asaas-reactivate] tier not read', asaasFailure(error))
      return json({ error: 'reactivate-check-failed' }, 503)
    }
    const tiers = [brPlanFromKey(access?.asaas_plan)?.tier, recordedTier]
    const until = tiers.includes('patron') && !tiers.includes('member') ? access?.patron_until : access?.paid_until
    if (isLifetimeUntil(until)) return json({ error: 'access-lifetime' }, 409)
    const untilMs = Date.parse(String(until ?? ''))
    const nextDueDate = Number.isFinite(untilMs) ? billingDay(new Date(untilMs)) : ''
    if (nextDueDate <= billingDay(new Date())) return json({ error: 'access-lapsed' }, 409)

    // A charge left from before the pause would bill the card next to the one of the new date.
    try {
      await removeOpenAsaasCharges(ASAAS_KEY, subId)
    } catch (error) {
      console.error('[asaas-reactivate] open charges not removed', asaasFailure(error))
      return json({ error: 'asaas-error' }, 503)
    }
    try {
      const held = await updateAsaasSubscription(ASAAS_KEY, subId, { status: 'ACTIVE', nextDueDate })
      if (held !== nextDueDate) throw new AsaasRefusal('asaas-next-due-date-not-applied')
    } catch (error) {
      console.error('[asaas-reactivate] subscription not resumed', asaasFailure(error))
      // It may be active on a date nobody asked for.
      await pauseAgain(subId)
      return json({ error: (error instanceof AsaasRefusal && error.description) || 'asaas-error' }, 400)
    }
    const { error: flagError } = await admin.from('profiles')
      .update({ asaas_canceled: false }).eq('id', user.id).eq('asaas_subscription_id', subId)
    if (flagError) {
      console.error('[asaas-reactivate] resume not saved', flagError.code ?? 'unknown')
      // The app may still say canceled, so the card must not be billed.
      const undone = await pauseAgain(subId)
      // While something can still bill the card, a resume that was saved keeps the cancel button.
      if (undone.paused && undone.chargesRemoved) {
        // An error can also be a lost answer to a write that was made: the app would say it renews.
        const { error: restoreError } = await admin.from('profiles')
          .update({ asaas_canceled: true }).eq('id', user.id).eq('asaas_subscription_id', subId)
        if (restoreError) console.error('[asaas-reactivate] paused again, not saved as canceled', restoreError.code ?? 'unknown')
        // Another request may have resumed the card after the pause above and before this write, and
        // the app would call canceled a card that charges. Pausing twice changes nothing otherwise.
        await pauseAgain(subId)
      }
      return json({ error: 'reactivate-not-saved' }, 503)
    }
    // A promo subscription paused before its move to the renewal price held has that step closed.
    // It charges again from here, so the step goes back to the scheduled retry (it never throws).
    await reopenRenewalPriceStep(asBillingDbClient(admin), { userId: user.id, subscriptionId: subId })

    return json({ ok: true })
  } catch (e) {
    return json({ error: String(e) }, 400)
  }
}))
