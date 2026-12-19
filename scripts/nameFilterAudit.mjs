// The audit of the names stored before the name filter existed: which of them the filter would
// refuse today. Read-only, and nothing here changes a name: scripts/name-filter-audit.mjs prints
// the counts, and what to do with those names is decided by whoever reads them.

export const NAME_FILTER_AUDIT_PAGE = 5000
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * One page of the accounts that hold a nickname or a club text, in id order. `recent` is true for
 * an account with a room result or a Daily Challenge score in the last 30 days: the names other
 * players still meet. One read-only statement.
 * @param {string | null} [afterId]
 * @param {number} [limit]
 */
export function nameFilterAuditSql(afterId = null, limit = NAME_FILTER_AUDIT_PAGE) {
  if (afterId != null && !UUID.test(afterId)) throw new Error(`not an account id: ${afterId}`)
  if (!Number.isInteger(limit) || limit < 1 || limit > 20000) throw new Error(`invalid page size: ${limit}`)
  return [
    'with recent as (',
    "  select user_id from public.multiplayer_results where created_at > now() - interval '30 days'",
    '  union',
    '  select user_id from public.daily_challenge_scores where challenge_date > current_date - 30',
    '), named as (',
    '  select p.id, p.display_name,',
    "    nullif(btrim(p.club_identity->>'clubName'), '') as club_name,",
    "    nullif(btrim(p.club_identity->>'initials'), '') as initials,",
    "    nullif(btrim(p.club_identity->>'stadium'), '') as stadium",
    '  from public.profiles p',
    ')',
    'select n.id, n.display_name, n.club_name, n.initials, n.stadium, (r.user_id is not null) as recent',
    'from named n',
    'left join recent r on r.user_id = n.id',
    'where (n.display_name is not null or n.club_name is not null or n.initials is not null or n.stadium is not null)',
    afterId == null ? null : `  and n.id > '${afterId}'`,
    'order by n.id',
    `limit ${limit};`,
  ].filter((line) => line != null).join('\n')
}

