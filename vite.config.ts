import { defineConfig, loadEnv, type PluginOption } from 'vite'
import react from '@vitejs/plugin-react'
import { sentryVitePlugin } from '@sentry/vite-plugin'
import { execFileSync } from 'child_process'
import { existsSync } from 'fs'
import { resolve } from 'path'
import { asyncStylesheetLinks } from './vite.async-css'
import { lazyFilePreloads } from './vite.module-preload'
import { squadLanguagePools } from './vite.squad-language-pools'
import { nativeCompetitionBranding } from './vite.native-competition-branding'
import { siteContentPages } from './vite.site-content'
import { dailyDuelNamesTable } from './vite.daily-duel-names'
import { unsubscribePage } from './vite.unsubscribe-page'
import { sentryRelease } from './src/sentryRelease'

// Dev-only: serve the static SEO landing pages at their clean (extensionless) URLs, the same way
// Cloudflare Pages does in production (via public/_redirects + .html auto-serving). Without this,
// Vite's SPA fallback serves the app shell for /draft-copa-do-mundo etc., so the "Explore os drafts"
// links open the game instead of the landing page. This makes `npm run dev` match production.
function serveLandingHtml(): PluginOption {
  return {
    name: 'serve-landing-html',
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        if (req.method !== 'GET' || !req.url) return next()
        const [path, query = ''] = req.url.split('?')
        // Deferred static analytics entries (bundled by scripts/static-posthog.mjs).
        if (path === '/google-tag.js') {
          req.url = '/src/googleTagStaticEntry.ts'
          return next()
        }
        if (path === '/ph.js') {
          req.url = '/src/posthogStaticEntry.ts'
          return next()
        }
        // Only extensionless, non-root paths (a dotted path is an asset request).
        if (path === '/' || path.includes('.')) return next()
        const rel = `${path.replace(/\/$/, '')}.html`
        if (existsSync(resolve(__dirname, 'public', `.${rel}`))) {
          req.url = query ? `${rel}?${query}` : rel
        }
        next()
      })
    },
  }
}

// Short commit for the analytics app_version: Cloudflare Pages and CI set it in the environment;
// a local build (npm run deploy) asks git. Empty when neither is available.
function buildSha(env: Record<string, string>): string {
  const fromEnv = env.CF_PAGES_COMMIT_SHA || env.GITHUB_SHA || ''
  if (fromEnv) return fromEnv.slice(0, 7)
  try {
    return execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()
  } catch {
    return ''
  }
}

// Sourcemaps exist only for the Sentry upload: with SENTRY_AUTH_TOKEN, SENTRY_ORG and SENTRY_PROJECT the
// build emits hidden maps (no sourceMappingURL in the files), uploads them under the client's release
// and deletes them from dist/. Without all three the build is unchanged and emits no maps.
// scripts/assert-production-env.mjs --dist fails on any .map left in dist/.
function sentrySourcemaps(env: Record<string, string>, command: string): PluginOption[] | null {
  const authToken = env.SENTRY_AUTH_TOKEN?.trim()
  const org = env.SENTRY_ORG?.trim()
  const project = env.SENTRY_PROJECT?.trim()
  if (command !== 'build' || !authToken || !org || !project) return null
  return sentryVitePlugin({
    org,
    project,
    authToken,
    telemetry: false,
    release: { name: sentryRelease(buildSha(env)), inject: false, setCommits: false },
    sourcemaps: { filesToDeleteAfterUpload: ['./dist/**/*.map'] },
  }) as PluginOption[]
}

// https://vite.dev/config/
export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const nativeBuild = env.VITE_NATIVE_APP === '1'
  const playReference = command === 'build' && process.env.CAREER_PLAY_REFERENCE === '1'
  const sentry = sentrySourcemaps(env, command)
  return {
    define: {
      __BUILD_SHA__: JSON.stringify(buildSha(env)),
      __CAREER_PLAY_REFERENCE__: JSON.stringify(playReference),
    },
    build: {
      manifest: !playReference,
      sourcemap: sentry ? 'hidden' : false,
      modulePreload: {
        resolveDependencies: (file, dependencies, { hostType }) =>
          hostType === 'js' ? lazyFilePreloads(file, dependencies) : dependencies,
      },
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'index.html'),
          ...(!playReference && { 'career-bootstrap': resolve(__dirname, 'src/careerBootstrap.ts') }),
        },
      },
    },
    plugins: [
      react(),
      playReference && {
        name: 'career-play-reference',
        transformIndexHtml: html => html.replace(/<html\b/, '<html data-career-play-reference'),
      },
      nativeCompetitionBranding(nativeBuild),
      siteContentPages(!nativeBuild),
      unsubscribePage(!nativeBuild, env.VITE_SUPABASE_URL),
      serveLandingHtml(),
      squadLanguagePools(),
      dailyDuelNamesTable(),
      asyncStylesheetLinks(),
      sentry,
    ],
  }
})
