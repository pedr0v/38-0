import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.108.2'
import {
  createEmailBroadcastStore,
  EmailBroadcastValidationError,
  executeEmailBroadcast,
  parseEmailBroadcastPayload,
  parseLegacyBroadcastPage,
  type EmailBroadcastAdminClient,
} from '../_shared/emailBroadcast.ts'
import {
  isCronAuthorizedRequest,
  requiredEnv,
  timingSafeEqual,
} from '../_shared/discord.ts'
import { withSentry } from '../_shared/sentry.ts'

// A legacy one-off campaign. Its audience is the whole base, which the engine now refuses.
const CAMPAIGN = 'giveaway-extended-v1'
const FROM = '38-0 <naoresponda@38zero.com.br>'
const SUBJECT = 'A Seleção caiu. Teu prêmio, não.'
const CTA_URL = 'https://38zero.com.br/?utm_source=email&utm_medium=email&utm_campaign=giveaway-extended'

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function isGiveawayBroadcastAuthorizedRequest(req: Request): boolean {
  const secret = Deno.env.get('GIVEAWAY_BROADCAST_SECRET') ?? ''
  if (secret && timingSafeEqual(req.headers.get('x-broadcast-secret') ?? '', secret)) return true
  return isCronAuthorizedRequest(req)
}

Deno.serve(withSentry('giveaway-broadcast', async (req) => {
  if (!isGiveawayBroadcastAuthorizedRequest(req)) {
    return json({ ok: false, error: 'unauthorized' }, 401)
  }

  try {
    const url = new URL(req.url)
    const payload = parseEmailBroadcastPayload({
      campaign: CAMPAIGN,
      from: FROM,
      subject: SUBJECT,
      blocks: [
        { type: 'paragraph', parts: [{ text: 'Fala, craque!' }] },
        { type: 'paragraph', parts: [{ text: 'Notícia dupla do sorteio do 38-0:' }] },
        {
          type: 'paragraph',
          parts: [
            { text: '1. Foi extendido até 31/07.', bold: true },
            { text: ' Mais três semanas de chance.' },
          ],
        },
        {
          type: 'paragraph',
          parts: [
            { text: '2. O prêmio mudou — pra melhor.', bold: true },
            { text: ' A gente ia sortear uma camisa da Seleção, mas aí a Seleção caiu da Copa (sem comentários). Então decidimos: quem ganhar escolhe a camisa oficial que quiser — de qualquer clube ou seleção. Flamengo, Corinthians, Real Madrid, Avaí, qualquer outro... a escolha é tua.' },
          ],
        },
        {
          type: 'paragraph',
          parts: [{
            text: 'Como participar continua igual: joga o Desafio do Dia, compartilha o resultado no X ou Instagram marcando @jogue38zero, e pronto. Cada resultado compartilhado conta uma vez — dá pra participar todo dia.',
          }],
        },
        { type: 'cta' },
        { type: 'paragraph', parts: [{ text: 'Boa sorte — e escolhe uma camisa bonita.' }] },
        { type: 'paragraph', parts: [{ text: 'Time 38zero' }] },
        {
          type: 'paragraph',
          style: 'contact',
          parts: [
            { text: 'Dúvidas? Sugestões? Manda um e-mail pra ' },
            { text: 'pedro@38zero.com.br', href: 'mailto:pedro@38zero.com.br' },
          ],
        },
      ],
      cta: { label: 'Jogar o Desafio do Dia', url: CTA_URL },
      audience: 'all',
      dryRun: url.searchParams.get('mode') !== 'send',
      page: parseLegacyBroadcastPage(url),
    })
    const admin = createClient(
      requiredEnv('SUPABASE_URL'),
      requiredEnv('SUPABASE_SERVICE_ROLE_KEY'),
      { auth: { persistSession: false } },
    )
    const store = createEmailBroadcastStore(admin as unknown as EmailBroadcastAdminClient)
    const result = await executeEmailBroadcast({ store, payload })
    return json(result.body, result.status)
  } catch (error) {
    if (error instanceof EmailBroadcastValidationError) {
      return json({ ok: false, error: error.message }, 400)
    }
    const message = error instanceof Error ? error.message : String(error)
    console.error('[giveaway-broadcast]', message)
    return json({ ok: false, error: message }, 502)
  }
}))
