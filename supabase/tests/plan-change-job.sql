\set ON_ERROR_STOP on
-- The job that applies a scheduled move from Patrono to Membro (0118, 0256).
-- `membership-apply-plan-changes` runs in pg_cron as postgres with no request JWT. Until 0256 the
-- function it calls asked for the service role claim, so every run ended in `service-role-only`.
-- Here the command of the job itself runs in the context the job has, and the callers that must
-- stay out are refused: a client by its missing EXECUTE, and by the body if it were ever granted.
-- The last block runs the command of every job the migrations schedule the same way.
-- Connect to the local verifier as admin only to model both login roles via SET SESSION
-- AUTHORIZATION. Fixtures, assertions and the cron command still run as postgres, with rollback.
\connect - supabase_admin
begin;
set local session authorization postgres;

create function pg_temp.assert_true(p_ok boolean, p_name text)
returns void
language plpgsql
as $$
begin
  if p_ok is distinct from true then
    raise exception 'db:verify assertion failed: %', p_name using errcode = 'P0001';
  end if;
end;
$$;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000256001', 'plan-change-job@example.invalid'),
  ('00000000-0000-4000-8000-000000256002', 'plan-change-later@example.invalid'),
  ('00000000-0000-4000-8000-000000256003', 'plan-change-next@example.invalid');

do $$
declare
  v_job uuid := '00000000-0000-4000-8000-000000256001';
  v_later uuid := '00000000-0000-4000-8000-000000256002';
  v_next uuid := '00000000-0000-4000-8000-000000256003';
  v_function constant text := 'public.membership_apply_due_plan_changes(integer)';
  v_due timestamptz := now() - interval '1 minute';
  v_command text;
  v_username text;
  v_state text;
  v_message text;
  v_count integer;
  v_profile public.profiles%rowtype;
