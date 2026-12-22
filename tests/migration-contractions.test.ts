import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  addedMigrations,
  contractMarkers,
  findContractions,
  migrationContractionError,
  sqlCode,
} from '../scripts/migrationContractions.mjs'

// A rollback runs the previous code on the database the migrations left, so db:verify refuses a new
// migration that removes or reshapes what that code reads, unless a contract marker cites the
// expansion and the pull request in production that stopped using the old object.

const root = resolve(import.meta.dirname, '..')
const migrationsDir = resolve(root, 'supabase/migrations')
const repoMigrations = readdirSync(migrationsDir, { withFileTypes: true })
  .filter(entry => entry.isFile() && entry.name.endsWith('.sql'))
  .map(entry => ({ name: entry.name, sql: readFileSync(resolve(migrationsDir, entry.name), 'utf8') }))
const baseline = new Set<string>(JSON.parse(readFileSync(resolve(root, 'scripts/migration-contraction-baseline.json'), 'utf8')) as string[])

const kinds = (sql: string) => findContractions(sql).map(({ kind, object }) => `${kind} ${object}`)
const marker = '-- contract: expand=0100_add_display_name.sql unused-since=#140'
const expand = { name: '0100_add_display_name.sql', sql: 'alter table public.profiles add column display_name text;\n' }

