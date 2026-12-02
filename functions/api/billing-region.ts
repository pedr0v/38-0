/** Cloudflare supplies the country. Never use a country header from the visitor. */
export function billingRegionResponse(country: unknown): Response {
  const normalized = typeof country === 'string' ? country.toUpperCase() : ''
  const known = /^[A-Z]{2}$/.test(normalized) && !['XX', 'T1'].includes(normalized)
  return Response.json({ country: known ? normalized : null }, {
    headers: { 'Cache-Control': 'private, no-store, max-age=0' },
  })
}

export const onRequestGet: PagesFunction = ({ request }) => billingRegionResponse(request.cf?.country)
