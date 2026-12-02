// Replay of a data migration inside a db:verify SQL test (scripts/verify-migrations.mjs).
//
// db:verify applies every migration on an empty database, where a data migration (a recount, a
// backfill) writes nothing. Its test therefore applies the migration again, on fixtures: each
//
//   -- @migration <file name>
//
// line of the test becomes the text of that file in supabase/migrations, so the test runs the
// migration as written, not a copy of its statements. The test owns the transaction (it rolls
// everything back), so a migration that opens or closes one cannot be replayed.

const MARKER = /^-- @migration (\S+)[ \t]*$/gm
// `begin;`, `commit;` and `rollback;` as statements. A PL/pgSQL body is not matched: its `begin` has
// no semicolon.
const TRANSACTION_CONTROL = /^\s*(begin|start\s+transaction|commit|rollback)\s*;/im

// testSql: the text of the test. readMigration(name): the text of supabase/migrations/<name>.
// Returns the SQL to run and the names applied, in order. Throws when the test names no migration.
export function replayMigrations(testName, testSql, readMigration) {
  const applied = []
  const sql = testSql.replace(MARKER, (_line, name) => {
    if (!/^[A-Za-z0-9_.-]+\.sql$/.test(name) || name.startsWith('.')) {
      throw new Error(`${testName}: "${name}" is not a migration file name.`)
    }
    const migration = readMigration(name)
    if (TRANSACTION_CONTROL.test(migration)) {
      throw new Error(`${testName}: ${name} controls its own transaction and cannot be replayed in a test.`)
    }
    applied.push(name)
    return `-- ${name}, applied by ${testName}\n${migration.trimEnd()}`
  })
  if (applied.length === 0) throw new Error(`${testName} has no "-- @migration <file name>" line.`)
  return { sql, applied }
}
