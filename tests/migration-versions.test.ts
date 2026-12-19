import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { migrationVersion, migrationVersionError, migrationVersionProblems } from '../scripts/migrationVersions.mjs'
import { spawnTimeoutMs } from './spawn-timeout'

// `supabase db push` records the version of a migration (the digits before the first "_" of its
// file name) under a primary key. Two migrations with one version merge without a git conflict and
// pass db:verify, which applies by file name; the push then stops at the second one with its
// statements applied and its version not recorded. This test runs on the merge with main, so the
// pull request that took a number main has meanwhile used fails here.

const migrationsDir = resolve(import.meta.dirname, '../supabase/migrations')
const migrationFiles = readdirSync(migrationsDir, { withFileTypes: true })
  .filter(entry => entry.isFile() && entry.name.endsWith('.sql'))
  .map(entry => entry.name)

describe('migration versions', () => {
  it('gives every migration of the repository a version of its own', () => {
    expect(migrationFiles.length).toBeGreaterThan(190)
    expect(migrationVersionProblems(migrationFiles)).toEqual({ duplicates: [], unversioned: [] })
  })

  it('reads the version as the Supabase CLI does: the digits before the first underscore', () => {
    expect(migrationVersion('0191_billing_payments.sql')).toBe('0191')
    expect(migrationVersion('20261119080000_weekend_pix.sql')).toBe('20261119080000')
    expect(migrationVersion('0191_a_b_c.sql')).toBe('0191')
    // The CLI skips these: no version.
    expect(migrationVersion('0191x_reordered.sql')).toBeNull()
    expect(migrationVersion('0191.sql')).toBeNull()
    expect(migrationVersion('weekend_pix.sql')).toBeNull()
    expect(migrationVersion('0191_weekend_pix.sql.bak')).toBeNull()
  })

  it('names every version two migrations share, with the files that share it', () => {
    expect(migrationVersionProblems([
      '0190_weekend_edition_frames_on_settlement.sql',
      '0192_weekend_pix_by_paid_tier_start.sql',
      '0191_weekend_pix_by_paid_tier.sql',
      '0192_email_delivery_hygiene.sql',
      '0191_billing_payments.sql',
      '0195_email_provider_events.sql',
    ])).toEqual({
      duplicates: [
        { version: '0191', files: ['0191_billing_payments.sql', '0191_weekend_pix_by_paid_tier.sql'] },
        { version: '0192', files: ['0192_email_delivery_hygiene.sql', '0192_weekend_pix_by_paid_tier_start.sql'] },
      ],
      unversioned: [],
    })
  })

  it('names the files the CLI would skip', () => {
    expect(migrationVersionProblems(['0001_init.sql', '0002x_between.sql', 'notes.sql'])).toEqual({
      duplicates: [],
      unversioned: ['0002x_between.sql', 'notes.sql'],
    })
  })
})

describe('db:verify refusal', () => {
  it('has nothing to say when every migration has a version of its own', () => {
    expect(migrationVersionError(['0001_init.sql', '0002_more.sql'])).toBeNull()
    expect(migrationVersionError(migrationFiles)).toBeNull()
  })

  it('refuses a version two migrations share', () => {
    expect(migrationVersionError(['0001_init.sql', '0002_b.sql', '0002_a.sql'])).toBe(
      'Migrations share a version, which supabase db push refuses: 0002 (0002_a.sql, 0002_b.sql). '
        + 'Renumber the ones that are not applied yet.',
    )
  })

  it('refuses a migration without a version, naming the file', () => {
    expect(migrationVersionError(['0001_init.sql', 'notes.sql', '0002x_between.sql'])).toBe(
      'Migrations without a version, which supabase db push skips and db:verify would apply: '
        + '0002x_between.sql, notes.sql. Name every migration <version>_<name>.sql, '
        + 'the version in digits right before the first "_".',
    )
  })

  it('names both problems when both are there', () => {
    expect(migrationVersionError(['0001_a.sql', '0001_b.sql', 'notes.sql'])?.split('\n')).toEqual([
      expect.stringMatching(/^Migrations share a version, .*: 0001 \(0001_a\.sql, 0001_b\.sql\)\./),
      expect.stringMatching(/^Migrations without a version, .*: notes\.sql\./),
    ])
  })
})

