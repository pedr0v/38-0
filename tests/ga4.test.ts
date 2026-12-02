// @vitest-environment jsdom
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installGa4, installStaticGoogleTag, resolveGa4MeasurementId } from '../src/ga4'

const selector = 'script[src^="https://www.googletagmanager.com/gtag/js"]'
const adId = 'AW-18234737128'
const measurement = 'G-FALLBACK'
const w = window as typeof window & { gtag?: unknown; dataLayer?: unknown[]; googlefc?: unknown; __tcfapi?: unknown }
const tags = () => Array.from(document.querySelectorAll<HTMLScriptElement>(selector))
const interact = () => window.dispatchEvent(new Event('pointerdown'))
const key = '38-0:analytics:opt-out:v1'

const consent = {
  cmpStatus: 'loaded', gdprApplies: true, eventStatus: 'useractioncomplete',
  purpose: { consents: { 1: true, 3: true, 4: true, 7: true } }, vendor: { consents: { 755: true } },
}

function cmp(initial: unknown = consent, ping?: unknown) {
  let listener: (data: unknown, ok: boolean) => void
  const send = (data: unknown, ok = true) => listener(data, ok)
  const ready: Record<string, () => void> = {}
  w.__tcfapi = (command: string, _version: number, cb: typeof listener) => {
    if (command === 'ping') return cb(ping, true)
    listener = cb
    send(initial)
  }
  w.googlefc = { callbackQueue: { push: (callbacks: typeof ready) => Object.assign(ready, callbacks) } }
  return { send, dataReady: () => ready.CONSENT_DATA_READY() }
}

beforeEach(() => {
  vi.stubEnv('VITE_GA4_ID', measurement)
  vi.useFakeTimers()
  Object.defineProperty(document, 'readyState', { configurable: true, value: 'loading' })
})

afterEach(() => {
  interact() // remove any still-armed deferred listeners
  document.head.querySelectorAll(`${selector}, script[src^="https://fundingchoicesmessages.google.com/i/"]`).forEach(s => s.remove())
  delete w.gtag
  delete w.dataLayer
  delete w.googlefc
  delete w.__tcfapi
  localStorage.removeItem(key)
  Reflect.deleteProperty(document, 'readyState')
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

it('keeps the production measurement IDs and the optional configured fallback', () => {
  expect(resolveGa4MeasurementId('www.38zero.com.br')).toBe('G-8T30V27K6X')
  expect(resolveGa4MeasurementId('play.38nil.fun')).toBe('G-56VLMD3P14')
  expect(resolveGa4MeasurementId('localhost')).toBe(measurement)
  expect(resolveGa4MeasurementId('localhost', false)).toBeUndefined()
  vi.stubEnv('VITE_GA4_ID', '')
  expect(resolveGa4MeasurementId('localhost')).toBeUndefined()
  installGa4()
  expect(w.googlefc).toBeUndefined()
})

it.each([installGa4, installStaticGoogleTag])('honors usage opt-out before CMP registration or tag setup (%s)', install => {
  localStorage.setItem(key, '1')
  install()
  interact()
  expect(w.googlefc).toBeUndefined()
  expect(w.gtag).toBeUndefined()
  expect(tags()).toHaveLength(0)
})

it('holds both configs on the SPA until explicit permission even after interaction', () => {
  const { send } = cmp({ ...consent, eventStatus: 'cmpuishown' })
  installGa4()
  interact()
  expect(w.gtag).toBeUndefined()
  expect(tags()).toHaveLength(0)
  send({ ...consent, purpose: { consents: { ...consent.purpose.consents, 1: false } } })
  expect(tags()).toHaveLength(0)
  send(consent)
  send(consent)
  expect(tags().map(s => s.src)).toEqual([`https://www.googletagmanager.com/gtag/js?id=${measurement}`])
  expect(w.dataLayer?.map(item => Object.prototype.toString.call(item))).toEqual(Array(3).fill('[object Arguments]'))
  expect(w.dataLayer?.map(item => Array.from(item as IArguments))).toEqual([
    ['js', expect.any(Date)], ['config', measurement, { send_page_view: false }], ['config', adId, {}],
  ])
})

it.each([installGa4, installStaticGoogleTag])('keeps the running tag when saved consent is reopened (%s)', install => {
  const { send } = cmp({ ...consent, eventStatus: 'tcloaded' })
  install()
  interact()
  expect(tags()).toHaveLength(1)
  const activeTag = w.gtag

  // While the dialog is open the CMP can expose empty consent bits.
  send({ cmpStatus: 'loaded', gdprApplies: true, eventStatus: 'cmpuishown', purpose: { consents: {} }, vendor: { consents: {} } })
  expect(w.gtag).toBe(activeTag)
  send(consent)
  expect(w.gtag).toBe(activeTag)
  expect(tags()).toHaveLength(1)
})

it.each([
  { ...consent, cmpStatus: 'loading' },
  { ...consent, vendor: { consents: {} } },
  { ...consent, purpose: { consents: { ...consent.purpose.consents, 7: false } } },
  { ...consent, publisher: { restrictions: { 7: { 755: 0 } } } },
])('fails closed without the full applicable consent (%j)', tc => {
  cmp(tc)
  installGa4()
  interact()
  expect(tags()).toHaveLength(0)
})

describe('Google tag deferral', () => {
  it('preserves the 10 s fallback for returning consent; it is not a consent timeout', async () => {
    cmp({ ...consent, eventStatus: 'tcloaded' })
    installGa4()
    window.dispatchEvent(new Event('load'))
    await vi.advanceTimersByTimeAsync(9999)
    expect(tags()).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(tags()).toHaveLength(1)
  })

  it('does not trust transient gdprApplies=false before the CMP confirms the no-banner path', () => {
    const { dataReady } = cmp({ cmpStatus: 'loaded', gdprApplies: false }, {
      cmpStatus: 'loaded', cmpLoaded: true, gdprApplies: false, displayStatus: 'disabled',
    })
    installGa4()
    interact()
    expect(tags()).toHaveLength(0)
    dataReady()
    expect(tags()).toHaveLength(1)
  })

  it('rechecks usage opt-out if it changed while waiting for the CMP', () => {
    const { send } = cmp(null)
    installStaticGoogleTag()
    interact()
    localStorage.setItem(key, '1')
    send(consent)
    expect(tags()).toHaveLength(0)
  })
})
