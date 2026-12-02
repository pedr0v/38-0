const encoder = new TextEncoder()

export type WebhookSecretAuth = { ok: true } | { ok: false; status: number; error: string }

export function timingSafeEqual(left: string, right: string): boolean {
  const leftBytes = encoder.encode(left)
  const rightBytes = encoder.encode(right)
  let diff = leftBytes.length ^ rightBytes.length
  const length = Math.max(leftBytes.length, rightBytes.length)

  for (let i = 0; i < length; i++) {
    diff |= (leftBytes[i] ?? 0) ^ (rightBytes[i] ?? 0)
  }

  return diff === 0
}

export function webhookSecretAuthorized(req: Request, secret: string | undefined | null): WebhookSecretAuth {
  if (!secret) return { ok: false, status: 500, error: 'missing-native-store-webhook-secret' }

  const url = new URL(req.url)
  const queryMatches = timingSafeEqual(url.searchParams.get('secret') ?? '', secret)
  const headerMatches = timingSafeEqual(req.headers.get('x-webhook-secret') ?? '', secret)

  return queryMatches || headerMatches
    ? { ok: true }
    : { ok: false, status: 401, error: 'bad-secret' }
}
