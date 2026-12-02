import type { Plugin } from 'vite'
import { SITE_PAGE_SLUGS, sitePages } from './scripts/site-content.mjs'

/**
 * The English guide pages of 38nil.fun (scripts/site-content.mjs): how to play, competitions, FAQ,
 * contact and the squad pages. They are built from scripts/site-content/ and the squad data, so
 * they are not committed: the build writes them into dist/ next to the pages of public/, and the
 * dev server answers their clean URLs. The app build skips them (the app has no guide pages).
 */
export function siteContentPages(enabled: boolean): Plugin {
  return {
    name: 'site-content-pages',
    configureServer(server) {
      const slugs = new Set<string>(SITE_PAGE_SLUGS)
      server.middlewares.use((req, res, next) => {
        const slug = (req.url ?? '').split('?')[0].replace(/^\//, '').replace(/\.html$/, '')
        if (req.method !== 'GET' || !slugs.has(slug)) return next()
        const page = sitePages().find((candidate) => candidate.slug === slug)
        if (!page) return next()
        res.setHeader('content-type', 'text/html; charset=utf-8')
        res.end(page.html)
      })
    },
    generateBundle() {
      if (!enabled) return
      for (const page of sitePages()) {
        this.emitFile({ type: 'asset', fileName: `${page.slug}.html`, source: page.html })
      }
    },
  }
}
