import { verifyWooviWebhook, wooviText, type WooviRecord } from './woovi.ts'
import type { WooviProcessResult } from './wooviBilling.ts'
import { errorMessage } from './errorLabel.ts'

interface WooviWebhookDependencies {
  apiUrl: string | null
  webhookSecret?: string
  processPayment: (payload: unknown) => Promise<WooviProcessResult>
  verifyWebhook?: typeof verifyWooviWebhook
}

function record(value: unknown): WooviRecord {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as WooviRecord : {}
}

const WOOVI_SUPPORTED_WEBHOOK_EVENTS = new Set([
  'OPENPIX:CHARGE_COMPLETED',
  'PIX_AUTOMATIC_APPROVED',
  'PIX_AUTOMATIC_REJECTED',
  'PIX_AUTOMATIC_COBR_COMPLETED',
])

export function isWooviWebhookRegistrationProbe(payload: unknown): boolean {
  const root = record(payload)
  const keys = Object.keys(root).sort()
  const createdAt = wooviText(root.data_criacao)
  const hasTestMarker = root.evento === 'teste_webhook'
  const exactKeys = keys.length === 2
    ? keys[0] === 'data_criacao' && keys[1] === 'event'
    : keys.length === 3
      && keys[0] === 'data_criacao' && keys[1] === 'event' && keys[2] === 'evento'
      && hasTestMarker
  return exactKeys
    && WOOVI_SUPPORTED_WEBHOOK_EVENTS.has(wooviText(root.event) ?? '')
    && !!createdAt
    && Number.isFinite(Date.parse(createdAt))
}

export async function handleWooviWebhookRequest(
  req: Request,
  dependencies: WooviWebhookDependencies,
): Promise<Response> {
  if (req.method !== 'POST') return new Response('method not allowed', { status: 405 })
  if (!dependencies.apiUrl) return new Response('woovi not configured', { status: 503 })

  const rawBody = new Uint8Array(await req.arrayBuffer())
  const authentic = await (dependencies.verifyWebhook ?? verifyWooviWebhook)(rawBody, req.headers, {
    apiUrl: dependencies.apiUrl,
    webhookSecret: wooviText(dependencies.webhookSecret),
  })
  if (!authentic) return new Response('invalid signature', { status: 401 })

  let payload: unknown
  try {
    payload = JSON.parse(new TextDecoder().decode(rawBody))
  } catch {
    return new Response('invalid body', { status: 400 })
  }

  if (isWooviWebhookRegistrationProbe(payload)) return new Response(null, { status: 200 })

  try {
    const result = await dependencies.processPayment(payload)
    if (result.state === 'failed') {
      console.error('[woovi-webhook] invalid payment evidence', result.eventType, result.reason)
      return new Response('invalid payment evidence', { status: 500 })
    }
    if (result.state === 'duplicate') console.log('[woovi-webhook] duplicate grant ignored', result.eventType)
    return new Response(result.state === 'pending' ? 'ignored' : 'ok', { status: 200 })
  } catch (error) {
    console.error('[woovi-webhook] processing failed', errorMessage(error))
    return new Response('processing failed', { status: 500 })
  }
}
