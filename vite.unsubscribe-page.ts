import { readFileSync } from 'fs'
import { resolve } from 'path'
import type { Plugin } from 'vite'

const TEMPLATE = 'scripts/unsubscribe-page/descadastro.html'
const ENDPOINT_PLACEHOLDER = '{{unsubscribe_endpoint}}'
const SLUG = 'descadastro'

function escapeAttribute(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;')
}

/** The Edge Function a confirmed unsubscribe POSTs to. */
export function unsubscribeEndpoint(supabaseUrl: string): string {
  return `${supabaseUrl.replace(/\/+$/, '')}/functions/v1/email-unsubscribe`
}

/** The page of 38zero.com.br/descadastro for one Supabase project. */
export function unsubscribePageHtml(template: string, supabaseUrl: string): string {
  if (!template.includes(ENDPOINT_PLACEHOLDER)) {
    throw new Error(`${TEMPLATE} has no "${ENDPOINT_PLACEHOLDER}" placeholder: the page cannot reach the unsubscribe function`)
  }
  return template.replace(ENDPOINT_PLACEHOLDER, () => escapeAttribute(unsubscribeEndpoint(supabaseUrl)))
}

/**
 * The unsubscribe page of the emails (38zero.com.br/descadastro). It is one static file with no
 * analytics and no app shell: the link of an email body opens it, the reader confirms with one
 * button and the page POSTs to the email-unsubscribe Edge Function. The build writes the function
 * URL of the configured Supabase project into it, so it is not in public/. The app build skips it.
 */
export function unsubscribePage(enabled: boolean, supabaseUrl: string | undefined): Plugin {
  let root = process.cwd()
  const page = () => unsubscribePageHtml(readFileSync(resolve(root, TEMPLATE), 'utf8'), supabaseUrl ?? '')
  return {
    name: 'unsubscribe-page',
    configResolved(config) {
      root = config.root
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const slug = (req.url ?? '').split('?')[0].replace(/^\//, '').replace(/\.html$/, '')
        if (req.method !== 'GET' || slug !== SLUG) return next()
        res.setHeader('content-type', 'text/html; charset=utf-8')
        res.end(page())
      })
    },
    generateBundle() {
      if (!enabled) return
      // `npm run build` refuses to start without VITE_SUPABASE_URL, so a production build always
      // has it. A build outside that gate gets no page instead of one that cannot unsubscribe.
      if (!supabaseUrl) {
        this.warn('VITE_SUPABASE_URL is missing: descadastro.html was not written')
        return
      }
      this.emitFile({ type: 'asset', fileName: `${SLUG}.html`, source: page() })
    },
  }
}
