import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.108.2'
import { asBillingDbClient } from '../_shared/billing.ts'
import { processWooviPayment } from '../_shared/wooviBilling.ts'
import { patronUpgradeHandler } from '../_shared/patronUpgrade.ts'
import { wooviApiBaseUrl } from '../_shared/woovi.ts'
import { handleWooviWebhookRequest } from '../_shared/wooviWebhook.ts'
import { withSentry } from '../_shared/sentry.ts'

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
const db = asBillingDbClient(admin)

Deno.serve(withSentry('woovi-webhook', (req) => handleWooviWebhookRequest(req, {
  apiUrl: wooviApiBaseUrl(Deno.env.get('WOOVI_API_URL')),
  webhookSecret: Deno.env.get('WOOVI_WEBHOOK_SECRET'),
  processPayment: (payload) => processWooviPayment(db, payload, { onPatronUpgrade: patronUpgradeHandler(db) }),
})))
