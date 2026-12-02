// @vitest-environment jsdom
import './dom-setup'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

// The two static privacy pages carry their own inline scripts for the opt-out button.
// Run them as-is in jsdom so the opt-out behaviour is checked on the shipped HTML.
const PAGES = ['public/privacidade.html', 'public/privacy-policy.html']
const OPT_OUT_KEY = '38-0:analytics:opt-out:v1'

function inlineScripts(html: string): string[] {
  return Array.from(html.matchAll(/<script>([\s\S]*?)<\/script>/g), (m) => m[1])
}

function loadPage(path: string): { optOutScript: string; body: string } {
  const html = readFileSync(resolve(__dirname, '..', path), 'utf8')
  const scripts = inlineScripts(html)
  const optOutScript = scripts.find((s) => s.includes('analytics-opt-out'))
  const body = html.match(/<body>([\s\S]*)<\/body>/)?.[1].replace(/<script>[\s\S]*?<\/script>/g, '')
  if (!optOutScript || !body) throw new Error(`unexpected layout in ${path}`)
  return { optOutScript, body }
}

function run(code: string) {
  new Function(code)()
}

function resetWindow() {
  document.head.innerHTML = ''
  document.body.innerHTML = ''
}

beforeEach(() => {
  localStorage.clear()
  resetWindow()
})

afterEach(() => {
  localStorage.clear()
  resetWindow()
})

describe.each(PAGES)('privacy page opt-out (%s)', (path) => {
  it('clears PostHog, first-touch and sample-bucket storage when the visitor opts out', () => {
    const { optOutScript, body } = loadPage(path)
    localStorage.setItem('ph_phc_testKey1234567890_posthog', '{"distinct_id":"x"}')
    localStorage.setItem('__ph_opt_in_out_phc_testKey1234567890', '1')
    localStorage.setItem('38zero_first_touch_v1', '{"version":1}')
    localStorage.setItem('38-0:analytics:sample-bucket:v1', '42')
    localStorage.setItem('38-0:analytics:oauth-pending:v1', '{"method":"apple"}')
    localStorage.setItem('38-0:settings', 'keep')
    document.body.innerHTML = body
    run(optOutScript)

    const button = document.getElementById('analytics-opt-out') as HTMLButtonElement
    expect(button.hidden).toBe(false)
    button.click()

    expect(localStorage.getItem(OPT_OUT_KEY)).toBe('1')
    expect(button.getAttribute('aria-pressed')).toBe('true')
    expect(localStorage.getItem('ph_phc_testKey1234567890_posthog')).toBeNull()
    expect(localStorage.getItem('__ph_opt_in_out_phc_testKey1234567890')).toBeNull()
    expect(localStorage.getItem('38zero_first_touch_v1')).toBeNull()
    expect(localStorage.getItem('38-0:analytics:sample-bucket:v1')).toBeNull()
    expect(localStorage.getItem('38-0:analytics:oauth-pending:v1')).toBeNull()
    expect(localStorage.getItem('38-0:settings')).toBe('keep')

    button.click()
    expect(localStorage.getItem(OPT_OUT_KEY)).toBeNull()
    expect(button.getAttribute('aria-pressed')).toBe('false')
  })

  it('keeps the account marker, so the game can lift the opt-out it copied to the account', () => {
    // src/analyticsOptOutSync.ts: only the browser that opted an account out may opt it back in.
    const marker = '38-0:analytics:opt-out-synced:v1:user:7d0c2b8e-4f5a-4c1d-9e2b-3a4f5b6c7d8e'
    const { optOutScript, body } = loadPage(path)
    localStorage.setItem(marker, '1')
    document.body.innerHTML = body
    run(optOutScript)
    const button = document.getElementById('analytics-opt-out') as HTMLButtonElement
    button.click()
    button.click()
    expect(localStorage.getItem(OPT_OUT_KEY)).toBeNull()
    expect(localStorage.getItem(marker)).toBe('1')
  })
})
