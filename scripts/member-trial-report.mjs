// The A/B result of the 7-day free trial (docs/member-trial.md, "Measurement"): one table per cohort
// and variant from the service-role RPC `membership_trial_report()` (migration 0259), and the
// difference trial minus control of cohort `new`, the only cohort of the comparison.
//
//   SUPABASE_PROJECT_REF=<ref> node scripts/member-trial-report.mjs          the table
//   SUPABASE_PROJECT_REF=<ref> node scripts/member-trial-report.mjs --json   the raw rows
//
// Read only. The rows carry counts, no account. The service-role key is read from the Supabase CLI
// as scripts/reconcile-asaas.mjs does, stays in process memory and is never printed.
import { spawnSync } from 'node:child_process'

const projectRef = process.env.SUPABASE_PROJECT_REF
if (!projectRef || !/^[a-z]{20}$/.test(projectRef)) throw new Error('Set SUPABASE_PROJECT_REF explicitly.')
const asJson = process.argv.includes('--json')

const response = spawnSync('supabase', ['projects', 'api-keys', '--project-ref', projectRef, '-o', 'json'], { encoding: 'utf8' })
if (response.status !== 0) throw new Error('Supabase could not load the maintenance credential.')
const key = JSON.parse(response.stdout).find((entry) => entry.name === 'service_role')?.api_key
if (!key) throw new Error('The project has no service-role credential.')

const result = await fetch(`https://${projectRef}.supabase.co/rest/v1/rpc/membership_trial_report`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${key}`, apikey: key, 'Content-Type': 'application/json' },
  body: '{}',
  signal: AbortSignal.timeout(60_000),
})
const body = await result.json().catch(() => null)
if (!result.ok || !Array.isArray(body)) {
  // PostgREST names the failure in `code` and `message` (42501 without the service role, PGRST202
  // before migration 0259). Only those are printed, cut short.
  const detail = body && typeof body === 'object' && !Array.isArray(body)
    ? [body.code, body.message].filter(Boolean).join(' ').slice(0, 120)
    : 'not a list of rows'
  throw new Error(`membership_trial_report failed (HTTP ${result.status}): ${detail || 'unknown'}`)
}

if (asJson) {
  console.log(JSON.stringify(body, null, 2))
  process.exit(0)
}

const COUNTS = ['accounts', 'trials_started', 'trials_canceled', 'trials_converted']
/** Each rate: the accounts that did it, among the accounts old enough to be counted. */
const RATES = [['paid_d8', 'd8_due'], ['paid_d30', 'd30_due'], ['retained_m2', 'm2_due']]

const rows = body.map((row) => ({
  ...row,
  ...Object.fromEntries([...COUNTS, ...RATES.flat()].map((column) => [column, Number(row[column] ?? 0)])),
}))
if (!rows.length) {
  console.log('No account has an arm yet: the window `trial-7d` was never open, or nobody visited since.')
  process.exit(0)
}

/** The share in percent, or null when no account is old enough to count. */
const share = (count, due) => (due > 0 ? (100 * count) / due : null)
const percent = (value) => (value === null ? '-' : `${value.toFixed(1)}%`)
const rate = (row, [count, due]) => `${row[count]}/${row[due]} ${percent(share(row[count], row[due]))}`

const header = ['cohort', 'variant', ...COUNTS, ...RATES.map(([count, due]) => `${count}/${due}`)]
const lines = rows.map((row) => [row.cohort, row.variant, ...COUNTS.map((column) => String(row[column])), ...RATES.map((pair) => rate(row, pair))])
const widths = header.map((title, index) => Math.max(title.length, ...lines.map((line) => line[index].length)))
// Names to the left, numbers to the right.
const format = (cells) => cells.map((cell, index) => (index < 2 ? cell.padEnd(widths[index]) : cell.padStart(widths[index]))).join('  ').trimEnd()
console.log(format(header))
console.log(widths.map((width) => '-'.repeat(width)).join('  '))
for (const line of lines) console.log(format(line))

// The comparison: cohort `new` only. `existing` is the audience of the announcement, always offered.
const arm = (variant) => rows.find((row) => row.cohort === 'new' && row.variant === variant)
const trial = arm('trial')
const control = arm('control')
const differences = RATES.map(([count, due]) => {
  const a = trial ? share(trial[count], trial[due]) : null
  const b = control ? share(control[count], control[due]) : null
  if (a === null || b === null) return `${count} n/a`
  // Rounded first, so a gap under 0.05 pp prints as +0.0 and never as -0.0.
  const pp = Math.round((a - b) * 10) / 10
  return `${count} ${pp >= 0 ? '+' : ''}${pp.toFixed(1)} pp`
})
console.log('')
console.log(`new, trial minus control: ${differences.join(', ')}`)