begin
  -- Three Patrono accounts with a move to Membro on record. The Patrono clock runs past the date
  -- of the change, so applying it is visible in the tier.
  update public.profiles set paid = true, paid_until = now() + interval '40 days',
    patron_until = now() + interval '10 days', pending_plan_change = 'member',
    pending_plan_change_at = now() + interval '10 days'
  where id in (v_job, v_later, v_next);
  update public.profiles set pending_plan_change_at = v_due where id = v_job;

  -- 1. The job. Its own command, as the role it runs as, with no request JWT.
  select job.command, job.username into v_command, v_username
  from cron.job job where job.jobname = 'membership-apply-plan-changes';
  perform pg_temp.assert_true(
    v_command ~ 'public\.membership_apply_due_plan_changes\(',
    'the job that applies a scheduled plan change exists and calls the function'
  );
  perform pg_temp.assert_true(
    v_username = current_user and session_user = current_user,
    'this test runs as the role the job runs as'
  );
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.role', '', true);
  perform pg_temp.assert_true(auth.role() is null, 'the job has no request JWT');

  v_state := '';
  v_message := '';
  begin
    execute v_command;
  exception when others then
    v_state := sqlstate;
    v_message := sqlerrm;
  end;
  perform pg_temp.assert_true(
    v_state = '',
    format('the command of the job runs in the context of the job (%s %s)', v_state, v_message)
  );
  select * into v_profile from public.profiles where id = v_job;
  perform pg_temp.assert_true(
    v_profile.pending_plan_change is null and v_profile.pending_plan_change_at is null
      and v_profile.patron_until = v_due
      and public.is_patron(v_profile) is not true and public.is_member(v_profile),
    'the job applies a change that came due: Patrono ends at its date, Membro stays'
  );
  select * into v_profile from public.profiles where id = v_later;
  perform pg_temp.assert_true(
    v_profile.pending_plan_change = 'member' and public.is_patron(v_profile),
    'the job leaves a change that is not due yet alone'
  );

  -- 2. A client. The third change comes due, and neither an account nor a visitor can apply it.
  update public.profiles set pending_plan_change_at = v_due where id = v_next;
  perform pg_temp.assert_true(
    not has_function_privilege('anon', v_function, 'execute')
      and not has_function_privilege('authenticated', v_function, 'execute')
      and has_function_privilege('service_role', v_function, 'execute')
      and not exists (
        select 1 from pg_proc p
        cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
        where p.oid = v_function::regprocedure and acl.grantee = 0
      ),
    'only the owner and the service role may execute the function'
  );
  perform pg_temp.assert_true(
    (select p.prosecdef and p.proconfig = array['search_path=""']
     from pg_proc p where p.oid = v_function::regprocedure),
    'the function is security definer with an empty search_path'
  );

  perform set_config('request.jwt.claims',
    json_build_object('role', 'authenticated', 'sub', v_next)::text, true);
  set local role authenticated;
  v_state := '';
  v_message := '';
  begin
    perform public.membership_apply_due_plan_changes(200);
  exception when others then
    v_state := sqlstate;
    v_message := sqlerrm;
  end;
  reset role;
  perform pg_temp.assert_true(
    v_state = '42501' and v_message like 'permission denied for function%',
    format('an account has no right to execute the function (%s %s)', v_state, v_message)
  );

  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  set local role anon;
  v_state := '';
  v_message := '';
  begin
    perform public.membership_apply_due_plan_changes(200);
  exception when others then
    v_state := sqlstate;
    v_message := sqlerrm;
  end;
  reset role;
  perform pg_temp.assert_true(
    v_state = '42501' and v_message like 'permission denied for function%',
    format('a visitor has no right to execute the function (%s %s)', v_state, v_message)
  );

  -- The second lock. Were EXECUTE ever granted to the clients by mistake, the body still refuses
  -- a request that carries their JWT. The grant ends with this transaction.
  grant execute on function public.membership_apply_due_plan_changes(integer) to anon, authenticated;

  perform set_config('request.jwt.claims',
    json_build_object('role', 'authenticated', 'sub', v_next)::text, true);
  set local role authenticated;
  v_state := '';
  v_message := '';
  begin
    perform public.membership_apply_due_plan_changes(200);
  exception when others then
    v_state := sqlstate;
    v_message := sqlerrm;
  end;
  reset role;
  perform pg_temp.assert_true(
    v_state = '42501' and v_message = 'service-role-only',
    format('the body refuses the JWT of an account even with EXECUTE granted (%s %s)', v_state, v_message)
  );

  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  set local role anon;
  v_state := '';
  v_message := '';
  begin
    perform public.membership_apply_due_plan_changes(200);
  exception when others then
    v_state := sqlstate;
    v_message := sqlerrm;
  end;
  reset role;
  perform pg_temp.assert_true(
    v_state = '42501' and v_message = 'service-role-only',
    format('the body refuses the JWT of a visitor even with EXECUTE granted (%s %s)', v_state, v_message)
  );

  revoke execute on function public.membership_apply_due_plan_changes(integer) from anon, authenticated;

  -- Isolate the body check from EXECUTE: use the already-allowed service_role with incomplete
  -- request claims. SET ROLE alone would leave session_user as postgres, not authenticator.
  perform set_config('request.jwt.claims', json_build_object('sub', v_next)::text, true);
  perform pg_temp.assert_true(auth.role() is null, 'the request claims have no role');
  set local session authorization authenticator;
  set local role service_role;
  v_state := '';
  v_message := '';
  begin
    perform public.membership_apply_due_plan_changes(200);
  exception when others then
    v_state := sqlstate;
    v_message := sqlerrm;
  end;
  set local session authorization postgres;
  perform pg_temp.assert_true(
    v_state = '42501' and v_message = 'service-role-only',
    format('the body refuses an authenticator session with claims missing role (%s %s)', v_state, v_message)
  );

  select * into v_profile from public.profiles where id = v_next;
  perform pg_temp.assert_true(
    v_profile.pending_plan_change = 'member' and v_profile.pending_plan_change_at = v_due
      and public.is_patron(v_profile),
    'no refused call applied the change'
  );

  -- 3. A service role request through PostgREST: login role, effective role and claim.
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  set local session authorization authenticator;
  set local role service_role;
  v_state := '';
  v_message := '';
  begin
    v_count := public.membership_apply_due_plan_changes(200);
  exception when others then
    v_state := sqlstate;
    v_message := sqlerrm;
  end;
  set local session authorization postgres;
  select * into v_profile from public.profiles where id = v_next;
  perform pg_temp.assert_true(
    v_state = '' and v_count = 1
      and v_profile.pending_plan_change is null and v_profile.patron_until = v_due
      and public.is_patron(v_profile) is not true and public.is_member(v_profile),
    format('a service role request applies the change that came due (%s %s)', v_state, v_message)
  );
end;
$$;

-- No job of the migrations is refused for what it is. Each command that calls a function of
-- `public` runs as the job does (postgres, no request JWT) and is undone at once. Only a refusal
-- (42501: a role or claim check, a missing privilege) fails here: it is the one error that says
-- the job may not do its own work, whatever the data. Any other error depends on the rows of this
-- database and is not this test's to judge.
do $$
declare
  v_job record;
  v_checked integer := 0;
  v_refused text[] := '{}';
begin
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.role', '', true);
  for v_job in
    select job.jobname, job.command from cron.job job
    where job.username = current_user and job.command ~* '^\s*select\s+public\.'
    order by job.jobname
  loop
    v_checked := v_checked + 1;
    begin
      execute v_job.command;
      raise exception sqlstate 'PCJ00';
    exception
      when sqlstate 'PCJ00' then null;
      when insufficient_privilege then
        v_refused := v_refused || format('%s (%s)', v_job.jobname, sqlerrm);
      when others then null;
    end;
  end loop;
  perform pg_temp.assert_true(v_checked >= 10, 'the jobs the migrations schedule are checked');
  perform pg_temp.assert_true(
    cardinality(v_refused) = 0,
    'no scheduled job is refused in its own context: ' || array_to_string(v_refused, ', ')
  );
end;
$$;

rollback;
