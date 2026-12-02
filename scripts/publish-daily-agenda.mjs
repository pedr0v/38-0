// Publish the Daily Challenge agenda to public.daily_agenda.
//
// Usage:
//   SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... npm run daily-agenda:publish -- --days=30
//   npm run daily-agenda:publish -- --start=2026-10-02 --days=16 --dry-run --out=/tmp/agenda.json
//
// WHY a publisher rather than letting each client derive the agenda: publishing one curated duel
// re-indexes the fallback queue for every later day (scheduledDaysBefore), so two app builds
// disagree about the same calendar day and produce two challenge_key values — the double-submit the
// server's 422 exists to prevent. Deriving it once, here, removes the disagreement at the source.
//
// Every curated duel is validated against the FROZEN replay pool from the replay-pools bucket, not
// against the working tree. The deployed engine bundle and the uploaded pool snapshot can both lag
// the repo, and a row naming a squad or player the snapshot does not contain makes resolveDailyDuel
// throw — which crashes the Home render and the draft, for everyone.

import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'vite'

const root = resolve(import.meta.dirname, '..')
const BUCKET = 'replay-pools'

const args = process.argv.slice(2)
const flags = new Set(args.filter((arg) => arg.startsWith('--') && !arg.includes('=')))
const valueArg = (name, fallback) => {
  const found = args.find((arg) => arg.startsWith(`${name}=`))
  return found ? found.slice(name.length + 1) : fallback
}

function fail(message) {
  console.error(`\n✗ ${message}\n`)
  process.exit(1)
}

// Load the engine through the same SSR build the bundle uses, so the agenda published here is
// computed by exactly the code the verifier runs.
async function loadEngine() {
  const tempRoot = await mkdtemp(join(tmpdir(), '38-0-agenda-'))
  const entry = join(tempRoot, 'entry.mjs')
  const out = join(tempRoot, 'out')
  await writeFile(entry, [
    `export { dailyChallengeFor, dailyExtraChallengeFor } from ${JSON.stringify(join(root, 'src/engine/daily.ts'))}`,
    `export { dailyDuelDayIndexForDate, dailyDuelExtraDayIndexForDate, dailyDuelPlanForDay, dailyExtraDuelPlanForDay, resolveDailyDuel, resolveDailyExtraDuel } from ${JSON.stringify(join(root, 'src/data/dailyDuels.ts'))}`,
    `export { draftPoolForConfig, replayPoolKey } from ${JSON.stringify(join(root, 'src/engine/dailyReplay.ts'))}`,
    `export { ENGINE_VERSION, engineVersionForDailyDay } from ${JSON.stringify(join(root, 'src/engine/engineVersion.ts'))}`,
    '',
  ].join('\n'))
  try {
    await build({
      root,
      configFile: false,
      publicDir: false,
      logLevel: 'error',
      build: {
        ssr: entry,
        outDir: out,
        emptyOutDir: true,
        minify: false,
        sourcemap: false,
        target: 'node20',
        rollupOptions: { output: { entryFileNames: 'agenda.mjs', format: 'es', codeSplitting: false } },
      },
    })
    return await import(`${pathToFileURL(join(out, 'agenda.mjs')).href}?t=${Date.now()}`)
  } finally {
    await rm(tempRoot, { recursive: true, force: true })
  }
}

async function fetchFrozenPool(supabase, engineVersion, group) {
  const path = `v${engineVersion}/${group}.json`
  const { data, error } = await supabase.storage.from(BUCKET).download(path)
  if (error || !data) return null
  return JSON.parse(await data.text())
}

// The descriptor's identity. Any field that changes what the player is asked to do must be in here,
// or a republished day would keep an etag that no longer describes it.
function etagFor(descriptor) {
  const canonical = JSON.stringify({
    challenge_date: descriptor.challenge_date,
    slot: descriptor.slot,
    day_index: descriptor.day_index,
    daily_number: descriptor.daily_number,
    pool: descriptor.pool,
    league: descriptor.league,
    mode: descriptor.mode,
    formation_id: descriptor.formation_id,
    style: descriptor.style,
    seed: descriptor.seed,
    stars: descriptor.stars,
    encyclopedia: descriptor.encyclopedia,
    duel: descriptor.duel ?? null,
  })
  return createHash('sha256').update(canonical).digest('hex')
}

function isoDate(date) {
  return date.toISOString().slice(0, 10)
}

