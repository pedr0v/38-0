-- Reviewed rollout artifact for issue #1, Phase 0. NOT a migration; it does not run with
-- `supabase db push`. Do not apply it yet.
--
-- Gate: apply it only after the `mp-request` logs and pg_stat_statements show that no client
-- calls multiplayer_ranking_totals_for_users (PostgREST role anon or authenticated), for at
-- least one weekday and one Weekend event. Steps 3 and 4 of docs/multiplayer-phase0-baseline.md
-- give the queries. multiplayer-room calls it with the service_role key
-- (supabase/functions/multiplayer-room/index.ts, persistMultiplayerResults), and service_role
-- keeps EXECUTE.
--
-- Scope: this one function only. Never revoke can_receive_multiplayer_broadcast (the Realtime
-- policy runs it as authenticated) or a function that src/ or an old native bundle calls.
--
-- Rollback: grant execute on function public.multiplayer_ranking_totals_for_users(uuid[]) to
-- anon, authenticated;  (only the roles that the "before" query below listed).

-- Before: record who has EXECUTE today.
select grantee, privilege_type
from information_schema.routine_privileges
where routine_schema = 'public'
  and routine_name = 'multiplayer_ranking_totals_for_users'
order by grantee;

begin;

revoke execute on function public.multiplayer_ranking_totals_for_users(uuid[]) from public, anon, authenticated;
grant execute on function public.multiplayer_ranking_totals_for_users(uuid[]) to service_role;

do $$
begin
  if has_function_privilege('anon', 'public.multiplayer_ranking_totals_for_users(uuid[])', 'execute')
    or has_function_privilege('authenticated', 'public.multiplayer_ranking_totals_for_users(uuid[])', 'execute') then
    raise exception 'anon or authenticated still has EXECUTE on multiplayer_ranking_totals_for_users';
  end if;
  if not has_function_privilege('service_role', 'public.multiplayer_ranking_totals_for_users(uuid[])', 'execute') then
    raise exception 'service_role lost EXECUTE on multiplayer_ranking_totals_for_users';
  end if;
end;
$$;

commit;
