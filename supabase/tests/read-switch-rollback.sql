\set ON_ERROR_STOP on
-- db:verify runs this after supabase/rollback/legacy_ranking_reads.sql: every read of the switch
-- is back to the definition, metadata and ACL it had on main right before 0244
-- (read-switch-before.sql). A rollback file that went stale (a body of main changed after it was
-- written) fails here.
do $$
declare
  v_changed text;
begin
  select string_agg(before.signature, ', ') into v_changed
  from db_verify.read_switch_functions before
  left join pg_proc p on p.oid = before.signature::regprocedure
  where p.oid is null
    or pg_get_functiondef(p.oid) is distinct from before.definition
    or p.proacl::text is distinct from before.acl
    or p.prosecdef is distinct from before.prosecdef
    or p.proconfig is distinct from before.proconfig
    or p.provolatile is distinct from before.provolatile
    or p.prorettype is distinct from before.prorettype
    or p.proretset is distinct from before.proretset
    or p.prolang is distinct from before.prolang
    or p.proowner is distinct from before.proowner;
  if v_changed is not null then
    raise exception 'db:verify assertion failed: the rollback of the read switch does not give back the main body of %', v_changed;
  end if;
end;
$$;
drop schema db_verify cascade;