async function main() {
  const days = Number(valueArg('--days', '30'))
  if (!Number.isInteger(days) || days < 1 || days > 365) fail('--days must be an integer between 1 and 365')
  const dryRun = flags.has('--dry-run')

  const supabaseUrl = process.env.SUPABASE_URL
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!dryRun && (!supabaseUrl || !serviceRoleKey)) {
    fail('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required (or pass --dry-run)')
  }

  const engine = await loadEngine()
  const { createClient } = await import('@supabase/supabase-js')
  const supabase = supabaseUrl && serviceRoleKey
    ? createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false } })
    : null

  // Start from tomorrow: publish_daily_agenda refuses to rewrite a day that has already opened,
  // because players are mid-attempt against the descriptor they were served.
  const start = new Date()
  start.setUTCDate(start.getUTCDate() + 1)

  const requestedStart = valueArg('--start', null)
  if (requestedStart) {
    engine.dailyDuelDayIndexForDate(requestedStart)
    start.setTime(Date.parse(`${requestedStart}T03:00:00Z`))
  }

  const poolCache = new Map()
  const rows = []
  const problems = []

  for (let offset = 0; offset < days; offset += 1) {
    const date = new Date(start)
    date.setUTCDate(start.getUTCDate() + offset)
    const challengeDate = isoDate(date)

    for (const slot of ['main', 'extra']) {
      const dayIndex = slot === 'extra'
        ? engine.dailyDuelExtraDayIndexForDate(challengeDate)
        : engine.dailyDuelDayIndexForDate(challengeDate)
      const challenge = slot === 'extra'
        ? engine.dailyExtraChallengeFor(dayIndex)
        : engine.dailyChallengeFor('br', dayIndex)
      if (!challenge) continue

      let duel = null
      if (challenge.duel) {
        const group = challenge.group === 'br' && challenge.league === 'brasileirao2026'
          ? 'multi-brasileirao2026' : challenge.group
        // The pool of the day's engine version (the day engine v8 starts and later: v8). The server
        // replays each Daily on the pool of its day (daily-challenge-submit).
        const engineVersion = engine.engineVersionForDailyDay(challenge.dayIndex)
        const cacheKey = `${engineVersion}:${group}`
        if (!poolCache.has(cacheKey) && supabase) {
          poolCache.set(cacheKey, await fetchFrozenPool(supabase, engineVersion, group))
        }
        const frozen = poolCache.get(cacheKey)
        if (frozen) {
          // Resolve against the SNAPSHOT the server will replay with. A curated row that resolves
          // in the working tree but not in the snapshot is the failure this catches.
          try {
            const squads = engine.draftPoolForConfig(challenge, {
              pool(league, isCup) {
                const key = engine.replayPoolKey(league, isCup)
                const pool = frozen.pools?.[key]
                if (!Array.isArray(pool) || pool.length === 0) throw new Error(`missing pool ${key}`)
                return pool
              },
            })
            const resolved = slot === 'extra'
              ? engine.resolveDailyExtraDuel(dayIndex, squads)
              : engine.resolveDailyDuel(dayIndex, squads)
            duel = {
              pool: resolved.pool,
              source: resolved.source,
              equalized: resolved.equalized,
              equalizedOverall: resolved.equalizedOverall,
              A: { squadId: resolved.A.squadId, playerName: resolved.A.playerName, overall: resolved.A.overall },
              B: { squadId: resolved.B.squadId, playerName: resolved.B.playerName, overall: resolved.B.overall },
            }
          } catch (error) {
            problems.push(`${challengeDate} ${slot}: duel does not resolve against the frozen ${group} pool — ${error instanceof Error ? error.message : String(error)}`)
            continue
          }
        } else if (supabase) {
          problems.push(`${challengeDate} ${slot}: no frozen replay pool for ${group} at v${engineVersion}`)
          continue
        }
      }

      const descriptor = {
        challenge_date: challengeDate,
        slot,
        day_index: dayIndex,
        daily_number: challenge.number,
        pool: challenge.group,
        league: challenge.league,
        mode: challenge.mode,
        formation_id: challenge.formationId,
        style: challenge.style,
        seed: challenge.seed,
        stars: challenge.stars === true,
        encyclopedia: challenge.encyclopedia ?? null,
        duel,
      }
      rows.push({ ...descriptor, etag: etagFor(descriptor) })
    }
  }

  if (problems.length) {
    fail([
      'refusing to publish — some days do not resolve against the frozen replay pools:',
      ...problems.map((problem) => `  ${problem}`),
      '',
      'A curated row that resolves in the working tree but not in the uploaded snapshot crashes the',
      'Home render and the draft for every player on that day. Re-upload the pools first:',
      '  npm run replay-pools:upload',
    ].join('\n'))
  }

  console.log(`prepared ${rows.length} agenda row(s) for ${days} day(s) from ${isoDate(start)}`)
  for (const row of rows.slice(0, 4)) {
    console.log(`  ${row.challenge_date} ${row.slot.padEnd(5)} ${row.pool}/${row.league}/${row.mode} ${row.etag.slice(0, 12)}`)
  }
  if (rows.length > 4) console.log(`  … ${rows.length - 4} more`)

  const output = valueArg('--out', null)
  if (output) await writeFile(resolve(output), `${JSON.stringify(rows, null, 2)}\n`)

  if (dryRun) {
    console.log('\n--dry-run: nothing written\n')
    return
  }

  const { data, error } = await supabase.rpc('publish_daily_agenda', { p_rows: rows })
  if (error) fail(`publish_daily_agenda failed: ${error.message}`)
  console.log(`\n✓ published ${data} row(s)\n`)
}

await main()
