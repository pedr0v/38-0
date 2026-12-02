// Sequential, polite reader of Wikipedia page revisions (MediaWiki action=query&prop=revisions).
// Shared by the source fetch scripts. Every result carries the immutable revision id.
import assert from 'node:assert/strict'

export const DEFAULT_USER_AGENT = '38-0-squads/1.0 (https://38nil.fun; data pipeline)'
export const BACKOFF_MS = [5000, 15000, 45000, 120000]
// A Wikipedia language code as the plans write it (en, de, it, fr, es, pt). The code becomes the
// host name of every request, so nothing else may pass: a dot, a slash or an `@` in a hand-edited
// plan would send the request to another host.
export const WIKIPEDIA_LANG = /^[a-z]{2,3}$/

function retryDelay(retryAfter, attempt, now) {
  const seconds = retryAfter?.trim() ? Number(retryAfter) : NaN
  const date = retryAfter ? Date.parse(retryAfter) : NaN
  return Number.isFinite(seconds) && seconds >= 0
    ? seconds * 1000 : Number.isFinite(date) ? Math.max(0, date - now()) : BACKOFF_MS[attempt]
}

// Returns `titles => Promise<Map<title, { content, title, revid, revtime, url } | { error }>>`.
// Calls are queued: one request at a time, `intervalMs` apart, retried on 429/5xx (and on a
// `maxlag` answer when `maxlag` is set) with Retry-After or the backoff table. A `lang` that is not
// a language code throws here, before any request.
export function createRevisionFetcher({ request = fetch, now = Date.now,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
  lang = 'en', userAgent = DEFAULT_USER_AGENT, intervalMs = 1500, timeoutMs = 45000, maxlag = null } = {}) {
  assert(typeof lang === 'string' && WIKIPEDIA_LANG.test(lang), `Not a Wikipedia language code: ${JSON.stringify(lang)}`)
  let lastRequest = -Infinity
  let queue = Promise.resolve()
  async function fetchBatch(titles) {
    assert(titles.length > 0 && titles.length <= 50, 'Request between 1 and 50 titles')
    const url = new URL(`https://${lang}.wikipedia.org/w/api.php`)
    url.search = new URLSearchParams({ action: 'query', prop: 'revisions', rvprop: 'content|ids|timestamp',
      rvslots: 'main', format: 'json', redirects: '1', ...(maxlag == null ? {} : { maxlag: String(maxlag) }),
      titles: titles.join('|') }).toString()
    for (let attempt = 0; attempt < 5; attempt++) {
      const wait = lastRequest + intervalMs - now()
      if (wait > 0) await sleep(wait)
      lastRequest = now()
      const response = await request(url, { headers: { 'User-Agent': userAgent, 'Api-User-Agent': userAgent },
        signal: AbortSignal.timeout(timeoutMs) })
      if (!response.ok) {
        const message = `HTTP ${response.status}: ${titles.join('|')}`
        await response.body?.cancel()
        if ((response.status === 429 || (response.status >= 500 && response.status <= 599)) && attempt < 4) {
          const delay = retryDelay(response.headers.get('Retry-After'), attempt, now)
          console.error(`${message}; retry ${attempt + 2}/5 in ${delay} ms`)
          await sleep(delay)
          continue
        }
        throw new Error(`${message} (after ${attempt + 1} attempt${attempt ? 's' : ''})`)
      }
      const body = await response.json()
      if (body.error?.code === 'maxlag' && attempt < 4) {
        const delay = retryDelay(response.headers.get('Retry-After'), attempt, now)
        console.error(`Server lag: ${titles.join('|')}; retry ${attempt + 2}/5 in ${delay} ms`)
        await sleep(delay)
        continue
      }
      if (body.error) throw new Error(JSON.stringify(body.error))
      const aliases = new Map([...(body.query?.normalized ?? []), ...(body.query?.redirects ?? [])]
        .map(({ from, to }) => [from, to]))
      const pages = new Map(Object.values(body.query?.pages ?? {}).map(page => [page.title, page]))
      return new Map(titles.map(title => {
        let canonical = title
        const seen = new Set()
        while (aliases.has(canonical) && !seen.has(canonical)) {
          seen.add(canonical)
          canonical = aliases.get(canonical)
        }
        const page = pages.get(canonical)
        const rev = page?.revisions?.[0]
        if (!rev?.slots?.main?.['*']) return [title, { error: `Missing revision content: ${title}` }]
        return [title, { content: rev.slots.main['*'], title: page.title, revid: rev.revid, revtime: rev.timestamp,
          url: `https://${lang}.wikipedia.org/w/index.php?oldid=${rev.revid}` }]
      }))
    }
  }
  return titles => {
    const result = queue.then(() => fetchBatch(titles))
    queue = result.catch(() => {})
    return result
  }
}
