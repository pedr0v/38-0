-- PostHog sync cron (division_changed, membership_ended reason=expired). Issue #5.
-- Run by hand AFTER `supabase functions deploy posthog-sync` and after the POSTHOG_KEY secret is
-- set. Without the secret the function answers {skipped: 'posthog-disabled'} and sends nothing.
--
-- The job copies the command of the email-automation-hourly job and changes only the function
-- name at the end of the URL (same approach as 0123 for discord-growth-weekly). The copy keeps the
-- project URL, the gateway bearer and the x-cron-secret header in the database, so no secret goes
-- into git. A re-run replaces the job instead of duplicating it.
-- Every hour at :20, after the série draw at :07 and :37. The function looks back 3 hours and
-- every event has a deterministic uuid, so overlapping runs do not duplicate events.
do $$
declare
  v_source text;
  v_command text;
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    raise exception 'pg_cron is not installed. posthog-sync is not scheduled.';
  end if;

  select job.command
  into v_source
  from cron.job job
  where job.jobname = 'email-automation-hourly'
  order by job.jobid desc
  limit 1;

  if v_source is null
    or v_source not like '%net.http_post%'
    or v_source not ilike '%x-cron-secret%'
    or v_source not like '%/email-automation''%' then
    raise exception 'The email-automation-hourly job is missing or has an unexpected command. posthog-sync is not scheduled.';
  end if;
  v_command := replace(v_source, '/email-automation''', '/posthog-sync''');

  if exists (select 1 from cron.job where jobname = 'posthog-sync') then
    perform cron.unschedule('posthog-sync');
  end if;
  perform cron.schedule('posthog-sync', '20 * * * *', v_command);
end;
$$;

-- Rollback: select cron.unschedule('posthog-sync');
