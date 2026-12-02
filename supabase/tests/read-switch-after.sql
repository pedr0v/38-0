\set ON_ERROR_STOP on
-- db:verify runs this right after migration 0244 (the read switch): each read it replaces keeps
-- the grants, owner, security, settings, volatility, language and return type it had right before
-- (read-switch-before.sql), and its definition changed.
do $$
declare
  v_changed text;
  v_same text;
begin
  select string_agg(before.signature, ', ') into v_changed
  from db_verify.read_switch_functions before
  left join pg_proc p on p.oid = before.signature::regprocedure
  where p.oid is null
    or p.proacl::text is distinct from before.acl
    or p.prosecdef is distinct from before.prosecdef
    or p.proconfig is distinct from before.proconfig
    or p.provolatile is distinct from before.provolatile
    or p.prorettype is distinct from before.prorettype
    or p.proretset is distinct from before.proretset
    or p.prolang is distinct from before.prolang
    or p.proowner is distinct from before.proowner;
  if v_changed is not null then
    raise exception 'db:verify assertion failed: the read switch changed the metadata or grants of %', v_changed;
  end if;

  select string_agg(before.signature, ', ') into v_same
  from db_verify.read_switch_functions before
  where pg_get_functiondef(before.signature::regprocedure) = before.definition;
  if v_same is not null then
    raise exception 'db:verify assertion failed: the read switch left the body of % as it was', v_same;
  end if;
end;
$$;
