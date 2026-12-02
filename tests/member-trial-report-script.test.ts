// `node scripts/member-trial-report.mjs` is how a person reads the A/B result of the 7-day free trial
// (docs/member-trial.md, "Measurement"): one table per cohort and variant from the service-role RPC
// `membership_trial_report()` (0259), and the difference trial minus control of cohort `new`.
//
// The real script runs here as a child process. Only its two ways out are fakes: the `supabase`
// CLI it asks for the key (a stand-in first on PATH) and `fetch` (a preload that answers what the
// test wrote and records what the script sent).
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

const root = resolve(__dirname, '..')
const KEY = 'fake-maintenance-key-0123456789'
const REF = 'abcdefghijklmnopqrst'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

interface Sent { url: string; method: string; headers: Record<string, string>; body: string }

/** Runs the script against a database that answers `answer` with `status`. */
function report(answer: unknown, flags: string[] = [], { status = 200, ref = REF }: { status?: number; ref?: string } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'member-trial-report-'))
  dirs.push(dir)
  writeFileSync(join(dir, 'supabase'), `#!/bin/sh\necho '[{"name":"anon","api_key":"anon"},{"name":"service_role","api_key":"${KEY}"}]'\n`)
  chmodSync(join(dir, 'supabase'), 0o755)
  writeFileSync(join(dir, 'answer.json'), JSON.stringify(answer))
  writeFileSync(join(dir, 'preload.mjs'), `
    import { readFileSync, writeFileSync } from 'node:fs'
    globalThis.fetch = async (url, init) => {
      writeFileSync(${JSON.stringify(join(dir, 'sent.json'))}, JSON.stringify({ url: String(url), method: init.method, headers: init.headers, body: init.body }))
      return new Response(readFileSync(${JSON.stringify(join(dir, 'answer.json'))}, 'utf8'), { status: ${status}, headers: { 'Content-Type': 'application/json' } })
    }
  `)
  const run = spawnSync(process.execPath, ['--import', pathToFileURL(join(dir, 'preload.mjs')).href, join(root, 'scripts/member-trial-report.mjs'), ...flags], {
    cwd: root, encoding: 'utf8',
    env: { PATH: `${dir}:${dirname(process.execPath)}:/usr/bin:/bin`, SUPABASE_PROJECT_REF: ref },
  })
  const sentFile = join(dir, 'sent.json')
  const sent = existsSync(sentFile) ? JSON.parse(readFileSync(sentFile, 'utf8')) as Sent : null
  const lines = run.stdout.split('\n')
  // Columns are two spaces or more apart; a rate cell holds one space ("14/100 14.0%").
  const cells = lines.map((line) => line.trim().split(/\s{2,}/))
  return { run, sent, lines, cells }
}

const row = (cohort: string, variant: string, values: Record<string, number | string>) => ({
  cohort, variant, accounts: 0, trials_started: 0, trials_canceled: 0, trials_converted: 0,
  d8_due: 0, paid_d8: 0, d30_due: 0, paid_d30: 0, m2_due: 0, retained_m2: 0, ...values,
})

// In the order of the RPC: cohort, then variant.
const ROWS = [
  row('existing', 'trial', { accounts: 120, trials_started: 30, trials_canceled: 8, trials_converted: 12, d8_due: 100, paid_d8: 14, d30_due: 40, paid_d30: 9 }),
  row('new', 'control', { accounts: 200, d8_due: 160, paid_d8: 4, d30_due: 80, paid_d30: 6, m2_due: 10, retained_m2: 5 }),
  row('new', 'trial', { accounts: 210, trials_started: 50, trials_canceled: 12, trials_converted: 20, d8_due: 150, paid_d8: 18, d30_due: 70, paid_d30: 14 }),
]

