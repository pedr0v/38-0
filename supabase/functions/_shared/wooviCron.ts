import { isCronAuthorizedRequest, timingSafeEqual } from './discord.ts'

interface WooviCronAuthOptions {
  wooviSecret?: string
  fallback?: (req: Request) => boolean
}

export function isWooviCronAuthorizedRequest(req: Request, options?: WooviCronAuthOptions): boolean {
  const configured = options ? options.wooviSecret : Deno.env.get('WOOVI_CRON_SECRET')
  const wooviSecret = typeof configured === 'string' && configured.trim() ? configured : ''
  if (wooviSecret && timingSafeEqual(req.headers.get('x-cron-secret') ?? '', wooviSecret)) return true
  return (options?.fallback ?? isCronAuthorizedRequest)(req)
}
