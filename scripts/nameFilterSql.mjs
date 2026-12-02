// The SQL side of the name filter (supabase/functions/_shared/nameFilter.ts): the two functions a
// migration creates, written from the lists and the patterns of the TypeScript module, and the
// statement that compares both sides on a list of names.
//
// Pure text in, text out: scripts/name-filter-sql.mjs and scripts/verify-migrations.mjs load the
// TypeScript module and pass it in, and tests/name-filter.test.ts does the same inside Vitest.

export const NAME_FILTER_SQL_BEGIN = '-- name-filter:generated:begin'
export const NAME_FILTER_SQL_END = '-- name-filter:generated:end'

const literal = (value) => `'${String(value).replaceAll("'", "''")}'`

// A string with characters above ASCII, as a PostgreSQL Unicode escape string: the migration file
// stays readable in any editor, and a combining accent is never lost in a copy.
function unicodeLiteral(value) {
  let body = ''
  for (const unit of String(value).split('')) {
    const code = unit.charCodeAt(0)
    if (unit === '\\') body += '\\\\'
    else if (unit === "'") body += "''"
    else if (code < 0x20 || code > 0x7e) body += `\\${code.toString(16).padStart(4, '0')}`
    else body += unit
  }
  return `U&'${body}'`
}

/**
 * @param {typeof import('../supabase/functions/_shared/nameFilter.ts')} filter
 * @returns {string} the generated block, from NAME_FILTER_SQL_BEGIN to NAME_FILTER_SQL_END
 */
export function nameFilterSql(filter) {
  const patterns = filter.nameFilterPatterns()
  for (const pattern of patterns) {
    if (!/^[ a-z?:(){}|+*,0-9]+$/.test(pattern)) throw new Error(`unexpected character in pattern: ${pattern}`)
  }
  const words = filter.NAME_FILTER_ALLOWED_WORDS
  for (const word of words) {
    if (!/^[a-z]+( [a-z]+)*$/.test(word)) throw new Error(`allowed words must be a-z words: ${word}`)
  }
  // Twice: two allowed entries in a row share the separator between them.
  const dropWords = words.reduce((sql, word) =>
    `replace(replace(${sql}, ${literal(` ${word} `)}, ' '), ${literal(` ${word} `)}, ' ')`, 'v_form')
  return [
    NAME_FILTER_SQL_BEGIN,
    '-- Written by `node scripts/name-filter-sql.mjs` from supabase/functions/_shared/nameFilter.ts.',
    '-- Do not edit by hand: tests/name-filter.test.ts compares this block with the module.',
    '',
    `-- ${patterns.length} patterns, one per refused term, clipped term and stem, joined in one regular expression.`,
    'create or replace function public.name_filter_pattern() returns text',
    "language sql immutable set search_path = '' as $name_filter$",
    `  select ${literal(patterns.join('|'))}::text`,
    '$name_filter$;',
    'revoke all on function public.name_filter_pattern() from public, anon, authenticated;',
    '',
    '-- One form of a name: leetspeak read as letters, everything else a separator, the allowed',
    '-- words taken out.',
    'create or replace function public.name_filter_form(p_folded text) returns text',
    "language plpgsql immutable set search_path = '' as $name_filter$",
    'declare',
    '  v_form text;',
    'begin',
    `  v_form := ' ' || btrim(regexp_replace(translate(p_folded, ${literal(filter.NAME_FILTER_LEET_FROM)}, ${literal(filter.NAME_FILTER_LEET_TO)}), '[^a-z]+', ' ', 'g'), ' ') || ' ';`,
    `  return ${dropWords};`,
    'end;',
    '$name_filter$;',
    'revoke all on function public.name_filter_form(text) from public, anon, authenticated;',
    '',
    '-- True when the name must be refused. Never raises: a name it cannot read passes, and the',
    '-- reason goes to the log as a warning. Not `raise log`: the server writes the whole calling',
    '-- statement after each LOG line, and a statement that reads many names would write itself',
    '-- once per name.',
    'create or replace function public.name_not_allowed(p_name text) returns boolean',
    "language plpgsql immutable set search_path = '' as $name_filter$",
    'declare',
    '  v text;',
    '  v_pattern text := public.name_filter_pattern();',
    'begin',
    "  if p_name is null or p_name = '' then return false; end if;",
    `  v := normalize(left(p_name, ${Number(filter.NAME_FILTER_MAX_LENGTH)}), NFKC);`,
    `  v := normalize(regexp_replace(v, ${literal(filter.NAME_FILTER_INVISIBLE_CLASS)}, '', 'g'), NFD);`,
    `  v := regexp_replace(v, ${literal(filter.NAME_FILTER_CAMEL_CASE)}, '\\1 \\2', 'g');`,
    `  v := lower(regexp_replace(v, ${literal(filter.NAME_FILTER_ACRONYM_EDGE)}, '\\1 \\2', 'g'));`,
    `  v := translate(regexp_replace(v, ${literal(filter.NAME_FILTER_MARK_CLASS)}, '', 'g'), ${unicodeLiteral(filter.NAME_FILTER_LOOKALIKE_FROM)}, ${literal(filter.NAME_FILTER_LOOKALIKE_TO)});`,
    '  return public.name_filter_form(v) ~ v_pattern',
    `    or public.name_filter_form(regexp_replace(regexp_replace(v, ${literal(filter.NAME_FILTER_LEADING_DIGITS)}, '\\1 ', 'g'), ${literal(filter.NAME_FILTER_TRAILING_DIGITS)}, ' \\1', 'g')) ~ v_pattern;`,
    'exception when others then',
    "  raise warning 'name-filter: could not read a name (%)', sqlerrm;",
    '  return false;',
    'end;',
    '$name_filter$;',
    'revoke all on function public.name_not_allowed(text) from public, anon, authenticated;',
    NAME_FILTER_SQL_END,
  ].join('\n')
}

