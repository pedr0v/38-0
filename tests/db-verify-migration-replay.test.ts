import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { replayMigrations } from '../scripts/migrationReplay.mjs'

// db:verify applies the migrations on an empty database, where a data migration writes nothing. The
// SQL test of such a migration names it in a `-- @migration <file>` line, and db:verify runs the
// test with the text of the migration in place of that line. These tests pin that replacement, and
// that the test of the v1 multiplayer recount (0189) applies the migration file twice.

const root = resolve(import.meta.dirname, '..')
const migrationsDir = resolve(root, 'supabase/migrations')
const readMigration = (name: string) => readFileSync(resolve(migrationsDir, name), 'utf8')

describe('db:verify migration replay', () => {
  it('puts the text of the migration in place of every marker line', () => {
    const read = vi.fn((name: string) => `-- comment of ${name}\nselect public.recount(1, false);\n`)
    const test = [
      'begin;',
      '-- First application.',
      '-- @migration 0900_recount.sql',
      'select 1;',
      '-- @migration 0901_other.sql  ',
      'rollback;',
      '',
    ].join('\n')
    const { sql, applied } = replayMigrations('recount.sql', test, read)
    expect(applied).toEqual(['0900_recount.sql', '0901_other.sql'])
    expect(read.mock.calls.map(([name]) => name)).toEqual(applied)
    expect(sql).toBe([
      'begin;',
      '-- First application.',
      '-- 0900_recount.sql, applied by recount.sql',
      '-- comment of 0900_recount.sql',
      'select public.recount(1, false);',
      'select 1;',
      '-- 0901_other.sql, applied by recount.sql',
      '-- comment of 0901_other.sql',
      'select public.recount(1, false);',
      'rollback;',
      '',
    ].join('\n'))
  })

  it('leaves a mention of the marker inside a sentence alone', () => {
    const test = '-- db:verify replaces each "-- @migration <file>" line.\n-- @migration 0900_recount.sql\n'
    const { sql, applied } = replayMigrations('recount.sql', test, () => 'select 1;\n')
    expect(applied).toEqual(['0900_recount.sql'])
    expect(sql).toContain('-- db:verify replaces each "-- @migration <file>" line.\n')
  })

  it('refuses a test that names no migration, so a marker typo cannot pass as a green test', () => {
    expect(() => replayMigrations('recount.sql', 'begin;\n-- @migrations 0900_recount.sql\nrollback;\n', () => 'select 1;'))
      .toThrow('recount.sql has no "-- @migration <file name>" line.')
  })

  it.each(['../0900_recount.sql', 'sub/0900_recount.sql', '0900_recount', '.hidden.sql', '/etc/passwd'])(
    'refuses %j as a migration name without reading it',
    (name) => {
      const read = vi.fn(() => 'select 1;')
      expect(() => replayMigrations('recount.sql', `-- @migration ${name}\n`, read)).toThrow('is not a migration file name')
      expect(read).not.toHaveBeenCalled()
    },
  )

  it.each(['begin;', 'BEGIN ;', 'start transaction;', '  commit;', 'rollback;'])(
    'refuses a migration with the statement %j: the test owns the transaction',
    (statement) => {
      expect(() => replayMigrations('recount.sql', '-- @migration 0900_recount.sql\n', () => `select 1;\n${statement}\nselect 2;\n`))
        .toThrow('0900_recount.sql controls its own transaction')
    },
  )

  it('accepts a migration with a PL/pgSQL body', () => {
    const migration = 'do $$\nbegin\n  perform 1;\nend;\n$$;\n'
    expect(replayMigrations('recount.sql', '-- @migration 0900_recount.sql\n', () => migration).applied).toEqual(['0900_recount.sql'])
  })
})

describe('v1 multiplayer recount (0189)', () => {
  const name = '0189_trophy_room_career_recount_v1.sql'
  // The migration without its comments and blank lines.
  const statements = readMigration(name).split('\n').filter((line) => line.trim() && !line.startsWith('--'))

  it('is one call of the recount function, version 1, writing', () => {
    expect(statements).toEqual(['select * from public.recount_trophy_room_multiplayer(1, false);'])
  })

  it('is the only migration that runs the recount (a later version is a new migration, added to this list)', () => {
    const callers = readdirSync(migrationsDir)
      .filter((file) => file.endsWith('.sql'))
      .filter((file) => /^\s*select\b.*\brecount_trophy_room_multiplayer\s*\(/im.test(readMigration(file)))
      .sort()
    expect(callers).toEqual([name])
  })

  it('is applied twice by its db:verify test, on fixtures', () => {
    const testName = 'trophy-career-recount-v1.sql'
    const test = readFileSync(resolve(root, 'supabase/tests', testName), 'utf8')
    const { sql, applied } = replayMigrations(testName, test, readMigration)
    expect(applied).toEqual([name, name])
    expect(sql.split(statements[0])).toHaveLength(3)
    expect(readFileSync(resolve(root, 'scripts/verify-migrations.mjs'), 'utf8'))
      .toContain(`runMigrationReplayTest(containerName, resolve(root, 'supabase/tests/${testName}')`)
  })
})