describe('contractions', () => {
  it('finds every kind the rule names', () => {
    expect(kinds([
      'alter table public.profiles drop column legacy_name;',
      'alter table public.profiles drop if exists old_a, drop column old_b cascade;',
      'drop table if exists public.old_rooms, public.old_seats;',
      'drop function public.claim(uuid, text);',
      'alter table public.profiles rename column nick to nickname;',
      'alter table public.rooms rename to mp_rooms;',
      'alter table public.profiles alter column score type bigint;',
      'alter table public.profiles alter column score set data type numeric using score::numeric;',
      'alter type public.tier rename value \'gold\' to \'ouro\';',
      'alter table public.profiles alter column country set not null;',
      'alter table public.profiles add column region text not null;',
      'alter function public.claim(uuid) rename to claim_v1;',
      'drop view public.ranking_view;',
    ].join('\n'))).toEqual([
      'drop column profiles.legacy_name',
      'drop column profiles.old_a',
      'drop column profiles.old_b',
      'drop table old_rooms',
      'drop table old_seats',
      'drop function claim(uuid, text)',
      'rename column profiles.nick',
      'rename table rooms',
      'change column type profiles.score',
      'change column type profiles.score',
      'alter type (rename) tier',
      'set not null without default profiles.country',
      'add not null column without default profiles.region',
      'rename function claim',
      'drop view ranking_view',
    ])
  })

  it('reads a new argument list of an RPC as a change of its signature', () => {
    expect(kinds([
      'drop function if exists public.ranking(text, integer);',
      'create or replace function public.ranking(p_scope text, p_limit integer, p_after uuid default null)',
      'returns setof jsonb language sql as $$ select 1 $$;',
    ].join('\n'))).toEqual(['change the arguments of function ranking(text, integer)'])
  })

  it('lets a function be dropped and created again with the same arguments', () => {
    expect(kinds([
      'drop function if exists public.ranking(text, int4, timestamptz);',
      'create function public.ranking(in p_scope text, p_limit integer = 10, p_at timestamp with time zone default now(), out total bigint)',
      'returns bigint language sql as $$ select 1 $$;',
    ].join('\n'))).toEqual([])
  })

  it('lets a function be renamed and wrapped by a new one with the old name and arguments', () => {
    const wrap = 'create or replace function public.claim(p_room uuid, p_seat int4) returns integer language sql as $$ select 1 $$;'
    expect(kinds([
      'alter function public.claim(uuid, integer) rename to claim_impl;',
      wrap,
    ].join('\n'))).toEqual([])
    expect(kinds(`alter function public.claim(uuid, int) rename to claim_impl; ${wrap}`)).toEqual([])
    // The pattern of 0101 and 0105: the rename is guarded in a DO block, the wrapper comes after it.
    expect(kinds([
      'do $$',
      'begin',
      '  if to_regprocedure(\'public.claim(uuid, integer)\') is not null then',
      '    alter function public.claim(uuid, integer)',
      '      rename to claim_impl;',
      '  end if;',
      'end;',
      '$$;',
      wrap,
    ].join('\n'))).toEqual([])
    const previousReturns = new Map([['claim(uuid,integer)', 'integer']])
    expect(findContractions(`alter function public.claim(uuid, integer) rename to claim_impl;\n${wrap}`, { previousReturns })).toEqual([])
    expect(findContractions(`alter function public.claim(uuid, integer) rename to claim_impl;\n${wrap}`, {
      previousReturns: new Map([['claim(uuid,integer)', 'table(points bigint)']]),
    })).toEqual([{ kind: 'change the return type of function', object: 'claim(uuid, integer)', line: 1 }])
  })

  it('still counts a rename the migration does not wrap with the same arguments', () => {
    const rename = 'alter function public.claim(uuid, integer) rename to claim_impl;'
    expect(kinds(rename)).toEqual(['rename function claim'])
    expect(kinds(`${rename}\ncreate function public.claim(p_room uuid) returns integer language sql as $$ select 1 $$;`))
      .toEqual(['rename function claim'])
    expect(kinds(`${rename}\ncreate function public.claim_v2(p_room uuid, p_seat integer) returns integer language sql as $$ select 1 $$;`))
      .toEqual(['rename function claim'])
    // A function created before the rename is the one renamed away.
    expect(kinds(`create or replace function public.claim(p_room uuid, p_seat integer) returns integer language sql as $$ select 1 $$; ${rename}`))
      .toEqual(['rename function claim'])
    // Without an argument list the renamed signature is unknown.
    expect(kinds('alter function public.claim rename to claim_impl;\ncreate function public.claim() returns integer language sql as $$ select 1 $$;'))
      .toEqual(['rename function claim'])
    expect(kinds('alter function public.claim(uuid, integer) set schema private;\ncreate function public.claim(a uuid, b integer) returns integer language sql as $$ select 1 $$;'))
      .toEqual(['move function claim'])
  })

  it('reads nothing as a contraction that keeps the old shape working', () => {
    expect(kinds([
      'alter table public.profiles add column display_name text;',
      'alter table public.profiles add column region text not null default \'BR\';',
      'alter table public.profiles add column slug text generated always as (lower(nick)) stored not null;',
      'alter table public.profiles drop constraint profiles_nick_check;',
      'alter table public.profiles alter column nick drop not null;',
      'alter table public.profiles alter column nick drop default;',
      'alter table public.profiles alter column country set default \'BR\';',
      'alter table public.profiles alter column country set not null;',
      'alter table public.profiles rename constraint a to b;',
      'alter type public.tier add value \'platinum\';',
      'drop index if exists profiles_nick_idx;',
      'drop policy if exists "read own" on public.profiles;',
      'drop trigger if exists t on public.profiles;',
      'create or replace view public.ranking_view as select 1;',
    ].join('\n'))).toEqual([])
  })

  it('ignores what the migration itself creates', () => {
    expect(kinds([
      'create temp table backfill_ids (id uuid not null);',
      'alter table backfill_ids add column done boolean not null;',
      'drop table backfill_ids;',
      'drop view if exists public.board;',
      'create view public.board as select 1;',
    ].join('\n'))).toEqual([])
  })

  it('ignores comments, strings and function bodies', () => {
    const sql = [
      '-- alter table public.profiles drop column nick;',
      '/* drop table public.rooms; /* nested */ still a comment */',
      'select \'drop table public.rooms;\';',
      'create function public.f() returns void language plpgsql as $body$',
      'begin',
      '  execute \'alter table public.profiles drop column nick\';',
      '  drop table if exists scratch;',
      'end $body$;',
      'drop table public."Old_Rooms";',
    ].join('\n')
    expect(findContractions(sql)).toEqual([{ kind: 'drop table', object: 'old_rooms', line: 9 }])
    expect(sqlCode('a -- b\nc').split('\n')).toEqual(['a     ', 'c'])
  })

  it('checks the body of a DO block, which runs with the migration', () => {
    const sql = [
      'do $$',
      'begin',
      '  if exists (select 1 from information_schema.columns where column_name = \'nick\') then',
      '    alter table public.profiles rename column nick to nickname;',
      '  end if;',
      'end;',
      '$$;',
      'do language plpgsql $guard$ declare n int; begin',
      '  if n is null then alter table public.profiles drop column legacy_name; else drop table public.rooms; end if;',
      'exception when others then null;',
      'end $guard$;',
    ].join('\n')
    expect(findContractions(sql)).toEqual([
      { kind: 'rename column', object: 'profiles.nick', line: 4 },
      { kind: 'drop column', object: 'profiles.legacy_name', line: 9 },
      { kind: 'drop table', object: 'rooms', line: 9 },
    ])
    // A function body inside a DO block and a string no EXECUTE runs: they stay blank.
    expect(kinds([
      'do $$ begin',
      '  raise notice \'alter table public.profiles drop column nick\';',
      '  create function public.f() returns void language sql as $f$ drop table public.rooms $f$;',
      'end $$;',
    ].join('\n'))).toEqual([])
  })

  describe('in the SQL text an EXECUTE of a DO block runs', () => {
    const inDo = (body: string) => kinds(`do $do$ begin\n${body}\nend $do$;`)

    it('reads a string of each kind', () => {
      expect(inDo("execute 'alter table public.profiles drop column nick';")).toEqual(['drop column profiles.nick'])
      expect(inDo('execute $sql$ drop table public.rooms $sql$;')).toEqual(['drop table rooms'])
      expect(inDo("execute E'drop table\\npublic.\"it\\'s\"';")).toEqual(['drop table it_s'])
      expect(inDo("execute 'comment on table a is ''; drop table x;''; drop table b';")).toEqual(['drop table b'])
      expect(inDo("EXECUTE('drop table rooms');")).toEqual(['drop table rooms'])
    })

    it('reads format(), with the names it knows and a mark for the ones it does not', () => {
      expect(inDo("execute format('alter table public.%I drop column %I', 'profiles', 'nick');")).toEqual(['drop column profiles.nick'])
      expect(inDo("execute pg_catalog.format('alter table %2$I.%1$I rename to %3$s', 'rooms', 'public', 'old');")).toEqual(['rename table rooms'])
      expect(inDo("execute format('drop table public.%I', v_table);")).toEqual(['drop table <v_table>'])
      expect(inDo("execute format('drop function %s', r.oid::regprocedure);")).toEqual(['drop function <r_oid__regprocedure>(…)'])
      expect(inDo("execute format('alter table profiles add column a text default %L, drop column b', 'x, drop column c');"))
        .toEqual(['drop column profiles.b'])
      expect(inDo("execute format('select ''%%I''; drop table %I', 'rooms');")).toEqual(['drop table rooms'])
      expect(inDo("execute format('drop table \"%s\"', v_table);")).toEqual(['drop table <v_table>'])
    })

    it('keeps a name %I or quote_ident() quotes apart from the unquoted one', () => {
      expect(inDo("create table rooms (id int); execute format('drop table %I', 'Rooms');")).toEqual(['drop table rooms'])
      expect(inDo("create table rooms (id int); execute 'drop table ' || quote_ident('Rooms');")).toEqual(['drop table rooms'])
      expect(inDo("create table \"Rooms\" (id int); execute format('drop table %I', 'Rooms');")).toEqual([])
    })

    it('reads a concatenation', () => {
      expect(inDo("execute 'alter table ' || quote_ident('profiles') || ' drop column ' || quote_ident(v_column);"))
        .toEqual(['drop column profiles.<v_column>'])
      expect(inDo("execute 'drop table ' /* || ; */ || v_schema || '.' || (v_table || '_old')::text; -- gone"))
        .toEqual(['drop table <v_schema>.<v_table>_old'])
      expect(inDo("execute concat('drop ', 'table ', 'rooms');")).toEqual(['drop table rooms'])
    })

    it('stops at USING, INTO and LOOP, and goes on with the statement after it', () => {
      expect(inDo("execute 'drop table a' using v_id; drop table b;")).toEqual(['drop table a', 'drop table b'])
      expect(inDo("execute 'select 1' into v_n; alter table c drop column d;")).toEqual(['drop column c.d'])
      expect(inDo("for r in execute 'select 1' loop drop table e; end loop;")).toEqual(['drop table e'])
    })

    it('gives the line of the EXECUTE and keeps the lines after it', () => {
      expect(findContractions([
        'do $$', 'begin', "  if true then execute format('", '    drop table %I', "  ', v_table);", '  end if;',
        '  drop table rooms;', 'end $$;', 'drop table seats;',
      ].join('\n'))).toEqual([
        { kind: 'drop table', object: '<v_table>', line: 3 },
        { kind: 'drop table', object: 'rooms', line: 7 },
        { kind: 'drop table', object: 'seats', line: 9 },
      ])
    })

    it('reports nothing that keeps the old shape working', () => {
      expect(inDo([
        "execute format('alter table public.%I enable row level security', v_table);",
        "execute format('alter table public.%I drop constraint %I', v_table, v_constraint);",
        "execute format('alter publication supabase_realtime drop table public.%I', v_table);",
        "execute replace(definition, 'drop table a', 'drop table b');",
        "execute 'create temp table scratch (id int)'; execute 'drop table scratch';",
        "execute format('create table %I (id int)', v_new); execute format('drop table %I', v_new);",
        "execute $f$ create function public.f() returns void language sql as $$ drop table rooms $$ $f$;",
        'grant execute on function public.f() to service_role;',
        'create trigger t after insert on rooms for each row execute function public.f();',
      ].join('\n'))).toEqual([])
      // Text no DO block runs stays blank.
      expect(kinds("create function public.g() returns void language plpgsql as $$ begin execute 'drop table rooms'; end $$;")).toEqual([])
    })

    it('knows a function an EXECUTE creates again, and what it returns', () => {
      const recreate = 'drop function public.board(integer);\n'
        + "do $do$ begin execute $f$ create function public.board(p_limit int) returns integer language sql as $$ select 1 $$ $f$; end $do$;"
      expect(kinds(recreate)).toEqual([])
      expect(findContractions(recreate, { previousReturns: new Map([['board(integer)', 'bigint']]) }))
        .toEqual([{ kind: 'change the return type of function', object: 'board(integer)', line: 1 }])
    })

    it('makes db:verify refuse the migration without a marker', () => {
      const migration = {
        name: '0101_drop_nick.sql',
        sql: "do $$ begin execute format('alter table public.%I drop column nick', 'profiles'); end $$;\n",
      }
      const error = (sql: string) => migrationContractionError({
        migrations: [expand, { ...migration, sql }], baseline: new Set([expand.name]), added: new Set([migration.name]),
      })
      expect(error(migration.sql)).toContain('0101_drop_nick.sql:1 drop column profiles.nick')
      expect(error(`${marker}\n${migration.sql}`)).toBeNull()
    })
  })

  it('reads quoted names with a schema like unquoted ones', () => {
    expect(kinds('alter table "public"."Profiles" drop column "Nick";')).toEqual(['drop column profiles.nick'])
    expect(kinds('alter table "public".profiles drop column nick;')).toEqual(['drop column profiles.nick'])
    expect(kinds('create table "public"."Foo" (id int);\ndrop table "public"."Foo";')).toEqual([])
    // A doubled quote is one quote of the name, not its end, and a ; in a name ends no statement.
    expect(kinds('drop table "public"."a""b";')).toEqual(['drop table a_b'])
    expect(kinds('drop table "a"";drop table b";')).toEqual(['drop table a__drop_table_b'])
    expect(findContractions('select 1;\nalter table "public"."Profiles"\n  drop column "Nick";')).toEqual([
      { kind: 'drop column', object: 'profiles.nick', line: 2 },
    ])
  })

  it('keeps a quoted name with a character an unquoted name cannot hold apart from every other name', () => {
    // "a-b" and a_b are two tables: creating one and dropping the other still drops a table.
    expect(kinds('create table "a-b" (id int);\ndrop table a_b;')).toEqual(['drop table a_b'])
    expect(kinds('create table a_b (id int);\ndrop table "a-b";')).toEqual(['drop table a_b'])
    expect(kinds('create table "a-b" (id int);\ndrop table "a;b";')).toEqual(['drop table a_b'])
    expect(kinds('create table "a b" (id int);\ndrop table "a-b";')).toEqual(['drop table a_b'])
    expect(kinds('create table "a-b" (id int);\ndrop table "a-b";')).toEqual([])
    expect(kinds('create table "public"."My Table" (id int);\ndrop table "My Table";')).toEqual([])
    expect(kinds('alter table "a-b" drop column "x-y", drop column x_y;')).toEqual(['drop column a_b.x_y', 'drop column a_b.x_y'])
    expect(kinds('alter table "a-b" rename column "old name" to "new name";')).toEqual(['rename column a_b.old_name'])
  })

  it('keeps a quoted name with a capital letter apart from the unquoted name, which PostgreSQL folds to lower case', () => {
    // "Rooms" and rooms are two tables: creating one and dropping the other still drops a table.
    expect(kinds('create table "Rooms" (id int);\ndrop table rooms;')).toEqual(['drop table rooms'])
    expect(kinds('create table rooms (id int);\ndrop table "Rooms";')).toEqual(['drop table rooms'])
    expect(kinds('create table Rooms (id int);\ndrop table "Rooms";')).toEqual(['drop table rooms'])
    expect(kinds('create table "Rooms" (id int);\ndrop table "ROOMS";')).toEqual(['drop table rooms'])
    expect(kinds('create table "public"."Rooms" (id int);\ndrop table public.rooms;')).toEqual(['drop table rooms'])
    // The same name, as written, is the same table; an unquoted name in capitals is the lower-case one.
    expect(kinds('create table "Rooms" (id int);\ndrop table "Rooms";')).toEqual([])
    expect(kinds('create table "rooms" (id int);\ndrop table ROOMS;')).toEqual([])
    expect(kinds('create table "public"."Rooms" (id int);\ndrop table "Rooms";')).toEqual([])
    expect(kinds('create view "Totals" as select 1;\ndrop view totals;')).toEqual(['drop view totals'])
    expect(kinds('create view "Totals" as select 1;\ndrop view "Totals";')).toEqual([])
  })

  it('reads a quoted name written right against a keyword', () => {
    expect(kinds('drop table"Rooms";')).toEqual(['drop table rooms'])
    expect(kinds('alter table"public"."Profiles"drop column"Nick";')).toEqual(['drop column profiles.nick'])
    expect(findContractions('select 1;\ndrop table"Rooms";')).toEqual([{ kind: 'drop table', object: 'rooms', line: 2 }])
  })

  it('counts a dropped schema, sequence or domain the migration did not create', () => {
    expect(kinds('drop schema legacy cascade;\ndrop sequence if exists public.ticket_seq;\ndrop domain public.email;')).toEqual([
      'drop schema legacy',
      'drop sequence ticket_seq',
      'drop domain email',
    ])
    expect(kinds([
      'create schema if not exists scratch;', 'drop schema scratch cascade;',
      'create sequence public.tmp_seq;', 'drop sequence public.tmp_seq;',
      'create domain public.tmp_email as text;', 'drop domain public.tmp_email;',
    ].join('\n'))).toEqual([])
  })

  it('counts a new RETURNS that breaks the callers of a function dropped and created again', () => {
    const recreate = (returns: string) => [
      'drop function if exists public.board(integer);',
      `create function public.board(p_limit int) returns ${returns} language sql as $$ select 1 $$;`,
    ].join('\n')
    const previousReturns = new Map([['board(integer)', 'table(user_id uuid,points bigint)']])
    expect(kinds(recreate('table(user_id uuid, points integer)'))).toEqual([])
    expect(findContractions(recreate('table(user_id uuid, points integer)'), { previousReturns }).map(({ kind, object }) => `${kind} ${object}`))
      .toEqual(['change the return type of function board(integer)'])
    expect(findContractions(recreate('setof jsonb'), { previousReturns })).toHaveLength(1)
    expect(findContractions(recreate('table(user_id uuid)'), { previousReturns })).toHaveLength(1)
    // A new column keeps the old callers working.
    expect(findContractions(recreate('table (user_id uuid, points int8, rank int)'), { previousReturns })).toEqual([])
    expect(findContractions(recreate('int'), { previousReturns: new Map([['board(integer)', 'integer']]) })).toEqual([])
  })

  it('gives the line where the statement starts', () => {
    expect(findContractions('select 1;\n\n  alter table public.profiles\n    drop column nick;\n')).toEqual([
      { kind: 'drop column', object: 'profiles.nick', line: 3 },
    ])
  })
})

