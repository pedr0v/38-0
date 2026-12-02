// PostHog pieces shared by the SPA loader (src/posthog.ts) and the static SEO pages loader
// (src/posthogStatic.ts). Keep this file free of i18n, native and SDK runtime imports: the static
// pages bundle it on their own, so it must stay small.

import type { CaptureResult, PostHog, PostHogConfig } from 'posthog-js/dist/module.slim.no-external'

export const ANALYTICS_OPT_OUT_KEY = '38-0:analytics:opt-out:v1'
// Dispatched on window by the privacy pages right after they set the opt-out flag, so a PostHog
// client already running on that page stops and forgets its state at once.
export const ANALYTICS_OPT_OUT_EVENT = '38-0:analytics:opt-out'
export const SAMPLE_BUCKET_KEY = '38-0:analytics:sample-bucket:v1'
export const PRODUCTION_HOSTS = new Set(['38zero.com.br', '38nil.fun', '8nil.fun'])

let memoryBucket: number | undefined

export type PosthogEnvName =
  | 'VITE_POSTHOG_KEY' | 'VITE_POSTHOG_HOST' | 'VITE_POSTHOG_UI_HOST' | 'VITE_POSTHOG_SAMPLE_RATE'
  // SPA only (src/posthog.ts): error tracking / replay switches (#2) and the iOS app flag (#4).
  | 'VITE_POSTHOG_ERROR_TRACKING' | 'VITE_POSTHOG_SESSION_REPLAY' | 'VITE_POSTHOG_REPLAY_SAMPLE_RATE'
  | 'VITE_POSTHOG_NATIVE_ENABLED'

export function posthogEnvValue(name: PosthogEnvName): string {
  try {
    // Static access to each variable: a dynamic import.meta.env[name] makes Vite inline every VITE_*
    // variable into the bundle (dist/ph.js included).
    let value: unknown
    switch (name) {
      case 'VITE_POSTHOG_KEY':
        value = import.meta.env.VITE_POSTHOG_KEY
        break
      case 'VITE_POSTHOG_HOST':
        value = import.meta.env.VITE_POSTHOG_HOST
        break
      case 'VITE_POSTHOG_UI_HOST':
        value = import.meta.env.VITE_POSTHOG_UI_HOST
        break
      case 'VITE_POSTHOG_SAMPLE_RATE':
        value = import.meta.env.VITE_POSTHOG_SAMPLE_RATE
        break
      case 'VITE_POSTHOG_ERROR_TRACKING':
        value = import.meta.env.VITE_POSTHOG_ERROR_TRACKING
        break
      case 'VITE_POSTHOG_SESSION_REPLAY':
        value = import.meta.env.VITE_POSTHOG_SESSION_REPLAY
        break
      case 'VITE_POSTHOG_REPLAY_SAMPLE_RATE':
        value = import.meta.env.VITE_POSTHOG_REPLAY_SAMPLE_RATE
        break
      case 'VITE_POSTHOG_NATIVE_ENABLED':
        value = import.meta.env.VITE_POSTHOG_NATIVE_ENABLED
        break
    }
    return typeof value === 'string' ? value.trim() : ''
  } catch {
    return ''
  }
}

export function storageGet(key: string): string | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage.getItem(key)
  } catch {
    return null
  }
}

export function storageSet(key: string, value: string | null): void {
  try {
    if (typeof localStorage === 'undefined') return
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    // Storage can be disabled; the in-memory state still applies to this page.
  }
}

// The project key comes only from VITE_POSTHOG_KEY at build time. Nothing in the repo hardcodes it.
export function posthogKey(): string {
  const key = posthogEnvValue('VITE_POSTHOG_KEY')
  return /^phc_[A-Za-z0-9_-]{10,}$/.test(key) ? key : ''
}

// The flag set by the privacy pages ("Não enviar estatísticas de uso") and by the SPA.
export function storedAnalyticsOptOut(): boolean {
  return storageGet(ANALYTICS_OPT_OUT_KEY) === '1'
}

