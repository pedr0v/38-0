// @vitest-environment jsdom
// @vitest-environment-options {"url": "https://38zero.com.br/draft-da-copa", "referrer": "https://www.bing.com/search?q=ana+silva+cpf+12345678900"}
//
// PostHog on the static SEO pages (issue #3), with the real SDK in jsdom: the deferred loader, the
// opt-out, the sanitized $pageview / $autocapture and the landing → game handoff (same distinct_id,
// source_page / content_id kept). Network calls go to a stubbed fetch.
import './dom-setup'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CaptureResult, PostHog } from 'posthog-js/dist/module.slim.no-external'

const KEY = 'phc_testKey1234567890'
const OPT_OUT_KEY = '38-0:analytics:opt-out:v1'
const LANDING_URL = '/draft-da-copa?source_page=draft-da-copa&gclid=abc123&fbclid=fb456&msclkid=ms789&email=ana%40example.com&ref=xyz#access_token=secret'
const CTA_HREF = '/?play=world-cup&source_page=draft-da-copa&entry_type=seo_landing&content_id=hero&fbclid=zzz'

type Captured = {
  event: string
  properties: Record<string, unknown>
  $set?: Record<string, unknown>
  $set_once?: Record<string, unknown>
}

function record(events: Captured[]) {
  return (event: CaptureResult) => events.push({
    event: event.event,
    properties: event.properties,
    $set: event.$set,
    $set_once: event.$set_once,
  })
}

async function freshSdk(): Promise<PostHog> {
  return (await import('posthog-js/dist/module.slim.no-external')).default
}

// The landing page: the static loader's SDK module, started the way dist/ph.js starts it.
async function openLanding(lang = 'pt-BR'): Promise<{ ph: PostHog; events: Captured[] }> {
  document.documentElement.lang = lang
  document.body.innerHTML = `<a class="cta" id="cta" href="${CTA_HREF.replaceAll('&', '&amp;')}">Jogar agora</a>
    <form><input id="nick" name="nick" value="ana@example.com"><button id="go" type="button">Ok</button></form>`
  history.replaceState(null, '', LANDING_URL)
  const ph = await freshSdk()
  const events: Captured[] = []
  ph.on('eventCaptured', record(events))
  const sdk = await import('../src/posthogStaticSdk')
  sdk.startStaticPosthog()
  // The SDK sends the initial $pageview right after init, asynchronously.
  await vi.waitFor(() => expect(events.some((event) => event.event === '$pageview')).toBe(true), { timeout: 3000 })
  return { ph, events }
}

function allStrings(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return value.flatMap(allStrings)
  if (value && typeof value === 'object') return Object.values(value).flatMap(allStrings)
  return []
}

// The search term and the ad click ids posthog-js derives from document.referrer and the landing
// URL before before_send (ph_keyword, gclid, ... and their $session_entry_ / $initial_ copies).
const SEARCH_TERM_VALUES = /ana[ +]silva|12345678900|abc123|fb456|ms789/i
const DERIVED_KEY = /(^|_)(ph_keyword|gclid|gclsrc|dclid|gbraid|wbraid|fbclid|msclkid|twclid|li_fat_id|igshid|ttclid|rdt_cid|epik|qclid|sccid|oppref|bfcid|irclid|_kx)$/i

function allKeys(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(allKeys)
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, inner]) => [key, ...allKeys(inner)])
  }
  return []
}

function expectNoSearchTermOrClickIds(events: Captured[]) {
  expect(events.length).toBeGreaterThan(0)
  for (const event of events) {
    const payload = { properties: event.properties, $set: event.$set, $set_once: event.$set_once }
    expect(allKeys(payload).filter((key) => DERIVED_KEY.test(key)), event.event).toEqual([])
    expect(allStrings(payload).filter((value) => SEARCH_TERM_VALUES.test(value)), event.event).toEqual([])
  }
}

