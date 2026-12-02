// The Workers Rate Limiting bindings of mp-api (wrangler.jsonc): a guard, never a gate.
//
// A missing binding (tests, a local run), a missing key or a limiter that fails lets the request
// through. The key is what the binding counts by (an address, an account id): Cloudflare keeps it,
// mp-api never logs it.
export async function limited(limiter: RateLimit | undefined, key: string | null | undefined): Promise<boolean> {
  if (!limiter || !key) return false
  try {
    const { success } = await limiter.limit({ key })
    return !success
  } catch {
    return false
  }
}
