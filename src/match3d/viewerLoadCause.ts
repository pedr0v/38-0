// Why the 3D viewer's chunk failed to load on the web, as a fixed value for analytics.
//
// A tab opened before a deploy still asks for the old hashed chunk, which the new deploy no longer
// serves (functions/_asset-guard.ts answers 404), so it fails the same way on every match until the
// page reloads. A network drop fails the same `import()` with the same browser error, so the error
// itself cannot tell them apart. One uncached fetch of the app shell can: a different entry script
// means the release this tab runs was replaced.
//
// Only a fixed value leaves this module: never a URL, a script name or an error text.
export type ViewerLoadCause = 'release_replaced' | 'network' | 'unknown'

// Long enough for a slow connection, short enough that the fallback event is not lost to a
// navigation. The match is already on radio while this runs.
export const VIEWER_LOAD_CAUSE_TIMEOUT_MS = 5000

const SCRIPT_TAG = /<script\b[^>]*>/gi

function attribute(tag: string, name: string): string | null {
  const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag)
  return match ? (match[1] ?? match[2] ?? match[3] ?? '') : null
}

/** The `src` of the first module script with one in an HTML page, as written there. */
export function entryScriptInHtml(html: string): string | null {
  for (const [tag] of html.matchAll(SCRIPT_TAG)) {
    if (attribute(tag, 'type')?.toLowerCase() !== 'module') continue
    const src = attribute(tag, 'src')
    if (src) return src
  }
  return null
}

/** The `src` of the entry script this page is running, as written in its HTML. */
export function runningEntryScript(doc: Document = document): string | null {
  return doc.querySelector('script[type="module"][src]')?.getAttribute('src') || null
}

/**
 * Fetches the app shell once, bypassing the cache, and compares its entry script with the running
 * one. Never rejects and never takes longer than `timeoutMs`.
 */
export async function viewerLoadCause(timeoutMs = VIEWER_LOAD_CAUSE_TIMEOUT_MS): Promise<ViewerLoadCause> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return 'network'
  const running = runningEntryScript()
  if (!running || typeof fetch !== 'function') return 'unknown'
  const controller = typeof AbortController === 'function' ? new AbortController() : null
  let timer: ReturnType<typeof setTimeout> | undefined
  // A check still running at the deadline says nothing either way.
  const deadline = new Promise<ViewerLoadCause>((resolve) => {
    timer = setTimeout(() => {
      controller?.abort()
      resolve('unknown')
    }, timeoutMs)
  })
  const check = (async (): Promise<ViewerLoadCause> => {
    try {
      const response = await fetch('/', { cache: 'no-store', credentials: 'same-origin', signal: controller?.signal })
      if (!response.ok) return 'unknown'
      const served = entryScriptInHtml(await response.text())
      if (!served || served === running) return 'unknown'
      return 'release_replaced'
    } catch {
      // The shell itself did not arrive: the chunk most likely failed the same way.
      return 'network'
    }
  })()
  try {
    return await Promise.race([check, deadline])
  } finally {
    clearTimeout(timer)
  }
}