describe('contract markers', () => {
  it('reads the expand migration and the pull request', () => {
    expect(contractMarkers(`select 1;\n${marker}\n`)).toEqual([
      { line: 2, expand: '0100_add_display_name.sql', unusedSince: '#140', problem: null },
    ])
    expect(contractMarkers('--contract: unused-since=https://github.com/pedr0v/38-0/pull/140 expand=0100_a.sql')[0]?.problem).toBeNull()
  })

  it('reads only a marker on its own line at the top level', () => {
    const line = '-- contract: expand=0100_a.sql unused-since=#140'
    expect(contractMarkers([
      `select '\n${line}\n';`,
      `create function public.f() returns void language sql as $$\n${line}\n$$;`,
      `do $$ begin\n${line}\nend $$;`,
      `/*\n${line}\n*/`,
      `select 1; ${line}`,
      `  ${line}`,
    ].join('\n')).map(({ line: at }) => at)).toEqual([14])
  })

  it('names what a marker misses', () => {
    expect(contractMarkers('-- contract: expand=0100_a.sql')[0]?.problem).toMatch(/no unused-since=/)
    expect(contractMarkers('-- contract: unused-since=#1')[0]?.problem).toMatch(/no expand=/)
    expect(contractMarkers('-- contract: expand=0100_a.sql unused-since=soon')[0]?.problem).toMatch(/not #<number>/)
  })
})

describe('db:verify refusal of contractions', () => {
  const contraction = { name: '0101_drop_nick.sql', sql: 'alter table public.profiles drop column nick;\n' }

  it('refuses a contraction without a marker and teaches the three steps', () => {
    const error = migrationContractionError({ migrations: [expand, contraction], baseline: new Set([expand.name]), added: new Set() })
    expect(error).toContain('0101_drop_nick.sql contracts the schema without a contract marker:\n  0101_drop_nick.sql:1 drop column profiles.nick')
    expect(error).toContain('1. Expand:')
    expect(error).toContain('2. Migrate:')
    expect(error).toContain('3. Contract: only then')
    expect(error).toContain('-- contract: expand=<the expand migration>.sql unused-since=#<the pull request in production that stopped using it>')
  })

  it('accepts a contraction whose marker cites an earlier expansion and a pull request', () => {
    const marked = { ...contraction, sql: `${marker}\n${contraction.sql}` }
    expect(migrationContractionError({ migrations: [expand, marked], baseline: new Set([expand.name]), added: new Set([marked.name]) })).toBeNull()
  })

  it('refuses a marker whose expansion is missing, later or added by the same change', () => {
    const marked = (expandName: string) => ({ ...contraction, sql: `-- contract: expand=${expandName} unused-since=#140\n${contraction.sql}` })
    expect(migrationContractionError({ migrations: [marked('0099_gone.sql')], baseline: new Set(), added: null }))
      .toContain('0101_drop_nick.sql:1 cites expand=0099_gone.sql, which is not a file of supabase/migrations.')
    const later = { name: '0102_later.sql', sql: 'select 1;\n' }
    expect(migrationContractionError({ migrations: [later, marked(later.name)], baseline: new Set(), added: null }))
      .toContain('which does not come before 0101_drop_nick.sql')
    expect(migrationContractionError({ migrations: [expand, marked(expand.name)], baseline: new Set(), added: new Set([expand.name, contraction.name]) }))
      .toContain('which this same change adds')
  })

  it('refuses a malformed marker even with nothing to contract', () => {
    const migration = { name: '0101_note.sql', sql: '-- contract: expand=0100_add_display_name.sql\nselect 1;\n' }
    expect(migrationContractionError({ migrations: [expand, migration], baseline: new Set(), added: null }))
      .toContain('0101_note.sql:1 has a contract marker that names no expand= migration or no unused-since= pull request')
  })

  it('compares a new RETURNS with the one the earlier migrations gave the function', () => {
    const create = (name: string, returns: string) => ({
      name,
      sql: `drop function if exists public.board(integer);\ncreate function public.board(p_limit int) returns ${returns} language sql as $$ select 1 $$;\n`,
    })
    const first = create('0100_board.sql', 'table(user_id uuid, points bigint)')
    expect(migrationContractionError({ migrations: [first, create('0101_board.sql', 'table(user_id uuid, points bigint, rank int)')], baseline: new Set([first.name]), added: null })).toBeNull()
    expect(migrationContractionError({ migrations: [first, create('0101_board.sql', 'table(user_id uuid)')], baseline: new Set([first.name]), added: null }))
      .toContain('0101_board.sql:1 change the return type of function board(integer)')
  })

  it('never checks a migration of the baseline', () => {
    expect(migrationContractionError({ migrations: [contraction], baseline: new Set([contraction.name]), added: null })).toBeNull()
  })
})

describe('the baseline', () => {
  it('holds the migrations that predate the rule, up to 0266, and passes the repository', () => {
    expect(baseline.size).toBe(254)
    expect([...baseline].every(name => Number(name.slice(0, 4)) <= 266 && name.length > 5)).toBe(true)
    expect([...baseline].every(name => repoMigrations.some(migration => migration.name === name))).toBe(true)
    expect(migrationContractionError({ migrations: repoMigrations, baseline, added: null })).toBeNull()
  })

  it('holds migrations the check would refuse today, so a new one like them fails', () => {
    const old = repoMigrations.find(migration => migration.name === '0165_drop_dead_multiplayer_functions.sql')
    expect(old && kinds(old.sql)).toEqual([
      'drop function multiplayer_result_category(boolean, boolean)',
      'drop function reserve_multiplayer_daily_attempt(text, date, uuid, uuid)',
    ])
    const guarded = repoMigrations.find(migration => migration.name === '0118_membership_downgrade.sql')
    expect(guarded && kinds(guarded.sql)).toEqual(['rename column profiles.pending_upgrade_subscription_id'])
    const copy = { name: '9999_copy.sql', sql: old?.sql ?? '' }
    expect(migrationContractionError({ migrations: [...repoMigrations, copy], baseline, added: null }))
      .toContain('9999_copy.sql contracts the schema without a contract marker')
  })
})

describe('added migrations', () => {
  type Git = (args: string[]) => { status: number, stdout: string }
  const git = (answers: Record<string, string | null>): Git => (args) => {
    const answer = answers[args[0] ?? '']
    return answer === null || answer === undefined ? { status: 1, stdout: '' } : { status: 0, stdout: answer }
  }

  it('diffs a pull request from the first parent of its merge commit', () => {
    const calls: string[][] = []
    const run: Git = (args) => {
      calls.push(args)
      return git({ 'rev-list': 'merge base head\n', diff: 'supabase/migrations/0270_a.sql\n', 'ls-files': '' })(args)
    }
    expect(addedMigrations(run, { GITHUB_EVENT_NAME: 'pull_request' })).toEqual(new Set(['0270_a.sql']))
    expect(calls.find(args => args[0] === 'diff')).toContain('base')
  })

  it('diffs a branch from its merge base with origin/main, untracked files included', () => {
    expect(addedMigrations(git({
      'rev-list': 'head parent\n',
      'merge-base': 'mb\n',
      diff: '',
      'ls-files': 'supabase/migrations/0271_b.sql\n',
    }))).toEqual(new Set(['0271_b.sql']))
  })

  it('diffs a push to main from the first parent of the pushed commit', () => {
    const calls: string[][] = []
    const run: Git = (args) => {
      calls.push(args)
      return git({ 'rev-list': 'head parent\n', 'merge-base': null, diff: 'supabase/migrations/0272_c.sql\n', 'ls-files': '' })(args)
    }
    expect(addedMigrations(run, { GITHUB_EVENT_NAME: 'push' })).toEqual(new Set(['0272_c.sql']))
    expect(calls.find(args => args[0] === 'diff')).toContain('parent')
    expect(calls.some(args => args[0] === 'merge-base')).toBe(false)
  })

  it('says it cannot tell when git has no base', () => {
    expect(addedMigrations(git({ 'rev-list': 'head\n', 'merge-base': null }))).toBeNull()
    expect(addedMigrations(git({ 'rev-list': null }), { GITHUB_EVENT_NAME: 'push' })).toBeNull()
  })
})
