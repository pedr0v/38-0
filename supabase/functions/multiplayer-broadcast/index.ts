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

const CAMPAIGN = 'multiplayer-launch-v1'
const FROM = '38-0 <naoresponda@38zero.com.br>'
const SUBJECT = 'O multiplayer do 38-0 tá on — e tem sala aberta agora'
const CTA_URL = 'https://38zero.com.br/multi?utm_source=email&utm_campaign=multiplayer-launch'

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function isMultiplayerBroadcastAuthorizedRequest(req: Request): boolean {
  const secret = Deno.env.get('MULTIPLAYER_BROADCAST_SECRET') ?? ''
  if (secret && timingSafeEqual(req.headers.get('x-broadcast-secret') ?? '', secret)) return true
  return isCronAuthorizedRequest(req)
}

Deno.serve(withSentry('multiplayer-broadcast', async (req) => {
  if (!isMultiplayerBroadcastAuthorizedRequest(req)) {
    return json({ ok: false, error: 'unauthorized' }, 401)
  }

  try {
    const url = new URL(req.url)
    const payload = parseEmailBroadcastPayload({
      campaign: CAMPAIGN,
      from: FROM,
      subject: SUBJECT,
      blocks: [
        { type: 'paragraph', parts: [{ text: 'Oi, craque!' }] },
        {
          type: 'paragraph',
          parts: [{ text: 'O modo multiplayer do 38-0 tá redondo — e é o jeito mais divertido de jogar.' }],
        },
        {
          type: 'paragraph',
          parts: [
            { text: 'Funciona assim: tem uma ' },
            { text: 'lista de salas abertas', bold: true },
            { text: ' esperando jogador. Você entra em uma e pronto, já tá dentro. Se preferir, cria a sua e chama quem você quiser pelo código da sala.' },
          ],
        },
        {
          type: 'paragraph',
          parts: [
            { text: 'Aí começa o ' },
            { text: 'draft ao vivo', bold: true },
            { text: ': 3 minutos no relógio, todo mundo montando ao mesmo tempo — e ninguém vê o time de ninguém. Os elencos só abrem quando o último jogador confirma. Aquele momento em que a lista aparece e você descobre que seu time ficou melhor que o de todo mundo? Não tem preço.' },
          ],
        },
        {
          type: 'paragraph',
          parts: [
            { text: 'Depois disso, a rodada roda ' },
            { text: 'ao vivo pra sala inteira ao mesmo tempo', bold: true },
            { text: '. Todo mundo vendo o mesmo gol cair, no mesmo segundo, com o chat da sala pegando fogo do lado.' },
          ],
        },
        {
          type: 'paragraph',
          parts: [
            { text: 'No fim tem ' },
            { text: 'artilheiros e assistências da sala', bold: true },
            { text: ' — pra provar quem montou o elenco e quem só teve sorte.' },
          ],
        },
        { type: 'cta' },
        {
          type: 'paragraph',
          parts: [
            { text: 'Jogar é grátis pra todo mundo. Se você é membro, ainda pode criar salas de ' },
            { text: 'Champions e Libertadores', bold: true },
            { text: ' — o pool completo, com os clubes que interessam.' },
          ],
        },
        { type: 'paragraph', parts: [{ text: 'Bola rolando,' }] },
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
      cta: { label: 'Entrar numa sala agora', url: CTA_URL },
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
    console.error('[multiplayer-broadcast]', message)
    return json({ ok: false, error: message }, 502)
  }
}))