// Fraction of devices that send anonymous events, from VITE_POSTHOG_SAMPLE_RATE (default 1).
export function posthogSampleRate(): number {
  const raw = posthogEnvValue('VITE_POSTHOG_SAMPLE_RATE')
  if (!raw) return 1
  const rate = Number(raw)
  return Number.isFinite(rate) && rate > 0 && rate <= 1 ? rate : 1
}

// A per-device number in [0, 1), created once and shared by the SPA and the static pages. The
// device is in the sample while bucket < rate, so lowering the rate only removes devices and a
// device never flips in and out between visits or between a landing and the game.
export function sampleBucket(): number {
  const raw = storageGet(SAMPLE_BUCKET_KEY)
  const stored = Number(raw)
  if (raw !== null && Number.isFinite(stored) && stored >= 0 && stored < 1) return stored
  if (memoryBucket === undefined) {
    memoryBucket = Math.random()
    storageSet(SAMPLE_BUCKET_KEY, String(memoryBucket))
  }
  return memoryBucket
}

function currentHost(): string {
  try {
    return location.hostname.toLowerCase().replace(/^www\./, '')
  } catch {
    return ''
  }
}

// One of the production hosts, or 'other' (preview deploys, localhost).
export function webSiteHost(): string {
  const host = currentHost()
  return PRODUCTION_HOSTS.has(host) ? host : 'other'
}

export function analyticsEnv(): 'prod' | 'dev' {
  try {
    if (import.meta.env.DEV) return 'dev'
  } catch {
    return 'dev'
  }
  return PRODUCTION_HOSTS.has(currentHost()) ? 'prod' : 'dev'
}

// 'pt-BR' | 'en' | 'es', the same values the SPA sends.
export function posthogLocaleFor(lang: string): string {
  const base = lang.trim().toLowerCase().split(/[-_]/)[0]
  if (base === 'en' || base === 'es') return base
  return 'pt-BR'
}

// Config shared by every PostHog client of the site. Each loader adds what is specific to it
// (the SPA keeps everything explicit; the static pages turn on $pageview and autocapture).
export function basePosthogConfig(beforeSend: (capture: CaptureResult | null) => CaptureResult | null): Partial<PostHogConfig> {
  return {
    api_host: posthogEnvValue('VITE_POSTHOG_HOST') || '/ingest',
    ui_host: posthogEnvValue('VITE_POSTHOG_UI_HOST') || 'https://us.posthog.com',
    // localStorage (not cookies) on every page of the host, so a landing and the game share the
    // same distinct_id and the landing → game funnel is one person.
    persistence: 'localStorage',
    person_profiles: 'identified_only',
    save_referrer: true,
    // Defense in depth: the SDK itself masks ad click ids in the URLs it stores. before_send still
    // drops the click id properties and ph_keyword (the search term), which this option leaves.
    mask_personal_data_properties: true,
    autocapture: false,
    capture_pageview: false,
    capture_pageleave: false,
    capture_dead_clicks: false,
    capture_heatmaps: false,
    rageclick: false,
    capture_performance: false,
    // Turned on in later steps of #2, each with its own privacy review.
    capture_exceptions: false,
    disable_session_recording: true,
    disable_surveys: true,
    disable_product_tours: true,
    disable_conversations: true,
    disable_web_experiments: true,
    advanced_disable_flags: true,
    disable_external_dependency_loading: true,
    // The hash can carry a challenge link or an auth callback; keep it out of the stored $current_url.
    disable_capture_url_hashes: true,
    before_send: beforeSend,
  }
}

// init + our opt-out flag as the source of truth: an earlier opt-out also stored the SDK's own
// opt-out, which must not outlive the visitor turning statistics back on.
export function initPosthogClient(ph: PostHog, config: Partial<PostHogConfig>): void {
  ph.init(posthogKey(), config)
  if (ph.has_opted_out_capturing()) ph.opt_in_capturing({ captureEventName: false })
}

// Test helper.
export function resetPosthogCommonForTests(): void {
  memoryBucket = undefined
}
