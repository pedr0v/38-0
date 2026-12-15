import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CI_DOCKER_CHECK,
  LOCAL_DOCKER_CHECK,
  checkDocker,
  dockerCheckPlan,
} from '../scripts/dockerAvailability.mjs'
import { spawnTimeoutMs } from './spawn-timeout'

// db:verify asks `docker info` whether Docker is up before it touches the database. On a CI
// runner the daemon can take more than 5 s to answer, and the single short try made the `db`
// check red on diffs that had nothing to do with it. These tests pin the retry on CI and the
// unchanged single try everywhere else.

type SpawnResult = {
  status: number | null
  stdout?: string
  stderr?: string
  error?: { code?: string; message: string }
}

const answered: SpawnResult = { status: 0, stdout: '28.0.4\n', stderr: '' }
const timedOut = (): SpawnResult => ({
  status: null,
  stdout: '',
  stderr: '',
  error: { code: 'ETIMEDOUT', message: 'spawnSync docker ETIMEDOUT' },
})
const refused = (): SpawnResult => ({
  status: 1,
  stdout: '\n',
  stderr: 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?\nerrors pretty printing info\n',
})

function probe(results: SpawnResult[], plan: typeof CI_DOCKER_CHECK | typeof LOCAL_DOCKER_CHECK) {
  const queue = [...results]
  const run = vi.fn<(timeoutMs: number) => SpawnResult>(() => {
    const next = queue.shift()
    if (!next) throw new Error('docker info ran more often than the test expected')
    return next
  })
  const sleep = vi.fn()
  const lines: string[] = []
  // The clock moves 2.5 s on each reading, and the check reads it right before and right after
  // each `docker info`: every try takes 2.5 s.
  let clock = 0
  const now = () => {
    clock += 2_500
    return clock
  }
  const outcome = checkDocker({ run, plan, sleep, log: (line: string) => lines.push(line), now })
  return { outcome, run, sleep, lines }
}

describe('db:verify Docker check plan', () => {
  it('keeps the single 5 s try when CI is not set', () => {
    expect(dockerCheckPlan({})).toBe(LOCAL_DOCKER_CHECK)
    expect(LOCAL_DOCKER_CHECK).toEqual({ attempts: 1, timeoutMs: 5_000, waitMs: 0, logAttempts: false })
  })

  it('tries 5 times with a 20 s limit when CI is set', () => {
    expect(dockerCheckPlan({ CI: 'true' })).toBe(CI_DOCKER_CHECK)
    expect(dockerCheckPlan({ CI: '1' })).toBe(CI_DOCKER_CHECK)
    expect(CI_DOCKER_CHECK).toMatchObject({ attempts: 5, timeoutMs: 20_000, logAttempts: true })
    expect(CI_DOCKER_CHECK.waitMs).toBeGreaterThan(0)
    expect(CI_DOCKER_CHECK.waitMs).toBeLessThanOrEqual(5_000)
  })

  it.each(['', 'false', '0'])('treats CI=%j as a developer machine', (value) => {
    expect(dockerCheckPlan({ CI: value })).toBe(LOCAL_DOCKER_CHECK)
  })
})

describe('db:verify Docker check', () => {
  it('outside CI gives up after one failed try, without a wait or a log line', () => {
    const failure = refused()
    const { outcome, run, sleep, lines } = probe([failure], LOCAL_DOCKER_CHECK)

    expect(outcome).toEqual({ ok: false, attempts: 1, result: failure })
    expect(run.mock.calls).toEqual([[5_000]])
    expect(sleep).not.toHaveBeenCalled()
    expect(lines).toEqual([])
  })

  it('outside CI stays silent when Docker answers', () => {
    const { outcome, run, lines } = probe([answered], LOCAL_DOCKER_CHECK)

    expect(outcome).toEqual({ ok: true, attempts: 1, result: answered })
    expect(run.mock.calls).toEqual([[5_000]])
    expect(lines).toEqual([])
  })

  it('on CI passes on the first answer and logs it', () => {
    const { outcome, run, sleep, lines } = probe([answered], CI_DOCKER_CHECK)

    expect(outcome).toEqual({ ok: true, attempts: 1, result: answered })
    expect(run.mock.calls).toEqual([[20_000]])
    expect(sleep).not.toHaveBeenCalled()
    expect(lines).toEqual(['Docker check 1/5: Docker 28.0.4 answered in 2.5 s.'])
  })

  it('on CI tries again after a slow or failed answer and logs every try', () => {
    const { outcome, run, sleep, lines } = probe([timedOut(), refused(), answered], CI_DOCKER_CHECK)

    expect(outcome).toEqual({ ok: true, attempts: 3, result: answered })
    expect(run.mock.calls).toEqual([[20_000], [20_000], [20_000]])
    expect(sleep.mock.calls).toEqual([[CI_DOCKER_CHECK.waitMs], [CI_DOCKER_CHECK.waitMs]])
    expect(lines).toEqual([
      'Docker check 1/5: no answer within 20.0 s (after 2.5 s). Trying again in 3.0 s.',
      'Docker check 2/5: exit code 1: Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running? (after 2.5 s). Trying again in 3.0 s.',
      'Docker check 3/5: Docker 28.0.4 answered in 2.5 s.',
    ])
  })

  it('on CI gives up after the fifth failed try and returns the last Docker error', () => {
    const last = refused()
    const { outcome, run, sleep, lines } = probe(
      [timedOut(), timedOut(), timedOut(), timedOut(), last],
      CI_DOCKER_CHECK,
    )

    expect(outcome.ok).toBe(false)
    expect(outcome.attempts).toBe(5)
    expect(outcome.result).toBe(last)
    expect(run).toHaveBeenCalledTimes(5)
    // No wait after the last try.
    expect(sleep).toHaveBeenCalledTimes(4)
    expect(lines).toHaveLength(5)
    expect(lines[3]).toBe('Docker check 4/5: no answer within 20.0 s (after 2.5 s). Trying again in 3.0 s.')
    expect(lines[4]).toMatch(/^Docker check 5\/5: exit code 1: Cannot connect .* Giving up\.$/)
  })

  it('on CI does not wait for a docker binary that is not installed', () => {
    const missing: SpawnResult = {
      status: null,
      error: { code: 'ENOENT', message: 'spawnSync docker ENOENT' },
    }
    const { outcome, run, sleep, lines } = probe([missing], CI_DOCKER_CHECK)

    expect(outcome).toEqual({ ok: false, attempts: 1, result: missing })
    expect(run).toHaveBeenCalledTimes(1)
    expect(sleep).not.toHaveBeenCalled()
    expect(lines).toEqual(['Docker check 1/5: could not run docker (ENOENT) (after 2.5 s). Giving up.'])
  })
})

