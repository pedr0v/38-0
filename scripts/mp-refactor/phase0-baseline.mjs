#!/usr/bin/env node
// Phase 0 baseline helper for issue #1. It reads files that Pedro exports from production; it
// never connects to anything. See docs/multiplayer-phase0-baseline.md for the steps.
//
//   node scripts/mp-refactor/phase0-baseline.mjs logs <export> [--hours N]
//     Summarizes the `mp-request` lines of multiplayer-room: calls, calls per hour, p50/p95/max
//     latency, mean SQL/GoTrue/Storage calls and error share per action; clientBuildId, platform,
//     role and isAnonymous distributions. <export> is a Logs Explorer download (CSV or JSON) or
//     plain text with one log line per row.
//
//   node scripts/mp-refactor/phase0-baseline.mjs statements <before.csv> <after.csv> [--top N]
//     Diffs two pg_stat_statements snapshots (docs step 3) and prints the top N statements by
//     execution time spent between them, with calls, mean time and the time per hour.
//
// Output is Markdown, ready to paste into the baseline doc.
import { readFileSync, statSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const LOG_PATTERN = /\{"tag":"mp-request"[^{}]*\}/g

export function extractRequestLogs(text) {
  const candidates = [
    text,
    text.replace(/\\"/g, '"'),
    text.replace(/""/g, '"'),
  ]
  for (const candidate of candidates) {
    const entries = []
    for (const match of candidate.matchAll(LOG_PATTERN)) {
      try {
        entries.push(JSON.parse(match[0]))
      } catch {
        // A truncated line is skipped, not guessed.
      }
    }
    if (entries.length) return entries
  }
  return []
}

export function percentile(sortedValues, p) {
  if (!sortedValues.length) return null
  const rank = Math.ceil((p / 100) * sortedValues.length) - 1
  return sortedValues[Math.min(sortedValues.length - 1, Math.max(0, rank))]
}

function share(part, total) {
  return total ? `${((part / total) * 100).toFixed(1)}%` : '-'
}

function mean(values) {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0
}

function countBy(entries, key) {
  const counts = new Map()
  for (const entry of entries) {
    const value = entry[key] === undefined ? '(absent)' : String(entry[key])
    counts.set(value, (counts.get(value) ?? 0) + 1)
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
}

/** @param {object[]} entries @param {number | null} [hours] */
export function summarizeRequestLogs(entries, hours = null) {
  const byAction = new Map()
  for (const entry of entries) {
    const list = byAction.get(entry.action) ?? []
    list.push(entry)
    byAction.set(entry.action, list)
  }
  const actions = [...byAction.entries()]
    .map(([action, list]) => {
      const latencies = list.map((entry) => Number(entry.latencyMs) || 0).sort((a, b) => a - b)
      return {
        action,
        calls: list.length,
        perHour: hours ? list.length / hours : null,
        p50: percentile(latencies, 50),
        p95: percentile(latencies, 95),
        max: latencies.at(-1) ?? null,
        sql: mean(list.map((entry) => Number(entry.sql) || 0)),
        auth: mean(list.map((entry) => Number(entry.auth) || 0)),
        storage: mean(list.map((entry) => Number(entry.storage) || 0)),
        errors: list.filter((entry) => entry.ok === false).length,
      }
    })
    .sort((a, b) => b.calls - a.calls || a.action.localeCompare(b.action))
  const seatClaims = entries.filter((entry) => typeof entry.isAnonymous === 'boolean')
  return {
    total: entries.length,
    actions,
    clientBuildIds: countBy(entries, 'clientBuildId'),
    platforms: countBy(entries, 'platform'),
    roles: countBy(entries.filter((entry) => entry.role !== undefined), 'role'),
    seatClaims: seatClaims.length,
    anonymousSeatClaims: seatClaims.filter((entry) => entry.isAnonymous === true).length,
    staleBuildRejections: entries.filter((entry) => entry.error === 'client-build-stale').length,
  }
}

function fixed(value, digits = 1) {
  return value === null || value === undefined ? '-' : Number(value).toFixed(digits)
}

export function formatRequestSummary(summary) {
  const lines = [`Requests: ${summary.total}`, '']
  lines.push('| Action | Calls | Calls/h | p50 ms | p95 ms | max ms | SQL/req | GoTrue/req | Storage/req | Errors |')
  lines.push('|---|---|---|---|---|---|---|---|---|---|')
  for (const row of summary.actions) {
    lines.push(`| ${row.action} | ${row.calls} | ${fixed(row.perHour)} | ${row.p50 ?? '-'} | ${row.p95 ?? '-'} | ${row.max ?? '-'} | ${fixed(row.sql, 2)} | ${fixed(row.auth, 2)} | ${fixed(row.storage, 2)} | ${share(row.errors, row.calls)} |`)
  }
  for (const [title, rows] of [['clientBuildId', summary.clientBuildIds], ['Platform', summary.platforms], ['Role (get_room, live_draft_*)', summary.roles]]) {
    const total = rows.reduce((sum, [, count]) => sum + count, 0)
    lines.push('', `| ${title} | Requests | Share |`, '|---|---|---|')
    for (const [value, count] of rows) lines.push(`| ${value} | ${count} | ${share(count, total)} |`)
  }
  lines.push(
    '',
    `Seat claims: ${summary.seatClaims}, anonymous: ${summary.anonymousSeatClaims} (${share(summary.anonymousSeatClaims, summary.seatClaims)})`,
    `Stale-build rejections (409): ${summary.staleBuildRejections}`,
  )
  return lines.join('\n')
}

// RFC 4180 CSV, enough for psql `\copy ... csv header` output (quoted fields with commas and newlines).
export function parseCsv(text) {
  const rows = []
  let row = []
  let field = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        field += '"'
        i++
      } else if (char === '"') {
        quoted = false
      } else {
        field += char
      }
    } else if (char === '"') {
      quoted = true
    } else if (char === ',') {
      row.push(field)
      field = ''
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i++
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    } else {
      field += char
    }
  }
  if (field || row.length) {
    row.push(field)
    rows.push(row)
  }
  const [header = [], ...body] = rows.filter((cells) => cells.some((cell) => cell !== ''))
  return body.map((cells) => Object.fromEntries(header.map((name, index) => [name, cells[index] ?? ''])))
}

