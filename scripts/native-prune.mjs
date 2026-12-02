import { existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { STATIC_GOOGLE_TAG_SNIPPET, withoutSiteNav } from './site-content.mjs'

const root = resolve(import.meta.dirname, '..')

const publicRoots = [
  'dist',
  'android/app/src/main/assets/public',
  'ios/App/App/public',
]

const keepTopLevelDirs = new Set(['assets', 'fonts'])
const keepTopLevelFiles = new Set([
  'index.html',
  'about.html',
  'sobre.html',
  'terms.html',
  'termos.html',
  'privacy-policy.html',
  'privacidade.html',
  'account-deletion.html',
  'apagar-conta.html',
  'site.webmanifest',
  'favicon.ico',
  'favicon.svg',
  'favicon-16.png',
  'favicon-32.png',
  'favicon-48.png',
  'favicon-96.png',
  'favicon-192.png',
  'apple-touch-icon.png',
  // The OTA build stamp (git SHA + engine fingerprint) that ota:verify/ota:publish check before
  // shipping. Kept at the top level on purpose: never inside assets/ or fonts/, which are
  // content-hashed and served immutable — a mutable file there is a cache-poisoning waiting room.
  '.ota-build.json',
])
const nativeLegalHtmlFiles = [
  'about.html',
  'sobre.html',
  'terms.html',
  'termos.html',
  'privacy-policy.html',
  'privacidade.html',
  'account-deletion.html',
  'apagar-conta.html',
]

function stripExternalAnchors(html) {
  return html.replace(/<a\b[^>]*\bhref="(?:https?:\/\/|mailto:)[^"]*"[^>]*>([\s\S]*?)<\/a>/gi, '$1')
}

function prunePublicRoot(relRoot) {
  const absRoot = join(root, relRoot)
  if (!existsSync(absRoot)) return 0

  let removed = 0
  for (const entry of readdirSync(absRoot)) {
    const abs = join(absRoot, entry)
    const stat = statSync(abs)
    const keep = stat.isDirectory()
      ? keepTopLevelDirs.has(entry)
      : keepTopLevelFiles.has(entry)

    if (!keep) {
      rmSync(abs, { recursive: true, force: true })
      removed += 1
    }
  }
  return removed
}

function stripNativeExternalLinks(relRoot) {
  const absRoot = join(root, relRoot)
  if (!existsSync(absRoot)) return 0

  let stripped = 0
  for (const file of nativeLegalHtmlFiles) {
    const abs = join(absRoot, file)
    if (!existsSync(abs)) continue
    const html = readFileSync(abs, 'utf8')
    // The guide pages are web-only (pruned above), so the links to them leave with them.
    const next = stripExternalAnchors(withoutSiteNav(html)).replace(STATIC_GOOGLE_TAG_SNIPPET, '')
    if (next !== html) {
      writeFileSync(abs, next)
      stripped += 1
    }
  }
  return stripped
}

const removed = publicRoots.reduce((total, relRoot) => total + prunePublicRoot(relRoot), 0)
const stripped = publicRoots.reduce((total, relRoot) => total + stripNativeExternalLinks(relRoot), 0)
console.log(`[native-prune] removed ${removed} web-only public entr${removed === 1 ? 'y' : 'ies'} from native assets`)
if (stripped) console.log(`[native-prune] stripped external anchors from ${stripped} native legal/about page${stripped === 1 ? '' : 's'}`)