// The real script, with a fake `docker` and a fake `supabase` first on a PATH that holds nothing
// else but the system tools. The fake `supabase` fails `--version`, so the script stops right
// after the Docker check and never reaches a real database.
describe('scripts/verify-migrations.mjs', () => {
  const script = resolve(import.meta.dirname, '../scripts/verify-migrations.mjs')
  const directories: string[] = []

  afterEach(() => {
    for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
  })

  function runScript({ dockerFailures, ci, args = [] }: { dockerFailures: number; ci?: string; args?: string[] }) {
    const bin = mkdtempSync(join(tmpdir(), 'db-verify-docker-'))
    directories.push(bin)
    writeFileSync(join(bin, 'failures'), `${dockerFailures}\n`)
    writeFileSync(join(bin, 'docker'), [
      '#!/bin/sh',
      'dir="$(dirname "$0")"',
      'calls=$(($(cat "$dir/docker-calls" 2>/dev/null || echo 0) + 1))',
      'echo "$calls" > "$dir/docker-calls"',
      'echo "$*" >> "$dir/docker-args"',
      'if [ "$calls" -le "$(cat "$dir/failures")" ]; then',
      '  echo "Cannot connect to the Docker daemon (fake)." >&2',
      '  exit 1',
      'fi',
      'echo "28.0.4"',
      '',
    ].join('\n'))
    writeFileSync(join(bin, 'supabase'), [
      '#!/bin/sh',
      'echo "$*" >> "$(dirname "$0")/supabase-args"',
      'exit 3',
      '',
    ].join('\n'))
    chmodSync(join(bin, 'docker'), 0o755)
    chmodSync(join(bin, 'supabase'), 0o755)

    const env: Record<string, string> = { PATH: `${bin}:/usr/bin:/bin` }
    if (ci !== undefined) env.CI = ci
    const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env, timeout: spawnTimeoutMs() })
    const read = (name: string) => (existsSync(join(bin, name)) ? readFileSync(join(bin, name), 'utf8') : '')
    return {
      status: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
      dockerCalls: read('docker-args').split('\n').filter(Boolean),
      supabaseCalls: read('supabase-args').split('\n').filter(Boolean),
    }
  }

  it('outside CI asks Docker once and skips with exit code 2', () => {
    const run = runScript({ dockerFailures: 99 })

    expect(run.dockerCalls).toEqual(['info --format {{.ServerVersion}}'])
    expect(run.status).toBe(2)
    expect(run.stdout).toBe('')
    expect(run.stderr).toContain('********** DB VERIFY SKIPPED **********')
    expect(run.stderr).toContain('Docker error: Cannot connect to the Docker daemon (fake).')
    expect(run.supabaseCalls).toEqual([])
  })

  it('outside CI keeps exit code 0 with --skip-if-no-docker', () => {
    const run = runScript({ dockerFailures: 99, args: ['--skip-if-no-docker'] })

    expect(run.dockerCalls).toHaveLength(1)
    expect(run.status).toBe(0)
    expect(run.stderr).toContain('********** DB VERIFY SKIPPED **********')
  })

  it('on CI asks Docker again and goes on once it answers', () => {
    const run = runScript({ dockerFailures: 1, ci: 'true' })

    expect(run.dockerCalls).toEqual(['info --format {{.ServerVersion}}', 'info --format {{.ServerVersion}}'])
    expect(run.stdout).toMatch(/^Docker check 1\/5: exit code 1: Cannot connect to the Docker daemon \(fake\)\. \(after \d+\.\d s\)\. Trying again in 3\.0 s\.$/m)
    expect(run.stdout).toMatch(/^Docker check 2\/5: Docker 28\.0\.4 answered in \d+\.\d s\.$/m)
    expect(run.stderr).not.toContain('DB VERIFY SKIPPED')
    // The script went past the Docker check: it stopped at the fake Supabase CLI.
    expect(run.supabaseCalls).toEqual(['--version'])
    expect(run.stderr).toContain('Supabase CLI check failed with exit code 3.')
    expect(run.status).toBe(1)
  })
})
