\set ON_ERROR_STOP on
-- db:verify runs this right before migration 0265 (Passport levels above 30). It keeps the
-- definition, the ACL and the metadata of every function of the public schema, the columns of its
-- tables and views and its triggers, as the earlier migrations left them. passport-levels-after.sql
-- checks right after 0265 that only multiplayer_pass_status changed (same ACL and metadata), that
-- the only new functions are the two of the levels, and that the answer of the status keeps every
-- key of the previous one with the same value.
create schema db_verify_pass_levels;

create function db_verify_pass_levels.functions()
returns table (
  signature text, definition text, acl text, owner text, security_definer boolean, config text,
  volatility text, parallel text, result text
)
language sql stable as $$
  select format('%I.%I(%s)', n.nspname, p.proname, oidvectortypes(p.proargtypes)), pg_get_functiondef(p.oid), coalesce(p.proacl::text, ''),
    pg_get_userbyid(p.proowner)::text, p.prosecdef, coalesce(p.proconfig::text, ''), p.provolatile::text,
    p.proparallel::text, pg_get_function_result(p.oid)
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.prokind in ('f', 'p')
$$;

create function db_verify_pass_levels.relations()
returns table (item text)
language sql stable as $$
  select format('column %s.%s %s %s %s', c.table_name, c.column_name, c.data_type, c.is_nullable,
      coalesce(c.column_default, ''))
  from information_schema.columns c
  where c.table_schema = 'public'
  union all
  select format('trigger %s %s %s', t.tgrelid::regclass::text, t.tgname, pg_get_triggerdef(t.oid))
  from pg_trigger t
  join pg_class r on r.oid = t.tgrelid
  join pg_namespace n on n.oid = r.relnamespace
  where n.nspname = 'public' and not t.tgisinternal
  union all
  select format('view %s %s', v.viewname, md5(v.definition))
  from pg_views v
  where v.schemaname = 'public'
$$;

create table db_verify_pass_levels.functions_before as select * from db_verify_pass_levels.functions();
create table db_verify_pass_levels.relations_before as select * from db_verify_pass_levels.relations();

do $$
begin
  if not exists (select 1 from db_verify_pass_levels.functions_before where signature = 'public.multiplayer_pass_status()')
    or exists (select 1 from db_verify_pass_levels.functions_before
      where signature in ('public.multiplayer_pass_progress_level(bigint)', 'public.multiplayer_pass_progress_level_miles(integer)')) then
    raise exception 'db:verify assertion failed: before 0265 the status of 0225 exists and the levels above 30 do not';
  end if;
end;
$$;