/** The generated block of a migration file, or null when the file has none. */
export function nameFilterSqlBlock(migrationText) {
  const begin = migrationText.indexOf(NAME_FILTER_SQL_BEGIN)
  const end = migrationText.indexOf(NAME_FILTER_SQL_END)
  if (begin < 0 || end < begin) return null
  return migrationText.slice(begin, end + NAME_FILTER_SQL_END.length)
}

/**
 * The script that fails when public.name_not_allowed and the TypeScript filter disagree on a name.
 * `cases` is a list of [name, refused by TypeScript].
 *
 * The names go into a temporary table first, and the statement that calls the filter is short: the
 * server writes the calling statement next to every message of a function, so a filter that warned
 * on each of 30,000 names from inside one statement holding them all would write gigabytes of log.
 * For the same reason the script stops at the first name when the SQL filter refuses nothing.
 */
export function nameFilterParitySql(cases) {
  const rows = cases.map(([name, refused]) => `(${unicodeLiteral(name)}, ${refused ? 'true' : 'false'})`)
  const probe = cases.find(([, refused]) => refused)
  if (!probe) throw new Error('the name filter parity needs a refused name')
  return [
    'begin;',
    "set local statement_timeout = '100s';",
    'create temporary table name_filter_parity_cases (name text not null, refused boolean not null) on commit drop;',
    'insert into name_filter_parity_cases (name, refused) values',
    `  ${rows.join(',\n  ')};`,
    'do $parity$',
    'declare',
    '  v_differences text;',
    '  v_count integer;',
    'begin',
    `  if public.name_not_allowed(${unicodeLiteral(probe[0])}) is not true then`,
    `    raise exception 'name filter parity failed: the SQL filter does not refuse %', ${unicodeLiteral(probe[0])};`,
    '  end if;',
    "  select count(*), string_agg(format('%s (TypeScript %s, SQL %s)', c.name, c.refused, public.name_not_allowed(c.name)), '; ' order by c.name)",
    '    into v_count, v_differences',
    '  from name_filter_parity_cases c',
    '  where public.name_not_allowed(c.name) is distinct from c.refused;',
    '  if v_count > 0 then',
    `    raise exception 'name filter parity failed: % of ${cases.length} names differ: %', v_count, left(v_differences, 2000);`,
    '  end if;',
    'end',
    '$parity$;',
    'rollback;',
  ].join('\n')
}
