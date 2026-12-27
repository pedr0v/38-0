// PAUSE a member's Asaas card subscription (stops future monthly charges) WITHOUT deleting it, so the
// saved card stays and the member can reactivate in one click — no re-checkout. Called by the client
// (src/billing.ts) with the user's JWT; looks up asaas_subscription_id, sets its status to INACTIVE and
// removes the charges Asaas already generated for it, which a pause alone leaves to bill the card.
// We DON'T revoke access immediately — they keep membership until paid_until, then it lapses on its own.
// asaas_canceled=true marks it paused so the UI shows "Reativar". A PIX-only member has no subscription.
// During the 7-day free trial (docs/member-trial.md) the subscription is REMOVED instead: nothing was
// paid, so there is nothing to resume.
// Deploy: `supabase functions deploy asaas-cancel`.
// Secrets needed: ASAAS_API_KEY.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.108.2'
import { AsaasRefusal, asaasFailure, pauseAsaasAgain, removeOpenAsaasCharges, updateAsaasSubscription } from '../_shared/asaasPause.ts'
import { closeRemovedSubscriptionCharges, removeAsaasSubscription } from '../_shared/memberTrial.ts'
import { withSentry } from '../_shared/sentry.ts'

const ASAAS_KEY = Deno.env.get('ASAAS_API_KEY')!

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

Deno.serve(withSentry('asaas-cancel', async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  try {
    const supa = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_ANON_KEY')!,
      { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } },
    )
    const { data: { user } } = await supa.auth.getUser()
    if (!user) return json({ error: 'unauthorized' }, 401)

    const { data: profile } = await supa.from('profiles').select('asaas_subscription_id').eq('id', user.id).maybeSingle()
    const subId = profile?.asaas_subscription_id as string | undefined
    if (!subId) return json({ error: 'no-subscription' }, 400) // PIX-only member: nothing to cancel
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)

    // A trial of this subscription still running: neither cancelled nor paid for the first time.
    const { data: running, error: trialError } = await admin.from('membership_trials')
      .select('id')
      .eq('user_id', user.id)
      .eq('provider', 'asaas')
      .eq('subscription_id', subId)
      .is('canceled_at', null)
      .is('converted_at', null)
      .maybeSingle()
    // Not knowing could pause a trial whose first charge then bills the card: the player tries again.
    if (trialError && trialError.code !== '42P01') {
      console.error('[asaas-cancel] trial not read', trialError.code ?? 'unknown')
      return json({ error: 'cancel-check-failed' }, 503)
    }
    if (running) {
      // Removed, not paused: the pending first charge goes with it, so nothing is charged.
      const removal = await removeAsaasSubscription(subId, { asaasApiKey: ASAAS_KEY })
      if (!removal.removed) {
        console.error('[asaas-cancel] trial subscription not removed', removal.reason, removal.detail ?? '')
        return json({ error: removal.description || 'asaas-error' }, 400)
      }
      // The pending first charge went with it: its row reads canceled, as a PAYMENT_DELETED writes it.
      await closeRemovedSubscriptionCharges(admin as unknown as Parameters<typeof closeRemovedSubscriptionCharges>[0], subId)
      const { data: canceled, error: cancelError } = await admin.rpc('cancel_membership_trial', { p_user_id: user.id })
      if (cancelError) {
        // The subscription is gone at Asaas; trying again finds it removed (404) and saves the cancel.
        console.error('[asaas-cancel] trial cancel not saved', cancelError.code ?? 'unknown', (cancelError.message ?? '').slice(0, 80))
        return json({ error: 'billing-trial-cancel-failed' }, 503)
      }
      const answer = canceled && typeof canceled === 'object' ? canceled as Record<string, unknown> : {}
      if (answer.status === 'converted') {
        // The first charge landed meanwhile: its paid time stays, and the removed subscription
        // renews nothing, so the profile no longer names it (unless a newer one took its place).
        const { error: clearError } = await admin.from('profiles')
          .update({ asaas_subscription_id: null }).eq('id', user.id).eq('asaas_subscription_id', subId)
        if (clearError) console.warn('[asaas-cancel] removed subscription still on the profile', clearError.code ?? 'unknown')
        return json({ ok: true })
      }
      return json({ ok: true, trial: true, accessUntil: answer.accessUntil ?? null })
    }

    // Pause it (status INACTIVE): stops generating charges, keeps the subscription + card so it can resume.
    try {
      await updateAsaasSubscription(ASAAS_KEY, subId, { status: 'INACTIVE' })
    } catch (error) {
      console.error('[asaas-cancel] subscription not paused', asaasFailure(error))
      return json({ error: (error instanceof AsaasRefusal && error.description) || 'asaas-error' }, 400)
    }
    // From here on a failure never reads as canceled: every step repeats, so trying again finishes it.
    try {
      await removeOpenAsaasCharges(ASAAS_KEY, subId)
    } catch (error) {
      console.error('[asaas-cancel] open charges not removed', asaasFailure(error))
      return json({ error: 'asaas-error' }, 503)
    }
    const { error: flagError } = await admin.from('profiles')
      .update({ asaas_canceled: true }).eq('id', user.id).eq('asaas_subscription_id', subId)
    if (flagError) console.error('[asaas-cancel] cancel not saved', flagError.code ?? 'unknown')
    // A resume may have made the card active after the pause above and before this write, and the app
    // would call canceled a card that charges. An error can be a lost answer to a write that was made,
    // so it goes through here too. Pausing twice changes nothing otherwise.
    const again = await pauseAsaasAgain(ASAAS_KEY, subId, 'asaas-cancel')
    if (!again.paused || !again.chargesRemoved) {
      // While something can still bill the card, the app keeps the cancel button: trying again finishes it.
      const { error: reopenError } = await admin.from('profiles')
        .update({ asaas_canceled: false }).eq('id', user.id).eq('asaas_subscription_id', subId)
      if (reopenError) console.error('[asaas-cancel] subscription may still charge: profile may say canceled', reopenError.code ?? 'unknown')
      return json({ error: 'asaas-error' }, 503)
    }
    if (flagError) return json({ error: 'cancel-not-saved' }, 503)

    return json({ ok: true })
  } catch (e) {
    return json({ error: String(e) }, 400)
  }
}))
