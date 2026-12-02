// The four checks that keep a native bundle approvable, extracted so `app:check` and `ota:verify`
// run the SAME code against the same dist.
//
// They live here rather than in scripts/app-check.mjs because app-check wraps its whole run in
// `finally { cleanGenerated() }`, which rm -rf's dist. That is fine for a gate whose only job is to
// say yes/no before a native build, and fatal for an OTA flow, where dist IS the artifact being
// shipped: the gate would destroy the thing it just approved.
//
// These functions RETURN offender lists and never terminate the process, so each caller picks its
// own policy — app-check bails on the first failing assert, ota:verify reports everything at once
// and still gets to run its cleanup afterwards.

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

export const NATIVE_PUBLIC_ROOTS = [
  'dist',
  'android/app/src/main/assets/public',
  'ios/App/App/public',
]

export const EXTERNAL_SUPPORT_PAYMENTS_MESSAGE = 'External support payment strings leaked into the app bundle'
export const NATIVE_PUBLIC_PRUNED_MESSAGE = 'Web-only public files leaked into native assets'
export const NATIVE_LEGAL_PAGES_MESSAGE = 'Required legal/review page missing from native bundle'
export const NATIVE_LEGAL_LINKS_MESSAGE = 'Native legal/about pages must not link to external browsing or mail targets'

// Apple and Google both reject an app that routes payment outside the store. These strings are the
// donation surfaces the web build carries and the native build must never contain.
const FORBIDDEN_PAYMENT_STRINGS = [
  'ko-fi.com',
  '0x03a5eB0cD0a8407Be5A59b56bBF11571D0782CD3',
  'CPqam9i96kcYw169xC37C8yweyQN2oroBKNQcESDUrHC',
]

const ALLOWED_NATIVE_HTML = new Set([
  'index.html',
  'about.html',
  'sobre.html',
  'terms.html',
  'termos.html',
  'privacy-policy.html',
  'privacidade.html',
  'account-deletion.html',
  'apagar-conta.html',
])

// Exported for the fixtures that run `ota:verify` on a minimal native dist (tests/ota-billing-pin.test.ts).
export const REQUIRED_LEGAL_PAGES = {
  'terms.html': ['Terms of Use', 'auto-renewable', 'Restore purchases'],
  'termos.html': ['Termos de Uso', 'renovação', 'automática', 'Restaurar compras'],
  'privacy-policy.html': ['Privacy Policy', 'email-code account flow', 'Apple and Google social sign-in', 'account deletion'],
  'privacidade.html': ['Política de Privacidade', 'código por e-mail', 'login social com Apple e Google', 'apagar conta'],
  'account-deletion.html': ['Delete account', 'without reinstalling the app', 'does not cancel an active subscription'],
  'apagar-conta.html': ['Apagar conta', 'sem reinstalar o app', 'não cancela uma assinatura ativa'],
}

const LEGAL_PAGES_THAT_MUST_NOT_LINK_OUT = [
  'about.html',
  'sobre.html',
  'terms.html',
  'termos.html',
  'privacy-policy.html',
  'privacidade.html',
  'account-deletion.html',
  'apagar-conta.html',
]

const EXTERNAL_ANCHOR_PATTERN = /<a\b[^>]*\bhref="(?:https?:\/\/|mailto:)/i

export function filesUnder(root, path) {
  const abs = join(root, path)
  if (!existsSync(abs)) return []
  return readdirSync(abs).flatMap((entry) => {
    const child = join(path, entry)
    return statSync(join(root, child)).isDirectory() ? filesUnder(root, child) : [child]
  })
}

// Callers must pass repo-relative roots with no trailing slash: the slice below is positional, and
// a trailing slash would silently shift every filename by one and stop matching anything.
export function relativeFilesUnder(root, path) {
  return filesUnder(root, path).map((file) => file.slice(path.length + 1))
}

export function findExternalSupportPaymentOffenders({ root, distRoot = 'dist' }) {
  const offenders = []
  // Every file, including binaries: the point is to catch an address base64-inlined into an asset,
  // so filtering by extension would defeat the check.
  for (const file of filesUnder(root, distRoot)) {
    const text = readFileSync(join(root, file), 'utf8')
    for (const needle of FORBIDDEN_PAYMENT_STRINGS) {
      if (text.includes(needle)) offenders.push(`${file}: ${needle}`)
    }
  }
  return offenders
}

export function findUnprunedNativePublicOffenders({ root, roots = NATIVE_PUBLIC_ROOTS }) {
  const offenders = []
  for (const relRoot of roots) {
    if (!existsSync(join(root, relRoot))) continue
    for (const file of relativeFilesUnder(root, relRoot)) {
      if (file.endsWith('.html') && !ALLOWED_NATIVE_HTML.has(file)) offenders.push(`${relRoot}/${file}`)
      if (['sitemap.xml', 'robots.txt', '_headers', '_redirects'].includes(file)) offenders.push(`${relRoot}/${file}`)
      if (/^og(?:-[a-z]+)?\.png$/.test(file)) offenders.push(`${relRoot}/${file}`)
    }
  }
  return offenders
}

export function findMissingNativeLegalPageOffenders({ root, roots = NATIVE_PUBLIC_ROOTS }) {
  const offenders = []
  for (const relRoot of roots) {
    for (const [file, needles] of Object.entries(REQUIRED_LEGAL_PAGES)) {
      const fullPath = join(root, relRoot, file)
      if (!existsSync(fullPath)) {
        offenders.push(`${relRoot}/${file}: missing`)
        continue
      }
      const text = readFileSync(fullPath, 'utf8')
      for (const needle of needles) {
        if (!text.includes(needle)) offenders.push(`${relRoot}/${file}: missing "${needle}"`)
      }
    }
  }
  return offenders
}

export function findExternalLinkingLegalPageOffenders({ root, roots = NATIVE_PUBLIC_ROOTS }) {
  const offenders = []
  for (const relRoot of roots) {
    for (const file of LEGAL_PAGES_THAT_MUST_NOT_LINK_OUT) {
      const fullPath = join(root, relRoot, file)
      if (!existsSync(fullPath)) continue
      if (EXTERNAL_ANCHOR_PATTERN.test(readFileSync(fullPath, 'utf8'))) offenders.push(`${relRoot}/${file}`)
    }
  }
  return offenders
}

/** Every check, against one dist. Returns [] when the bundle is shippable. */
export function findNativeBundleOffenders({ root, roots }) {
  return [
    { message: EXTERNAL_SUPPORT_PAYMENTS_MESSAGE, offenders: findExternalSupportPaymentOffenders({ root, distRoot: roots?.[0] ?? 'dist' }) },
    { message: NATIVE_PUBLIC_PRUNED_MESSAGE, offenders: findUnprunedNativePublicOffenders({ root, roots }) },
    { message: NATIVE_LEGAL_PAGES_MESSAGE, offenders: findMissingNativeLegalPageOffenders({ root, roots }) },
    { message: NATIVE_LEGAL_LINKS_MESSAGE, offenders: findExternalLinkingLegalPageOffenders({ root, roots }) },
  ].filter((entry) => entry.offenders.length > 0)
}
