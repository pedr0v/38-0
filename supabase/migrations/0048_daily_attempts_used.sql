-- The submission quota (daily_challenge_submission_quota) is the authoritative count of how many
-- times a player has completed a given day. The client tracks the same thing in its synced
-- daily_played map, but that copy can drift (a launch-night amnesty wiped it, leaving the "plays
-- left" card promising attempts the server would reject). Expose the authoritative count so the
-- client can reconcile up to it. Read-only, caller-scoped, no PII.

create or replace function public.daily_challenge_attempts_used(p_challenge_key text)
returns integer
language sql
security definer
set search_path = public
stable
as $$
  select coalesce((
    select jsonb_array_length(q.submissions)
    from public.daily_challenge_submission_quota q
    where q.user_id = auth.uid()
      and q.challenge_key = p_challenge_key
  ), 0);
$$;

revoke execute on function public.daily_challenge_attempts_used(text) from public;
grant execute on function public.daily_challenge_attempts_used(text) to authenticated;