beforeEach(() => {
  vi.resetModules()
  vi.unstubAllEnvs()
  vi.stubEnv('VITE_POSTHOG_KEY', KEY)
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{"status":1}', { status: 200 })))
  localStorage.clear()
  sessionStorage.clear()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('static pages PostHog loader', () => {
  it('waits for an interaction or 10 s after the load event before importing the SDK', async () => {
    vi.useFakeTimers()
    const loader = await import('../src/posthogStatic')
    const start = vi.fn()
    const importer = vi.fn(async () => ({ startStaticPosthog: start }))
    loader.installStaticPosthog(importer)

    expect(document.readyState).toBe('complete')
    vi.advanceTimersByTime(loader.STATIC_LOAD_FALLBACK_DELAY_MS - 1)
    expect(importer).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(importer).toHaveBeenCalledTimes(1)
    await vi.runAllTimersAsync()
    expect(start).toHaveBeenCalledTimes(1)

    // A later interaction does not load it twice.
    window.dispatchEvent(new Event('pointerdown'))
    expect(importer).toHaveBeenCalledTimes(1)
  })

  it('loads on the first interaction, before the fallback delay', async () => {
    vi.useFakeTimers()
    const loader = await import('../src/posthogStatic')
    const importer = vi.fn(async () => ({ startStaticPosthog: vi.fn() }))
    loader.installStaticPosthog(importer)

    window.dispatchEvent(new Event('scroll'))
    expect(importer).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(loader.STATIC_LOAD_FALLBACK_DELAY_MS)
    expect(importer).toHaveBeenCalledTimes(1)
  })

  it('never loads without a project key, after an opt-out, or inside the native app', async () => {
    const cases: Array<() => void> = [
      () => vi.stubEnv('VITE_POSTHOG_KEY', ''),
      () => vi.stubEnv('VITE_POSTHOG_KEY', 'phx_personalApiKey123456'),
      () => localStorage.setItem(OPT_OUT_KEY, '1'),
      () => vi.stubGlobal('Capacitor', { isNativePlatform: () => true }),
    ]
    for (const arrange of cases) {
      vi.resetModules()
      vi.stubEnv('VITE_POSTHOG_KEY', KEY)
      localStorage.clear()
      vi.unstubAllGlobals()
      arrange()
      const loader = await import('../src/posthogStatic')
      const importer = vi.fn(async () => ({ startStaticPosthog: vi.fn() }))
      loader.installStaticPosthog(importer)
      window.dispatchEvent(new Event('pointerdown'))
      expect(importer).not.toHaveBeenCalled()
    }
  })

  it('does not load when the visitor opts out on the page before the SDK starts', async () => {
    const loader = await import('../src/posthogStatic')
    const importer = vi.fn(async () => ({ startStaticPosthog: vi.fn() }))
    loader.installStaticPosthog(importer)
    localStorage.setItem(OPT_OUT_KEY, '1')
    window.dispatchEvent(new Event('pointerdown'))
    expect(importer).not.toHaveBeenCalled()
  })
})

describe('static pages PostHog events (real SDK)', () => {
  it('sends a sanitized $pageview with the static super properties', async () => {
    const { events } = await openLanding('pt-BR')
    const pageview = events.find((event) => event.event === '$pageview')
    expect(pageview).toBeDefined()
    const props = pageview!.properties
    expect(props.$current_url).toBe('https://38zero.com.br/draft-da-copa?source_page=draft-da-copa')
    expect(props.$session_entry_url).toBe('https://38zero.com.br/draft-da-copa?source_page=draft-da-copa')
    expect(props).toMatchObject({ app: '38zero', platform: 'web', site_host: '38zero.com.br', locale: 'pt-BR' })
    expect(['prod', 'dev']).toContain(props.env)
    expect(props.token).toBe(KEY)
    expect(typeof props.$pageview_id).toBe('string')
    expect(props.$pageview_id).not.toBe('[uuid]')
  })

  it('takes locale from <html lang> (Spanish and English pages)', async () => {
    const es = await openLanding('es')
    expect(es.events.find((event) => event.event === '$pageview')?.properties.locale).toBe('es')
    vi.resetModules()
    localStorage.clear()
    const en = await openLanding('en')
    expect(en.events.find((event) => event.event === '$pageview')?.properties.locale).toBe('en')
  })

  it('autocaptures CTA clicks with only allow-listed parameters in every URL', async () => {
    const { events } = await openLanding()
    document.getElementById('cta')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    const click = events.find((event) => event.event === '$autocapture')
    expect(click).toBeDefined()
    const props = click!.properties
    expect(props.$el_text).toBe('Jogar agora')
    expect(props.$elements_chain).toContain('attr__href="/?play=world-cup&source_page=draft-da-copa&entry_type=seo_landing&content_id=hero"')
    const elements = props.$elements as Array<Record<string, unknown>>
    expect(elements[0].attr__href).toBe('/?play=world-cup&source_page=draft-da-copa&entry_type=seo_landing&content_id=hero')

    for (const event of events) {
      const text = allStrings(event.properties).join('\n')
      expect(text, event.event).not.toMatch(/fbclid=|gclid=|email=|ref=xyz|access_token|ana@example\.com|secret/)
    }
  })

  // The file runs with document.referrer = a Bing search for "ana silva cpf 12345678900" and the
  // landing carries gclid / fbclid / msclkid: the SDK turns them into ph_keyword and click id
  // properties that never go through the URL allowlist.
  it('drops the search term and the ad click ids the SDK derives (static page)', async () => {
    expect(document.referrer).toContain('q=ana+silva')
    const { events } = await openLanding()
    document.getElementById('cta')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    expect(events.some((event) => event.event === '$autocapture')).toBe(true)
    const pageview = events.find((event) => event.event === '$pageview')!.properties
    // The channel survives: only the origin of the referrer and the engine name.
    expect(pageview.$referrer).toBe('https://www.bing.com')
    expect(pageview.$search_engine).toBe('bing')
    expectNoSearchTermOrClickIds(events)
  })

  it('does not autocapture inputs or their values', async () => {
    const { events } = await openLanding()
    const input = document.getElementById('nick') as HTMLInputElement
    input.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
    expect(events.filter((event) => event.event === '$autocapture')).toEqual([])
    expect(allStrings(events.map((event) => event.properties)).join('\n')).not.toContain('ana@example.com')
  })

  it('drops every event once the visitor opts out on the page', async () => {
    const { events } = await openLanding()
    const before = events.length
    localStorage.setItem(OPT_OUT_KEY, '1')
    document.getElementById('cta')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    expect(events.length).toBe(before)
  })

  it('keeps the landing distinct_id and the attribution when the CTA opens the game', async () => {
    const landing = await openLanding()
    const landingId = landing.ph.get_distinct_id()
    expect(landingId).toBeTruthy()
    expect(landing.events.every((event) => event.properties.distinct_id === landingId)).toBe(true)

    // The CTA navigates to the SPA: new page, fresh modules, same localStorage on the same host.
    vi.resetModules()
    document.body.innerHTML = ''
    history.replaceState(null, '', CTA_HREF)
    const spa = await import('../src/posthog')
    spa.resetPosthogForTests()
    await spa.loadPosthog()
    const spaPh = await freshSdk()
    expect(spaPh).not.toBe(landing.ph)
    expect(spaPh.get_distinct_id()).toBe(landingId)

    const spaEvents: Captured[] = []
    spaPh.on('eventCaptured', record(spaEvents))
    spa.capturePosthog('$pageview', { screen: 'home' })
    const pageview = spaEvents.find((event) => event.event === '$pageview')
    expect(pageview?.properties.distinct_id).toBe(landingId)
    expect(pageview?.properties.$current_url).toBe(
      'https://38zero.com.br/?play=world-cup&source_page=draft-da-copa&entry_type=seo_landing&content_id=hero',
    )
  })
})

// The rule inherited from #8: once the visitor opts out, nothing keeps analytics state on the device.
describe('static pages PostHog opt-out leaves no analytics state', () => {
  function analyticsKeys(): string[] {
    const keys: string[] = []
    for (const storage of [localStorage, sessionStorage]) {
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i)!
        if (/^(__)?ph_|^38-0:analytics:sample-bucket/.test(key)) keys.push(key)
      }
    }
    return keys
  }

  // What the privacy pages' "Não enviar" handler does, without the notification event.
  function optOutLikeAnOlderPage(): void {
    localStorage.setItem(OPT_OUT_KEY, '1')
    for (const key of Object.keys(localStorage)) if (/^(__)?ph_/.test(key)) localStorage.removeItem(key)
  }

  // The real opt-out button and script of public/privacidade.html.
  function mountPrivacyOptOut(): HTMLButtonElement {
    const html = readFileSync(resolve(__dirname, '../public/privacidade.html'), 'utf8')
    const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]).find((code) => code.includes('analytics-opt-out'))
    const markup = html.match(/<button[^>]*id="analytics-opt-out"[\s\S]*?<\/button>\s*<span id="analytics-opt-out-status"[^>]*><\/span>/)?.[0]
    expect(script).toBeDefined()
    expect(markup).toBeDefined()
    document.body.insertAdjacentHTML('beforeend', markup!)
    new Function(script!)()
    return document.getElementById('analytics-opt-out') as HTMLButtonElement
  }

  function press(element: Element): void {
    element.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  }

  const settle = () => new Promise((resolveWait) => setTimeout(resolveWait, 300))

  it('(a) opt-out while the SDK chunk is loading: the SDK never starts and stores nothing', async () => {
    const loader = await import('../src/posthogStatic')
    let release!: () => void
    const gate = new Promise<void>((resolveGate) => {
      release = resolveGate
    })
    loader.installStaticPosthog(async () => {
      await gate
      return import('../src/posthogStaticSdk')
    })
    // The pointerdown of the opt-out click itself starts the import...
    window.dispatchEvent(new Event('pointerdown'))
    // ...and the click handler sets the flag before the chunk arrives.
    optOutLikeAnOlderPage()
    release()
    await settle()

    const ph = await freshSdk()
    expect((ph as unknown as { __loaded?: boolean }).__loaded).toBeFalsy()
    expect(analyticsKeys()).toEqual([])
    expect(fetch).not.toHaveBeenCalled()
  })

  it('(a) the real privacy page button, pressed before the SDK finished loading', async () => {
    const loader = await import('../src/posthogStatic')
    let release!: () => void
    const gate = new Promise<void>((resolveGate) => {
      release = resolveGate
    })
    loader.installStaticPosthog(async () => {
      await gate
      return import('../src/posthogStaticSdk')
    })
    press(mountPrivacyOptOut())
    expect(localStorage.getItem(OPT_OUT_KEY)).toBe('1')
    release()
    await settle()
    expect(analyticsKeys()).toEqual([])
  })

  it('(b) opt-out after the SDK loaded: later clicks and scrolls do not store ph_* again', async () => {
    await openLanding()
    expect(analyticsKeys().some((key) => key.startsWith('ph_'))).toBe(true)

    optOutLikeAnOlderPage()
    press(document.getElementById('cta')!)
    window.dispatchEvent(new Event('scroll'))
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    expect(analyticsKeys()).toEqual([])
  })

  it('(b) an event that slips through is dropped and what it stored is wiped', async () => {
    const { events } = await openLanding()
    const before = events.length
    // No interaction at all: only before_send sees the flag.
    localStorage.setItem(OPT_OUT_KEY, '1')
    const sdk = await import('../src/posthogStaticSdk')
    const ph = await freshSdk()
    ph.capture('$pageview')
    expect(events.length).toBe(before)
    await settle()
    expect(analyticsKeys()).toEqual([])
    // Even if statistics are turned back on before a reload, this page view stays silent.
    localStorage.removeItem(OPT_OUT_KEY)
    sdk.startStaticPosthog()
    press(document.getElementById('cta')!)
    await settle()
    expect(events.length).toBe(before)
    expect(analyticsKeys()).toEqual([])
  })

  // The click on "Não enviar" itself is not autocaptured either (ph-no-capture on the button).
  it('(b) the real privacy page button stops a running SDK at once', async () => {
    const { events } = await openLanding()
    const button = mountPrivacyOptOut()
    const before = events.length
    press(button)
    window.dispatchEvent(new Event('scroll'))
    await settle()
    expect(localStorage.getItem(OPT_OUT_KEY)).toBe('1')
    expect(events.length).toBe(before)
    expect(analyticsKeys()).toEqual([])
  })

  it('(b) an opt-out made in another tab stops the SDK too', async () => {
    await openLanding()
    localStorage.setItem(OPT_OUT_KEY, '1')
    window.dispatchEvent(new StorageEvent('storage', { key: OPT_OUT_KEY, newValue: '1' }))
    await settle()
    expect(analyticsKeys()).toEqual([])
  })
})