/** The rows of a `supabase db query` answer: a JSON array, or an object with `rows`, after any log line. */
export function parseAuditRows(text) {
  const start = text.search(/[[{]/)
  if (start < 0) throw new Error('no JSON in the answer')
  let end = text.length
  let parsed
  // The CLI may print a notice after the JSON: cut back to the last closing bracket that parses.
  for (;;) {
    end = Math.max(text.lastIndexOf('}', end - 1), text.lastIndexOf(']', end - 1)) + 1
    if (end <= start) throw new Error('the answer is not JSON')
    try {
      parsed = JSON.parse(text.slice(start, end))
      break
    } catch {
      end -= 1
    }
  }
  const rows = Array.isArray(parsed) ? parsed : parsed?.rows
  if (!Array.isArray(rows)) throw new Error(`the answer has no rows: ${JSON.stringify(parsed).slice(0, 200)}`)
  return rows
}

const FIELDS = [
  ['display_name', 'nickname'],
  ['club_name', 'club name'],
  ['initials', 'initials'],
  ['stadium', 'stadium'],
]

// The default nickname the server gives (multiplayer-room randomDefaultDisplayName, and the resets
// of migrations 0021 and 0142): "Jogador" and a random code. A code may read as a term by chance
// ("Jogador2CU9"); nobody chose it, so the audit does not count it.
const DEFAULT_NICKNAME = /^Jogador[A-Z0-9]{4,8}$/

/** The refused terms a name matches, for the table of terms (the audit never prints a name). */
function matchedTerms(filter, value, compiled) {
  const forms = filter.nameFilterForms(value)
  return compiled.filter(({ pattern }) => forms.some((form) => pattern.test(form))).map(({ term }) => term)
}

/**
 * @param {Array<Record<string, unknown>>} rows the rows of nameFilterAuditSql
 * @param {typeof import('../supabase/functions/_shared/nameFilter.ts')} filter
 * @param {typeof import('../supabase/functions/_shared/profanity.ts')} profanity
 */
export function auditNames(rows, filter, profanity) {
  const compiled = [
    ...filter.nameFilterTerms().map((term) => ({ term, pattern: new RegExp(filter.nameFilterPattern(term)) })),
    // A stem also matches inside a word: the table shows it with a hyphen on each side.
    ...filter.NAME_FILTER_STEMS.map((stem) => ({ term: `-${stem}-`, pattern: new RegExp(filter.nameFilterStemPattern(stem)) })),
  ]
  const fields = Object.fromEntries(FIELDS.map(([, label]) => [label, { stored: 0, refused: 0, refusedRecent: 0 }]))
  // A room already shows "Jogador" for a nickname the display-name filter refuses.
  const nickname = { hiddenInRooms: 0, hiddenInRoomsRecent: 0, newWithThisFilter: 0, newWithThisFilterRecent: 0 }
  const terms = new Map()
  /** @type {{ id: string, field: string, text: string, recent: boolean, hiddenInRooms: boolean, terms: string[] }[]} */
  const refusedRows = []
  let defaultNicknames = 0
  let accounts = 0
  let accountsRecent = 0
  let accountsRefused = 0
  let accountsRefusedRecent = 0
  for (const row of rows) {
    const recent = row.recent === true
    accounts += 1
    if (recent) accountsRecent += 1
    let refusedHere = false
    for (const [column, label] of FIELDS) {
      const value = typeof row[column] === 'string' ? row[column].trim() : ''
      if (!value) continue
      fields[label].stored += 1
      if (column === 'display_name' && DEFAULT_NICKNAME.test(value)) {
        defaultNicknames += 1
        continue
      }
      const hidden = column === 'display_name' && profanity.isProfaneDisplayName(value)
      if (!hidden && !filter.isNameNotAllowed(value)) continue
      refusedHere = true
      fields[label].refused += 1
      if (recent) fields[label].refusedRecent += 1
      if (column === 'display_name') {
        nickname[hidden ? 'hiddenInRooms' : 'newWithThisFilter'] += 1
        if (recent) nickname[hidden ? 'hiddenInRoomsRecent' : 'newWithThisFilterRecent'] += 1
      }
      const matched = matchedTerms(filter, value, compiled)
      for (const term of matched.length ? matched : ['(display-name filter only)']) {
        const entry = terms.get(term) ?? { names: 0, recent: 0 }
        entry.names += 1
        if (recent) entry.recent += 1
        terms.set(term, entry)
      }
      refusedRows.push({ id: row.id, field: label, text: value, recent, hiddenInRooms: hidden, terms: matched })
    }
    if (refusedHere) {
      accountsRefused += 1
      if (recent) accountsRefusedRecent += 1
    }
  }
  return {
    accounts,
    accountsRecent,
    accountsRefused,
    accountsRefusedRecent,
    defaultNicknames,
    fields,
    nickname,
    terms: Array.from(terms, ([term, count]) => ({ term, ...count })).sort((a, b) => b.names - a.names || a.term.localeCompare(b.term)),
    refusedRows,
  }
}

/** The report the script prints: counts only, no name and no account id. */
export function auditReport(summary) {
  const lines = [
    'Name filter audit (read-only). No name was changed.',
    `Accounts with a stored nickname or club text: ${summary.accounts} (${summary.accountsRecent} played in the last 30 days).`,
    `Accounts with at least one text the filter would refuse: ${summary.accountsRefused} (${summary.accountsRefusedRecent} played in the last 30 days).`,
    '',
    'field       stored  refused  refused, played in the last 30 days',
  ]
  for (const [label, count] of Object.entries(summary.fields)) {
    lines.push(`${label.padEnd(11)} ${String(count.stored).padStart(6)}  ${String(count.refused).padStart(7)}  ${String(count.refusedRecent).padStart(7)}`)
  }
  lines.push(
    '',
    `Refused nicknames a room already shows as "Jogador" (display-name filter): ${summary.nickname.hiddenInRooms} (${summary.nickname.hiddenInRoomsRecent} recent).`,
    `Refused nicknames only this filter refuses: ${summary.nickname.newWithThisFilter} (${summary.nickname.newWithThisFilterRecent} recent).`,
    `Default nicknames ("Jogador" and a code), given by the server and not judged: ${summary.defaultNicknames}.`,
    '',
    'Refused texts by term (a text with two terms counts in both; -stem- is a term that also matches inside a word):',
    ...summary.terms.map(({ term, names, recent }) => `  ${term.padEnd(28)} ${String(names).padStart(5)}  (${recent} recent)`),
  )
  return lines.join('\n')
}
