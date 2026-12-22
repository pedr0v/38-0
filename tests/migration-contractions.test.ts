import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  addedMigrations,
  contractMarkers,
  findContractions,
  mergedPullRequests,
  migrationContractionError,
  migrationExecuteWarnings,
  sqlCode,
  unusedSinceWarnings,
} from '../scripts/migrationContractions.mjs'
import { spawnTimeoutMs } from './spawn-timeout'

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

  describe('with a string as the default of an argument', () => {
    const recreate = (before: string, after: string) => kinds([
      `drop function public.ranking(${before});`,
      `create function public.ranking(${after}) returns int language sql as $$ select 1 $$;`,
    ].join('\n'))

    it.each([
      ['first', 'text, int, uuid', "p_season text default 'current', p_limit int default 10, p_at uuid default null"],
      ['in the middle', 'int, text, uuid', "p_limit int, p_season text default 'current', p_at uuid default null"],
      ['last', 'int, text', "p_limit int, p_season text default 'current'"],
      ['alone', 'text', "p_season text default 'current'"],
      ['in capitals', 'text', "p_season text DEFAULT 'current'"],
      ['with a cast', 'text, jsonb', "p_season text default 'current'::text, p_data jsonb default '{}'::jsonb"],
      ['an E string', 'text', "p_season text default E'a\\'b'"],
      ['written with =', 'text, text', "p_season text = 'current', p_scope text='all'"],
      ['right after the type', 'text[], varchar(9)', "p_seasons text[]default'{}', p_scope varchar(9)default'all'"],
      ['an array', 'text[], int', "p_seasons text[] default array['a', 'b'], p_limit int default 1"],
      ['of an argument named default', 'text', "\"default\" text default 'current'"],
      ['of an argument named like it', 'text', "p_default text default 'default'"],
      ['next to a type named like it', 'default_kind, text', "p_kind default_kind, p_season text default 'current'"],
    ])('reads the same arguments as the same function: %s', (_, before, after) => {
      expect(recreate(before, after)).toEqual([])
    })

    it('still reports arguments that change', () => {
      expect(recreate('int, text', "p_limit int, p_season text default 'current', p_scope text default 'all'"))
        .toEqual(['change the arguments of function ranking(integer, text)'])
      expect(recreate('int, text', "p_season text default 'current'")).toEqual(['change the arguments of function ranking(integer, text)'])
      expect(recreate('int, text', "p_limit int, p_season uuid default '00000000-0000-0000-0000-000000000000'"))
        .toEqual(['change the arguments of function ranking(integer, text)'])
      expect(recreate('text, int', "p_limit int default 1, p_season text default 'current'"))
        .toEqual(['change the arguments of function ranking(text, integer)'])
      expect(recreate('text', "p_seasons text[] default array['a', 'b']")).toEqual(['change the arguments of function ranking(text)'])
      const sql = "drop function f(text);\ncreate function f(p_season text default 'current') returns int language sql as $$ select 1 $$;"
      expect(findContractions(sql, { previousReturns: new Map([['f(text)', 'bigint']]) }))
        .toEqual([{ kind: 'change the return type of function', object: 'f(text)', line: 1 }])
    })
  })

  describe('with the arguments an earlier migration gave the function', () => {
    const body = 'returns int language sql as $$ select 1 $$;'
    const found = (before: string, sql: string) => migrationContractionError({
      migrations: [{ name: '0100_ranking.sql', sql: before }, { name: '0101_ranking.sql', sql }],
      baseline: new Set(['0100_ranking.sql']),
      added: null,
    })?.split('\n').filter(line => line.startsWith('  0101_ranking.sql:')).map(line => line.trim().replace('0101_ranking.sql:', '')) ?? []
    const recreate = (types: string, before: string, after: string) => found(
      `create function public.ranking(${before}) ${body}`,
      `drop function public.ranking(${types});\ncreate function public.ranking(${after}) ${body}`,
    )

    it.each([
      ['a new name', 'text', 'p_period text', 'p_scope text', ['1 rename argument of function ranking(text).p_period']],
      ['a new name and a new default', 'text', 'p_period text', "p_scope text default 'x'", ['1 rename argument of function ranking(text).p_period']],
      ['no name any more', 'text', 'p_period text', 'text', ['1 rename argument of function ranking(text).p_period']],
      ['a name in capitals', 'text', 'p_period text', '"P_period" text', ['1 rename argument of function ranking(text).p_period']],
      ['names that change places', 'text, text', 'a text, b text', 'b text, a text',
        ['1 rename argument of function ranking(text, text).a', '1 rename argument of function ranking(text, text).b']],
      ['the second name', 'int, timestamptz', 'p_limit int, p_at timestamptz', 'p_limit integer, p_since timestamp with time zone',
        ['1 rename argument of function ranking(integer, timestamp with time zone).p_at']],
      ['the name of an inout argument', 'int', 'inout total int', 'inout points int', ['1 rename argument of function ranking(integer).total']],
      ['no default any more', 'text', "p_period text default 'week'", 'p_period text', ['1 remove argument default of function ranking(text).p_period']],
      ['no default written with =', 'text, int', 'p_period text, p_limit int = 10', 'p_period text, p_limit int',
        ['1 remove argument default of function ranking(text, integer).p_limit']],
      ['no default without a name', 'int, int', 'int, int default 10', 'int, int', ['1 remove argument default of function ranking(integer, integer).$2']],
      ['a new name and no default', 'int', 'p_limit int default 10', 'p_max int',
        ['1 rename argument of function ranking(integer).p_limit', '1 remove argument default of function ranking(integer).p_limit']],
    ])('reports %s', (_, types, before, after, expected) => {
      expect(recreate(types, before, after)).toEqual(expected)
    })

    it.each([
      ['the same arguments', 'text, int', "p_period text default 'week', p_limit int", "p_period text default 'week', p_limit integer"],
      ['a new default', 'text, int', 'p_period text, p_limit int', "p_period text default 'week', p_limit int default 10"],
      ['another default', 'text', "p_period text default 'week'", "p_period text default 'month'"],
      ['a default written another way', 'text', "p_period text default 'week'", "P_PERIOD text = 'week'"],
      ['a name where there was none', 'text', 'text', 'p_period text'],
      ['no names at all', 'text, double precision', 'text, double precision', 'text, double precision'],
      ['another name of an out argument', 'text', 'p_period text, out a int', 'p_period text, out b int'],
    ])('reports nothing for %s', (_, types, before, after) => {
      expect(recreate(types, before, after)).toEqual([])
    })

    it('compares a function renamed and wrapped, and one an EXECUTE creates', () => {
      const before = `create function public.claim(p_room uuid) ${body}`
      expect(found(before, `alter function public.claim(uuid) rename to claim_impl;\ncreate function public.claim(p_id uuid) ${body}`))
        .toEqual(['1 rename argument of function claim(uuid).p_room'])
      expect(found(before, `alter function public.claim(uuid) rename to claim_impl;\ncreate function public.claim(p_room uuid) ${body}`)).toEqual([])
      const execute = (name: string) => `drop routine public.claim(uuid);\ndo $do$ begin execute ${name}; end $do$;`
      expect(found(before, execute(`'create function public.claim(p_id uuid) ${body}'`))).toEqual(['1 rename argument of routine claim(uuid).p_room'])
      expect(found(before, execute(`format('create function public.claim(%I uuid) ${body}', v_name)`)))
        .toEqual(['1 rename argument of routine claim(uuid).p_room'])
    })

    it('compares the last definition before the migration with the last one in it', () => {
      const create = (name: string) => `create function public.claim(${name} uuid) ${body}`
      const drop = 'drop function public.claim(uuid);'
      expect(found(`${create('p_old')}\n${drop}\n${create('p_room')}`, `${drop}\n${create('p_room')}`)).toEqual([])
      expect(found(create('p_room'), `${drop} ${create('p_room')}\n${drop} ${create('p_id')}`))
        .toEqual(['1 rename argument of function claim(uuid).p_room', '2 rename argument of function claim(uuid).p_room'])
      expect(found(create('p_room'), `${drop} ${create('p_id')}\n${drop} ${create('p_room')}`)).toEqual([])
      expect(found(create('p_room'), `alter function public.claim(uuid) rename to claim_impl;\n${create('p_id')}\n${drop}\n${create('p_room')}`)).toEqual([])
    })

    it('says nothing about a function no earlier migration creates', () => {
      expect(found('select 1;', `drop function public.claim(uuid);\ncreate function public.claim(p_id uuid) ${body}`)).toEqual([])
    })
  })

  it('counts a routine like the function or procedure it is', () => {
    expect(kinds('drop routine if exists public.claim(uuid, text), public.settle cascade;')).toEqual([
      'drop routine claim(uuid, text)', 'drop routine settle(…)',
    ])
    expect(kinds('alter routine public.claim(uuid) rename to claim_v1;\nalter routine public.settle set schema private;'))
      .toEqual(['rename routine claim', 'move routine settle'])
    const create = 'create function public.claim(p_room uuid, p_scope text default \'all\') returns int language sql as $$ select 1 $$;'
    expect(kinds(`drop routine public.claim(uuid, text);\n${create}`)).toEqual([])
    expect(kinds(`drop routine public.claim(uuid);\n${create}`)).toEqual(['change the arguments of routine claim(uuid)'])
    expect(kinds(`alter routine public.claim(uuid, text) rename to claim_impl;\n${create}`)).toEqual([])
    expect(kinds('alter routine public.claim(uuid) owner to postgres;')).toEqual([])
  })

  it('counts a sequence renamed or moved, unless the migration created it', () => {
    expect(kinds('alter sequence public.ticket_seq rename to tickets_seq;\nalter sequence if exists ticket_seq set schema private;'))
      .toEqual(['rename sequence ticket_seq', 'move sequence ticket_seq'])
    expect(kinds('create sequence tmp_seq;\nalter sequence tmp_seq rename to tickets_seq;')).toEqual([])
    expect(kinds('alter sequence ticket_seq restart with 10;\nalter sequence ticket_seq owned by public.tickets.id;')).toEqual([])
  })

  it('counts a schema or a domain renamed, or a domain moved, unless the migration created it', () => {
    expect(kinds('alter schema legacy rename to old;\nalter domain public.email rename to mail;\nalter domain "Email" set schema private;'))
      .toEqual(['rename schema legacy', 'rename domain email', 'move domain email'])
    expect(kinds([
      'create schema scratch;', 'alter schema scratch rename to old;',
      'create domain public.tmp_email as text;', 'alter domain tmp_email rename to mail;',
    ].join('\n'))).toEqual([])
    expect(kinds([
      'alter schema legacy owner to postgres;',
      'alter domain email rename constraint a to b;',
      'alter domain email drop not null;',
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

  describe('in the body of a DO written as a string', () => {
    it('reads a string of each kind, with the language before or after it', () => {
      expect(kinds("do 'begin drop table rooms; end';")).toEqual(['drop table rooms'])
      expect(kinds("do'begin drop table rooms; end' language plpgsql;")).toEqual(['drop table rooms'])
      expect(kinds("DO LANGUAGE plpgsql 'begin drop table rooms; end';")).toEqual(['drop table rooms'])
      expect(kinds("do language 'plpgsql' 'begin drop table rooms; end';")).toEqual(['drop table rooms'])
      expect(kinds("do language 'plpgsql' $$ begin drop table rooms; end $$;")).toEqual(['drop table rooms'])
      expect(kinds("do E'begin\\n drop table \\'\\'; drop table rooms; end';")).toContain('drop table rooms')
      expect(kinds("do 'begin drop ta'\n'ble rooms; end';")).toEqual(['drop table rooms'])
    })

    it('reads the name of the language in a string of any kind', () => {
      for (const language of ["'plpgsql'", "E'plpgsql'", "e'plpg\\x73ql'", '$$plpgsql$$', '$l$plpgsql$l$', '"plpgsql"', "'plpg'\n'sql'"]) {
        for (const text of ['$$ begin drop table rooms; end $$', "'begin drop table rooms; end'", "E'begin drop table rooms; end'"]) {
          expect(kinds(`do language ${language} ${text};`)).toEqual(['drop table rooms'])
          expect(kinds(`do ${text} language ${language};`)).toEqual(['drop table rooms'])
        }
      }
      expect(findContractions("do language 'plpg'\n'sql' $$ begin\ndrop table rooms; end $$;\ndrop table seats;").map(({ line }) => line)).toEqual([3, 4])
    })

    it('reads a body after a comment of any length', () => {
      for (const comment of [`/* ${'why '.repeat(50)}*/`, `-- ${'why '.repeat(50)}\n`, `\n${'  -- one more line of the reason\n'.repeat(20)}`]) {
        for (const text of ['$$ begin drop table rooms; end $$', "'begin drop table rooms; end'"]) {
          expect(kinds(`do ${comment} ${text};`)).toEqual(['drop table rooms'])
          expect(kinds(`do ${comment} language ${comment} plpgsql ${comment} ${text};`)).toEqual(['drop table rooms'])
          expect(kinds(`comment on table a is ${comment} ${text};`)).toEqual([])
        }
        expect(kinds(`do language ${comment} E'plpgsql' ${comment} $$ begin drop table rooms; end $$;`)).toEqual(['drop table rooms'])
      }
    })

    it('reads its doubled quotes, its EXECUTE and the DO an EXECUTE runs', () => {
      expect(kinds("do 'begin raise notice ''; drop table a;''; drop table b; end';")).toEqual(['drop table b'])
      expect(kinds("do 'begin execute ''drop table rooms''; end';")).toEqual(['drop table rooms'])
      expect(kinds("do $$ begin execute 'do ''begin drop table rooms; end'''; end $$;")).toEqual(['drop table rooms'])
      expect(kinds("do $$ begin execute format('do %L', 'begin raise notice ''drop table a''; drop table b; end'); end $$;")).toEqual(['drop table b'])
      expect(kinds("do 'begin create function f() returns int language sql as $f$ drop table a $f$; end';")).toEqual([])
    })

    it('keeps the lines of the migration', () => {
      const after = 'drop table seats;'
      const lines = (sql: string) => findContractions(sql).map(({ object, line }) => `${object}:${line}`)
      expect(lines(`do '\nbegin\n  drop table rooms;\nend';\n${after}`)).toEqual(['rooms:3', 'seats:5'])
      // An escape or a continued string moves its lines: what it holds counts on the first one.
      expect(lines(`select 1;\ndo E'begin\\n\\n drop table rooms;\nend';\n${after}`)).toEqual(['rooms:2', 'seats:4'])
      expect(lines(`select 1;\ndo 'begin '\n'drop table rooms; end';\n${after}`)).toEqual(['rooms:2', 'seats:4'])
    })

    it('leaves every other string alone', () => {
      expect(kinds([
        "comment on table a is 'begin drop table rooms; end';",
        "insert into a values ('x') on conflict (id) do update set note = 'drop table rooms;';",
        "select 'do', 'begin drop table rooms; end', doe'begin drop table rooms; end';",
        "select undo $$ begin drop table rooms; end $$, a.language E'plpgsql', 'begin drop table rooms; end';",
        "create function f() returns void language plpgsql as 'begin drop table rooms; end';",
      ].join('\n'))).toEqual([])
    })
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

    it('reads each kind of contraction', () => {
      expect(inDo("execute 'drop routine public.claim(uuid)';")).toEqual(['drop routine claim(uuid)'])
      expect(inDo("execute format('alter sequence public.%I rename to %I', 'ticket_seq', v_name);")).toEqual(['rename sequence ticket_seq'])
      expect(inDo("execute format('alter sequence %I rename to b', v_name);")).toEqual(['rename sequence <v_name>'])
    })

    it('reads a schema or a domain renamed', () => {
      expect(inDo("execute 'alter schema legacy rename to old';")).toEqual(['rename schema legacy'])
      expect(inDo("execute format('alter schema %I rename to old', v_name);")).toEqual(['rename schema <v_name>'])
      expect(inDo("execute format('alter domain public.%I rename to %I', 'email', v_name);")).toEqual(['rename domain email'])
      expect(inDo("execute 'alter domain email set schema old';")).toEqual(['move domain email'])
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

    it('keeps the spaces a width of format() fills', () => {
      expect(inDo("execute format('%-5stable rooms', 'drop');")).toEqual(['drop table rooms'])
      expect(inDo("execute format('drop%6stable rooms', '');")).toEqual(['drop table rooms'])
      expect(inDo("execute format('drop%6s rooms', 'table');")).toEqual(['drop table rooms'])
      expect(inDo("execute format('drop table%8I', 'rooms');")).toEqual(['drop table rooms'])
      expect(inDo("execute format('alter table %-9Idrop column nick', v_table);")).toEqual(['drop column <v_table>.nick'])
      // A value as long as the width gets no space.
      expect(inDo("execute format('drop table %-3s_old', 'tmp');")).toEqual(['drop table tmp_old'])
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

    it('joins a string and its continuation on a later line, as PostgreSQL does', () => {
      expect(inDo("execute 'drop table '\n  'rooms';")).toEqual(['drop table rooms'])
      expect(inDo("execute format(\n  'alter table public.%I '\n  'drop column %I', 'profiles', 'nick');")).toEqual(['drop column profiles.nick'])
      expect(inDo("execute 'drop ' -- it's one; string --------------------------------\n\n  -- still\n  'table ' \n 'it''s';")).toEqual(['drop table it'])
      // The escapes of E'…' hold in its continuation too.
      expect(inDo("execute E'comment on table a is '\n'\\'x\\'; drop table b';")).toEqual(['drop table b'])
      // The statement after a continued string keeps its line.
      expect(findContractions("do $$ begin\nexecute 'drop table '\n'a';\ndrop table b;\nend $$;")).toEqual([
        { kind: 'drop table', object: 'a', line: 2 },
        { kind: 'drop table', object: 'b', line: 4 },
      ])
    })

    it('decodes the escapes of an E string', () => {
      expect(inDo("execute E'drop\\x20table\\040\\u0072oom\\U00000073';")).toEqual(['drop table rooms'])
      expect(inDo("execute E'drop\\ftable\\r\\nrooms';")).toEqual(['drop table rooms'])
      expect(inDo("execute E'drop table a\\UFFFFFFFF';")).toHaveLength(1)
    })

    it('does not count an object with an unknown name as created', () => {
      const loop = (body: string) => `for r in select name from t loop execute format(${body}, r.name); end loop;`
      const block = (body: string) => `do $$ begin ${loop(body)} end $$;`
      expect(inDo(`${loop("'create table public.%I (id int)'")}\n${loop("'drop table public.%I'")}`)).toEqual(['drop table <r_name>'])
      expect(kinds(`${block("'create table public.%I (id int)'")}\n${block("'drop table public.%I'")}`)).toEqual(['drop table <r_name>'])
      expect(kinds(`${block("'create table %I (id int)'")}\n${block("'alter table %I drop column a'")}`)).toEqual(['drop column <r_name>.a'])
      for (const what of ['view', 'type', 'sequence', 'domain', 'schema']) {
        expect(kinds(`${block(`'create ${what} %I'`)}\n${block(`'drop ${what} %I'`)}`)).toEqual([`drop ${what} <r_name>`])
      }
      // A name known only in part is not known either.
      expect(inDo(`${loop("'create table tmp_%s (id int)'")}\n${loop("'drop table tmp_%s'")}`)).toEqual(['drop table tmp_<r_name>'])
      // The default one statement sets may be on another table.
      expect(inDo(`${loop("'alter table %I alter a set default 0'")}\n${loop("'alter table %I alter a set not null'")}`))
        .toEqual(['set not null without default <r_name>.a'])
      expect(inDo(loop("'alter table %I alter a set default 0, alter a set not null'"))).toEqual([])
      // A name PostgreSQL quotes for its < is known.
      expect(kinds('create table "a<b" (id int); drop table "a<b";')).toEqual([])
    })

    it('does not count a function with an unknown name or argument list as created', () => {
      const block = (body: string) => `do $$ begin execute format(${body}); end $$;`
      const create = (signature: string) => `'create function public.${signature} returns int language sql as $f$ select 1 $f$'`
      expect(kinds(`${block(`${create('%I()')}, r.name`)}\n${block("'drop function public.%I()', r.name")}`))
        .toEqual(['change the arguments of function <r_name>()'])
      expect(kinds(`${block(`${create('f(%s)')}, v_args`)}\n${block("'drop function public.f(%s)', v_args")}`))
        .toEqual(['change the arguments of function f(<v_args>)'])
      expect(kinds(`${block("'alter function public.%I() rename to old', r.name")}\n${block(`${create('%I()')}, r.name`)}`))
        .toEqual(['rename function <r_name>'])
      // An unknown RETURNS may differ from the one an earlier migration gave.
      const previousReturns = new Map([['f()', '\uE002\uE003\uE0003c\uE001v_type\uE0003e\uE001']])
      const recreate = `drop function f();\n${block("'create function f() returns %s language sql as $f$ select 1 $f$', v_type")}`
      expect(findContractions(recreate, { previousReturns })).toHaveLength(1)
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

  describe('warnings about an EXECUTE it cannot read', () => {
    const name = '0101_dynamic.sql'
    const warned = (body: string) => {
      const sql = `do $do$ begin\n${body}\nend $do$;`
      return migrationExecuteWarnings({ migrations: [{ name, sql }], baseline: new Set() })
        .map(warning => Number(/^0101_dynamic\.sql:(\d+) runs an EXECUTE/.exec(warning)?.[1]))
    }

    it.each([
      'execute v_sql;',
      "execute 'drop table rooms'::varchar;",
      "execute cast('drop table rooms' as text);",
      "execute concat_ws(' ', 'drop table', 'rooms');",
      "execute U&'drop table rooms';",
      "execute replace(definition, 'drop table a', 'drop table b');",
      "execute format(v_template, 'rooms');",
      "execute format('drop table%*s', 9, 'rooms');",
      "execute case when v then 'drop table ' || 'a' else 'drop table b' end;",
      "for r in execute v_sql loop null; end loop;",
      // Known text first, and the unknown part where the action should be.
      "execute 'alter table profiles' || chr(10) || 'drop column nick';",
      "execute 'alter table profiles ' || chr(10) || 'drop column nick';",
      "execute 'alter table profiles drop' || chr(10) || 'column nick';",
      "execute 'alter table profiles alter column a' || chr(10) || 'type bigint';",
      "execute 'alter table profiles alter column a ' || v_change;",
      "execute 'alter table profiles set' || chr(10) || 'schema old';",
      "execute 'alter table profiles set ' || v_rest;",
      "execute 'alter table profiles rename a' || chr(10) || 'to b';",
      "execute 'alter table profiles enable row level security, ' || v_rest;",
      "execute 'alter table ' || v_rest;",
      "execute 'alter ' || v_rest;",
      "execute 'drop' || chr(10) || 'table rooms';",
      "execute 'drop table' || chr(10) || 'rooms';",
      "execute 'drop materialized' || chr(10) || 'view rooms';",
      "execute 'drop materialized ' || v_rest;",
      "execute 'alter function f(int)' || chr(10) || 'rename to g';",
      "execute 'alter function f' || chr(10) || 'rename to g';",
      "execute 'alter type tier ' || v_rest;",
      "execute 'alter view v set ' || v_rest;",
      "execute 'select 1; ' || v_rest;",
      "execute '-- note' || chr(10) || 'drop table rooms';",
      "execute 'do $x$ begin ' || v_body || ' end $x$';",
      "execute 'do ' || quote_literal(v_body);",
      // A new column whose definition may be not null without a default.
      "execute format('alter table %I add column %I %s', t, c, v_type);",
      "execute format('alter table %I add column %s', t, v_definition);",
      "execute 'alter table profiles add ' || v_rest;",
      // Text joined as it is may add a statement to the one the check reads.
      "execute 'select 1' || v_rest;",
      "execute 'select 1' || chr(59) || ' drop table rooms';",
      "execute 'create table x (id int)' || v_rest;",
      "execute format('select 1 %s', v_rest);",
      "execute format('select 1 %-9s', v_rest);",
      "execute concat('select 1', v_rest);",
      "execute 'select count(*) from ' || v_table into n;",
      "execute format('create index on %I (%s)', v_table, v_columns);",
      "execute format('alter table %I add constraint %I check (%s)', v_table, v_name, v_check);",
      "execute format('alter table %I alter column a set default %s', v_table, v_default);",
      "execute format('alter function public.%I(%s) owner to postgres', r.name, r.args);",
      "execute 'drop table a' || v_rest;",
      "execute 'select 1' || (r.data ->> 'x')::regclass || v_rest;",
      "execute 'select ' || lower(v)::int;",
      // It may also hold the quote that ends the text around it.
      "execute format('comment on table a is ''%s''', v_note);",
      "execute 'select 1 /* ' || v_note || ' */';",
      "execute 'select 1 -- ' || v_note;",
      "execute format('select $x$%s$x$', v_note);",
      "execute format('select 1 as \"%s\"', v_name);",
      // A name where the words that say what the statement does go.
      "execute format('%I table rooms', v_verb);",
      "execute format('drop %I rooms', v_kind);",
      "execute format('drop materialized %I rooms', v_kind);",
      "execute format('alter %I rooms set schema old', v_kind);",
      "execute format('alter table %I', v_table);",
      "execute format('alter table profiles %I column nick', v_action);",
      "execute format('alter table profiles set %I old', v_what);",
      "execute format('alter table profiles alter a %I bigint', v_what);",
      "execute format('alter function f(int) %I to g', v_action);",
      "execute format('alter type tier drop %I a', v_what);",
      "execute format('do %L', v_body);",
      "execute 'do ''begin ' || v_body || ' end''';",
      "execute format('alter routine f(int) %I to g', v_action);",
      "execute format('alter sequence a %I to b', v_action);",
      "execute format('alter sequence a set %I old', v_what);",
      "execute format('alter schema a %I to b', v_action);",
      "execute format('alter domain a %I to b', v_action);",
      "execute format('alter domain a set %I old', v_what);",
      "execute format('-- %I', v_name);",
    ])('warns on %s', (body) => {
      expect(warned(body)).toEqual([2])
    })

    it('stays quiet when only a name or a value is unknown', () => {
      expect(warned([
        "execute 'alter table profiles '\n  'enable row level security';",
        "execute format('drop table public.%I', v_table);",
        "execute format('drop function %s', r.oid::regprocedure);",
        "execute format('drop materialized view %I', v_view);",
        "execute format('drop policy %I on %I', v_policy, v_table);",
        "execute format('alter table public.%I enable row level security', v_table);",
        "execute format('alter table only %I.%I drop constraint if exists %I', v_schema, v_table, v_name);",
        "execute format('alter table %I add constraint %I check (a > %s)', v_table, v_name, 0);",
        "execute format('alter table %I add column a int not null default %L, add b text', v_table, v_default);",
        "execute format('alter table %I add column %I %I', t, c, v_type);",
        "execute format('alter table %I alter column %I set default %L, alter %I drop not null', t, c, v, c);",
        "execute format('alter table %I rename column %I to %I', t, c, v);",
        "execute format('alter table %I set (fillfactor = %s)', t, v::int);",
        "execute format('alter function %s set search_path = public, extensions', r.oid::regprocedure);",
        "execute format('alter function public.%I(int) owner to %I', r.name, v_role);",
        "execute format('alter type %I add value %L', v_type, v_value);",
        "execute format('alter view %I owner to %I', v_view, v_role);",
        "execute format('alter publication supabase_realtime add table public.%I', v_table);",
        "execute format('alter routine %I(int) owner to %I', r.name, v_role);",
        "execute format('alter sequence %I owner to %I', v_sequence, v_role);",
        "execute format('alter sequence %I restart with %s', v_sequence, v_next::bigint);",
        "execute format('alter sequence %I as bigint', v_sequence);",
        "execute format('alter sequence if exists %I.%I owned by %I.id', v_schema, v_sequence, v_table);",
        ...['increment by 2', 'minvalue 1', 'maxvalue 9', 'no maxvalue', 'start 1', 'cache 5', 'cycle']
          .map(option => `execute format('alter sequence %I ${option}', v_sequence);`),
        "execute format('alter schema %I owner to %I', v_schema, v_role);",
        "execute format('alter domain %I add constraint %I check (value > 0)', v_domain, v_name);",
        "execute format('alter domain %I validate constraint %I', v_domain, v_name);",
        "execute format('alter domain %I.%I drop constraint if exists %I', v_schema, v_domain, v_name);",
        "execute format('alter domain %I set default %L', v_domain, v_default);",
        "execute format('create index on %I (%I)', v_table, v_column);",
        "execute format('grant select on public.%I to %I', v_table, v_role);",
        "execute 'grant select on public.' || quote_ident(v_table) || ' to anon';",
        "execute format('grant select on %-20I to anon', v_table);",
        "execute format('comment on table %I is %L', v_table, v_note);",
        "execute 'comment on table a is ' || quote_literal(v_note);",
        "execute 'comment on table a is ' || pg_catalog.quote_nullable(v_note);",
        "execute format('comment on table a is ''the rows of %I''', v_table);",
        "execute 'select count(*) from ' || r.oid::regclass::text into n;",
        "execute 'select ' || 1.5 || ', ' || 2;",
        'grant execute on function public.f() to service_role;',
        'revoke execute on all functions in schema public from anon;',
        'create trigger t after insert on rooms for each row execute function public.f();',
        'create trigger u after insert on rooms for each row execute procedure "F"();',
      ].join('\n'))).toEqual([])
      const outside = "create function f() returns void language plpgsql as $$ begin execute v_sql; end $$;"
      expect(migrationExecuteWarnings({ migrations: [{ name, sql: outside }], baseline: new Set() })).toEqual([])
    })

    it('gives the line of each EXECUTE, and does not make db:verify refuse the migration', () => {
      const body = "execute v_a;\nexecute format(\n  '%s; %s',\n  v_b, v_c);\n\nif true then execute v_d; end if;"
      expect(warned(body)).toEqual([2, 3, 7])
      expect(migrationExecuteWarnings({ migrations: [{ name, sql: "select 1;\ndo '\nbegin\n  execute v_sql;\nend';" }], baseline: new Set() }))
        .toEqual([expect.stringMatching(/^0101_dynamic\.sql:4 runs an EXECUTE/)])
      const migrations = [{ name, sql: `do $do$ begin\n${body}\nend $do$;` }]
      expect(migrationContractionError({ migrations, baseline: new Set(), added: null })).toBeNull()
    })

    it('says nothing about a migration of the baseline, nor about the repository today', () => {
      expect(migrationExecuteWarnings({ migrations: [{ name, sql: 'do $$ begin execute v_sql; end $$;' }], baseline: new Set([name]) })).toEqual([])
      expect(migrationExecuteWarnings({ migrations: repoMigrations, baseline })).toEqual([])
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
      `do 'begin\n${line}\nend';`,
      `/*\n${line}\n*/`,
      `select 1; ${line}`,
      `  ${line}`,
    ].join('\n')).map(({ line: at }) => at)).toEqual([17])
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

  describe('with the pull requests merged before the change', () => {
    const merged = new Set([140, 150])
    const cites = (unusedSince: string) => ({ ...contraction, sql: `select 1;\n${marker.replace('#140', unusedSince)}\n${contraction.sql}` })
    const errorOf = (unusedSince: string, known: Set<number> | null = merged) =>
      migrationContractionError({ migrations: [expand, cites(unusedSince)], baseline: new Set([expand.name]), added: new Set([contraction.name]), merged: known })

    it('accepts a merged one, by number or by link', () => {
      expect(errorOf('#140')).toBeNull()
      expect(errorOf('https://github.com/pedr0v/38-0/pull/140')).toBeNull()
      expect(errorOf('https://github.com/Pedr0v/38-0/pull/150')).toBeNull()
    })

    it.each(['#999999', '#14', '#1400', 'https://github.com/pedr0v/38-0/pull/999999', 'https://github.com/Pedr0v/38-0/pull/999999'])('refuses %s, which is not one of them', (unusedSince) => {
      const number = /\d+$/.exec(unusedSince)?.[0]
      const error = errorOf(unusedSince)
      expect(error).toContain(`0101_drop_nick.sql:2 cites unused-since=${unusedSince}, but pull request #${number} is not merged`)
      expect(error).toContain('Cite the merged pull request that stopped using the old object.')
    })

    it('reports a wrong expansion and a wrong pull request together', () => {
      const migration = { ...contraction, sql: `-- contract: expand=0099_gone.sql unused-since=#999999\n${contraction.sql}` }
      const error = migrationContractionError({ migrations: [migration], baseline: new Set(), merged })
      expect(error).toContain('cites expand=0099_gone.sql')
      expect(error).toContain('cites unused-since=#999999')
    })

    it('does not refuse when git cannot tell, and warns', () => {
      expect(errorOf('#999999', null)).toBeNull()
      const warnings = unusedSinceWarnings({ migrations: [expand, cites('#999999')], baseline: new Set(), merged: null })
      expect(warnings).toHaveLength(1)
      expect(warnings[0]).toMatch(/^git cannot tell which pull requests were merged .* is not checked/)
    })

    it.each(['https://github.com/pedr0v/38-0-private/pull/140', 'https://github.com/other/38-0/pull/999999'])('warns about %s, of another repository, without refusing it', (link) => {
      expect(errorOf(link)).toBeNull()
      const warnings = unusedSinceWarnings({ migrations: [expand, cites(link)], baseline: new Set([expand.name]), merged })
      expect(warnings).toEqual([expect.stringContaining(`0101_drop_nick.sql:2 cites unused-since=${link}, a pull request of another repository`)])
    })

    it('has no warning for a checked, a malformed or a baseline marker', () => {
      const link = cites('https://github.com/other/repo/pull/1')
      expect(unusedSinceWarnings({ migrations: [cites('#140'), cites('#999999'), cites('soon')], baseline: new Set(), merged })).toEqual([])
      expect(unusedSinceWarnings({ migrations: [link], baseline: new Set([link.name]), merged })).toEqual([])
      expect(migrationContractionError({ migrations: [cites('#999999')], baseline: new Set([contraction.name]), merged })).toBeNull()
    })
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

  it('diffs a branch that merged main from the merge base too, not from the branch itself', () => {
    const calls: string[][] = []
    const run: Git = (args) => {
      calls.push(args)
      return git({ 'rev-list': 'merge branch main\n', 'merge-base': 'main\n', diff: '', 'ls-files': '' })(args)
    }
    for (const env of [{}, { GITHUB_EVENT_NAME: 'workflow_dispatch' }]) {
      calls.length = 0
      expect(addedMigrations(run, env)).toEqual(new Set())
      expect(calls.find(args => args[0] === 'diff')).toContain('main')
    }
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

describe('merged pull requests', () => {
  const dirs: string[] = []
  afterAll(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  })
  const temporary = () => {
    const dir = mkdtempSync(join(tmpdir(), 'merged-pull-requests-'))
    dirs.push(dir)
    return dir
  }
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=ci', '-c', 'user.email=ci@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'protocol.file.allow=always', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  const commit = (dir: string, ...messages: string[]) =>
    git(dir, 'commit', '--quiet', '--allow-empty', ...messages.flatMap(message => ['-m', message]))
  const read = (cwd: string, event?: string) =>
    mergedPullRequests((args: string[]) => spawnSync('git', args, { cwd, encoding: 'utf8' }), { GITHUB_EVENT_NAME: event })

  // main with #1, #3 (a revert of #2, which never landed here) and #4, and a pull request that is still
  // open: its own commits say (#5) and (#6). `merge` is what CI checks out for it.
  function repository() {
    const dir = temporary()
    git(dir, 'init', '--quiet', '--initial-branch=main')
    commit(dir, 'Initial commit')
    commit(dir, 'Add the display name (#1)', 'It follows (#7)')
    git(dir, 'checkout', '--quiet', '-b', 'open')
    commit(dir, 'Drop the nick (#5)')
    commit(dir, 'Fix the review (#6)')
    git(dir, 'checkout', '--quiet', 'main')
    commit(dir, 'Revert "Read the display name (#2)" (#3)')
    commit(dir, 'Write both names (#4)')
    git(dir, 'checkout', '--quiet', '-b', 'merge')
    git(dir, 'merge', '--quiet', '--no-ff', '-m', 'Merge open into main', 'open')
    return dir
  }
  function clone(source: string, branch: string, ...options: string[]) {
    const dir = temporary()
    git(tmpdir(), 'clone', '--quiet', ...options, '--branch', branch, `file://${source}`, dir)
    return dir
  }

  it('reads the number at the end of each title of the base of a pull request, not its own', () => {
    expect(read(clone(repository(), 'merge'), 'pull_request')).toEqual(new Set([1, 3, 4]))
  })

  it('leaves out the pushed commit itself', () => {
    expect(read(clone(repository(), 'main'), 'push')).toEqual(new Set([1, 3]))
  })

  it('reads main where a branch started, and all of it once the branch merged main', () => {
    const source = repository()
    expect(read(clone(source, 'open'))).toEqual(new Set([1]))
    const dir = clone(source, 'open')
    git(dir, 'merge', '--quiet', '--no-ff', '-m', 'Merge main into open', 'origin/main')
    expect(read(dir)).toEqual(new Set([1, 3, 4]))
    expect(read(dir, 'workflow_dispatch')).toEqual(new Set([1, 3, 4]))
  })

  it('says it cannot tell in a shallow clone, without a base or when git does not answer', () => {
    expect(read(clone(repository(), 'merge', '--depth', '2'), 'pull_request')).toBeNull()
    expect(read(temporary(), 'pull_request')).toBeNull()
    const withoutMain = clone(repository(), 'open')
    git(withoutMain, 'update-ref', '-d', 'refs/remotes/origin/main')
    expect(read(withoutMain)).toBeNull()
    const failing = (command: string) => (args: string[]) =>
      args[0] === command ? { status: null, stdout: '' } : { status: 0, stdout: args[0] === 'rev-parse' ? 'false\n' : 'head base\n' }
    for (const command of ['rev-list', 'rev-parse', 'log']) {
      expect(mergedPullRequests(failing(command), { GITHUB_EVENT_NAME: 'push' }), command).toBeNull()
    }
  })

  // The scripts of db:verify in a whole clone with the pull requests above. The jobs of CI that run this
  // suite have a shallow clone of the real repository, where the script does not read them.
  function verifyRepository(migrations: Record<string, string>) {
    const source = repository()
    git(source, 'checkout', '--quiet', 'open')
    mkdirSync(join(source, 'supabase/migrations'), { recursive: true })
    mkdirSync(join(source, 'scripts'))
    for (const name of readdirSync(resolve(root, 'scripts')).filter(name => /\.(?:mjs|json)$/.test(name))) {
      writeFileSync(join(source, 'scripts', name), readFileSync(resolve(root, 'scripts', name)))
    }
    for (const [name, sql] of Object.entries(migrations)) writeFileSync(join(source, 'supabase/migrations', name), sql)
    git(source, 'update-ref', 'refs/remotes/origin/main', 'main')
    return source
  }
  function verify(source: string, extra: Record<string, string> = {}) {
    const env: Record<string, string | undefined> = { ...process.env, ...extra }
    delete env.GITHUB_EVENT_NAME
    delete env.CI
    return spawnSync(process.execPath, [join(source, 'scripts/verify-migrations.mjs')], { cwd: source, env, encoding: 'utf8', timeout: spawnTimeoutMs() })
  }
  const checked = 'Contract markers: unused-since= is checked against the pull requests merged before this change (1).'

  // Up to the refusal, which comes before the script looks for Docker.
  it('makes db:verify refuse the number of a pull request that is not merged', () => {
    const result = verify(verifyRepository({
      [expand.name]: expand.sql,
      '0101_drop_nick.sql': `${marker.replace('#140', '#5')}\nalter table public.profiles drop column nick;\n`,
    }))
    expect(result.stderr).toContain(checked)
    expect(result.stderr).toContain('0101_drop_nick.sql:1 cites unused-since=#5, but pull request #5 is not merged')
    expect(result.status).toBe(1)
  })

  it('makes db:verify say on stderr that it checked them, and leaves stdout empty without Docker', () => {
    const bin = temporary()
    writeFileSync(join(bin, 'docker'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    const result = verify(verifyRepository({ [expand.name]: expand.sql }), { PATH: `${bin}:${process.env.PATH}` })
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain(checked)
    expect(result.stderr).toContain('********** DB VERIFY SKIPPED **********')
    expect(result.status).toBe(2)
  })
})
