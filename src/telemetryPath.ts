// Public paths that carry a room code, a challenge id, a league invite key, a user key or a
// profile slug. Any other long hex or id-like segment is masked too, as a safety net.
export function maskPath(pathname: string): string {
  return pathname
    .replace(/^\/multi\/user\/[^/]+/i, '/multi/user/:slug')
    .replace(/^\/multi\/(?!user(\/|$))[^/]+/i, '/multi/:code')
    .replace(/^\/s\/[^/]+/i, '/s/:code')
    .replace(/^\/d\/[^/]+/i, '/d/:id')
    .replace(/^\/liga\/[^/]+/i, '/liga/:key')
    .replace(/^\/u\/[^/]+/i, '/u/:key')
    // mp-api: /v1/rooms/<code>, with /ticket or /ws after it. `public` and `mine` are the room lists.
    .replace(/^\/v1\/rooms\/(?!(?:public|mine)(?:\/|$))[^/]+/i, '/v1/rooms/:code')
    .replace(/^\/v1\/rooms\/(public|mine)\/[^/]+/i, '/v1/rooms/$1/:code')
    .split('/')
    .map((segment) => (/^[0-9a-f]{16,}$/i.test(segment) || /^(?=.*\d)[A-Za-z0-9_-]{20,}$/.test(segment) ? ':id' : segment))
    .join('/')
}
