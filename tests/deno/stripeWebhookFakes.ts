// The two SDKs of stripe-webhook for tests/deno/stripeWebhookSavedPeriodDb.ts, which runs the real
// function: tests/deno/stripe-webhook-import-map.json points both URLs here. No request leaves.
import type { Row } from './postgrestOver.ts'

export const fakes = {
  /** What Stripe knows by subscription id; an id that is not here cannot be read. */
  subscriptions: new Map<string, Row>(),
  /** The database client the function gets. */
  client: null as unknown,
}

export default class FakeStripe {
  webhooks = { constructEventAsync: (body: string) => Promise.resolve(JSON.parse(body)) }
  subscriptions = {
    retrieve: (id: string) => {
      const found = fakes.subscriptions.get(id)
      return found ? Promise.resolve(structuredClone(found)) : Promise.reject(new Error('Stripe did not answer'))
    },
  }
  invoices = { retrieve: () => Promise.resolve({ payment_intent: null }) }
}

export const createClient = () => fakes.client
