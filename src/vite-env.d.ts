/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_APPLE_PATRON_MONTHLY_ID?: string
  readonly VITE_APPLE_PATRON_ANNUAL_ID?: string
  readonly VITE_WOOVI_ENABLED?: string
  readonly VITE_WOOVI_RECURRING_ENABLED?: string
  // Supabase project — both are public/anon by design (RLS guards the data).
  readonly VITE_SUPABASE_URL?: string
  readonly VITE_SUPABASE_ANON_KEY?: string
  // The origin of mp-api (workers/mp-api) for Durable Object rooms; production's when unset.
  readonly VITE_MP_API_URL?: string
  // Native app bundle/screenshot flags. app:build sets VITE_NATIVE_APP; app:screenshots sets both.
  readonly VITE_NATIVE_APP?: string
  readonly VITE_NATIVE_SCREENSHOT_PLATFORM?: 'ios' | 'android'
  // Stripe Checkout price IDs per currency (public). BRL is the BR fallback before Asaas is enabled.
  readonly VITE_STRIPE_PRICE_BRL?: string
  readonly VITE_STRIPE_PRICE_USD?: string
  readonly VITE_STRIPE_PATRON_PRICE_BRL?: string
  readonly VITE_STRIPE_PATRON_PRICE_USD?: string
  // Turns the Asaas paywall on for the BR domain (card + PIX) once the Asaas functions/secrets are set.
  readonly VITE_ASAAS_ENABLED?: string
  // Turns the AbacatePay paywall on for BR app/web billing once the functions/secrets are set.
  readonly VITE_ABACATEPAY_ENABLED?: string
  // GA4 fallback for non-standard domains.
  readonly VITE_GA4_ID?: string
  // Native app product IDs. Platform-specific defaults live in src/nativeStoreProducts.json.
  readonly VITE_APPLE_MEMBER_MONTHLY_ID?: string
  readonly VITE_APPLE_MEMBER_ANNUAL_ID?: string
  readonly VITE_GOOGLE_MEMBER_MONTHLY_ID?: string
  readonly VITE_GOOGLE_MEMBER_ANNUAL_ID?: string
  // Cloudflare Turnstile (CAPTCHA) site key (public).
  readonly VITE_TURNSTILE_SITE_KEY?: string
  // PostHog product analytics (public project key phc_...). Blank = PostHog stays off.
  readonly VITE_POSTHOG_KEY?: string
  // Optional overrides: ingest host (default: the same-origin proxy /ingest) and the app host.
  readonly VITE_POSTHOG_HOST?: string
  readonly VITE_POSTHOG_UI_HOST?: string
  // Fraction of devices that send anonymous events, in (0, 1]. Blank = 1 (everyone).
  readonly VITE_POSTHOG_SAMPLE_RATE?: string
  // Off unless set to 1: $exception via captureException, and session replay (masked).
  readonly VITE_POSTHOG_ERROR_TRACKING?: string
  readonly VITE_POSTHOG_SESSION_REPLAY?: string
  // Fraction of sessions recorded when replay is on, in (0, 1]. Blank = 0.02.
  readonly VITE_POSTHOG_REPLAY_SAMPLE_RATE?: string
  // 1 = PostHog in the iOS app (#4). Only after the App Privacy answers are published.
  readonly VITE_POSTHOG_NATIVE_ENABLED?: string
  // Sentry (src/sentry.ts). Blank DSN = Sentry stays off and its chunk is never loaded.
  readonly VITE_SENTRY_DSN?: string
  // Blank = production in a production build, development otherwise.
  readonly VITE_SENTRY_ENVIRONMENT?: string
  // Fraction of page loads traced. Blank or invalid = 0.02; capped at 0.1.
  readonly VITE_SENTRY_TRACES_SAMPLE_RATE?: string
}

// Short commit of the build (vite.config.ts), part of the analytics app_version. Empty when unknown.
declare const __BUILD_SHA__: string
declare const __CAREER_PLAY_REFERENCE__: boolean

interface ImportMeta {
  readonly env: ImportMetaEnv
}