function statementKey(row) {
  return `${row.rolname}\u0000${row.queryid}`
}

export function diffStatements(beforeRows, afterRows, top = 20) {
  const before = new Map(beforeRows.map((row) => [statementKey(row), row]))
  const capturedAt = (rows) => Date.parse(rows[0]?.captured_at ?? '')
  const hours = (capturedAt(afterRows) - capturedAt(beforeRows)) / 3_600_000
  const rows = afterRows.map((row) => {
    const previous = before.get(statementKey(row))
    const calls = Number(row.calls) - Number(previous?.calls ?? 0)
    const totalMs = Number(row.total_exec_time) - Number(previous?.total_exec_time ?? 0)
    return {
      role: row.rolname,
      queryid: row.queryid,
      query: row.query.replace(/\s+/g, ' ').trim(),
      calls,
      totalMs,
      meanMs: calls > 0 ? totalMs / calls : 0,
      msPerHour: Number.isFinite(hours) && hours > 0 ? totalMs / hours : null,
    }
  })
    // A reset of pg_stat_statements between snapshots shows up as negative deltas.
    .filter((row) => row.calls > 0 && row.totalMs >= 0)
    .sort((a, b) => b.totalMs - a.totalMs)
  return { hours: Number.isFinite(hours) ? hours : null, rows: rows.slice(0, top) }
}

export function formatStatementDiff(diff) {
  const lines = [`Window: ${diff.hours === null ? 'unknown (no captured_at column)' : `${diff.hours.toFixed(2)} h`}`, '']
  lines.push('| # | Role | Calls | Total ms | Mean ms | ms/h | Query |', '|---|---|---|---|---|---|---|')
  diff.rows.forEach((row, index) => {
    const query = row.query.length > 120 ? `${row.query.slice(0, 117)}...` : row.query
    lines.push(`| ${index + 1} | ${row.role} | ${row.calls} | ${row.totalMs.toFixed(0)} | ${row.meanMs.toFixed(2)} | ${row.msPerHour === null ? '-' : row.msPerHour.toFixed(0)} | \`${query.replace(/\|/g, '\\|').replace(/`/g, "'")}\` |`)
  })
  return lines.join('\n')
}

function option(args, name, fallback) {
  const index = args.indexOf(name)
  if (index < 0) return fallback
  const value = Number(args[index + 1])
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} needs a positive number`)
  args.splice(index, 2)
  return value
}

function readText(path) {
  if (!statSync(path).isFile()) throw new Error(`${path} is not a file`)
  return readFileSync(path, 'utf8')
}

export function main(argv) {
  const [command, ...rest] = argv
  const args = [...rest]
  if (command === 'logs') {
    const hours = option(args, '--hours', null)
    if (args.length !== 1) throw new Error('usage: logs <export> [--hours N]')
    const entries = extractRequestLogs(readText(args[0]))
    if (!entries.length) throw new Error('no mp-request lines found in the export')
    return formatRequestSummary(summarizeRequestLogs(entries, hours))
  }
  if (command === 'statements') {
    const top = option(args, '--top', 20)
    if (args.length !== 2) throw new Error('usage: statements <before.csv> <after.csv> [--top N]')
    return formatStatementDiff(diffStatements(parseCsv(readText(args[0])), parseCsv(readText(args[1])), top))
  }
  throw new Error('usage: phase0-baseline.mjs logs <export> [--hours N] | statements <before.csv> <after.csv> [--top N]')
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    console.log(main(process.argv.slice(2)))
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
}
