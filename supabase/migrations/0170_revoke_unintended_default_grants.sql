-- Revoke the anon/authenticated privileges that came from Supabase's default privileges and that
-- no migration meant to grant.
--
-- Supabase's default privileges (roles postgres and supabase_admin, schema public) grant EXECUTE on
-- every new function and ALL on every new table to anon, authenticated and service_role
-- explicitly. `revoke ... from public` does not touch those grants. The audit behind this file is
-- in the PR that adds it; supabase/tests/smoke.sql now fails when a SECURITY DEFINER function in
-- public is executable by anon, or anon/authenticated hold DELETE/TRUNCATE/REFERENCES/TRIGGER on
-- a public table, outside its versioned allowlist.
--
-- Only revokes, no CASCADE, idempotent. Functions that an open branch drops before this file runs
-- (0168 drops multiplayer_ranking_totals_for_users) are guarded with to_regprocedure.

-- Trigger function of daily_challenge_scores (0033). Never called through the API; a trigger fires
-- without checking EXECUTE, so nobody needs the privilege.
revoke all on function public.rate_limit_daily_challenge_score_submission()
  from public, anon, authenticated;

-- 0077 granted it to service_role only. No SQL or edge function caller remains.
revoke all on function public.multiplayer_overall_ranking_rows(text) from anon, authenticated;

-- 0086/0088 granted it to service_role only; multiplayer-room calls it with the admin client.
do $$
begin
  if to_regprocedure('public.multiplayer_ranking_totals_for_users(uuid[])') is not null then
    revoke all on function public.multiplayer_ranking_totals_for_users(uuid[]) from anon, authenticated;
  end if;
end;
$$;

-- Granted to authenticated only (0048, 0097/0116, 0083/0116, 0102/0116). They read or write the
-- caller's own rows via auth.uid(); without a session they return 0, no row or false. The client
-- calls them only when auth.isRegistered (Home.tsx, Medals.tsx) or for the profile owner
-- (MultiplayerProfile.tsx), and did so since the first bundle that shipped each call.
revoke execute on function public.daily_challenge_attempts_used(text) from anon;
revoke execute on function public.multiplayer_my_medals() from anon;
revoke execute on function public.multiplayer_equip_medal(uuid) from anon;
revoke execute on function public.multiplayer_equip_member_frame() from anon;

-- Table privileges no client path uses. Every table below has RLS and no DELETE policy, the client
-- never deletes (src has no .delete() in its whole history), and the edge functions write with
-- service_role. TRUNCATE, REFERENCES and TRIGGER are not exposed by PostgREST at all; TRUNCATE
-- also ignores RLS. SELECT/INSERT/UPDATE are untouched here.
revoke delete, truncate, references, trigger on table
  public.asaas_checkout_sessions,
  public.billing_attempts,
  public.billing_webhook_events,
  public.daily_challenge_scores,
  public.membership_gifts,
  public.multiplayer_chat_messages,
  public.multiplayer_players,
  public.multiplayer_presence,
  public.multiplayer_rooms,
  public.profiles,
  public.rating_suggestions,
  public.trophy_room
  from anon, authenticated;
