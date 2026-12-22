import { readdir, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { loadEnv } from 'vite'
import { assertNativeIngestCors, nativeAnalyticsBuild } from './nativeIngestCors.mjs'

const REQUIRED_PUBLIC_ENV = ['VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY']

export function readProductionEnv(root = process.cwd(), { allowUnconfigured = false } = {}) {
  const env = loadEnv('production', root, '')
  const posthogKey = env.VITE_POSTHOG_KEY?.trim() ?? ''
  const sentryDsn = env.VITE_SENTRY_DSN?.trim() ?? ''
  const nativeBuild = env.VITE_NATIVE_APP === '1'
  // The public snapshot can build the existing local-only web app. Empty, partial, or
  // malformed configuration is not the same as an absent pair; native builds stay strict.
  if (allowUnconfigured && env.VITE_NATIVE_APP?.trim() !== '1' &&
      REQUIRED_PUBLIC_ENV.every((name) => env[name] === undefined)) {
    return { posthogKey, sentryDsn, nativeBuild }
  }
  const missing = REQUIRED_PUBLIC_ENV.filter((name) => !env[name]?.trim())

  if (missing.length) {
    throw new Error(
      `Production build blocked: missing ${missing.join(', ')}. ` +
        'Worktrees do not inherit .env; inject the public Supabase variables before building.',
    )
  }

  let supabaseUrl
  try {
    supabaseUrl = new URL(env.VITE_SUPABASE_URL)
  } catch {
    throw new Error('Production build blocked: VITE_SUPABASE_URL is not a valid URL.')
  }

  if (!['http:', 'https:'].includes(supabaseUrl.protocol)) {
    throw new Error('Production build blocked: VITE_SUPABASE_URL must use http or https.')
  }

  return {
    anonKey: env.VITE_SUPABASE_ANON_KEY,
    projectRef: supabaseUrl.hostname.split('.')[0],
    posthogKey,
    sentryDsn,
    nativeBuild,
  }
}

const POSTHOG_PROJECT_KEY = /phc_[A-Za-z0-9_-]{10,}/g

// The only PostHog project key allowed in dist is the configured one (VITE_POSTHOG_KEY). Any other
// phc_ key (a test key, an old project) would send production traffic to the wrong project. The
// static pages' loader dist/ph.js must exist on web builds, or every static page 404s it.
export async function assertDistPosthog(root, { posthogKey = '', nativeBuild = false } = {}) {
  const files = []
  const dist = resolve(root, 'dist')
  for (const dir of [dist, resolve(dist, 'assets')]) {
    let entries = []
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (entry.isFile() && /\.(js|html)$/.test(entry.name)) files.push(resolve(dir, entry.name))
    }
  }
  if (!nativeBuild && !files.some((file) => file === resolve(dist, 'ph.js'))) {
    throw new Error('Production build blocked: dist/ph.js (static pages PostHog loader) is missing.')
  }
  for (const file of files) {
    const source = await readFile(file, 'utf8')
    for (const [key] of source.matchAll(POSTHOG_PROJECT_KEY)) {
      if (key !== posthogKey) {
        throw new Error(`Production build blocked: ${file.slice(root.length + 1)} has a PostHog project key other than VITE_POSTHOG_KEY.`)
      }
    }
  }
}

const SENTRY_DSN = /https?:\/\/[0-9a-f]{32}(?::[0-9a-f]{32})?@[^\s'"`/]+\/(?:[^\s'"`/]+\/)*\d+/gi

// Sourcemaps are uploaded to Sentry and deleted (vite.config.ts); one left in dist would publish the
// original source next to the bundle. The only Sentry DSN allowed in dist is VITE_SENTRY_DSN: any
// other would send production errors to another project. Messages never print a DSN.
export async function assertDistSentry(root, { sentryDsn = '' } = {}) {
  const dist = resolve(root, 'dist')
  let entries = []
  try {
    entries = await readdir(dist, { withFileTypes: true, recursive: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (!entry.isFile()) continue
    const file = resolve(entry.parentPath, entry.name)
    if (entry.name.endsWith('.map')) {
      throw new Error(`Production build blocked: ${file.slice(root.length + 1)} is a sourcemap; dist must not ship .map files.`)
    }
    if (!/\.(js|html)$/.test(entry.name)) continue
    const source = await readFile(file, 'utf8')
    for (const [dsn] of source.matchAll(SENTRY_DSN)) {
      if (dsn !== sentryDsn) {
        throw new Error(`Production build blocked: ${file.slice(root.length + 1)} has a Sentry DSN other than VITE_SENTRY_DSN.`)
      }
    }
  }
}

async function distJavaScriptFiles(root) {
  const assetsDir = resolve(root, 'dist', 'assets')
  let entries

  try {
    entries = await readdir(assetsDir, { withFileTypes: true })
  } catch {
    throw new Error('Production build blocked: dist/assets does not exist. Run the build first.')
  }

  const jsFiles = entries.filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
  if (!jsFiles.length) {
    throw new Error('Production build blocked: dist/assets contains no JavaScript bundles.')
  }

  return jsFiles.map((entry) => resolve(assetsDir, entry.name))
}

export async function assertDistContainsSupabase(root, { anonKey, projectRef }) {
  const jsFiles = await distJavaScriptFiles(root)
  let hasProjectRef = false
  let hasAnonKey = false
  for (const file of jsFiles) {
    const source = await readFile(file, 'utf8')
    hasProjectRef ||= source.includes(projectRef)
    hasAnonKey ||= source.includes(anonKey)
    if (hasProjectRef && hasAnonKey) break
  }

  if (!hasProjectRef) {
    throw new Error('Production build blocked: dist does not contain the configured Supabase project reference.')
  }
  if (!hasAnonKey) {
    throw new Error('Production build blocked: dist does not contain the configured Supabase anonymous key.')
  }
}

async function main() {
  const root = process.cwd()
  const config = readProductionEnv(root, { allowUnconfigured: process.argv.includes('--allow-unconfigured') })
  const supabaseConfigured = config.anonKey !== undefined

  if (process.argv.includes('--dist')) {
    if (supabaseConfigured) await assertDistContainsSupabase(root, config)
    else await distJavaScriptFiles(root)
    await assertDistPosthog(root, config)
    await assertDistSentry(root, config)
    console.log(supabaseConfigured
      ? `Supabase dist check passed for project ${config.projectRef}.`
      : 'Local-only web dist check passed (Supabase not configured).')
    return
  }

  console.log(supabaseConfigured
    ? `Supabase production environment ready for project ${config.projectRef}.`
    : 'Building the local-only web app (Supabase not configured).')

  // PostHog in the iOS app (#4): no native bundle with the flag until production /ingest answers
  // the WebView's CORS preflight (scripts/nativeIngestCors.mjs).
  const env = loadEnv('production', root, '')
  if (nativeAnalyticsBuild(env)) {
    const url = await assertNativeIngestCors(env)
    console.log(`Native analytics: ${url} answers the CORS preflight from capacitor://localhost.`)
  }
}

const invokedDirectly = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url
if (invokedDirectly) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  })
}