describe('scripts/member-trial-report.mjs', () => {
  it('asks the service-role RPC once, with the key of the CLI, and prints one table with counts and shares', () => {
    const { run, sent, cells } = report(ROWS)
    expect(run.status, run.stderr).toBe(0)
    expect(sent).toMatchObject({
      url: `https://${REF}.supabase.co/rest/v1/rpc/membership_trial_report`,
      method: 'POST',
      headers: { Authorization: `Bearer ${KEY}`, apikey: KEY },
      body: '{}',
    })
    expect(cells[0]).toEqual(['cohort', 'variant', 'accounts', 'trials_started', 'trials_canceled', 'trials_converted', 'paid_d8/d8_due', 'paid_d30/d30_due', 'retained_m2/m2_due'])
    // The rule under the header spans every column.
    expect(cells[1]).toHaveLength(9)
    for (const rule of cells[1]) expect(rule).toMatch(/^-+$/)
    expect(cells.slice(2, 5)).toEqual([
      ['existing', 'trial', '120', '30', '8', '12', '14/100 14.0%', '9/40 22.5%', '0/0 -'],
      ['new', 'control', '200', '0', '0', '0', '4/160 2.5%', '6/80 7.5%', '5/10 50.0%'],
      ['new', 'trial', '210', '50', '12', '20', '18/150 12.0%', '14/70 20.0%', '0/0 -'],
    ])
  })

  it('prints the difference trial minus control of cohort new in percentage points, n/a where an arm has nobody to count', () => {
    const { run, lines } = report(ROWS)
    expect(run.status, run.stderr).toBe(0)
    // 12.0% - 2.5% and 20.0% - 7.5%; the trial arm has no payer 45 days old yet.
    expect(lines.filter(Boolean).at(-1)).toBe('new, trial minus control: paid_d8 +9.5 pp, paid_d30 +12.5 pp, retained_m2 n/a')
    // The cohort existing never enters the comparison: changing it changes nothing there.
    const other = report([row('existing', 'trial', { d8_due: 10, paid_d8: 10, d30_due: 10, paid_d30: 10, m2_due: 10, retained_m2: 10 }), ...ROWS.slice(1)])
    expect(other.lines.filter(Boolean).at(-1)).toBe(lines.filter(Boolean).at(-1))
  })

  it('signs a control that does better, reads counts sent as text, and says n/a without a control arm', () => {
    const worse = report([
      row('new', 'control', { accounts: '3', d8_due: '3', paid_d8: '1', d30_due: '3', paid_d30: '0', m2_due: '1', retained_m2: '1' }),
      row('new', 'trial', { accounts: '4', d8_due: '4', paid_d8: '1', d30_due: '4', paid_d30: '0', m2_due: '2', retained_m2: '1' }),
    ])
    expect(worse.run.status, worse.run.stderr).toBe(0)
    expect(worse.cells[2]).toEqual(['new', 'control', '3', '0', '0', '0', '1/3 33.3%', '0/3 0.0%', '1/1 100.0%'])
    // 25.0 - 33.3, 0 - 0, 50 - 100.
    expect(worse.lines.filter(Boolean).at(-1)).toBe('new, trial minus control: paid_d8 -8.3 pp, paid_d30 +0.0 pp, retained_m2 -50.0 pp')
    const alone = report([ROWS[2]])
    expect(alone.lines.filter(Boolean).at(-1)).toBe('new, trial minus control: paid_d8 n/a, paid_d30 n/a, retained_m2 n/a')
  })

  it('prints the raw rows with --json', () => {
    const { run } = report(ROWS, ['--json'])
    expect(run.status, run.stderr).toBe(0)
    expect(JSON.parse(run.stdout)).toEqual(ROWS)
  })

  it('says so when no account has an arm yet', () => {
    const { run } = report([])
    expect(run.status, run.stderr).toBe(0)
    expect(run.stdout.trim()).toBe('No account has an arm yet: the window `trial-7d` was never open, or nobody visited since.')
  })

  it('fails with the code of the database and never prints the key', () => {
    const missing = report({ code: 'PGRST202', message: 'Could not find the function public.membership_trial_report without parameters', hint: KEY }, [], { status: 404 })
    expect(missing.run.status).not.toBe(0)
    expect(missing.run.stderr).toContain('membership_trial_report failed (HTTP 404): PGRST202 Could not find the function')
    const denied = report({ code: '42501', message: 'service-role-only' }, [], { status: 403 })
    expect(denied.run.status).not.toBe(0)
    expect(denied.run.stderr).toContain('membership_trial_report failed (HTTP 403): 42501 service-role-only')
    // Without a project ref nothing is asked.
    const noRef = report(ROWS, [], { ref: '' })
    expect(noRef.run.status).not.toBe(0)
    expect(noRef.run.stderr).toContain('Set SUPABASE_PROJECT_REF explicitly.')
    expect(noRef.sent).toBeNull()
    for (const run of [missing, denied, noRef, report(ROWS), report(ROWS, ['--json'])].map((result) => result.run)) {
      expect(run.stdout + run.stderr).not.toContain(KEY)
    }
  })
})
