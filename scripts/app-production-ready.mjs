import { resolve } from 'node:path'
import { loadEnv } from 'vite'
import { assertNativeIngestCors, nativeAnalyticsFlagOn } from './nativeIngestCors.mjs'
import {
  displayCompatibilityValue,
  probeProductionCompatibility,
  readLocalCompatibility,
} from './productionCompatibility.mjs'

const root = resolve(import.meta.dirname, '..')
const env = { ...loadEnv('production', root, ''), ...process.env }

function fail(message) {
  console.error(`\nProduction compatibility failed.\n${message}\n`)
  process.exit(1)
}

const supabaseUrl = env.VITE_SUPABASE_URL?.trim()
const anonKey = env.VITE_SUPABASE_ANON_KEY?.trim()

if (!supabaseUrl || !anonKey) {
  fail('Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY for the production project.')
}

let expected
let results
try {
  expected = readLocalCompatibility(root)
  // MP_API_URL unset or empty: the multiplayer Worker API is not probed.
  results = await probeProductionCompatibility({ supabaseUrl, anonKey, expected, mpApiUrl: process.env.MP_API_URL })
} catch (error) {
  fail(error instanceof Error ? error.message : String(error))
}

const mismatched = results.filter((result) => result.differences.length > 0)
if (mismatched.length) {
  const details = mismatched.flatMap((result) => [
    `  ${result.name}:`,
    ...result.differences.map((difference) => [
      `    ${difference.label}: local ${displayCompatibilityValue(difference.field, difference.expected)}`,
      ` / production ${displayCompatibilityValue(difference.field, difference.actual)}`,
    ].join('')),
  ])

  fail([
    ...details,
    '',
    'Do not upload this build to TestFlight or OTA.',
    'Complete the migration, replay pool, Edge Function, and web rollout first.',
    'Keep every migration compatible with installed app versions.',
  ].join('\n'))
}

// PostHog in the iOS app (#4): a build with the flag needs the /ingest CORS live in production.
let nativeAnalytics = 'Native analytics flag off.'
if (nativeAnalyticsFlagOn(env)) {
  try {
    nativeAnalytics = `Native analytics: ${await assertNativeIngestCors(env)} answers the CORS preflight.`
  } catch (error) {
    fail([
      error instanceof Error ? error.message : String(error),
      '',
      'Do not upload this build to TestFlight or OTA.',
    ].join('\n'))
  }
}

console.log([
  'Production compatibility passed.',
  nativeAnalytics,
  `Client ${expected.clientBuildId}; engine ${expected.engineVersion}; fingerprint ${expected.engineFingerprint.slice(0, 12)}.`,
  `Checked ${results.map((result) => result.name).join(' and ')}.`,
].join('\n'))
