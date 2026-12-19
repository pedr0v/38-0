import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, it } from 'vitest'
import {
  nativeCompetitionBranding,
  transformNativeIndexHtml,
  transformNativePackagedPages,
} from '../vite.native-competition-branding'

const root = resolve(__dirname, '..')
const sourceIndex = readFileSync(resolve(root, 'index.html'), 'utf8')
const temporaryDirectories: string[] = []

afterEach(() => {
  while (temporaryDirectories.length) rmSync(temporaryDirectories.pop()!, { recursive: true, force: true })
})

function renderShell(lang: 'pt' | 'en' | 'es'): JSDOM {
  const dom = new JSDOM(transformNativeIndexHtml(sourceIndex), {
    runScripts: 'dangerously',
    url: 'https://localhost/',
    beforeParse(window) {
      window.localStorage.setItem('38-0:lang', lang)
    },
  })
  return dom
}

function shellText(dom: JSDOM, key: string): string {
  return dom.window.document.querySelector(`[data-shell-text="${key}"]`)?.textContent ?? ''
}

describe('native competition HTML branding', () => {
  it.each([
    ['pt', 'MEU ESQUADRÃO · Copa das Seleções', 'Liga Brasileira', 'Copa Continental', 'Liga Inglesa', 'Copa das Seleções'],
    ['en', 'MY SQUAD · Nations Cup', 'Brazilian League', 'Continental Cup', 'English League', 'Nations Cup'],
    ['es', 'MI ESCUADRA · Copa de Selecciones', 'Liga Brasileña', 'Copa Continental', 'Liga Inglesa', 'Copa de Selecciones'],
  ] as const)('renders the %s localhost boot shell with generic names before React mounts', (lang, campaign, brazil, continental, english, world) => {
    const dom = renderShell(lang)
    expect(shellText(dom, 'campaignTeam')).toBe(campaign)
    expect(shellText(dom, 'brazilCompetitionName')).toBe(brazil)
    expect(shellText(dom, 'libCompetitionName')).toBe(continental)
    expect(shellText(dom, 'englishCompetitionName')).toBe(english)
    expect(shellText(dom, 'worldCupName')).toBe(world)
    expect(shellText(dom, 'libPreviewDesc')).toMatch(/campeões|champions|campeones/)
    expect(dom.window.document.getElementById('static-shell-daily-title')).not.toBeNull()
    expect(dom.window.document.querySelector('[data-shell-announce]')).toBeNull()
    expect(dom.window.document.title).not.toMatch(/Brasileirão|World Cup|Copa do Mundo|Premier League/)
    dom.window.close()
  })

  it('brands all locale copy and drops web-only SEO payloads from the native index', () => {
    const nativeIndex = transformNativeIndexHtml(sourceIndex)
    expect(nativeIndex).not.toContain('518 jogadores')
    expect(nativeIndex).not.toContain('inscrições da CBF')
    expect(nativeIndex).not.toContain('application/ld+json')
    expect(nativeIndex).not.toContain('link[rel="canonical"]')
    expect(nativeIndex).not.toMatch(/<meta\s+(?:name="(?:description|keywords|robots|twitter:)|property="og:)/i)
    expect(nativeIndex).toContain('38-0:boot-reload')
    expect(nativeIndex).toContain("localStorage.getItem('38-0:theme')")
    expect(nativeIndex).toContain("localStorage.getItem('38-0:lang')")
  })

  it('leaves the web index unchanged when the native gate is disabled', () => {
    const plugin = nativeCompetitionBranding(false)
    const transform = plugin.transformIndexHtml
    expect(typeof transform).toBe('function')
    if (typeof transform !== 'function') throw new Error('missing transformIndexHtml hook')
    expect(transform.call(plugin as unknown as ThisParameterType<typeof transform>, sourceIndex, { path: '/', filename: 'index.html', server: undefined })).toBe(sourceIndex)
  })

  it('promotes the App Store app on the website but not inside the app', () => {
    const web = new JSDOM(sourceIndex)
    expect(web.window.document.querySelector('meta[name="apple-itunes-app"]')?.getAttribute('content')).toBe('app-id=6797054356')
    expect(transformNativeIndexHtml(sourceIndex)).not.toContain('apple-itunes-app')
    web.window.close()
  })

  it('rewrites only presentation text in packaged about and legal pages', () => {
    const outDir = mkdtempSync(join(tmpdir(), '38zero-native-branding-'))
    temporaryDirectories.push(outDir)
    const about = readFileSync(resolve(root, 'public/about.html'), 'utf8')
    const terms = readFileSync(resolve(root, 'public/terms.html'), 'utf8')
    writeFileSync(resolve(outDir, 'about.html'), about)
    writeFileSync(resolve(outDir, 'terms.html'), terms)

    transformNativePackagedPages(outDir)

    const brandedAbout = readFileSync(resolve(outDir, 'about.html'), 'utf8')
    const brandedTerms = readFileSync(resolve(outDir, 'terms.html'), 'utf8')
    expect(brandedAbout).toContain('<strong>Brazilian League</strong>')
    expect(brandedAbout).toContain('<strong>English Knockout Cup</strong>')
    expect(brandedAbout).toContain('<strong>Nations Cup</strong>')
    expect(brandedAbout).toContain('<strong>Continental League</strong>')
    expect(brandedAbout).toContain('href="mailto:pedro@38zero.com.br"')
    expect(brandedTerms).toContain('not affiliated with international federation, leagues')
    expect(brandedTerms).toContain('<style>')
  })
})
