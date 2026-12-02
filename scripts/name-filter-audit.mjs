#!/usr/bin/env node
// How many stored names the name filter (supabase/functions/_shared/nameFilter.ts) would refuse.
// Read-only: it runs SELECTs and changes nothing. What to do with those names is not decided here.
//
//   node scripts/name-filter-audit.mjs --linked
//       reads production through `supabase db query` of the linked project (run it from the checkout
//       that is linked: supabase/.temp/linked-project.json), page by page, and prints the counts.
//   node scripts/name-filter-audit.mjs --sql [--after <account id>]
//       prints the SELECT of one page, to run somewhere else.
//   node scripts/name-filter-audit.mjs --rows <file.json> [<file.json> ...]
//       prints the counts of rows already read (the JSON answer of the SELECT).
//
//   --list <path>   also writes the refused texts (account id, field, text) to <path>, mode 600.
//                   Keep that file out of git, of the PR and of any chat: it holds offensive text
//                   next to account ids. The standard output never shows a name.
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { NAME_FILTER_AUDIT_PAGE, auditNames, auditReport, nameFilterAuditSql, parseAuditRows } from './nameFilterAudit.mjs'

const args = process.argv.slice(2)
const flag = (name) => args.includes(name)
const valuesOf = (name) => {
  const index = args.indexOf(name)
  if (index < 0) return []
  const values = []
  for (const value of args.slice(index + 1)) {
    if (value.startsWith('--')) break
    values.push(value)
  }
  return values
}

function readLinked() {
  const linked = JSON.parse(readFileSync(resolve(process.cwd(), 'supabase/.temp/linked-project.json'), 'utf8'))
  if (typeof linked.ref !== 'string' || !linked.ref) throw new Error('supabase/.temp/linked-project.json has no ref')
  const directory = mkdtempSync(join(tmpdir(), 'name-filter-audit-'))
  const rows = []
  try {
    let after = null
    for (;;) {
      const file = join(directory, 'page.sql')
      writeFileSync(file, nameFilterAuditSql(after))
      const result = spawnSync('supabase', ['db', 'query', '--project-ref', linked.ref, '--linked', '-f', file], {
        cwd: process.cwd(),
        encoding: 'utf8',
        maxBuffer: 256 * 1024 * 1024,
        timeout: 180_000,
      })
      if (result.status !== 0) throw new Error(`supabase db query failed (exit ${result.status}): ${String(result.stderr).slice(0, 400)}`)
      const page = parseAuditRows(result.stdout)
      rows.push(...page)
      console.error(`read ${rows.length} accounts...`)
      if (page.length < NAME_FILTER_AUDIT_PAGE) break
      after = page[page.length - 1].id
    }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
  return rows
}

if (flag('--sql')) {
  console.log(nameFilterAuditSql(valuesOf('--after')[0] ?? null))
} else if (flag('--linked') || flag('--rows')) {
  const rows = flag('--linked')
    ? readLinked()
    : valuesOf('--rows').flatMap((file) => parseAuditRows(readFileSync(resolve(process.cwd(), file), 'utf8')))
  const filter = await import('../supabase/functions/_shared/nameFilter.ts')
  const profanity = await import('../supabase/functions/_shared/profanity.ts')
  const summary = auditNames(rows, filter, profanity)
  console.log(auditReport(summary))
  const list = valuesOf('--list')[0]
  if (list) {
    const path = resolve(process.cwd(), list)
    writeFileSync(path, `${JSON.stringify(summary.refusedRows, null, 2)}\n`, { mode: 0o600 })
    chmodSync(path, 0o600)
    console.log(`\nThe ${summary.refusedRows.length} refused texts are in ${path} (mode 600). Do not commit or paste that file.`)
  }
} else {
  console.log('Usage: node scripts/name-filter-audit.mjs --linked | --sql [--after <id>] | --rows <file.json>...  [--list <path>]')
  process.exitCode = 1
}
