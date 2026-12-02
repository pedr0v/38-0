-- The job that applies a scheduled move from Patrono to Membro could never call its own function.
--
-- 0118 schedules `membership-apply-plan-changes` in pg_cron (every 15 minutes) with the command
-- `select public.membership_apply_due_plan_changes(200);`, and the function opened with
-- `auth.role() = 'service_role'`. pg_cron runs a job as the role that scheduled it (postgres, the
-- owner of the function) in a session with no request JWT, where auth.role() is null: every run
-- since 0118 ended in `service-role-only`, and no scheduled change was ever applied.
--
-- Who may call the function is decided by its EXECUTE privilege, as for the other jobs the
-- migrations schedule (the season jobs of 0205 and 0218, the Weekend League of 0193): PUBLIC, anon
-- and authenticated hold none, service_role and the owner do. The body is defense in depth:
-- the PostgREST login (authenticator) requires the service_role claim, even if the request
-- claims omit the role. The direct pg_cron session as postgres needs no request JWT.
--
-- Nothing else changes: the same rows come due, the same columns are written, the job and its
-- command stay as 0118 left them. The search_path goes from `public` to empty, with every name
-- qualified, as in the newer jobs.
--
-- Re-runnable: `create or replace` keeps the ACL, and the revoke and the grant state it again.

create or replace function public.membership_apply_due_plan_changes(p_limit integer default 200)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role text := auth.role();
  v_count integer;
begin
  -- SECURITY DEFINER changes current_user, not the session's login role.
  if (session_user = 'authenticator' or v_role is not null)
    and v_role is distinct from 'service_role' then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  with due as (
    select profile.id from public.profiles profile
    where profile.pending_plan_change = 'member'
      and profile.pending_plan_change_at is not null
      and profile.pending_plan_change_at <= now()
      -- A Woovi downgrade only lands once the replacement R$10 mandate is active. While
      -- `pending_subscription_id` is still set the player never authorized it, so the R$30 mandate
      -- keeps renewing and charging the patron price: dropping the tier here would bill Patrono
      -- and deliver Membro. The change waits until the pointer is cleared or that mandate ends.
      and (
        profile.pending_subscription_id is null
        or profile.woovi_subscription_id is null
        or profile.woovi_canceled is true
      )
    order by profile.pending_plan_change_at
    limit greatest(1, least(coalesce(p_limit, 200), 1000))
  )
  update public.profiles profile set
    patron_until = least(coalesce(profile.patron_until, profile.pending_plan_change_at), profile.pending_plan_change_at),
    pending_plan_change = null,
    pending_plan_change_at = null,
    pending_subscription_id = null,
    pending_subscription_plan = null
  from due
  where profile.id = due.id;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.membership_apply_due_plan_changes(integer) from public, anon, authenticated;
grant execute on function public.membership_apply_due_plan_changes(integer) to service_role;
