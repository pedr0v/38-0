import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Plugin } from 'vite'
import { genericCompetitionText } from './src/competitionBranding'

type Language = 'pt' | 'en' | 'es'

const nativeStaticPages: { file: string; lang: Language }[] = [
  { file: 'about.html', lang: 'en' },
  { file: 'sobre.html', lang: 'pt' },
  { file: 'terms.html', lang: 'en' },
  { file: 'termos.html', lang: 'pt' },
  { file: 'privacy-policy.html', lang: 'en' },
  { file: 'privacidade.html', lang: 'pt' },
  { file: 'account-deletion.html', lang: 'en' },
  { file: 'apagar-conta.html', lang: 'pt' },
]

const presentationAttribute = /(\s(?:title|aria-label|alt|placeholder|content)\s*=\s*)(["'])([\s\S]*?)\2/gi
const htmlToken = /<script\b[\s\S]*?<\/script>|<style\b[\s\S]*?<\/style>|<!--[\s\S]*?-->|<[^>]+>|[^<]+/gi
const webSeoMeta = /\s*<meta\s+(?:name=["'](?:apple-itunes-app|description|keywords|robots|twitter:[^"']+)["']|property=["']og:[^"']+["'])[^>]*>/gi
const webSeoLink = /\s*<link\s+rel=["'](?:canonical|alternate)["'][^>]*>/gi
const structuredDataScript = /\s*<script\s+type=["']application\/ld\+json["'][^>]*>[\s\S]*?<\/script>/gi

/**
 * Rewrites only presentation text. Script/style bodies and structural attributes stay byte-for-byte
 * intact, so routes, DOM hooks, structured data, and boot code keep their original identifiers.
 */
export function transformNativePresentationHtml(html: string, lang: Language): string {
  return html.replace(htmlToken, (token) => {
    if (/^<(?:script|style)\b/i.test(token) || token.startsWith('<!--')) return token
    if (!token.startsWith('<')) return genericCompetitionText(token, lang)
    return token.replace(presentationAttribute, (_attribute, prefix: string, quote: string, value: string) => (
      `${prefix}${quote}${genericCompetitionText(value, lang)}${quote}`
    ))
  })
}

function transformBootCopyBody(body: string): string {
  let lang: Language | null = null
  const found = new Set<Language>()
  const transformed = body.split('\n').map((line) => {
    const section = /^\s*(pt|en|es):\s*\{\s*$/.exec(line)
    if (section) {
      lang = section[1] as Language
      found.add(lang)
      return line
    }
    if (lang && /^\s*}\s*,?\s*$/.test(line)) {
      lang = null
      return line
    }
    if (!lang) return line
    return line.replace(
      /^(\s*[A-Za-z][A-Za-z0-9]*:\s*)'((?:\\.|[^'\\])*)'(\s*,?\s*)$/,
      (_match, prefix: string, value: string, suffix: string) => (
        `${prefix}'${genericCompetitionText(value, lang!)}'${suffix}`
      ),
    )
  }).join('\n')

  if (found.size !== 3) throw new Error('Native competition branding could not find all boot-copy locales')
  return transformed
}

function transformBootCopy(html: string): string {
  const copyBlock = /(\bvar copy = \{\s*\n)([\s\S]*?)(\n\s*}\s*\n\s*var text = copy\[boot\.lang]\s*\|\|\s*copy\.en)/
  if (!copyBlock.test(html)) throw new Error('Native competition branding could not find the boot-copy object')
  return html.replace(copyBlock, (_match, start: string, body: string, end: string) => (
    `${start}${transformBootCopyBody(body)}${end}`
  ))
}

function stripNativeWebSeo(html: string): string {
  return html
    .replace(structuredDataScript, '')
    .replace(/\s*<script\b[^>]*>[\s\S]*?<\/script>/gi, (script) => (
      script.includes("set('link[rel=\"canonical\"]'") && script.includes("set('meta[property=\"og:title\"]'")
        ? ''
        : script
    ))
    .replace(webSeoMeta, '')
    .replace(webSeoLink, '')
}

/**
 * Marks the document of a store build, so the first paint already shows the header of the apps
 * (the member button, no "Entrar" on a phone) and not the one of the website. The app code only
 * adds its own classes after the bundle loads.
 */
function markNativeShell(html: string): string {
  const marked = html.replace(/<html\b(?![^>]*\bclass=)/, '<html class="native-shell"')
  if (marked === html) throw new Error('index.html: the <html> tag has a class of its own; add native-shell to it here.')
  return marked
}

export function transformNativeIndexHtml(html: string): string {
  // The source shell is Portuguese. Its inline copy then selects the saved pt/en/es language before
  // the browser's first paint, so both layers must be branded during the native build.
  return markNativeShell(transformNativePresentationHtml(transformBootCopy(stripNativeWebSeo(html)), 'pt'))
}

export function transformNativePackagedPages(outDir: string): void {
  for (const { file, lang } of nativeStaticPages) {
    const path = resolve(outDir, file)
    if (!existsSync(path)) continue
    const source = readFileSync(path, 'utf8')
    const transformed = transformNativePresentationHtml(source, lang)
    if (transformed !== source) writeFileSync(path, transformed)
  }
}

export function nativeCompetitionBranding(enabled: boolean): Plugin {
  let outDir = resolve('dist')
  let writePackagedPages = false
  return {
    name: 'native-competition-branding',
    enforce: 'pre',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir)
      writePackagedPages = enabled && config.command === 'build'
    },
    transformIndexHtml(html) {
      return enabled ? transformNativeIndexHtml(html) : html
    },
    closeBundle() {
      if (writePackagedPages) transformNativePackagedPages(outDir)
    },
  }
}
