import { existsSync, readdirSync, readFileSync, statSync } from 'fs'
import { join, relative, resolve } from 'path'
import { JSDOM } from 'jsdom'
import { describe, expect, it } from 'vitest'

const rootDir = resolve(__dirname, '..')

function readHtml(path: string) {
  return readFileSync(path, 'utf8')
}

function htmlFilesIn(dir: string): string[] {
  return readdirSync(dir)
    .flatMap((entry) => {
      const path = join(dir, entry)
      const stat = statSync(path)
      if (stat.isDirectory()) return htmlFilesIn(path)
      return path.endsWith('.html') ? [path] : []
    })
    .sort()
}

function linksIn(html: string) {
  const dom = new JSDOM(html)
  return Array.from(dom.window.document.querySelectorAll<HTMLLinkElement>('link'))
}

describe('font loading', () => {
  it('self-hosts the main app brand fonts and preloads the first-screen faces', () => {
    const html = readHtml(resolve(rootDir, 'index.html'))
    const links = linksIn(html)
    const stylesheets = links
      .filter((link) => link.rel === 'stylesheet')
      .map((link) => link.getAttribute('href'))
      .filter((href) => href?.includes('38zero-fonts.css'))
    const preloadedFonts = links
      .filter((link) => link.rel === 'preload' && link.getAttribute('as') === 'font')
      .map((link) => ({
        href: link.getAttribute('href'),
        type: link.getAttribute('type'),
        crossorigin: link.hasAttribute('crossorigin'),
      }))

    expect(stylesheets).toEqual(['/fonts/38zero-fonts.css'])
    expect(html).not.toContain('display=optional')
    expect(html).not.toContain('fonts.googleapis.com')
    expect(html).not.toContain('fonts.gstatic.com')

    expect(preloadedFonts).toEqual([
      { href: '/fonts/anton-latin.woff2', type: 'font/woff2', crossorigin: true },
      { href: '/fonts/archivo-narrow-normal-latin.woff2', type: 'font/woff2', crossorigin: true },
      { href: '/fonts/archivo-narrow-italic-latin.woff2', type: 'font/woff2', crossorigin: true },
      { href: '/fonts/courier-prime-400-latin.woff2', type: 'font/woff2', crossorigin: true },
    ])
  })

  it('keeps crawlable multiplayer SEO mentions on the home and draft landing pages', () => {
    const pages = [
      resolve(rootDir, 'index.html'),
      resolve(rootDir, 'public/jogo-de-draft-de-futebol.html'),
      resolve(rootDir, 'public/football-draft-game.html'),
      resolve(rootDir, 'public/es/juego-de-draft.html'),
    ]

    for (const path of pages) {
      const html = readHtml(path).toLowerCase()
      expect(html, relative(rootDir, path)).toMatch(/multiplayer|multijugador/)
      expect(html, relative(rootDir, path)).toMatch(/online/)
    }

    // The Home footer carries the crawlable links to the landing pages.
    expect(readHtml(resolve(rootDir, 'src/components/home/HomeFooter.tsx'))).toContain('Multiplayer de futebol')
  })

  // The Turnstile bridge page for the native app shows no text of its own, so it loads no font
  // stylesheet. A stylesheet would also delay its inline script.
  const pagesWithoutText = new Set([resolve(rootDir, 'public/captcha-bridge.html')])

  it.each([
    resolve(rootDir, 'index.html'),
    ...htmlFilesIn(resolve(rootDir, 'public')),
  ])('%s uses the local font stylesheet without external font domains', (path) => {
    const html = readHtml(path)
    const stylesheets = linksIn(html)
      .filter((link) => link.rel === 'stylesheet')
      .map((link) => link.getAttribute('href'))
      .filter((href) => href?.includes('38zero-fonts.css'))

    expect(stylesheets, relative(rootDir, path)).toEqual(pagesWithoutText.has(path) ? [] : ['/fonts/38zero-fonts.css'])
    expect(html, relative(rootDir, path)).not.toContain('fonts.googleapis.com')
    expect(html, relative(rootDir, path)).not.toContain('fonts.gstatic.com')
    expect(html, relative(rootDir, path)).not.toContain('display=optional')
  })

  it('keeps local font-face declarations complete and cacheable', () => {
    const cssPath = resolve(rootDir, 'public/fonts/38zero-fonts.css')
    const css = readFileSync(cssPath, 'utf8')
    const referencedFonts = Array.from(css.matchAll(/url\('([^']+\.woff2)'\)/g)).map((match) => match[1])

    expect(css).toContain("font-family: 'Anton'")
    expect(css).toContain("font-family: 'Archivo Narrow'")
    expect(css).toContain("font-family: 'Courier Prime'")
    expect(css).toContain('font-display: swap')
    expect(css).not.toContain('fonts.googleapis.com')
    expect(css).not.toContain('fonts.gstatic.com')

    for (const href of referencedFonts) {
      expect(existsSync(resolve(rootDir, `public${href}`)), href).toBe(true)
    }
  })
})