// The real script in a copy of the repository layout (scripts/, supabase/config.toml and
// supabase/migrations/), with a fake `docker` that answers and a fake `supabase` that answers
// `--version` and fails anything else. It must stop at the file names, before `supabase stop`, the
// first command that touches a database.
describe('scripts/verify-migrations.mjs with bad migration names', () => {
  const repository = resolve(import.meta.dirname, '..')
  const directories: string[] = []

  afterEach(() => {
    for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
  })

  function runScript(migrations: string[], contents: Record<string, string> = {}) {
    const root = mkdtempSync(join(tmpdir(), 'db-verify-names-'))
    directories.push(root)
    mkdirSync(join(root, 'scripts'))
    for (const name of readdirSync(join(repository, 'scripts')).filter(name => name.endsWith('.mjs') || name.endsWith('.json'))) {
      copyFileSync(join(repository, 'scripts', name), join(root, 'scripts', name))
    }
    mkdirSync(join(root, 'supabase/migrations'), { recursive: true })
    copyFileSync(join(repository, 'supabase/config.toml'), join(root, 'supabase/config.toml'))
    for (const name of migrations) writeFileSync(join(root, 'supabase/migrations', name), contents[name] ?? 'select 1;\n')

    const bin = join(root, 'bin')
    mkdirSync(bin)
    writeFileSync(join(bin, 'docker'), '#!/bin/sh\necho "28.0.4"\n')
    writeFileSync(join(bin, 'supabase'), [
      '#!/bin/sh',
      'echo "$*" >> "$(dirname "$0")/supabase-args"',
      'if [ "$1" = "--version" ]; then echo "2.122.0"; exit 0; fi',
      'exit 3',
      '',
    ].join('\n'))
    chmodSync(join(bin, 'docker'), 0o755)
    chmodSync(join(bin, 'supabase'), 0o755)

    const result = spawnSync(process.execPath, [join(root, 'scripts/verify-migrations.mjs')], {
      encoding: 'utf8',
      env: { PATH: `${bin}:/usr/bin:/bin` },
      timeout: spawnTimeoutMs(),
    })
    const argsFile = join(bin, 'supabase-args')
    return {
      status: result.status,
      stderr: result.stderr,
      supabaseCalls: (existsSync(argsFile) ? readFileSync(argsFile, 'utf8') : '').split('\n').filter(Boolean),
    }
  }

  it('refuses a migration without a version before it touches a database', () => {
    const run = runScript(['0001_init.sql', 'notes.sql', '0002_more.sql'])

    expect(run.status).toBe(1)
    expect(run.stderr).toContain(
      'Migrations without a version, which supabase db push skips and db:verify would apply: notes.sql.',
    )
    expect(run.supabaseCalls).toEqual(['--version'])
  })

  it('refuses a contraction without a contract marker before it touches a database', () => {
    const run = runScript(['0001_init.sql', '9001_drop_nick.sql'], {
      '9001_drop_nick.sql': 'alter table public.profiles drop column nick;\n',
    })

    expect(run.status).toBe(1)
    expect(run.stderr).toContain('9001_drop_nick.sql contracts the schema without a contract marker')
    expect(run.supabaseCalls).toEqual([])
  })

  it('refuses a shared version before it touches a database', () => {
    const run = runScript(['0001_init.sql', '0002_a.sql', '0002_b.sql'])

    expect(run.status).toBe(1)
    expect(run.stderr).toContain('Migrations share a version, which supabase db push refuses: 0002 (0002_a.sql, 0002_b.sql).')
    expect(run.supabaseCalls).toEqual(['--version'])
  })

  it('goes on to the database when every name is good', () => {
    const run = runScript(['0001_init.sql', '0002_more.sql'])

    expect(run.stderr).not.toContain('Migrations')
    // Past the names: the fake CLI fails the cleanup, the first database command (the script's
    // `finally` then stops once more).
    expect(run.supabaseCalls.slice(0, 2)).toEqual(['--version', 'stop --no-backup'])
    expect(run.status).toBe(1)
  })
})
