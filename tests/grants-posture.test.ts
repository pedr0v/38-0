import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = process.cwd()
const read = (path: string) => readFileSync(join(root, path), 'utf8')
const migrationsDir = 'supabase/migrations'
const migrationFiles = () => readdirSync(join(root, migrationsDir))
  .filter((name) => name.endsWith('.sql'))
  .sort()
  .map((name) => ({ name, sql: read(`${migrationsDir}/${name}`) }))
const withoutComments = (sql: string) => sql.replace(/--.*$/gm, '')

const revokeMigration = () => read(`${migrationsDir}/0170_revoke_unintended_default_grants.sql`)
const defaultPrivilegesMigration = () => read(`${migrationsDir}/0171_default_privileges_for_new_objects.sql`)
const smoke = () => read('supabase/tests/smoke.sql')

const allowlist = (table: string) => {
  const sql = smoke()
  const start = sql.indexOf(`insert into ${table}`)
  const end = sql.indexOf(');\n', start)
  expect(start).toBeGreaterThan(-1)
  return [...sql.slice(start, end).matchAll(/\('(public\.([a-z0-9_]+)\([^)]*\))'/g)]
    .map((match) => ({ name: match[2], signature: match[1] }))
}

// The comma-separated items of the parenthesized list that opens at `open`, up to the parenthesis
// that closes it. Commas and parentheses inside nested brackets or quotes do not count: a SQL
// argument default or a JS call argument may hold any string.
function listItems(text: string, open: number) {
  const items = ['']
  let depth = 0
  let quote = ''
  for (const char of text.slice(open + 1)) {
    if (quote) {
      if (char === quote) quote = ''
    } else if ('\'"`'.includes(char)) {
      quote = char
    } else if (depth === 0 && char === ')') {
      break
    } else if (depth === 0 && char === ',') {
      items.push('')
      continue
    } else if ('([{'.includes(char)) {
      depth += 1
    } else if (')]}'.includes(char)) {
      depth -= 1
    }
    items[items.length - 1] += char
  }
  return items.map((item) => item.trim()).filter(Boolean)
}

// A function is its signature: `schema.name` (a bare `name` when the schema is missing) and its
// input argument types, spelled as oidvectortypes() prints them, as the smoke.sql allowlists do.
// Argument names, defaults, OUT arguments and typmods are not part of it, and an alias (`int`,
// `timestamptz`) reads as the type name PostgreSQL prints (`integer`, `timestamp with time zone`).
// `args` is null when a drop, grant, revoke or rename gives no argument list: it then names every
// function with that name (PostgreSQL accepts it only when there is one).
type FunctionRef = { name: string, args: string[] | null }
// Rewrites that leave the type as the last word of an argument: a multi-word type name becomes one
// word, typmods go and array bounds become `[]`.
const typeRewrites: [RegExp, string][] = [
  [/\btimestamp\s*(?:\(\s*\d+\s*\))?\s+with\s+time\s+zone\b/g, 'timestamptz'],
  [/\btimestamp\s*(?:\(\s*\d+\s*\))?\s+without\s+time\s+zone\b/g, 'timestamp'],
  [/\btime\s*(?:\(\s*\d+\s*\))?\s+with\s+time\s+zone\b/g, 'timetz'],
  [/\btime\s*(?:\(\s*\d+\s*\))?\s+without\s+time\s+zone\b/g, 'time'],
  [/\bdouble\s+precision\b/g, 'float8'],
  [/\b(?:character|char)\s+varying\b/g, 'varchar'],
  [/\bbit\s+varying\b/g, 'varbit'],
  [/\binterval\s+(?:year|month|day|hour|minute|second)\b(?:\s+to\s+(?:month|hour|minute|second)\b)?/g, 'interval'],
  [/\s+array\b/g, '[]'],
  [/\(\s*\d+\s*(?:,\s*\d+\s*)?\)/g, ''],
  [/(?:\[\s*\d*\s*\])+/g, '[]'],
]
// The name that oidvectortypes() prints for each alias.
const typeNames: Record<string, string> = {
  int: 'integer', int4: 'integer', int2: 'smallint', int8: 'bigint', bool: 'boolean', decimal: 'numeric',
  float: 'double precision', float8: 'double precision', float4: 'real', char: 'character', bpchar: 'character',
  varchar: 'character varying', varbit: 'bit varying', timestamptz: 'timestamp with time zone',
  timestamp: 'timestamp without time zone', timetz: 'time with time zone', time: 'time without time zone',
}
// `p_at timestamptz default now()` → `timestamp with time zone`; `out p_total int` → nothing.
const inputTypes = (argumentList: string[]) => argumentList.flatMap((argument) => {
  let text = argument.toLowerCase().replace(/(?:\s+default\b|=)[\s\S]*$/, '')
  for (const [pattern, word] of typeRewrites) text = text.replace(pattern, word)
  const words = text.trim().split(/\s+/)
  if (words[0] === 'out') return []
  const type = words[words.length - 1].replace(/^(?:public|pg_catalog)\./, '')
  const element = type.replace(/\[\]$/, '')
  return [`${typeNames[element] ?? element}${type.slice(element.length)}`]
})
const functionRef = (name: string, argumentList: string[] | null): FunctionRef =>
  ({ name: name.replace(/\s+/g, '').toLowerCase(), args: argumentList && inputTypes(argumentList) })
// `public.f(int, text), public.g` → the functions that a drop, grant, revoke or rename names.
const functionRefs = (targets: string) => listItems(`(${targets.replace(/\s(?:cascade|restrict)\s*$/i, '')})`, 0)
  .map((target) => {
    const open = target.indexOf('(')
    return open < 0 ? functionRef(target, null) : functionRef(target.slice(0, open), listItems(target, open))
  })
const signatureOf = ({ name, args }: FunctionRef) => (args ? `${name}(${args.join(', ')})` : name)
const refersTo = (fn: FunctionRef, signature: string) =>
  (fn.args ? signatureOf(fn) === signature : signature.startsWith(`${fn.name}(`))

// The function statements of a migration, in file order: the functions that each
// `create function`, `drop function`, `grant ... on function`, `revoke ... on function` and
// `alter function ... rename to` names, the roles of a grant or revoke, and the new name of a
// rename. One statement may name several functions (0135 grants three at once). Quoted identifiers
// (`"public"."f"`, as `supabase db diff` writes them) read as unquoted.
type FunctionStatement = {
  kind: 'create' | 'drop' | 'grant' | 'revoke' | 'rename', at: number, functions: FunctionRef[], roles: string[], renamedTo: string,
}
const functionStatementPatterns: [FunctionStatement['kind'], RegExp][] = [
  ['create', /\bcreate\s+(?:or\s+replace\s+)?function\s+([^(;]+?)\s*(?=\()/gi],
  ['drop', /\bdrop\s+function\s+(?:if\s+exists\s+)?([^;]+)/gi],
  ['grant', /\bgrant\s+(?:execute|all)(?:\s+privileges)?\s+on\s+function\s+([^;]*?)\s+to\s+([^;]*)/gi],
  ['revoke', /\brevoke\s+(?:execute|all)(?:\s+privileges)?\s+on\s+function\s+([^;]*?)\s+from\s+([^;]*)/gi],
  ['rename', /\balter\s+function\s+([^;]*?)\s+rename\s+to\s+([a-z_][a-z0-9_]*)/gi],
]
const list = (items: string) => items.split(',').map((item) => item.replace(/\s+/g, '').toLowerCase()).filter(Boolean)

function functionStatements(raw: string): FunctionStatement[] {
  const sql = withoutComments(raw).replace(/"([a-z_][a-z0-9_]*)"/g, '$1')
  return functionStatementPatterns
    .flatMap(([kind, pattern]) => [...sql.matchAll(pattern)].map((match) => ({
      kind,
      at: match.index,
      // A create reads its argument list up to the parenthesis that closes it: defaults may hold any text.
      functions: kind === 'create' ? [functionRef(match[1], listItems(sql, match.index + match[0].length))] : functionRefs(match[1]),
      roles: kind === 'grant' || kind === 'revoke' ? list(match[2].replace(/\bwith\s+grant\s+option\b/gi, '')) : [],
      renamedTo: kind === 'rename' ? match[2].toLowerCase() : '',
    })))
    .sort((a, b) => a.at - b.at)
}

// From 0171 on, a function that a migration creates where none had its signature (a new name, a
// new argument list, or a re-create after a drop or a rename) is executable only by its owner and
// service_role. The same file has to decide its ACL with a grant or revoke on that signature, so a
// function meant for the client cannot ship without its grant by accident. `create or replace`
// keeps the ACL only of the function with the same argument types: with other types it adds an
// overload, a new function. These migrations also name the schema of every function they create,
// drop, grant, revoke or rename: a bare `f` lands wherever the search_path of the session that runs
// them points, which no check here can see, and the checks below read `public.f`.
const firstClosedMigration = '0171'
type MigrationFile = { name: string, sql: string }

// Replays the function statements of the migrations in file order. It returns the functions
// (signatures) that exist at the end, whether a function holds an explicit EXECUTE for a role, and
// what the migrations from 0171 on leave without an ACL decision or without a schema. A grant adds
// its roles, a revoke removes its roles (`from public` leaves anon and authenticated alone) and a
// rename keeps them. From 0171 on, a function created where none had its signature starts with no
// role, as in the database, and needs a grant or revoke on it later in the same file: one that
// landed on the function it replaces does not count. Before 0171 the default privileges granted
// EXECUTE on every new function anyway, so the explicit grants of a signature there survive a drop
// and re-create.
function replayMigrations(files: MigrationFile[]) {
  const existing = new Set<string>()
  const roles = new Map<string, Set<string>>()
  const withoutAclDecision: string[] = []
  for (const { name, sql } of files) {
    const closed = name >= firstClosedMigration
    const statements = functionStatements(sql)
    const undecided = new Set<string>()
    for (const { kind, functions, roles: grantees, renamedTo } of statements) {
      for (const fn of functions) {
        const signatures = fn.args ? [signatureOf(fn)] : [...existing].filter((signature) => refersTo(fn, signature))
        for (const signature of signatures) {
          const held = roles.get(signature) ?? new Set<string>()
          if (kind === 'create' && !existing.has(signature) && closed) {
            held.clear()
            undecided.add(signature)
          }
          if (kind === 'create') existing.add(signature)
          if (kind === 'drop' || kind === 'rename') existing.delete(signature)
          if (kind === 'grant') for (const role of grantees) held.add(role)
          if (kind === 'revoke') for (const role of grantees) held.delete(role)
          if (kind === 'grant' || kind === 'revoke' || kind === 'drop') undecided.delete(signature)
          if (kind === 'rename') {
            const renamed = signature.replace(/[^.(]+\(/, `${renamedTo}(`)
            existing.add(renamed)
            roles.set(renamed, held)
            roles.delete(signature)
            if (undecided.delete(signature)) undecided.add(renamed)
          } else {
            roles.set(signature, held)
          }
        }
      }
    }
    if (!closed) continue
    const bare = new Set(statements.flatMap(({ functions }) => functions.map((fn) => fn.name)).filter((fn) => !fn.includes('.')))
    for (const fn of bare) withoutAclDecision.push(`${name}: ${fn} without a schema, write public.${fn}`)
    for (const signature of undecided) if (signature.startsWith('public.')) withoutAclDecision.push(`${name}: ${signature}`)
  }
  // `public.f(int)`: any spelling of the signature.
  const holds = (fn: string, role: string) => roles.get(signatureOf(functionRefs(fn)[0]))?.has(role) ?? false
  return { existing, holds, withoutAclDecision }
}
const functionsWithoutAclDecision = (files: MigrationFile[]) => replayMigrations(files).withoutAclDecision

const revokedFromAnon = [
  'rate_limit_daily_challenge_score_submission',
  'multiplayer_overall_ranking_rows',
  'multiplayer_ranking_totals_for_users',
  'daily_challenge_attempts_used',
  'multiplayer_my_medals',
  'multiplayer_equip_medal',
  'multiplayer_equip_member_frame',
]
// The only function the client calls that authenticated must not execute. referral_begin_signup
// mints the referral token before the account exists, so 0137 revokes it from authenticated and
// grants it to anon; src/referrals.ts calls it before sign-in. It needs the anon grant instead.
const anonOnlyClientRpcs = ['referral_begin_signup']
const revokedFromAuthenticated = [
  'rate_limit_daily_challenge_score_submission',
  'multiplayer_overall_ranking_rows',
  'multiplayer_ranking_totals_for_users',
  ...anonOnlyClientRpcs,
]

// The `.rpc(<variable>)` call sites of src/ and the wrapper that passes each one the function name
// as a string literal, at a fixed argument. A new `.rpc(<variable>)` call site fails the test until
// it is listed here, and so does a wrapper call without a literal name: every function the client
// calls goes through the grant check.
const rpcWrappers = [
  { file: 'src/campaignNotice.ts', wrapper: 'claimCampaignNotice', argument: 2 },
  { file: 'src/multiplayerLeagues.ts', wrapper: 'leagueAction', argument: 0 },
  { file: 'src/overallRanking.ts', wrapper: 'fetchMultiplayerTotalRanking', argument: 0 },
]
type SourceFile = { path: string, code: string }
const sourceFiles = (): SourceFile[] => readdirSync(join(root, 'src'), { recursive: true, encoding: 'utf8' })
  .filter((path: string) => /\.[jt]sx?$/.test(path))
  .sort()
  .map((path: string) => ({ path: `src/${path}`, code: read(`src/${path}`) }))

// The arguments of every call `fn(...)` in the code (its declaration aside).
const callArguments = (code: string, fn: string) => [...code.matchAll(new RegExp(`(?<!function\\s+)\\b${fn}\\(`, 'g'))]
  .map((match) => listItems(code, match.index + match[0].length - 1))

// Every function name that the client calls: `.rpc('f')` in src/, plus the names that reach the
// `.rpc(<variable>)` call sites through their wrappers.
function clientRpcs(files: SourceFile[]) {
  const names = new Set<string>()
  const variableCalls: string[] = []
  const problems: string[] = []
  for (const { path, code } of files) {
    for (const match of code.matchAll(/\.rpc\s*(?:<[^>]*>)?\s*\(\s*(?:(['"`])([a-z0-9_]+)\1)?/g)) {
      if (match[2]) names.add(match[2])
      else variableCalls.push(path)
    }
  }
  for (const { wrapper, argument } of rpcWrappers) {
    const calls = files.flatMap(({ code }) => callArguments(code, wrapper))
    if (calls.length === 0) problems.push(`${wrapper} is never called`)
    for (const args of calls) {
      const name = /^(['"`])([a-z0-9_]+)\1$/.exec(args[argument] ?? '')?.[2]
      if (name) names.add(name)
      else problems.push(`${wrapper}(${args.join(', ')}) needs the function name as a string literal`)
    }
  }
  return { names: [...names].sort(), variableCalls, problems }
}

// Signed-in players and guests with a Supabase anonymous session call as authenticated, so every
// function the client calls has to be left explicitly granted to authenticated. A function meant
// for the client that a migration only revokes from PUBLIC stays closed: 42501 in production. This
// holds for every overload of the name, since PostgREST picks one by the arguments of the call.
function clientRpcsWithoutGrant(files: MigrationFile[], names: string[]) {
  const { existing, holds } = replayMigrations(files)
  return names.flatMap((name) => {
    const named = functionRef(`public.${name}`, null)
    const overloads = [...existing].filter((signature) => refersTo(named, signature)).sort()
    if (overloads.length === 0) return [`public.${name}: no migration creates it`]
    return overloads.flatMap((fn) => {
      if (!anonOnlyClientRpcs.includes(name)) return holds(fn, 'authenticated') ? [] : [`${fn}: no grant execute to authenticated`]
      if (holds(fn, 'authenticated')) return [`${fn}: granted to authenticated, drop it from anonOnlyClientRpcs`]
      return holds(fn, 'anon') ? [] : [`${fn}: no grant execute to anon`]
    })
  })
}

const migration = (name: string, ...statements: string[]) => ({ name, sql: statements.join('\n') })

describe('public schema grant posture', () => {
  it('only revokes, never cascades, and guards functions an open branch may drop', () => {
    const sql = withoutComments(revokeMigration())
    expect(sql).not.toMatch(/\bgrant\b/i)
    expect(sql).not.toMatch(/\bcascade\b/i)
    expect(sql).not.toMatch(/\bdrop\b/i)
    for (const name of revokedFromAnon) expect(sql).toContain(`public.${name}(`)
    expect(sql).toContain("to_regprocedure('public.multiplayer_ranking_totals_for_users(uuid[])') is not null")
    expect(sql).toMatch(/revoke delete, truncate, references, trigger on table[\s\S]+public\.profiles[\s\S]+from anon, authenticated;/)
  })

  it('closes only the default privileges of role postgres, with no grant or cascade', () => {
    const statements = withoutComments(defaultPrivilegesMigration())
      .split(';')
      .map((statement) => statement.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
    expect(statements).toEqual([
      'alter default privileges for role postgres in schema public revoke execute on functions from anon, authenticated',
      'alter default privileges for role postgres revoke execute on functions from public',
      'alter default privileges for role postgres in schema public revoke truncate, references, trigger on tables from anon, authenticated',
      'revoke truncate, references, trigger on all tables in schema public from anon, authenticated',
    ])
  })

  it('fails db:verify on open definer functions, destructive table grants and blocked policies', () => {
    const sql = smoke()
    expect(sql).toContain("has_function_privilege('anon', p.oid, 'EXECUTE')")
    expect(sql).toContain("has_function_privilege('authenticated', p.oid, 'EXECUTE')")
    expect(sql).toContain('SECURITY DEFINER functions executable by anon outside the allowlist')
    expect(sql).toContain('SECURITY DEFINER functions executable by authenticated outside the allowlist')
    expect(sql).toContain('allowlisted functions missing or not executable by their role')
    expect(sql).toContain('anon/authenticated hold DELETE outside the allowlist')
    expect(sql).toContain("(values ('TRUNCATE'), ('REFERENCES'), ('TRIGGER'))")
    expect(sql).toContain('anon/authenticated hold TRUNCATE/REFERENCES/TRIGGER on public relations')
    expect(sql).toContain('policies call functions their roles cannot execute')
    expect(sql).toContain('a new function starts without EXECUTE for PUBLIC, anon and authenticated')
    expect(sql).toContain('a new table starts without TRUNCATE, REFERENCES and TRIGGER for anon and authenticated')
  })

  it('reads each function as its signature: schema, name and input argument types', () => {
    const signatures = (sql: string) => functionStatements(sql).flatMap(({ functions }) => functions.map(signatureOf))
    // Argument names, defaults (commas and parentheses in quotes included), OUT arguments, typmods
    // and type aliases do not change it.
    expect(signatures(`create or replace function "public"."f"(
      p_at timestamp(3) with time zone default now(), p_note text default 'a, (b', out p_total bigint,
      variadic p_keys character varying(20)[]) returns record language sql as $$ select 1 $$;`))
      .toEqual(['public.f(timestamp with time zone, text, character varying[])'])
    expect(signatures('grant execute on function public.f(timestamptz, text, varchar[]), public.g to authenticated;'))
      .toEqual(['public.f(timestamp with time zone, text, character varying[])', 'public.g'])
    expect(signatures('drop function if exists public.f(in p_n int4, numeric(10, 2), bool) cascade;'))
      .toEqual(['public.f(integer, numeric, boolean)'])
    expect(signatures('alter function public.f(int)\n  rename to f_old;')).toEqual(['public.f(integer)'])
    // The migrations spell one signature in several ways, and each spelling reaches the same entry:
    // 0135 grants `league_invite_send(text,text)`, 0101 creates `prune_multiplayer_rooms(p_now
    // timestamptz)` and grants it with `(timestamptz)`.
    const { existing, holds } = replayMigrations(migrationFiles())
    expect(existing).toContain('public.league_invite_send(text, text)')
    expect(holds('public.league_invite_send(text,text)', 'authenticated')).toBe(true)
    expect(existing).toContain('public.prune_multiplayer_rooms(timestamp with time zone)')
    expect(holds('public.prune_multiplayer_rooms(timestamptz)', 'service_role')).toBe(true)
  })

  it('allowlists only functions the migrations leave explicitly granted to anon', () => {
    const { holds } = replayMigrations(migrationFiles())
    const entries = allowlist('grant_allowlist_anon_definer')
    expect(entries).toHaveLength(28)
    for (const { name, signature } of entries) {
      expect(revokedFromAnon).not.toContain(name)
      expect(holds(signature, 'anon'), `${signature} needs an explicit anon grant`).toBe(true)
    }
  })

  it('allowlists only functions the migrations leave explicitly granted to authenticated', () => {
    const { holds } = replayMigrations(migrationFiles())
    const entries = allowlist('grant_allowlist_authenticated_definer')
    expect(entries).toHaveLength(86)
    for (const { name, signature } of entries) {
      expect(revokedFromAuthenticated).not.toContain(name)
      expect(holds(signature, 'authenticated'), `${signature} needs an explicit authenticated grant`).toBe(true)
    }
    // The parser reads multi-function grants, and a grant to another role does not count.
    expect(holds('public.league_invite_dismiss(uuid)', 'authenticated')).toBe(true)
    expect(holds('public.league_invite_dismiss(uuid)', 'anon')).toBe(false)
    expect(holds('public.prune_multiplayer_rooms(timestamptz)', 'authenticated')).toBe(false)
    // A revoke from the role takes the grant away (0170 revoked these from anon).
    expect(holds('public.multiplayer_my_medals()', 'authenticated')).toBe(true)
    expect(holds('public.multiplayer_my_medals()', 'anon')).toBe(false)
  })

  it('grants every function that src/ calls to authenticated (referral_begin_signup to anon)', () => {
    const { names, variableCalls, problems } = clientRpcs(sourceFiles())
    expect(problems).toEqual([])
    expect([...variableCalls].sort()).toEqual(rpcWrappers.map(({ file }) => file).sort())
    // Literal calls and each wrapper reach the list.
    expect(names).toEqual(expect.arrayContaining([
      'share_link', ...anonOnlyClientRpcs, 'claim_weekend_league_notice', 'multiplayer_league_join', 'multiplayer_goals_ranking',
    ]))
    expect(clientRpcsWithoutGrant(migrationFiles(), names)).toEqual([])

    // A new `.rpc(<variable>)` call site, or a wrapper call without a literal name, is not readable.
    expect(clientRpcs([{ path: 'src/new.ts', code: 'await supabase.rpc(fn, args)' }]).variableCalls).toEqual(['src/new.ts'])
    expect(clientRpcs([{ path: 'src/new.ts', code: 'leagueAction(kind, { p_key: key.trim() })' }]).problems)
      .toContain('leagueAction(kind, { p_key: key.trim() }) needs the function name as a string literal')

    const kept = migration('0100_kept.sql',
      'create function public.kept() returns int language sql as $$ select 1 $$;',
      'grant execute on function public.kept() to anon, authenticated;')
    const fresh = 'create function public.fresh() returns int language sql as $$ select 1 $$;'
    // A new client function with only `revoke all ... from public` ships closed.
    expect(clientRpcsWithoutGrant([kept, migration('0172_new.sql', fresh, 'revoke all on function public.fresh() from public;')], ['kept', 'fresh']))
      .toEqual(['public.fresh(): no grant execute to authenticated'])
    expect(clientRpcsWithoutGrant([kept, migration('0172_new.sql', fresh, 'grant execute on function public.fresh() to anon;')], ['fresh']))
      .toEqual(['public.fresh(): no grant execute to authenticated'])
    expect(clientRpcsWithoutGrant([kept, migration('0172_new.sql', fresh, 'grant execute on function public.fresh() to authenticated;')], ['kept', 'fresh']))
      .toEqual([])
    // A new signature starts closed even though an older migration granted the old one.
    expect(clientRpcsWithoutGrant([kept, migration('0172_signature.sql',
      'drop function public.kept();',
      'create function public.kept(p int) returns int language sql as $$ select p $$;',
      'revoke all on function public.kept(int) from public;')], ['kept']))
      .toEqual(['public.kept(integer): no grant execute to authenticated'])
    // So does a new overload: `create or replace` with other argument types adds a function, which
    // the client reaches by the name it already calls.
    const overload = 'create or replace function public.kept(p int) returns int language sql as $$ select p $$;'
    expect(clientRpcsWithoutGrant([kept, migration('0172_overload.sql', overload, 'revoke all on function public.kept(int) from public;')], ['kept']))
      .toEqual(['public.kept(integer): no grant execute to authenticated'])
    expect(clientRpcsWithoutGrant([kept, migration('0172_overload.sql', overload, 'grant execute on function public.kept(integer) to authenticated;')], ['kept']))
      .toEqual([])
    // `create or replace` keeps the grant, and a later revoke from authenticated takes it away.
    expect(clientRpcsWithoutGrant([kept, migration('0172_body.sql',
      'create or replace function public.kept() returns int language sql as $$ select 2 $$;')], ['kept']))
      .toEqual([])
    expect(clientRpcsWithoutGrant([kept, migration('0172_revoke.sql',
      'revoke execute on function public.kept() from anon, authenticated;')], ['kept']))
      .toEqual(['public.kept(): no grant execute to authenticated'])
    // A rename takes the grant along: the old name is gone.
    expect(clientRpcsWithoutGrant([kept, migration('0172_rename.sql', 'alter function public.kept() rename to kept_old;')], ['kept', 'kept_old']))
      .toEqual(['public.kept: no migration creates it'])
    expect(clientRpcsWithoutGrant([kept], ['gone'])).toEqual(['public.gone: no migration creates it'])
    // The anon-only exception still needs its anon grant, and leaves the list once authenticated has one.
    const referral = (acl: string) => migration('0137_referrals.sql',
      'create function public.referral_begin_signup() returns int language sql as $$ select 1 $$;', acl)
    expect(clientRpcsWithoutGrant([referral('grant execute on function public.referral_begin_signup() to anon;')], anonOnlyClientRpcs))
      .toEqual([])
    expect(clientRpcsWithoutGrant([referral('revoke all on function public.referral_begin_signup() from public;')], anonOnlyClientRpcs))
      .toEqual(['public.referral_begin_signup(): no grant execute to anon'])
    expect(clientRpcsWithoutGrant([referral('grant execute on function public.referral_begin_signup() to anon, authenticated;')], anonOnlyClientRpcs))
      .toEqual(['public.referral_begin_signup(): granted to authenticated, drop it from anonOnlyClientRpcs'])
  })

  it('needs a schema and a grant or revoke next to every function a migration from 0171 on creates or re-creates', () => {
    expect(functionsWithoutAclDecision(migrationFiles())).toEqual([])

    const existing = { name: '0100_existing.sql', sql: 'create function public.kept() returns int language sql as $$ select 1 $$;' }
    const fresh = 'create function public.fresh() returns int language sql as $$ select 1 $$;'
    expect(functionsWithoutAclDecision([existing, { name: '0172_new.sql', sql: fresh }]))
      .toEqual(['0172_new.sql: public.fresh()'])
    expect(functionsWithoutAclDecision([existing, {
      name: '0172_new.sql',
      sql: `${fresh}\ngrant execute on function public.fresh() to authenticated;`,
    }])).toEqual([])
    expect(functionsWithoutAclDecision([existing, {
      name: '0172_body.sql',
      sql: 'create or replace function public.kept() returns int language sql as $$ select 2 $$;',
    }])).toEqual([])
    expect(functionsWithoutAclDecision([existing, {
      name: '0172_signature.sql',
      sql: 'drop function public.kept();\ncreate function public.kept(p int) returns int language sql as $$ select p $$;',
    }])).toEqual(['0172_signature.sql: public.kept(integer)'])
    // A grant before the drop lands on the old function, not on the one created after it.
    expect(functionsWithoutAclDecision([existing, {
      name: '0172_regrant.sql',
      sql: 'grant execute on function public.kept() to authenticated;\ndrop function public.kept();\ncreate function public.kept() returns int language sql as $$ select 2 $$;',
    }])).toEqual(['0172_regrant.sql: public.kept()'])
    // `create or replace` with other argument types adds an overload, a new function: it needs a
    // grant or revoke of its own, and one on the old signature does not count. Any spelling of the
    // signature does.
    expect(functionsWithoutAclDecision([existing, {
      name: '0172_overload.sql',
      sql: 'create or replace function public.kept(p int) returns int language sql as $$ select p $$;\ngrant execute on function public.kept() to authenticated;',
    }])).toEqual(['0172_overload.sql: public.kept(integer)'])
    expect(functionsWithoutAclDecision([existing, {
      name: '0172_overload.sql',
      sql: 'create or replace function public.kept(p_n integer default 1) returns int language sql as $$ select p_n $$;\nrevoke all on function public.kept(int4) from public;',
    }])).toEqual([])
    // A rename takes the ACL along, so the function that takes the old name back is new.
    expect(functionsWithoutAclDecision([existing, {
      name: '0172_rename.sql',
      sql: 'alter function public.kept() rename to kept_old;\ncreate or replace function public.kept() returns int language sql as $$ select 2 $$;',
    }])).toEqual(['0172_rename.sql: public.kept()'])

    // A bare name lands wherever the search_path points, so it fails even with its grant.
    expect(functionsWithoutAclDecision([existing, {
      name: '0172_bare.sql',
      sql: 'create function fresh() returns int language sql as $$ select 1 $$;\ngrant execute on function fresh() to authenticated;',
    }])).toEqual(['0172_bare.sql: fresh without a schema, write public.fresh'])
    expect(functionsWithoutAclDecision([existing, {
      name: '0172_bare_drop.sql',
      sql: 'drop function kept();\ncreate or replace function public.kept(p int) returns int language sql as $$ select p $$;',
    }])).toEqual(['0172_bare_drop.sql: kept without a schema, write public.kept', '0172_bare_drop.sql: public.kept(integer)'])
    // Quoted identifiers, as `supabase db diff` writes them, and a drop without an argument list.
    const quoted = 'create or replace function "public"."fresh"() returns int language sql as $$ select 1 $$;'
    expect(functionsWithoutAclDecision([existing, { name: '0172_quoted.sql', sql: quoted }]))
      .toEqual(['0172_quoted.sql: public.fresh()'])
    expect(functionsWithoutAclDecision([existing, {
      name: '0172_quoted.sql',
      sql: `${quoted}\ngrant execute on function "public"."fresh"() to "authenticated";`,
    }])).toEqual([])
    expect(functionsWithoutAclDecision([existing, {
      name: '0172_signature.sql',
      sql: 'drop function if exists public.kept;\ncreate function public.kept(p int) returns int language sql as $$ select p $$;',
    }])).toEqual(['0172_signature.sql: public.kept(integer)'])
  })
})
