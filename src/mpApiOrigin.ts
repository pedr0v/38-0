// Where mp-api is. Its own module so the boot path (src/remoteFlags.ts, the flag epoch) reads it
// without loading the room client.
export const MP_API_PRODUCTION_ORIGIN = 'https://mp.38zero.com.br'

// The origin of mp-api: VITE_MP_API_URL (staging, a local run), else production. Only https, or
// http on the local machine.
export function mpApiOrigin(configured: string | undefined = import.meta.env.VITE_MP_API_URL): string {
  const value = configured?.trim().replace(/\/+$/, '')
  if (value && (/^https:\/\/[a-z0-9.-]+(:\d{1,5})?$/i.test(value) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/i.test(value))) return value
  return MP_API_PRODUCTION_ORIGIN
}
