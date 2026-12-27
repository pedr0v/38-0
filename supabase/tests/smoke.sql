\set ON_ERROR_STOP on

select set_config('request.jwt.claims', '{"role":"service_role"}', false);
select set_config('db_verify.now', clock_timestamp()::text, false);

begin;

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

-- The rankings. db:verify runs this file twice (scripts/verify-migrations.mjs): on the bodies of the
-- read switch (0244), which answer from the standings, and again after its rollback, on the bodies
-- of main before it, which score the results on each call. A result written by hand here has no
-- standings, so on the first run tests/deno/standingsSqlTestsDb.ts runs the settlement writer at
-- every "-- @standings" line (for psql, on the second run, the line is a comment). Put one between
-- the statement that writes results and the statement that reads a ranking: never inside a DO
-- block. current_setting('db_verify.standings', true) is 'writer' on the first run only.

-- Grant posture of schema public. Supabase's default privileges gave anon and authenticated
-- EXECUTE on every new function and ALL on every new table, and `revoke ... from public` does not
-- remove those grants. Since 0171 the defaults of role postgres (the role migrations run as) leave
-- a new function executable only by its owner and service_role, and keep TRUNCATE, REFERENCES and
-- TRIGGER away from anon and authenticated. A function meant for the client needs an explicit
-- `grant execute`; supabase/README.md has the convention.

-- 0171: a function and a table created now start closed.
do $$
begin
  create function public.db_verify_grant_probe_fn() returns integer
    language sql security definer set search_path = '' as 'select 1';
  create table public.db_verify_grant_probe_table (id integer primary key);
  perform pg_temp.assert_true(
    not has_function_privilege('public', 'public.db_verify_grant_probe_fn()', 'EXECUTE')
      and not has_function_privilege('anon', 'public.db_verify_grant_probe_fn()', 'EXECUTE')
      and not has_function_privilege('authenticated', 'public.db_verify_grant_probe_fn()', 'EXECUTE'),
    'a new function starts without EXECUTE for PUBLIC, anon and authenticated');
  perform pg_temp.assert_true(
    has_function_privilege('service_role', 'public.db_verify_grant_probe_fn()', 'EXECUTE'),
    'a new function stays executable by service_role');
  perform pg_temp.assert_true(
    not exists (
      select 1
      from (values ('anon'), ('authenticated')) as roles(grantee)
      cross join (values ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) as privileges(privilege)
      where has_table_privilege(roles.grantee, 'public.db_verify_grant_probe_table', privileges.privilege)
    ),
    'a new table starts without TRUNCATE, REFERENCES and TRIGGER for anon and authenticated');
  drop table public.db_verify_grant_probe_table;
  drop function public.db_verify_grant_probe_fn();
end;
$$;

-- Allowlist 1: SECURITY DEFINER functions in public that anon may execute on purpose. Add a row
-- only with the reason and the caller that needs anon (logged-out visitors, share previews,
-- bundles still in the wild). Signatures use oidvectortypes(proargtypes).
create temp table grant_allowlist_anon_definer (signature text primary key, reason text not null)
on commit drop;
insert into grant_allowlist_anon_definer (signature, reason) values
  ('public.club_profile(text, text)', 'public club page; src/clubProfile.ts (0145)'),
  ('public.create_share_link(text, jsonb, text)', 'guests share results; src/share.ts (0125)'),
  ('public.daily_agenda_for(date)', 'daily agenda for visitors; src/dailyAgenda.ts (0103)'),
  ('public.daily_challenge_classic_champion()', 'public ranking; src stopped calling it in 2e4773e (2026-09-21), older native bundles still do (0088)'),
  ('public.daily_challenge_club_ranking(text, integer)', 'public ranking; src/overallRanking.ts (0121)'),
  ('public.daily_challenge_month_champion()', 'public ranking data, explicit anon grant in 0121'),
  ('public.daily_challenge_overall_ranking(text, integer, uuid, integer)', 'public ranking; src/overallRanking.ts (0130)'),
  ('public.daily_duel_result(integer, text)', 'public daily duel; src/dailyLeaderboard.ts (0052)'),
  ('public.daily_home_snapshot(uuid, text)', 'Home for visitors; src/dailyHome.ts (0121)'),
  ('public.membership_promo_status()', 'promo banner for visitors; src/billing.ts (0115)'),
  ('public.multiplayer_assists_ranking(text, integer, uuid, integer)', 'public ranking; src/overallRanking.ts (0130)'),
  ('public.multiplayer_classic_ranking(integer, uuid, integer)', 'public ranking; src/overallRanking.ts (0130)'),
  ('public.multiplayer_competition_ranking(text, text, integer, uuid, integer)', 'public ranking; src/overallRanking.ts (0130)'),
  ('public.multiplayer_daily_ranking(text, integer, uuid, integer)', 'public ranking; src/overallRanking.ts (0130)'),
  ('public.multiplayer_goals_ranking(text, integer, uuid, integer)', 'public ranking; src/overallRanking.ts (0130)'),
  ('public.multiplayer_league_public(text)', 'public league page; src/multiplayerLeagues.ts (0117)'),
  ('public.multiplayer_overall_ranking(text, integer, uuid, integer)', 'public ranking; src stopped calling it in 2e4773e (2026-09-21), older native bundles still do (0088)'),
  ('public.multiplayer_previous_season_ranking(integer, uuid, integer)', 'public ranking; src/overallRanking.ts (0130)'),
  ('public.multiplayer_public_profile(text)', 'public profile page; src/multiplayerProfile.ts (0116)'),
  ('public.multiplayer_public_profile_by_user_key(text)', 'public profile page; src/multiplayerProfile.ts (0116)'),
  ('public.multiplayer_season_ranking(integer, uuid, integer)', 'public ranking; src/overallRanking.ts (0130)'),
  ('public.multiplayer_series_table(text, integer, uuid)', 'public series table; src/multiplayerSeries.ts (0156)'),
  ('public.public_member_count()', 'landing counter; src/publicMemberCount.ts (0124)'),
  ('public.push_device_release(text, uuid)', 'finishes a sign-out that did not reach the server, at the next launch with nobody signed in; removes only the row of the given token and account, reads nothing; src/pushNotifications.ts (0187)'),
  ('public.record_email_funnel_event(uuid, text, text, text)', 'email landing attribution before login; src/emailAttribution.ts (0110)'),
  ('public.referral_begin_signup(text, text, text, text)', 'anon only: runs before the account exists; src/referrals.ts (0137)'),
  ('public.room_share_summary(text)', 'share previews; functions/_share-document.ts calls it with the anon key (0125)'),
  ('public.share_link(text, boolean)', 'opens share links for visitors; src/share.ts (0125)');

-- Allowlist 2: SECURITY DEFINER functions in public that authenticated may execute on purpose.
-- authenticated includes Supabase anonymous sessions (guests), so it means anyone who opens the
-- app. Add a row only with the reason and the caller that needs it: src/, an Edge Function that
-- calls with the user's JWT, or an RLS/Realtime policy. Public reads are in allowlist 1 as well.
create temp table grant_allowlist_authenticated_definer (signature text primary key, reason text not null)
on commit drop;
insert into grant_allowlist_authenticated_definer (signature, reason) values
  ('public.can_receive_dm_broadcast(text)', 'Realtime policy "dm users receive private invalidations" on realtime.messages runs it as authenticated (0088)'),
  ('public.can_receive_multiplayer_broadcast(text)', 'Realtime policy "multiplayer participants receive private invalidations" on realtime.messages runs it as authenticated (0036)'),
  ('public.claim_account_notice(text)', 'the caller''s own account notice, once per account; src/accountNotices.ts via src/campaignNotice.ts (0183)'),
  ('public.claim_app_launch_notice(text)', 'one notice per account; src/components/AppLaunchNotice.tsx via src/campaignNotice.ts (0134)'),
  ('public.claim_black_friday_notice(text)', 'one notice per account; src/components/BlackFridayNotice.tsx via src/campaignNotice.ts (0178)'),
  ('public.claim_lifetime_promo_notice(text)', 'one notice per account; src/components/LifetimePromoModal.tsx via src/campaignNotice.ts (0138)'),
  ('public.claim_membership_trial_arm(text, text)', 'the caller''s own arm of the 7-day trial test, stored once; src/memberTrial.ts (0259)'),
  ('public.claim_patron_news_notice(text)', 'one notice per account; src/components/PatronNewsNotice.tsx via src/campaignNotice.ts (0146)'),
  ('public.claim_weekend_league_notice(text)', 'one notice per account; src/components/WeekendLeagueNotice.tsx via src/campaignNotice.ts (0143)'),
  ('public.club_profile(text, text)', 'public club page, also anon; src/clubProfile.ts (0145)'),
  ('public.club_update(text, text, text, jsonb, text, uuid)', 'the caller saves their own club page; src/clubProfile.ts (0149)'),
  ('public.create_share_link(text, jsonb, text)', 'shares a result, also anon; src/share.ts (0125)'),
  ('public.daily_agenda_for(date)', 'daily agenda, also anon; src/dailyAgenda.ts (0103)'),
  ('public.daily_challenge_attempts_used(text)', 'the caller''s own daily attempts; src/dailyLeaderboard.ts (0048)'),
  ('public.daily_challenge_classic_champion()', 'public ranking, also anon; older native bundles still call it (0088)'),
  ('public.daily_challenge_club_ranking(text, integer)', 'public ranking, also anon; src/overallRanking.ts (0121)'),
  ('public.daily_challenge_month_champion()', 'public ranking data, also anon (0121)'),
  ('public.daily_challenge_overall_ranking(text, integer, uuid, integer)', 'public ranking, also anon; src/overallRanking.ts (0130)'),
  ('public.daily_duel_result(integer, text)', 'public daily duel, also anon; src/dailyLeaderboard.ts (0052)'),
  ('public.daily_streak_shield_use(integer)', 'spends the caller''s own Patrono streak shield; the server checks the tier and the day (auth.uid(), now()); src/streakShield.ts (0240)'),
  ('public.daily_streak_shields_mine()', 'the caller''s own streak shields; src/streakShield.ts (0240)'),
  ('public.daily_home_snapshot(uuid, text)', 'Home snapshot, also anon; rejects a p_user other than auth.uid(); src/dailyHome.ts (0121)'),
  ('public.daily_rematch_create(text, integer)', 'the caller challenges a friend on their own ranked Daily, refused unless the caller is an active Patrono; src/dailyRematch.ts (0231)'),
  ('public.daily_rematch_decline(uuid)', 'the caller turns down a rematch they received; src/dailyRematch.ts (0231)'),
  ('public.daily_rematch_finish(uuid, integer, integer, integer, integer, integer, integer, boolean)', 'the caller''s own result of a rematch they received, counted nowhere; src/dailyRematch.ts (0231)'),
  ('public.daily_rematches_mine()', 'the caller''s own rematches, sent and received; src/dailyRematch.ts (0231)'),
  ('public.friend_presence_heartbeat(text)', 'the caller''s own presence; src/friends.ts (0098)'),
  ('public.league_invite_dismiss(uuid)', 'the caller''s own league invites; src/leagueInvites.ts (0135)'),
  ('public.league_invite_send(text, text)', 'league invite sent by the caller; src/leagueInvites.ts (0135)'),
  ('public.league_invites_list()', 'the caller''s own league invites; src/leagueInvites.ts (0135)'),
  ('public.membership_annual_switch_event(text, text)', 'what the caller did with their own annual offer card, written to their own row only (auth.uid()); src/annualSwitchOffer.ts (0216)'),
  ('public.membership_annual_switch_offer()', 'the caller''s own annual offer, or null; src/annualSwitchOffer.ts (0216)'),
  ('public.membership_gift_mark_seen(uuid)', 'the caller''s own gifts; src/membershipGifts.ts (0115)'),
  ('public.membership_my_gifts()', 'the caller''s own gifts; src/membershipGifts.ts (0115)'),
  ('public.membership_promo_status()', 'promo banner, also anon; src/billing.ts (0115)'),
  ('public.membership_subscription_status()', 'the caller''s own subscription; src/membershipManage.ts and membership-manage with the user''s JWT (0118)'),
  ('public.membership_trial_status()', 'the caller''s own 7-day trial; src/memberTrialStatus.ts (0259)'),
  ('public.membership_upgrade_quote()', 'the caller''s own upgrade quote; src/billing.ts (0115)'),
  ('public.multiplayer_achievements(uuid)', 'the caller''s own Passport and seasonal milestone achievements (0257)'),
  ('public.multiplayer_equip_achievement_frame(uuid)', 'the caller''s own achievement frame chosen in the Passport; src/multiplayerAchievements.ts (0257)'),
  ('public.multiplayer_assists_ranking(text, integer, uuid, integer)', 'public ranking, also anon; src/overallRanking.ts (0130)'),
  ('public.multiplayer_classic_ranking(integer, uuid, integer)', 'public ranking, also anon; src/overallRanking.ts (0130)'),
  ('public.multiplayer_competition_ranking(text, text, integer, uuid, integer)', 'public ranking, also anon; src/overallRanking.ts (0130)'),
  ('public.multiplayer_daily_ranking(text, integer, uuid, integer)', 'public ranking, also anon; src/overallRanking.ts (0130)'),
  ('public.multiplayer_daily_status(text)', 'the caller''s own Arena status; src/multiplayerDaily.ts (0084)'),
  ('public.multiplayer_equip_medal(uuid)', 'the caller''s own medal; src/multiplayerMedals.ts (0116)'),
  ('public.multiplayer_equip_member_frame()', 'the caller''s own frame; src/multiplayerMedals.ts (0116)'),
  ('public.multiplayer_equip_patron_frame(text, uuid)', 'the caller''s own frame; src/multiplayerMedals.ts (0116)'),
  ('public.multiplayer_goals_ranking(text, integer, uuid, integer)', 'public ranking, also anon; src/overallRanking.ts (0130)'),
  ('public.multiplayer_head_to_head(text, text, integer)', 'head-to-head card; src/overallRanking.ts (0088)'),
  ('public.multiplayer_league_close(text)', 'league owner action; src/multiplayerLeagues.ts (0117)'),
  ('public.multiplayer_league_create(text)', 'creates a league owned by the caller; src/multiplayerLeagues.ts (0128)'),
  ('public.multiplayer_league_join(text)', 'the caller joins a league; src/multiplayerLeagues.ts (0117)'),
  ('public.multiplayer_league_kick(text, text)', 'league owner action; src/multiplayerLeagues.ts (0117)'),
  ('public.multiplayer_league_leave(text)', 'the caller leaves a league; src/multiplayerLeagues.ts (0117)'),
  ('public.multiplayer_league_public(text)', 'public league page, also anon; src/multiplayerLeagues.ts (0117)'),
  ('public.multiplayer_league_rename(text, text)', 'league owner action; src/multiplayerLeagues.ts (0128)'),
  ('public.multiplayer_league_reopen(text)', 'league owner action; src/multiplayerLeagues.ts (0128)'),
  ('public.multiplayer_league_standings(text, text)', 'league table; src/multiplayerLeagues.ts (0117)'),
  ('public.multiplayer_my_leagues()', 'the caller''s own leagues; src/multiplayerLeagues.ts (0117)'),
  ('public.multiplayer_my_medals()', 'the caller''s own medals; src/multiplayerMedals.ts (0116)'),
  ('public.multiplayer_my_public_profile()', 'the caller''s own profile; src/multiplayerProfile.ts (0116)'),
  ('public.multiplayer_overall_ranking(text, integer, uuid, integer)', 'public ranking, also anon; older native bundles still call it (0088)'),
  ('public.multiplayer_pass_status()', 'the caller''s own Passport miles and the rule; src/multiplayerPass.ts (0225)'),
  ('public.multiplayer_passport_status()', 'the caller''s own Passport; src/overallRanking.ts (0164)'),
  ('public.multiplayer_previous_season_ranking(integer, uuid, integer)', 'public ranking, also anon; src/overallRanking.ts (0130)'),
  ('public.multiplayer_public_profile(text)', 'public profile page, also anon; src/multiplayerProfile.ts (0116)'),
  ('public.multiplayer_public_profile_by_user_key(text)', 'public profile page, also anon; src/multiplayerProfile.ts (0116)'),
  ('public.multiplayer_season_ranking(integer, uuid, integer)', 'public ranking, also anon; src/overallRanking.ts (0130)'),
  ('public.multiplayer_series_table(text, integer, uuid)', 'public series table, also anon; src/multiplayerSeries.ts (0156)'),
  ('public.multiplayer_update_public_profile(text, text, text)', 'the caller''s own profile; src/multiplayerProfile.ts (0116)'),
  ('public.patron_gift_send(text, text)', 'the caller''s own Patrono monthly gift, refused unless the caller is an active Patrono; src/patronGift.ts (0219)'),
  ('public.patron_gift_status()', 'the caller''s own Patrono monthly gift status; src/patronGift.ts (0219)'),
  ('public.patron_season_frame_window()', 'the season in progress and its Patrono frames, for the profile editor; src/patronSeasonFrames.ts (0218)'),
  ('public.public_member_count()', 'landing counter, also anon; src/publicMemberCount.ts (0124)'),
  ('public.push_device_register(text, text, text)', 'the caller''s own push token, written to their own row only (auth.uid()), never read back; src/pushNotifications.ts (0187)'),
  ('public.push_device_release(text, uuid)', 'finishes a sign-out that did not reach the server, also anon; removes only the row of the given token and account, reads nothing; src/pushNotifications.ts (0187)'),
  ('public.push_device_unregister(text)', 'removes the caller''s own push token at sign-out; src/pushNotifications.ts (0187)'),
  ('public.push_preference_set(text, boolean)', 'the caller''s own push switches; src/pushNotifications.ts (0187)'),
  ('public.push_preferences_get()', 'the caller''s own push switches; src/pushNotifications.ts (0187)'),
  ('public.record_email_funnel_event(uuid, text, text, text)', 'email attribution, also anon; src/emailAttribution.ts (0110)'),
  ('public.referral_claim_signup(uuid)', 'binds the new account to its referral; src/referrals.ts (0137)'),
  ('public.room_share_summary(text)', 'public share preview, also anon; functions/_share-document.ts (0125)'),
  ('public.set_analytics_opt_out(boolean)', 'the caller''s own usage-statistics choice, written to their own profile row only (auth.uid()); src/analyticsOptOutSync.ts (0172)'),
  ('public.set_favorite_club(text)', 'the caller''s own favorite club; src/favoriteClub.ts (0120)'),
  ('public.share_link(text, boolean)', 'opens share links, also anon; src/share.ts (0125)');

-- Allowlist 3: tables in public where anon or authenticated may hold DELETE. Empty: no client path
-- deletes. TRUNCATE, REFERENCES and TRIGGER have no allowlist: anon and authenticated never hold
-- them (0171).
create temp table grant_allowlist_table_delete (
  table_name text not null,
  grantee text not null,
  reason text not null,
  primary key (table_name, grantee)
) on commit drop;

do $$
declare
  v_unexpected text;
begin
  select string_agg(signature, ', ' order by signature) into v_unexpected
  from (
    select format('%I.%I(%s)', n.nspname, p.proname, oidvectortypes(p.proargtypes)) as signature
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.prosecdef
      and has_function_privilege('anon', p.oid, 'EXECUTE')
  ) definer
  where signature not in (select signature from grant_allowlist_anon_definer);
  perform pg_temp.assert_true(
    v_unexpected is null,
    'SECURITY DEFINER functions executable by anon outside the allowlist: ' || coalesce(v_unexpected, '')
  );

  select string_agg(signature, ', ' order by signature) into v_unexpected
  from (
    select format('%I.%I(%s)', n.nspname, p.proname, oidvectortypes(p.proargtypes)) as signature
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.prosecdef
      and has_function_privilege('authenticated', p.oid, 'EXECUTE')
  ) definer
  where signature not in (select signature from grant_allowlist_authenticated_definer);
  perform pg_temp.assert_true(
    v_unexpected is null,
    'SECURITY DEFINER functions executable by authenticated outside the allowlist: ' || coalesce(v_unexpected, '')
  );

  -- The allowlists also pin what the client needs: every row must name a function that exists and
  -- that its role can still execute. A revoke, or a drop and re-create that loses the grant, on a
  -- function the client calls fails here instead of in production. Drop the row together with the
  -- function when the function goes on purpose.
  select string_agg(format('%s for %s', allowed.signature, allowed.grantee), ', '
    order by allowed.signature, allowed.grantee)
  into v_unexpected
  from (
    select signature, 'anon' as grantee from grant_allowlist_anon_definer
    union all
    select signature, 'authenticated' as grantee from grant_allowlist_authenticated_definer
  ) allowed
  where not exists (
    select 1
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where format('%I.%I(%s)', n.nspname, p.proname, oidvectortypes(p.proargtypes)) = allowed.signature
      and has_function_privilege(allowed.grantee, p.oid, 'EXECUTE')
  );
  perform pg_temp.assert_true(
    v_unexpected is null,
    'allowlisted functions missing or not executable by their role: ' || coalesce(v_unexpected, '')
  );

  select string_agg(format('%s %s', table_name, grantee), ', ' order by table_name, grantee)
  into v_unexpected
  from (
    select format('%I.%I', n.nspname, c.relname) as table_name, roles.grantee
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    cross join (values ('anon'), ('authenticated')) as roles(grantee)
    where n.nspname = 'public'
      and c.relkind in ('r', 'p', 'v', 'm', 'f')
      and has_table_privilege(roles.grantee, c.oid, 'DELETE')
  ) granted
  where (table_name, grantee) not in (select table_name, grantee from grant_allowlist_table_delete);
  perform pg_temp.assert_true(
    v_unexpected is null,
    'anon/authenticated hold DELETE outside the allowlist: ' || coalesce(v_unexpected, '')
  );

  select string_agg(format('%s %s %s', table_name, grantee, privilege), ', ' order by table_name, grantee, privilege)
  into v_unexpected
  from (
    select format('%I.%I', n.nspname, c.relname) as table_name, roles.grantee, privileges.privilege
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    cross join (values ('anon'), ('authenticated')) as roles(grantee)
    cross join (values ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) as privileges(privilege)
    where n.nspname = 'public'
      and c.relkind in ('r', 'p', 'v', 'm', 'f')
      and has_table_privilege(roles.grantee, c.oid, privileges.privilege)
  ) granted;
  perform pg_temp.assert_true(
    v_unexpected is null,
    'anon/authenticated hold TRUNCATE/REFERENCES/TRIGGER on public relations: ' || coalesce(v_unexpected, '')
  );

  -- A policy runs its functions as the querying role, so a revoke on a function that a policy calls
  -- breaks the policy for that role (the Realtime policies on realtime.messages, for one). PUBLIC
  -- policies apply to anon and authenticated.
  select string_agg(problem, ', ' order by problem) into v_unexpected
  from (
    select format('%s for %s (policy "%s" on %s)', p.oid::regprocedure, roles.rolname, pol.polname,
      pol.polrelid::regclass) as problem
    from pg_policy pol
    join pg_depend d
      on d.classid = 'pg_policy'::regclass and d.objid = pol.oid and d.refclassid = 'pg_proc'::regclass
    join pg_proc p on p.oid = d.refobjid
    join pg_roles roles
      on roles.rolname in ('anon', 'authenticated')
     and (0::oid = any (pol.polroles) or roles.oid = any (pol.polroles))
    where not has_function_privilege(roles.oid, p.oid, 'EXECUTE')
  ) blocked;
  perform pg_temp.assert_true(
    v_unexpected is null,
    'policies call functions their roles cannot execute: ' || coalesce(v_unexpected, '')
  );
end;
$$;

-- The budget counts each user independently and resets old buckets.
do $$
declare
  v_now timestamptz := current_setting('db_verify.now')::timestamptz;
  v_count integer;
  v_over boolean;
begin
  select budget.request_count, budget.over into v_count, v_over
  from public.consume_multiplayer_user_budget(
    '00000000-0000-4000-8000-000000000010'::uuid,
    v_now,
    2
  ) budget;
  perform pg_temp.assert_true(
    v_count = 1 and v_over is false,
    'budget first call returns 1'
  );

  select budget.request_count, budget.over into v_count, v_over
  from public.consume_multiplayer_user_budget(
    '00000000-0000-4000-8000-000000000010'::uuid,
    v_now + interval '1 second',
    2
  ) budget;
  perform pg_temp.assert_true(
    v_count = 2 and v_over is false,
    'budget second call returns 2'
  );

  select budget.request_count, budget.over into v_count, v_over
  from public.consume_multiplayer_user_budget(
    '00000000-0000-4000-8000-000000000010'::uuid,
    v_now + interval '2 seconds',
    2
  ) budget;
  perform pg_temp.assert_true(
    v_count = 3 and v_over is true,
    'budget call above the limit sets over'
  );

  select budget.request_count, budget.over into v_count, v_over
  from public.consume_multiplayer_user_budget(
    '00000000-0000-4000-8000-000000000011'::uuid,
    v_now + interval '2 seconds',
    2
  ) budget;
  perform pg_temp.assert_true(
    v_count = 1 and v_over is false,
    'budget keeps a separate user bucket'
  );

  select budget.request_count, budget.over into v_count, v_over
  from public.consume_multiplayer_user_budget(
    '00000000-0000-4000-8000-000000000010'::uuid,
    v_now + interval '61 seconds',
    2
  ) budget;
  perform pg_temp.assert_true(
    v_count = 1 and v_over is false,
    'budget resets after 61 seconds'
  );
end;
$$;

-- The prune function returns stable counters on an empty database.
do $$
declare
  v_result jsonb;
begin
  v_result := public.prune_multiplayer_rooms(clock_timestamp());
  perform pg_temp.assert_true(
    jsonb_typeof(v_result) = 'object'
      and jsonb_typeof(v_result->'incompatible_closed') = 'number'
      and jsonb_typeof(v_result->'abandoned_closed') = 'number'
      and jsonb_typeof(v_result->'finished_deleted') = 'number',
    'prune_multiplayer_rooms returns counter fields'
  );
end;
$$;

-- These users support room and Daily Challenge fixtures.
insert into auth.users (
  instance_id,
  id,
  aud,
  role,
  email,
  encrypted_password,
  email_confirmed_at,
  raw_app_meta_data,
  raw_user_meta_data,
  created_at,
  updated_at,
  confirmation_token,
  email_change,
  email_change_token_new,
  recovery_token
) values
  (
    '00000000-0000-0000-0000-000000000000',
    '00000000-0000-4000-8000-000000000001',
    'authenticated',
    'authenticated',
    'db-verify-1@example.invalid',
    '',
    now(),
    '{"provider":"email","providers":["email"]}',
    '{}',
    now(),
    now(),
    '',
    '',
    '',
    ''
  ),
  (
    '00000000-0000-0000-0000-000000000000',
    '00000000-0000-4000-8000-000000000002',
    'authenticated',
    'authenticated',
    'db-verify-2@example.invalid',
    '',
    now(),
    '{"provider":"email","providers":["email"]}',
    '{}',
    now(),
    now(),
    '',
    '',
    '',
    ''
  ),
  (
    '00000000-0000-0000-0000-000000000000',
    '00000000-0000-4000-8000-000000000003',
    'authenticated',
    'authenticated',
    'db-verify-3@example.invalid',
    '',
    now(),
    '{"provider":"email","providers":["email"]}',
    '{}',
    now(),
    now(),
    '',
    '',
    '',
    ''
  );

insert into public.profiles (id, paid)
values
  ('00000000-0000-4000-8000-000000000001', false),
  ('00000000-0000-4000-8000-000000000002', false),
  ('00000000-0000-4000-8000-000000000003', false)
on conflict (id) do nothing;

insert into public.multiplayer_rooms (
  id,
  code,
  visibility,
  competition,
  league,
  mode,
  capacity,
  status,
  seed,
  settings,
  creator_auth_user_id,
  engine_version,
  created_at,
  updated_at
) values
  (
    '10000000-0000-4000-8000-000000000100',
    'DBDRAFT',
    'public',
    'brasileirao2026',
    'brasileirao2026',
    'roundRobin',
    20,
    'drafting',
    101,
    '{}',
    '00000000-0000-4000-8000-000000000001',
    7,
    current_setting('db_verify.now')::timestamptz,
    current_setting('db_verify.now')::timestamptz
  ),
  (
    '10000000-0000-4000-8000-000000000200',
    'DBLOBBY',
    'public',
    'brasileirao2026',
    'brasileirao2026',
    'roundRobin',
    20,
    'lobby',
    202,
    '{}',
    '00000000-0000-4000-8000-000000000002',
    7,
    current_setting('db_verify.now')::timestamptz,
    current_setting('db_verify.now')::timestamptz
  );

insert into public.multiplayer_players (
  id,
  room_id,
  slot_number,
  display_name,
  guest_token_hash,
  auth_user_id,
  last_seen_at,
  joined_at
) values
  (
    '20000000-0000-4000-8000-000000000101',
    '10000000-0000-4000-8000-000000000100',
    1,
    'Draft Verify',
    'draft-token',
    '00000000-0000-4000-8000-000000000001',
    current_setting('db_verify.now')::timestamptz,
    current_setting('db_verify.now')::timestamptz
  ),
  (
    '20000000-0000-4000-8000-000000000201',
    '10000000-0000-4000-8000-000000000200',
    1,
    'Lobby Verify One',
    'lobby-token-one',
    '00000000-0000-4000-8000-000000000002',
    current_setting('db_verify.now')::timestamptz,
    current_setting('db_verify.now')::timestamptz
  ),
  (
    '20000000-0000-4000-8000-000000000202',
    '10000000-0000-4000-8000-000000000200',
    2,
    'Lobby Verify Two',
    'lobby-token-two',
    '00000000-0000-4000-8000-000000000003',
    current_setting('db_verify.now')::timestamptz,
    current_setting('db_verify.now')::timestamptz
  );

update public.multiplayer_rooms
set host_player_id = case code
  when 'DBDRAFT' then '20000000-0000-4000-8000-000000000101'::uuid
  else '20000000-0000-4000-8000-000000000201'::uuid
end
where code in ('DBDRAFT', 'DBLOBBY');

-- Draft progress accepts only valid extensions of the stored ledger.
do $$
declare
  v_now timestamptz := current_setting('db_verify.now')::timestamptz;
  v_result jsonb;
  v_ops jsonb;
  v_too_many jsonb;
begin
  v_result := public.record_multiplayer_draft_progress(
    '10000000-0000-4000-8000-000000000100',
    '20000000-0000-4000-8000-000000000101',
    'draft-token',
    1,
    '[["p", 0, 0]]',
    7,
    '00000000-0000-4000-8000-000000000001',
    v_now,
    100
  );
  select draft_ops into v_ops
  from public.multiplayer_players
  where id = '20000000-0000-4000-8000-000000000101';
  perform pg_temp.assert_true(
    v_result->>'updated' = 'true' and v_ops = '[["p", 0, 0]]'::jsonb,
    'draft first pick stores the ledger'
  );

  perform public.record_multiplayer_draft_progress(
    '10000000-0000-4000-8000-000000000100',
    '20000000-0000-4000-8000-000000000101',
    'draft-token',
    2,
    '[["p", 0, 0], ["p", 1, 1]]',
    7,
    '00000000-0000-4000-8000-000000000001',
    v_now + interval '1 second',
    100
  );
  select draft_ops into v_ops
  from public.multiplayer_players
  where id = '20000000-0000-4000-8000-000000000101';
  perform pg_temp.assert_true(
    v_ops = '[["p", 0, 0], ["p", 1, 1]]'::jsonb,
    'draft valid prefix extends the ledger'
  );

  perform public.record_multiplayer_draft_progress(
    '10000000-0000-4000-8000-000000000100',
    '20000000-0000-4000-8000-000000000101',
    'draft-token',
    3,
    '[["p", 9, 9], ["p", 1, 1], ["p", 2, 2]]',
    7,
    '00000000-0000-4000-8000-000000000001',
    v_now + interval '2 seconds',
    100
  );
  select draft_ops into v_ops
  from public.multiplayer_players
  where id = '20000000-0000-4000-8000-000000000101';
  perform pg_temp.assert_true(
    v_ops = '[["p", 0, 0], ["p", 1, 1]]'::jsonb,
    'draft non-prefix ops leave the ledger unchanged'
  );

  perform public.record_multiplayer_draft_progress(
    '10000000-0000-4000-8000-000000000100',
    '20000000-0000-4000-8000-000000000101',
    'draft-token',
    3,
    '[["p", 0, 0], ["p", 1, 1], ["r"]]',
    7,
    '00000000-0000-4000-8000-000000000001',
    v_now + interval '3 seconds',
    100
  );
  select draft_ops into v_ops
  from public.multiplayer_players
  where id = '20000000-0000-4000-8000-000000000101';
  perform pg_temp.assert_true(
    v_ops = '[["p", 0, 0], ["p", 1, 1], ["r"]]'::jsonb,
    'draft reroll appends to the ledger'
  );

  select jsonb_agg(jsonb_build_array('r') order by value) into v_too_many
  from generate_series(1, 81) item(value);
  perform public.record_multiplayer_draft_progress(
    '10000000-0000-4000-8000-000000000100',
    '20000000-0000-4000-8000-000000000101',
    'draft-token',
    11,
    v_too_many,
    7,
    '00000000-0000-4000-8000-000000000001',
    v_now + interval '4 seconds',
    100
  );
  select draft_ops into v_ops
  from public.multiplayer_players
  where id = '20000000-0000-4000-8000-000000000101';
  perform pg_temp.assert_true(
    jsonb_array_length(v_too_many) = 81
      and v_ops = '[["p", 0, 0], ["p", 1, 1], ["r"]]'::jsonb,
    'draft ledger rejects more than 80 ops'
  );

  -- 0241: a signed player moved between two slots (['s', fromSlot, toSlot]) is an op of the ledger.
  perform public.record_multiplayer_draft_progress(
    '10000000-0000-4000-8000-000000000100',
    '20000000-0000-4000-8000-000000000101',
    'draft-token',
    2,
    '[["p", 0, 0], ["p", 1, 1], ["r"], ["s", 0, 1]]',
    7,
    '00000000-0000-4000-8000-000000000001',
    v_now + interval '5 seconds',
    100
  );
  select draft_ops into v_ops
  from public.multiplayer_players
  where id = '20000000-0000-4000-8000-000000000101';
  perform pg_temp.assert_true(
    v_ops = '[["p", 0, 0], ["p", 1, 1], ["r"], ["s", 0, 1]]'::jsonb,
    'draft move appends to the ledger'
  );

  perform public.record_multiplayer_draft_progress(
    '10000000-0000-4000-8000-000000000100',
    '20000000-0000-4000-8000-000000000101',
    'draft-token',
    2,
    '[["p", 0, 0], ["p", 1, 1], ["r"], ["s", 0, 1], ["s", 1]]',
    7,
    '00000000-0000-4000-8000-000000000001',
    v_now + interval '6 seconds',
    100
  );
  select draft_ops into v_ops
  from public.multiplayer_players
  where id = '20000000-0000-4000-8000-000000000101';
  perform pg_temp.assert_true(
    v_ops = '[["p", 0, 0], ["p", 1, 1], ["r"], ["s", 0, 1]]'::jsonb,
    'draft malformed move leaves the ledger unchanged'
  );

  perform pg_temp.assert_true(
    public.multiplayer_draft_ops_valid('[["r"], ["p", 3, 10], ["s", 10, 0], ["s", 2, 2]]')
      and public.multiplayer_draft_ops_prefix('[["s", 0, 1]]', '[["s", 0, 1], ["p", 0, 0]]')
      and not public.multiplayer_draft_ops_prefix('[["s", 0, 1]]', '[["s", 1, 0], ["p", 0, 0]]'),
    'draft ops shape takes a move and compares it in a prefix'
  );
  perform pg_temp.assert_true(
    not public.multiplayer_draft_ops_valid('[["s"]]')
      and not public.multiplayer_draft_ops_valid('[["s", 0]]')
      and not public.multiplayer_draft_ops_valid('[["s", 0, 1, 2]]')
      and not public.multiplayer_draft_ops_valid('[["s", -1, 1]]')
      and not public.multiplayer_draft_ops_valid('[["s", 0, 1.5]]')
      and not public.multiplayer_draft_ops_valid('[["s", "0", 1]]')
      and not public.multiplayer_draft_ops_valid('[["x", 0, 1]]')
      and not public.multiplayer_draft_ops_valid('[[0, 0, 1]]')
      and not public.multiplayer_draft_ops_valid('[["p", 0]]'),
    'draft ops shape refuses a malformed move and still refuses an unknown op'
  );
end;
$$;

-- This path caught the lobby readiness production regression.
do $$
declare
  v_now timestamptz := current_setting('db_verify.now')::timestamptz;
  v_room public.multiplayer_rooms%rowtype;
begin
  select reconciled.* into v_room
  from public.reconcile_multiplayer_room_presence(
    '10000000-0000-4000-8000-000000000200',
    v_now - interval '3 minutes',
    v_now - interval '90 seconds',
    v_now,
    null,
    2
  ) reconciled;
  perform pg_temp.assert_true(
    v_room.id = '10000000-0000-4000-8000-000000000200'::uuid,
    'lobby readiness returns the room row'
  );
  perform pg_temp.assert_true(
    nullif(v_room.settings->>'lobbyReadyAt', '') is not null,
    'lobby readiness starts at two online humans'
  );

  update public.multiplayer_players
  set last_seen_at = v_now - interval '4 minutes'
  where id = '20000000-0000-4000-8000-000000000202';

  select reconciled.* into v_room
  from public.reconcile_multiplayer_room_presence(
    '10000000-0000-4000-8000-000000000200',
    v_now - interval '3 minutes',
    v_now - interval '90 seconds',
    v_now,
    null,
    2
  ) reconciled;
  perform pg_temp.assert_true(
    v_room.id = '10000000-0000-4000-8000-000000000200'::uuid
      and not (v_room.settings ? 'lobbyReadyAt'),
    'lobby readiness clears below two online humans'
  );
end;
$$;

-- Engine v8 uses the same presence path while active v7 rooms drain.
insert into public.multiplayer_rooms (
  id, code, visibility, competition, league, mode, capacity, status,
  seed, settings, creator_auth_user_id, engine_version, created_at, updated_at
) values (
  '10000000-0000-4000-8000-000000000300', 'DBV6ROOM', 'public',
  'brasileirao2026', 'brasileirao2026', 'roundRobin', 20, 'lobby',
  303, '{}', '00000000-0000-4000-8000-000000000003', 8,
  current_setting('db_verify.now')::timestamptz,
  current_setting('db_verify.now')::timestamptz
);

insert into public.multiplayer_players (
  id, room_id, slot_number, display_name, guest_token_hash, auth_user_id,
  last_seen_at, joined_at
) values (
  '20000000-0000-4000-8000-000000000301',
  '10000000-0000-4000-8000-000000000300',
  1,
  'Engine Six Verify',
  'engine-six-token',
  '00000000-0000-4000-8000-000000000003',
  current_setting('db_verify.now')::timestamptz,
  current_setting('db_verify.now')::timestamptz
);

update public.multiplayer_rooms
set host_player_id = '20000000-0000-4000-8000-000000000301'
where id = '10000000-0000-4000-8000-000000000300';

-- Presence accepts a valid beat and reports a missing player.
do $$
declare
  v_now timestamptz := current_setting('db_verify.now')::timestamptz;
  v_result jsonb;
  v_error text;
begin
  v_result := public.multiplayer_presence_beat(
    '10000000-0000-4000-8000-000000000200',
    '20000000-0000-4000-8000-000000000201',
    'lobby-token-one',
    false,
    0,
    v_now + interval '1 second',
    '00000000-0000-4000-8000-000000000002',
    1,
    100
  );
  perform pg_temp.assert_true(
    v_result->>'status' = 'lobby'
      and jsonb_typeof(v_result->'lobby_ready_changed') = 'boolean'
      and jsonb_typeof(v_result->'settle_due') = 'boolean',
    'multiplayer_presence_beat returns its result shape'
  );

  v_result := public.multiplayer_presence_beat(
    '10000000-0000-4000-8000-000000000300',
    '20000000-0000-4000-8000-000000000301',
    'engine-six-token',
    false,
    0,
    v_now + interval '2 seconds',
    '00000000-0000-4000-8000-000000000003',
    1,
    100
  );
  perform pg_temp.assert_true(
    v_result->>'status' = 'lobby',
    'multiplayer_presence_beat accepts an engine v8 room'
  );

  begin
    perform public.multiplayer_presence_beat(
      '10000000-0000-4000-8000-000000000200',
      '20000000-0000-4000-8000-000000000299',
      'missing-token',
      false,
      0,
      v_now + interval '2 seconds',
      '00000000-0000-4000-8000-000000000002',
      2,
      100
    );
  exception when others then
    v_error := sqlerrm;
  end;
  perform pg_temp.assert_true(
    v_error = 'player-not-found',
    'multiplayer_presence_beat reports player-not-found'
  );
end;
$$;

-- Chat allows two messages per window and rejects the third.
do $$
declare
  v_now timestamptz := current_setting('db_verify.now')::timestamptz;
  v_result jsonb;
  v_error text;
  v_count integer;
begin
  v_result := public.multiplayer_chat_send(
    '10000000-0000-4000-8000-000000000200',
    '20000000-0000-4000-8000-000000000201',
    'lobby-token-one',
    'first smoke message',
    'db-verify-chat-1',
    v_now + interval '3 seconds',
    '00000000-0000-4000-8000-000000000002',
    100
  );
  perform pg_temp.assert_true(
    v_result#>>'{message,body}' = 'first smoke message',
    'multiplayer_chat_send stores a message'
  );

  perform public.multiplayer_chat_send(
    '10000000-0000-4000-8000-000000000200',
    '20000000-0000-4000-8000-000000000201',
    'lobby-token-one',
    'second smoke message',
    'db-verify-chat-2',
    v_now + interval '4 seconds',
    '00000000-0000-4000-8000-000000000002',
    100
  );

  begin
    perform public.multiplayer_chat_send(
      '10000000-0000-4000-8000-000000000200',
      '20000000-0000-4000-8000-000000000201',
      'lobby-token-one',
      'third smoke message',
      'db-verify-chat-3',
      v_now + interval '5 seconds',
      '00000000-0000-4000-8000-000000000002',
      100
    );
  exception when others then
    v_error := sqlerrm;
  end;
  select count(*) into v_count
  from public.multiplayer_chat_messages
  where player_id = '20000000-0000-4000-8000-000000000201';
  perform pg_temp.assert_true(
    v_error = 'chat_rate_limited' and v_count = 2,
    'multiplayer_chat_send limits the third message'
  );

  v_error := null;
  begin
    perform public.multiplayer_chat_send(
      '10000000-0000-4000-8000-000000000200',
      '20000000-0000-4000-8000-000000000299',
      'missing-token',
      'missing player message',
      'db-verify-chat-missing',
      v_now + interval '6 seconds',
      '00000000-0000-4000-8000-000000000002',
      100
    );
  exception when others then
    v_error := sqlerrm;
  end;
  perform pg_temp.assert_true(
    v_error = 'player-not-found',
    'multiplayer_chat_send reports player-not-found'
  );
end;
$$;

-- The public room list returns lobby and active room arrays.
do $$
declare
  v_now timestamptz := current_setting('db_verify.now')::timestamptz;
  v_result jsonb;
  v_has_lobby boolean;
  v_has_active boolean;
  v_has_v6 boolean;
begin
  v_result := public.list_public_multiplayer_rooms(v_now + interval '7 seconds');
  select exists (
    select 1
    from jsonb_array_elements(v_result->'rooms') item
    where item#>>'{room,id}' = '10000000-0000-4000-8000-000000000200'
  ) into v_has_lobby;
  select exists (
    select 1
    from jsonb_array_elements(v_result->'activeRooms') item
    where item#>>'{room,id}' = '10000000-0000-4000-8000-000000000100'
  ) into v_has_active;
  select exists (
    select 1
    from jsonb_array_elements(v_result->'rooms') item
    where item#>>'{room,id}' = '10000000-0000-4000-8000-000000000300'
  ) into v_has_v6;
  perform pg_temp.assert_true(
    jsonb_typeof(v_result) = 'object'
      and jsonb_typeof(v_result->'rooms') = 'array'
      and jsonb_typeof(v_result->'activeRooms') = 'array'
      and v_has_lobby
      and v_has_active
      and v_has_v6,
    'list_public_multiplayer_rooms returns v7 and v8 rooms'
  );
end;
$$;

-- Private discovery is service-only, and never changes the public RPC result.
do $$
declare
  v_now timestamptz := current_setting('db_verify.now')::timestamptz + interval '7 seconds';
  v_public jsonb;
  v_private jsonb;
  v_key text;
  v_id text;
begin
  perform pg_temp.assert_true(
    not has_function_privilege('anon', 'public.list_public_multiplayer_rooms(timestamptz,boolean)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.list_public_multiplayer_rooms(timestamptz,boolean)', 'EXECUTE')
    and has_function_privilege('service_role', 'public.list_public_multiplayer_rooms(timestamptz,boolean)', 'EXECUTE'),
    'private listing overload is service-only'
  );
  update public.multiplayer_rooms set visibility = 'private'
  where id in ('10000000-0000-4000-8000-000000000100', '10000000-0000-4000-8000-000000000200');
  v_public := public.list_public_multiplayer_rooms(v_now);
  v_private := public.list_public_multiplayer_rooms(v_now, true);
  foreach v_key in array array['rooms', 'activeRooms'] loop
    v_id := case when v_key = 'rooms' then '10000000-0000-4000-8000-000000000200' else '10000000-0000-4000-8000-000000000100' end;
    perform pg_temp.assert_true(
      not exists (select 1 from jsonb_array_elements(v_public->v_key) item where item#>>'{room,id}' = v_id)
      and exists (select 1 from jsonb_array_elements(v_private->v_key) item where item#>>'{room,id}' = v_id and item#>>'{room,visibility}' = 'private'),
      'private ' || v_key || ' only appear in privileged listing'
    );
  end loop;
  perform pg_temp.assert_true(public.list_public_multiplayer_rooms(v_now) = v_public, 'private listing does not affect a subsequent public listing');
  update public.multiplayer_rooms set visibility = 'public'
  where id in ('10000000-0000-4000-8000-000000000100', '10000000-0000-4000-8000-000000000200');
end;
$$;

-- Version pruning keeps v7 and v8 rooms, but closes unsupported rooms.
insert into public.multiplayer_rooms (
  id, code, visibility, competition, league, mode, capacity, status,
  seed, settings, creator_auth_user_id, engine_version, created_at, updated_at
) values (
  '10000000-0000-4000-8000-000000000400', 'DBV4ROOM', 'public',
  'brasileirao2026', 'brasileirao2026', 'roundRobin', 20, 'lobby',
  404, '{}', '00000000-0000-4000-8000-000000000001', 4,
  current_setting('db_verify.now')::timestamptz,
  current_setting('db_verify.now')::timestamptz
), (
  '10000000-0000-4000-8000-000000000500', 'DBOLDV5', 'private',
  'brasileirao2026', 'brasileirao2026', 'roundRobin', 20, 'lobby',
  505, '{}', '00000000-0000-4000-8000-000000000001', 7,
  current_setting('db_verify.now')::timestamptz - interval '7 hours',
  current_setting('db_verify.now')::timestamptz - interval '7 hours'
);

do $$
declare
  v_now timestamptz := current_setting('db_verify.now')::timestamptz;
  v_result jsonb;
  v_v5_status text;
  v_v6_status text;
  v_v4_status text;
  v_old_v5_status text;
begin
  v_result := public.prune_multiplayer_rooms(v_now + interval '8 seconds');
  select status into v_v5_status from public.multiplayer_rooms
  where id = '10000000-0000-4000-8000-000000000100';
  select status into v_v6_status from public.multiplayer_rooms
  where id = '10000000-0000-4000-8000-000000000300';
  select status into v_v4_status from public.multiplayer_rooms
  where id = '10000000-0000-4000-8000-000000000400';
  select status into v_old_v5_status from public.multiplayer_rooms
  where id = '10000000-0000-4000-8000-000000000500';
  perform pg_temp.assert_true(
    (v_result->>'incompatible_closed')::integer = 1
      and (v_result->>'abandoned_closed')::integer = 1
      and v_v5_status = 'drafting'
      and v_v6_status = 'lobby'
      and v_v4_status = 'finished'
      and v_old_v5_status = 'finished',
    'version pruning preserves fresh v7 and v8 while normal expiry still runs'
  );
end;
$$;

insert into public.daily_agenda (
  challenge_date,
  slot,
  day_index,
  daily_number,
  pool,
  league,
  mode,
  formation_id,
  style,
  seed,
  stars,
  encyclopedia,
  duel,
  etag
) values (
  date '2026-09-04',
  'main',
  date '2026-09-04' - date '1970-01-01',
  1,
  'br',
  'brasileirao2026',
  'roundRobin',
  '4-3-3',
  'balanced',
  304,
  false,
  false,
  null,
  repeat('a', 64)
);

-- Daily Home returns all required sections in one object.
do $$
declare
  v_result jsonb;
begin
  v_result := public.daily_home_snapshot(
    '00000000-0000-4000-8000-000000000001',
    '2026-09-04'
  );
  perform pg_temp.assert_true(
    v_result->>'day_key' = '2026-09-04'
      and jsonb_typeof(v_result->'agenda') = 'array'
      and jsonb_array_length(v_result->'agenda') = 1
      and jsonb_typeof(v_result->'duel_results') = 'object'
      and jsonb_typeof(v_result->'slots') = 'object'
      and jsonb_typeof(v_result#>'{slots,main,board,rows}') = 'array',
    'daily_home_snapshot returns its JSON shape'
  );
end;
$$;

-- The club board, the month champion and the player board share one period window.
do $$
declare
  v_fan_a uuid := '00000000-0000-4000-8000-000000012101';
  v_fan_b uuid := '00000000-0000-4000-8000-000000012102';
  v_rival uuid := '00000000-0000-4000-8000-000000012103';
  v_plain uuid := '00000000-0000-4000-8000-000000012104';
  v_today date := (now() at time zone 'America/Sao_Paulo')::date;
  v_month_start date := date_trunc('month', now() at time zone 'America/Sao_Paulo')::date;
  v_last_month date := (date_trunc('month', now() at time zone 'America/Sao_Paulo') - interval '1 day')::date;
  v_window record;
  v_champion record;
  v_snapshot jsonb;
  v_clubs text;
  v_players text;
begin
  insert into auth.users (id, email) values
    (v_fan_a, 'club-fan-a@example.invalid'),
    (v_fan_b, 'club-fan-b@example.invalid'),
    (v_rival, 'club-rival@example.invalid'),
    (v_plain, 'club-plain@example.invalid');
  insert into public.profiles (id, display_name, favorite_club) values
    (v_fan_a, 'Fã A', 'flamengo'),
    (v_fan_b, 'Fã B', 'flamengo'),
    (v_rival, 'Rival', 'palmeiras'),
    (v_plain, 'Sem Time', null)
  on conflict (id) do update set favorite_club = excluded.favorite_club;

  -- The score triggers check the submission clock. The fixture writes past dates directly.
  alter table public.daily_challenge_scores disable trigger user;
  insert into public.daily_challenge_scores (
    challenge_date, challenge_key, pool, daily_number, league, mode, user_id, display_name,
    points, wins, draws, losses, goal_difference
  ) values
    (v_last_month, v_last_month::text || ':br', 'br', 1, 'brasileirao2026', 'roundRobin', v_fan_a, 'Fã A', 300, 100, 0, 0, 50),
    (v_last_month, v_last_month::text || ':br', 'br', 1, 'brasileirao2026', 'roundRobin', v_rival, 'Rival', 600, 200, 0, 0, 90),
    (v_today, v_today::text || ':br', 'br', 1, 'brasileirao2026', 'roundRobin', v_fan_a, 'Fã A', 9, 3, 0, 1, 4),
    (v_today, v_today::text || ':br', 'br', 1, 'brasileirao2026', 'roundRobin', v_fan_b, 'Fã B', 6, 2, 0, 2, 1),
    (v_today, v_today::text || ':br', 'br', 1, 'brasileirao2026', 'roundRobin', v_rival, 'Rival', 12, 4, 0, 0, 6),
    (v_today, v_today::text || ':br', 'br', 1, 'brasileirao2026', 'roundRobin', v_plain, 'Sem Time', 30, 10, 0, 0, 20);
  alter table public.daily_challenge_scores enable trigger user;

  select * into v_window from public.daily_challenge_period_window('month', 1);
  perform pg_temp.assert_true(
    v_window.start_date = (v_month_start - interval '1 month')::date
      and v_window.end_date = v_month_start,
    'the previous-month window ends on the first day of the current Sao Paulo month'
  );
  select * into v_window from public.daily_challenge_period_window('not-a-period');
  perform pg_temp.assert_true(
    v_window.period_name = 'all' and v_window.start_date = date '2026-07-17',
    'an unknown period falls back to the era window'
  );

  select string_agg(club.club_id || ':' || club.total_points || ':' || club.players || ':' || club.best_display_name, ',' order by club.rank)
  into v_clubs
  from public.daily_challenge_club_ranking('day', 20) club;
  perform pg_temp.assert_true(
    v_clubs = 'flamengo:15:2:Fã A,palmeiras:12:1:Rival',
    'the club board sums the fans of each club and skips players without a club'
  );

  select string_agg(ranking.display_name || ':' || ranking.rank, ',' order by ranking.rank)
  into v_players
  from public.daily_challenge_overall_ranking('day', 2, v_fan_b, 0) ranking;
  perform pg_temp.assert_true(
    v_players = 'Sem Time:1,Rival:2,Fã B:4',
    'the player board keeps its order and appends the caller outside the page'
  );

  select * into v_champion from public.daily_challenge_month_champion();
  perform pg_temp.assert_true(
    v_champion.display_name = 'Rival'
      and v_champion.total_points = 600
      and v_champion.month_start = (v_month_start - interval '1 month')::date,
    'the month champion is the #1 player of the previous calendar month'
  );

  v_snapshot := public.daily_home_snapshot(v_fan_a, v_today::text);
  perform pg_temp.assert_true(
    jsonb_array_length(v_snapshot->'club_top') = 2
      and v_snapshot#>>'{club_top,0,club_id}' = 'flamengo'
      and v_snapshot#>>'{month_champion,display_name}' = 'Rival'
      and v_snapshot#>>'{month_champion,month_start}' = ((v_month_start - interval '1 month')::date)::text
      and v_snapshot ? 'classic_champion',
    'daily_home_snapshot returns the top clubs and the previous-month champion'
  );

  perform pg_temp.assert_true(
    has_function_privilege('anon', 'public.daily_challenge_club_ranking(text,integer)', 'execute')
      and has_function_privilege('anon', 'public.daily_challenge_month_champion()', 'execute')
      and not has_function_privilege('anon', 'public.daily_challenge_ranked_totals(date,date)', 'execute')
      and not has_function_privilege('authenticated', 'public.daily_challenge_period_window(text,integer)', 'execute'),
    'browser roles read the club board and the champion, not the internal helpers'
  );
end;
$$;

-- Daily submission returns a claim and the published agenda.
do $$
declare
  v_result jsonb;
begin
  v_result := public.begin_daily_challenge_submission(
    '00000000-0000-4000-8000-000000000001',
    '2026-09-04:br',
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    5,
    repeat('b', 64),
    'db-verify'
  );
  perform pg_temp.assert_true(
    jsonb_typeof(v_result) = 'object'
      and v_result->'claimed' = 'true'::jsonb
      and jsonb_typeof(v_result->'agenda') = 'object'
      and jsonb_typeof(v_result->'paid') = 'boolean'
      and (v_result->>'server_engine_version')::integer = 5
      and v_result->>'server_engine_fingerprint' = repeat('b', 64)
      and v_result->>'server_build_id' = 'db-verify',
    'begin_daily_challenge_submission returns its JSON shape'
  );
end;
$$;

-- Season windows preserve history. S3 has 21 days, S4 has 22 days, and S5 onward have 21 days.
do $$
declare
  v_case record;
  v_window record;
  v_current record;
  v_previous record;
begin
  for v_case in
    select * from (values
      ('2026-08-10T12:00Z'::timestamptz, '2026-08-06', '2026-08-22T03:00Z'::timestamptz, 1),
      ('2026-08-25T12:00Z'::timestamptz, '2026-08-22', '2026-09-06T03:00Z'::timestamptz, 2),
      ('2026-09-08T12:00Z'::timestamptz, '2026-09-06', '2026-09-27T03:00Z'::timestamptz, 3),
      ('2026-09-28T12:00Z'::timestamptz, '2026-09-27', '2026-10-19T03:00Z'::timestamptz, 4),
      ('2026-10-18T12:00Z'::timestamptz, '2026-09-27', '2026-10-19T03:00Z'::timestamptz, 4),
      ('2026-10-19T03:00Z'::timestamptz, '2026-10-19', '2026-11-09T03:00Z'::timestamptz, 5),
      ('2026-11-09T03:00Z'::timestamptz, '2026-11-09', '2026-11-30T03:00Z'::timestamptz, 6),
      ('2026-12-21T02:59:59.999999Z'::timestamptz, '2026-11-30', '2026-12-21T03:00Z'::timestamptz, 7),
      ('2026-12-21T03:00Z'::timestamptz, '2026-12-21', '2027-01-11T03:00Z'::timestamptz, 8),
      ('2027-01-11T02:59:59.999999Z'::timestamptz, '2026-12-21', '2027-01-11T03:00Z'::timestamptz, 8),
      ('2027-01-11T03:00Z'::timestamptz, '2027-01-11', '2027-02-01T03:00Z'::timestamptz, 9)
    ) cases(at_time, season_key, season_end, season_number)
  loop
    select * into v_window from public.multiplayer_season_window_at(v_case.at_time);
    perform pg_temp.assert_true(
      v_window.season_key = v_case.season_key
        and v_window.season_end = v_case.season_end
        and v_window.season_number = v_case.season_number,
      'season window at ' || v_case.at_time::text
    );
    perform pg_temp.assert_true(
      public.multiplayer_arena_season_number(
        (v_case.at_time at time zone 'America/Sao_Paulo')::date
      ) = v_case.season_number,
      'Arena uses the Passport season number'
    );
    select * into v_window from public.multiplayer_season_window_at(v_window.season_end);
    perform pg_temp.assert_true(
      v_window.season_number = v_case.season_number + 1,
      'the next window starts at the previous end'
    );
  end loop;

  select * into v_current from public.multiplayer_season_window_at(now());
  select * into v_window from public.multiplayer_current_season_window();
  perform pg_temp.assert_true(
    v_window.season_start = v_current.season_start
      and v_window.season_end = v_current.season_end
      and v_window.season_key = v_current.season_key,
    'the current window uses the shared function'
  );
  select * into v_previous from public.multiplayer_previous_season_window();
  if v_current.season_number > 1 then
    perform pg_temp.assert_true(
      v_previous.season_end = v_current.season_start
        and v_previous.season_number = v_current.season_number - 1,
      'the previous window has the previous season number'
    );
  end if;
  if now() >= '2026-09-06T03:00Z'::timestamptz
    and now() < '2026-09-27T03:00Z'::timestamptz then
    perform pg_temp.assert_true(
      v_previous.season_number = 2 and v_previous.season_key = '2026-08-22',
      'the previous window during S3 is S2'
    );
  end if;
end;
$$;

-- Room constraints accept the three competitions and reject an incorrect capacity.
insert into public.multiplayer_rooms (
  id, code, visibility, competition, league, mode, capacity, status,
  seed, settings, creator_auth_user_id, engine_version
) values
  ('10000000-0000-4000-8000-000000001107', 'DBCOPA', 'public',
    'copaamerica', 'copaamerica', 'copaamerica', 16, 'lobby',
    1107, '{}', '00000000-0000-4000-8000-000000000001', 7),
  ('10000000-0000-4000-8000-000000001108', 'DBCLUB', 'public',
    'clubworldcup', 'clubworldcup', 'clubworldcup', 32, 'lobby',
    1108, '{}', '00000000-0000-4000-8000-000000000001', 7),
  ('10000000-0000-4000-8000-000000001112', 'DBSUDA', 'public',
    'sudamericana', 'sudamericana', 'sudamericana', 32, 'lobby',
    1112, '{}', '00000000-0000-4000-8000-000000000001', 7);

do $$
declare
  v_constraint text;
begin
  begin
    update public.multiplayer_rooms set capacity = 24
    where id = '10000000-0000-4000-8000-000000001107';
    raise exception 'Copa América accepted capacity 24';
  exception when check_violation then
    get stacked diagnostics v_constraint = constraint_name;
    perform pg_temp.assert_true(
      v_constraint = 'multiplayer_rooms_check',
      'the competition tuple rejects Copa América capacity 24'
    );
  end;
  begin
    update public.multiplayer_rooms set capacity = 36
    where id = '10000000-0000-4000-8000-000000001112';
    raise exception 'Copa Sudamericana accepted capacity 36';
  exception when check_violation then
    get stacked diagnostics v_constraint = constraint_name;
    perform pg_temp.assert_true(
      v_constraint = 'multiplayer_rooms_check',
      'the competition tuple rejects Copa Sudamericana capacity 36'
    );
  end;
  begin
    update public.multiplayer_rooms set league = 'libertadores', mode = 'libertadores'
    where id = '10000000-0000-4000-8000-000000001112';
    raise exception 'Copa Sudamericana accepted the Libertadores league';
  exception when check_violation then
    get stacked diagnostics v_constraint = constraint_name;
    perform pg_temp.assert_true(
      v_constraint = 'multiplayer_rooms_check',
      'the competition tuple rejects a Copa Sudamericana room with another league'
    );
  end;
  begin
    insert into public.multiplayer_results (
      room_id, room_code, competition, user_id, display_name, final_rank,
      engine_version, server_verified, human_count
    ) values (
      gen_random_uuid(), 'DBSUDA', 'sudamericanas',
      '00000000-0000-4000-8000-000000000001', 'Result check fixture', 1, 7, true, 4
    );
    raise exception 'multiplayer_results accepted an unknown competition';
  exception when check_violation then
    get stacked diagnostics v_constraint = constraint_name;
    perform pg_temp.assert_true(
      v_constraint = 'multiplayer_results_competition_check',
      'the result competition list rejects an unknown competition'
    );
  end;
end;
$$;

-- Bundesliga, Serie A and Ligue 1 rooms (0204): 18, 20 and 18 seats, each on its own league.
insert into public.multiplayer_rooms (
  id, code, visibility, competition, league, mode, capacity, status,
  seed, settings, creator_auth_user_id, engine_version
) values
  ('10000000-0000-4000-8000-000000001113', 'DBBUND', 'public',
    'bundesliga', 'bundesliga', 'roundRobin', 18, 'lobby',
    1113, '{}', '00000000-0000-4000-8000-000000000001', 8),
  ('10000000-0000-4000-8000-000000001114', 'DBSERA', 'public',
    'seriea', 'seriea', 'roundRobin', 20, 'lobby',
    1114, '{}', '00000000-0000-4000-8000-000000000001', 8),
  ('10000000-0000-4000-8000-000000001115', 'DBLIG1', 'public',
    'ligue1', 'ligue1', 'roundRobin', 18, 'lobby',
    1115, '{}', '00000000-0000-4000-8000-000000000001', 8);

do $$
declare
  v_constraint text;
begin
  begin
    update public.multiplayer_rooms set capacity = 20
    where id = '10000000-0000-4000-8000-000000001113';
    raise exception 'Bundesliga accepted capacity 20';
  exception when check_violation then
    get stacked diagnostics v_constraint = constraint_name;
    perform pg_temp.assert_true(
      v_constraint = 'multiplayer_rooms_check',
      'the competition tuple rejects Bundesliga capacity 20'
    );
  end;
  begin
    update public.multiplayer_rooms set capacity = 18
    where id = '10000000-0000-4000-8000-000000001114';
    raise exception 'Serie A accepted capacity 18';
  exception when check_violation then
    get stacked diagnostics v_constraint = constraint_name;
    perform pg_temp.assert_true(
      v_constraint = 'multiplayer_rooms_check',
      'the competition tuple rejects Serie A capacity 18'
    );
  end;
  begin
    update public.multiplayer_rooms set league = 'english'
    where id = '10000000-0000-4000-8000-000000001115';
    raise exception 'Ligue 1 accepted the English league';
  exception when check_violation then
    get stacked diagnostics v_constraint = constraint_name;
    perform pg_temp.assert_true(
      v_constraint = 'multiplayer_rooms_check',
      'the competition tuple rejects a Ligue 1 room with another league'
    );
  end;
  begin
    insert into public.multiplayer_results (
      room_id, room_code, competition, user_id, display_name, final_rank,
      engine_version, server_verified, human_count
    ) values (
      gen_random_uuid(), 'DBLIG1', 'ligue2',
      '00000000-0000-4000-8000-000000000001', 'Result check fixture', 1, 8, true, 4
    );
    raise exception 'multiplayer_results accepted an unknown competition';
  exception when check_violation then
    get stacked diagnostics v_constraint = constraint_name;
    perform pg_temp.assert_true(
      v_constraint = 'multiplayer_results_competition_check',
      'the result competition list rejects an unknown competition'
    );
  end;
end;
$$;

-- Liga MX, Argentina and MLS rooms (0208): 18, 30 and 30 seats, each on its own league, mode
-- knockout2002.
insert into public.multiplayer_rooms (
  id, code, visibility, competition, league, mode, capacity, status,
  seed, settings, creator_auth_user_id, engine_version
) values
  ('10000000-0000-4000-8000-000000001116', 'DBLGMX', 'public',
    'ligamx', 'ligamx', 'knockout2002', 18, 'lobby',
    1116, '{}', '00000000-0000-4000-8000-000000000001', 8),
  ('10000000-0000-4000-8000-000000001117', 'DBARGE', 'public',
    'argentina', 'argentina', 'knockout2002', 30, 'lobby',
    1117, '{}', '00000000-0000-4000-8000-000000000001', 8),
  ('10000000-0000-4000-8000-000000001118', 'DBMLSX', 'public',
    'mls', 'mls', 'knockout2002', 30, 'lobby',
    1118, '{}', '00000000-0000-4000-8000-000000000001', 8);

do $$
declare
  v_constraint text;
begin
  begin
    update public.multiplayer_rooms set capacity = 30
    where id = '10000000-0000-4000-8000-000000001116';
    raise exception 'Liga MX accepted capacity 30';
  exception when check_violation then
    get stacked diagnostics v_constraint = constraint_name;
    perform pg_temp.assert_true(
      v_constraint = 'multiplayer_rooms_check',
      'the competition tuple rejects Liga MX capacity 30'
    );
  end;
  begin
    update public.multiplayer_rooms set mode = 'roundRobin'
    where id = '10000000-0000-4000-8000-000000001117';
    raise exception 'Argentina accepted the roundRobin mode';
  exception when check_violation then
    get stacked diagnostics v_constraint = constraint_name;
    perform pg_temp.assert_true(
      v_constraint = 'multiplayer_rooms_check',
      'the competition tuple rejects an Argentina room in another mode'
    );
  end;
  begin
    update public.multiplayer_rooms set league = 'brasileirao'
    where id = '10000000-0000-4000-8000-000000001118';
    raise exception 'MLS accepted the Brazilian league';
  exception when check_violation then
    get stacked diagnostics v_constraint = constraint_name;
    perform pg_temp.assert_true(
      v_constraint = 'multiplayer_rooms_check',
      'the competition tuple rejects an MLS room with another league'
    );
  end;
end;
$$;

select pg_temp.assert_true(
  public.trophy_room_mp_career_key('ligamx') = 'ligamx|knockout2002'
    and public.trophy_room_mp_career_key('argentina') = 'argentina|knockout2002'
    and public.trophy_room_mp_career_key('mls') = 'mls|knockout2002',
  'the trophy career key of an Americas league room is its league and mode'
);

-- The seven Passport pages of season 7 (the six leagues and the Copa Sudamericana) are listed from
-- the start of season 7, public.engine_version_starts_at(8), whatever the order in which the
-- migrations, the functions and the clients go out (0210). The blocks below move that start, so
-- they do not depend on the day of the run; the real function comes back after the Passport blocks.
create temporary table smoke_engine_v8_start on commit drop as
select pg_get_functiondef('public.engine_version_starts_at(integer)'::regprocedure) as definition;

-- Engine v8 starts `p_from_now` from now (now() does not move inside this transaction); null: no start.
create function pg_temp.smoke_engine_v8_starts(p_from_now interval) returns void language plpgsql as $$
begin
  execute format(
    'create or replace function public.engine_version_starts_at(p_engine_version integer)
     returns timestamptz language sql stable set search_path = '''' as
     $start$ select case when p_engine_version = 8 then now() + %L::interval end $start$',
    p_from_now);
end;
$$;

-- The Passport miles (0225) start with season 7 too, by public.multiplayer_pass_starts_at(), and
-- from then on the bonus of the season total is the one of the level. The Passport blocks below
-- test the rule of the seasons before it (the x1.10 of the 36 stamps) on rooms played "now", so
-- they keep the miles off whatever the day of the run; supabase/tests/passport-miles.sql tests the
-- miles. The real function comes back with the start of engine v8.
create temporary table smoke_pass_start on commit drop as
select pg_get_functiondef('public.multiplayer_pass_starts_at()'::regprocedure) as definition;
create or replace function public.multiplayer_pass_starts_at()
returns timestamptz language sql stable set search_path = '' as $start$ select null::timestamptz $start$;

select set_config('request.jwt.claims',
  '{"role":"authenticated","sub":"00000000-0000-4000-8000-000000000003"}', true);

do $$
declare
  v_older constant text[] := array[
    'worldcup', 'worldcup2026', 'brasileirao', 'brasileirao2026', 'brasileirao_knockout', 'copadobrasil',
    'english', 'champions', 'libertadores', 'euro', 'copaamerica', 'clubworldcup', 'weekend'];
  v_season7 constant text[] := array['sudamericana', 'bundesliga', 'seriea', 'ligue1', 'mls', 'ligamx', 'argentina'];
  v_pages text[];
begin
  -- One microsecond before the start.
  perform pg_temp.smoke_engine_v8_starts(interval '1 microsecond');
  select array_agg(family order by ordinality) into v_pages
  from public.multiplayer_passport_status() with ordinality;
  perform pg_temp.assert_true(
    v_pages = v_older,
    'before season 7 the Passport lists the thirteen older pages in their order'
  );
  perform pg_temp.assert_true(
    not (v_pages && v_season7),
    'before season 7 the Passport lists no page of a season 7 competition'
  );
end;
$$;

-- A stored result of one of them opens no page before the start either. The rows are rolled back,
-- and with them what the writer stored for them.
savepoint smoke_season7_early;
insert into public.multiplayer_results (
  room_id, room_code, competition, user_id, display_name, final_rank,
  engine_version, server_verified, human_count, stars, encyclopedia, season_started_at
)
select gen_random_uuid(), 'DBSEASON7EARLY', family,
  '00000000-0000-4000-8000-000000000003', 'Passport fixture', 1,
  5, true, 4, false, false, now()
from unnest(array['sudamericana', 'bundesliga', 'seriea', 'ligue1', 'mls', 'ligamx', 'argentina']) family;
-- @standings
select pg_temp.assert_true(
  (select array_agg(family order by ordinality) = array[
      'worldcup', 'worldcup2026', 'brasileirao', 'brasileirao2026', 'brasileirao_knockout', 'copadobrasil',
      'english', 'champions', 'libertadores', 'euro', 'copaamerica', 'clubworldcup', 'weekend']
    from public.multiplayer_passport_status() with ordinality),
  'a stored result of a season 7 competition opens no Passport page before season 7'
);
rollback to savepoint smoke_season7_early;
release savepoint smoke_season7_early;
select pg_temp.assert_true(
  not exists (select 1 from public.multiplayer_results where room_code = 'DBSEASON7EARLY'),
  'the early season 7 fixture rows are gone before the next Passport block'
);

do $$
declare
  v_older constant text[] := array[
    'worldcup', 'worldcup2026', 'brasileirao', 'brasileirao2026', 'brasileirao_knockout', 'copadobrasil',
    'english', 'champions', 'libertadores', 'euro', 'copaamerica', 'clubworldcup', 'weekend'];
  v_season7 constant text[] := array['sudamericana', 'bundesliga', 'seriea', 'ligue1', 'mls', 'ligamx', 'argentina'];
  v_pages text[];
begin
  -- No start in the season calendar keeps them closed.
  perform pg_temp.smoke_engine_v8_starts(null);
  select array_agg(family order by ordinality) into v_pages
  from public.multiplayer_passport_status() with ordinality;
  perform pg_temp.assert_true(
    public.engine_version_starts_at(8) is null and v_pages = v_older,
    'without a start of engine v8 the Passport lists the thirteen older pages'
  );

  -- At the start itself the seven pages are there.
  perform pg_temp.smoke_engine_v8_starts(interval '0');
  perform pg_temp.assert_true(
    (select count(*) = 20 and count(*) filter (where family = any(v_season7)) = 7
      from public.multiplayer_passport_status()),
    'at the start of season 7 the Passport lists its seven new pages'
  );
end;
$$;

-- Season 7 started yesterday for the Passport blocks that follow.
select pg_temp.smoke_engine_v8_starts(interval '-1 day');

-- Passport exposes twenty families in the established order.
select pg_temp.assert_true(
  (select count(*) = 20 from public.multiplayer_passport_status()),
  'Passport exposes twenty families'
);
select pg_temp.assert_true(
  (select array_agg(family order by ordinality) = array[
      'worldcup', 'worldcup2026', 'brasileirao', 'brasileirao2026', 'brasileirao_knockout', 'copadobrasil',
      'english', 'bundesliga', 'seriea', 'ligue1', 'ligamx', 'argentina', 'mls',
      'champions', 'libertadores', 'euro', 'copaamerica', 'clubworldcup', 'sudamericana', 'weekend']
    from public.multiplayer_passport_status() with ordinality),
  'Passport lists the six league pages after the Premier League: Champions League is 14, Copa América 17, Club World Cup 18, Copa Sudamericana 19 and the Weekend League 20'
);
select pg_temp.assert_true(
  has_function_privilege('authenticated', 'public.multiplayer_passport_status()', 'EXECUTE')
    and not has_function_privilege('anon', 'public.multiplayer_passport_status()', 'EXECUTE'),
  'Passport status remains private to authenticated users'
);

-- Every room competition is its own Passport page (multiplayer_passport_family, 0210): a Bundesliga,
-- Serie A or Ligue 1 result does not count on the Champions League page, nor a Liga MX, Argentina
-- or MLS result on the Copa Libertadores page.
select pg_temp.assert_true(
  (select bool_and(public.multiplayer_passport_family(competition) = competition)
    from unnest(array[
      'bundesliga', 'seriea', 'ligue1', 'ligamx', 'argentina', 'mls',
      'champions', 'libertadores', 'english', 'copaamerica', 'sudamericana', 'weekend']) competition)
    and public.multiplayer_passport_family(null) is null,
  'every competition, the six league rooms included, is its own Passport family'
);
select pg_temp.assert_true(
  not has_function_privilege('authenticated', 'public.multiplayer_passport_family(text)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.multiplayer_passport_family(text)', 'EXECUTE'),
  'the Passport family map is not a client function'
);

-- One result of each league stamps the page of that league and nothing on the Champions League or
-- the Copa Libertadores page. The fixture rows are rolled back before the next block, and with
-- them what the writer stored for them.
savepoint smoke_league_fixture;
insert into public.multiplayer_results (
  room_id, room_code, competition, user_id, display_name, final_rank,
  engine_version, server_verified, human_count, stars, encyclopedia, season_started_at
)
select gen_random_uuid(), 'DBLEAGUE', competition,
  '00000000-0000-4000-8000-000000000003', 'League fixture', 1,
  5, true, 4, competition in ('seriea', 'argentina'), competition in ('ligue1', 'mls'), now()
from unnest(array['bundesliga', 'seriea', 'ligue1', 'ligamx', 'argentina', 'mls']) competition;
-- @standings
do $$
declare
  v_pages bigint;
  v_league_pages bigint;
  v_stamped_leagues bigint;
  v_league_points bigint;
  v_other_rooms bigint;
  v_families bigint;
  v_rooms bigint;
  v_season_points bigint;
begin
  select count(*),
    count(*) filter (where family in ('bundesliga', 'seriea', 'ligue1', 'ligamx', 'argentina', 'mls')),
    count(*) filter (
      where family in ('bundesliga', 'seriea', 'ligue1', 'ligamx', 'argentina', 'mls')
        and rooms_played = 1 and titles = 1 and completed and not mastered and contribution_points > 0
        and (normal_completed::integer + encyclopedia_completed::integer + stars_completed::integer) = 1
        and normal_completed = (family in ('bundesliga', 'ligamx'))
        and stars_completed = (family in ('seriea', 'argentina'))
        and encyclopedia_completed = (family in ('ligue1', 'mls'))
    ),
    coalesce(sum(contribution_points) filter (where family in ('bundesliga', 'seriea', 'ligue1', 'ligamx', 'argentina', 'mls')), 0),
    coalesce(sum(rooms_played) filter (where family not in ('bundesliga', 'seriea', 'ligue1', 'ligamx', 'argentina', 'mls')), 0)
    into v_pages, v_league_pages, v_stamped_leagues, v_league_points, v_other_rooms
  from public.multiplayer_passport_status();
  select families_played, rooms_played, total_points into v_families, v_rooms, v_season_points
  from public.multiplayer_season_ranking_rows()
  where user_id = '00000000-0000-4000-8000-000000000003';
  perform pg_temp.assert_true(
    -- Twenty pages: the twelve regular ones, the Copa Sudamericana (0203), the six leagues (0210)
    -- and the Weekend League.
    v_pages = 20 and v_league_pages = 6,
    'each of the six league rooms has a Passport page'
  );
  perform pg_temp.assert_true(
    v_stamped_leagues = 6,
    'a result of each league room stamps its style on the page of that league'
  );
  perform pg_temp.assert_true(
    v_other_rooms = 0,
    'a league room result stamps no other page: nothing on the Champions League or the Copa Libertadores page'
  );
  perform pg_temp.assert_true(
    v_families = 6 and v_rooms = 6 and v_season_points = v_league_points and v_league_points > 0,
    'the six leagues are six families of the season total'
  );
end;
$$;
rollback to savepoint smoke_league_fixture;
release savepoint smoke_league_fixture;
select pg_temp.assert_true(
  not exists (select 1 from public.multiplayer_results where room_code = 'DBLEAGUE'),
  'the league fixture rows are gone before the next Passport block'
);

-- Ten mastered families do not earn the completion bonus.
insert into public.multiplayer_results (
  room_id, room_code, competition, user_id, display_name, final_rank,
  engine_version, server_verified, human_count, stars, encyclopedia, season_started_at
)
select gen_random_uuid(), 'DBPASSPORT', family,
  '00000000-0000-4000-8000-000000000003', 'Passport fixture', 1,
  5, true, 4, variant = 2, variant = 3, now()
from unnest(array[
  'worldcup', 'worldcup2026', 'brasileirao', 'brasileirao2026',
  'brasileirao_knockout', 'copadobrasil', 'english', 'champions', 'libertadores', 'euro'
]) family cross join generate_series(1, 3) variant;

-- @standings
select pg_temp.assert_true(
  (select families_played = 10 and passport_complete is false
      and total_points = (select sum(contribution_points) from public.multiplayer_passport_status())
    from public.multiplayer_season_ranking_rows()
    where user_id = '00000000-0000-4000-8000-000000000003'),
  'ten mastered families receive no completion bonus'
);

-- A mastered league page does not stand in for a missing bonus page (0210): with eleven of the
-- twelve bonus pages mastered, each league page in turn makes twelve mastered pages and no bonus.
-- The fixture rows of each turn are rolled back, and with them what the writer stored for them.
create function pg_temp.smoke_league_bonus_rooms(p_league text) returns void language sql as $$
  insert into public.multiplayer_results (
    room_id, room_code, competition, user_id, display_name, final_rank,
    engine_version, server_verified, human_count, stars, encyclopedia, season_started_at
  )
  select gen_random_uuid(), 'DBLEAGUEBONUS', family,
    '00000000-0000-4000-8000-000000000003', 'Passport fixture', 1,
    5, true, 4, variant = 2, variant = 3, now()
  from unnest(array['copaamerica', p_league]) family cross join generate_series(1, 3) variant;
$$;
create function pg_temp.smoke_league_bonus_check(p_league text) returns void language plpgsql as $$
declare
  v_league_mastered boolean;
  v_mastered bigint;
  v_page_points bigint;
  v_families bigint;
  v_complete boolean;
  v_total bigint;
begin
  select bool_or(mastered) filter (where family = p_league), count(*) filter (where mastered),
    sum(contribution_points)
    into v_league_mastered, v_mastered, v_page_points
  from public.multiplayer_passport_status();
  select families_played, passport_complete, total_points into v_families, v_complete, v_total
  from public.multiplayer_season_ranking_rows()
  where user_id = '00000000-0000-4000-8000-000000000003';
  perform pg_temp.assert_true(
    v_league_mastered and v_mastered = 12 and v_families = 12,
    'eleven bonus pages and a mastered league page are twelve mastered pages'
  );
  perform pg_temp.assert_true(
    v_complete is false,
    'a mastered league page does not replace a missing bonus page'
  );
  perform pg_temp.assert_true(
    v_total = v_page_points and v_page_points > 0,
    'eleven bonus pages and a mastered league page receive no ten percent bonus'
  );
end;
$$;

savepoint smoke_league_bonus;
select pg_temp.smoke_league_bonus_rooms('bundesliga');
-- @standings
select pg_temp.smoke_league_bonus_check('bundesliga');
rollback to savepoint smoke_league_bonus;
release savepoint smoke_league_bonus;

savepoint smoke_league_bonus;
select pg_temp.smoke_league_bonus_rooms('seriea');
-- @standings
select pg_temp.smoke_league_bonus_check('seriea');
rollback to savepoint smoke_league_bonus;
release savepoint smoke_league_bonus;

savepoint smoke_league_bonus;
select pg_temp.smoke_league_bonus_rooms('ligue1');
-- @standings
select pg_temp.smoke_league_bonus_check('ligue1');
rollback to savepoint smoke_league_bonus;
release savepoint smoke_league_bonus;

savepoint smoke_league_bonus;
select pg_temp.smoke_league_bonus_rooms('ligamx');
-- @standings
select pg_temp.smoke_league_bonus_check('ligamx');
rollback to savepoint smoke_league_bonus;
release savepoint smoke_league_bonus;

savepoint smoke_league_bonus;
select pg_temp.smoke_league_bonus_rooms('argentina');
-- @standings
select pg_temp.smoke_league_bonus_check('argentina');
rollback to savepoint smoke_league_bonus;
release savepoint smoke_league_bonus;

savepoint smoke_league_bonus;
select pg_temp.smoke_league_bonus_rooms('mls');
-- @standings
select pg_temp.smoke_league_bonus_check('mls');
rollback to savepoint smoke_league_bonus;
release savepoint smoke_league_bonus;

select pg_temp.assert_true(
  not exists (select 1 from public.multiplayer_results where room_code = 'DBLEAGUEBONUS'),
  'the league bonus fixture rows are gone before the next Passport block'
);

-- Both new result competitions count toward the twelve-family bonus.
insert into public.multiplayer_results (
  room_id, room_code, competition, user_id, display_name, final_rank,
  engine_version, server_verified, human_count, stars, encyclopedia, season_started_at
)
select gen_random_uuid(), 'DBPASSPORT', family,
  '00000000-0000-4000-8000-000000000003', 'Passport fixture', 1,
  5, true, 4, variant = 2, variant = 3, now()
from unnest(array['copaamerica', 'clubworldcup']) family
cross join generate_series(1, 3) variant;

-- @standings
select pg_temp.assert_true(
  (select families_played = 12 and passport_complete is true
      and total_points = (select floor(sum(contribution_points) * 1.10) from public.multiplayer_passport_status())
    from public.multiplayer_season_ranking_rows()
    where user_id = '00000000-0000-4000-8000-000000000003'),
  'twelve mastered families receive the ten percent completion bonus'
);
select pg_temp.assert_true(
  (select count(*) = 20
      and count(*) filter (where normal_completed) = 12
      and count(*) filter (where encyclopedia_completed) = 12
      and count(*) filter (where stars_completed) = 12
    from public.multiplayer_passport_status()),
  'all twelve regular Passport competitions expose the three completed styles'
);

-- A mastered Copa Sudamericana page gets its stamps but stays out of the bonus count (0203): the
-- thirteen mastered pages keep the bonus that the twelve regular pages give.
insert into public.multiplayer_results (
  room_id, room_code, competition, user_id, display_name, final_rank,
  engine_version, server_verified, human_count, stars, encyclopedia, season_started_at
)
select gen_random_uuid(), 'DBPASSPORT', 'sudamericana',
  '00000000-0000-4000-8000-000000000003', 'Passport fixture', 1,
  5, true, 4, variant = 2, variant = 3, now()
from generate_series(1, 3) variant;

-- @standings
select pg_temp.assert_true(
  (select normal_completed and encyclopedia_completed and stars_completed and rooms_played = 3
    from public.multiplayer_passport_status() where family = 'sudamericana'),
  'the Copa Sudamericana page exposes the three completed styles'
);
select pg_temp.assert_true(
  (select families_played = 13 and passport_complete is true
      and total_points = (select floor(sum(contribution_points) * 1.10) from public.multiplayer_passport_status())
    from public.multiplayer_season_ranking_rows()
    where user_id = '00000000-0000-4000-8000-000000000003'),
  'a mastered Copa Sudamericana page keeps the twelve-family completion bonus'
);

-- League pages get their stamps and their points but stay out of the bonus count (0210): the player
-- with the twelve bonus pages mastered keeps passport_complete and the x1.10 with league pages
-- started, and with the six of them mastered. The fixture rows are rolled back, and with them what
-- the writer stored for them.
savepoint smoke_league_bonus;
-- The points of the started pages, for the block of the mastered pages.
create temporary table smoke_league_bonus_started (points bigint) on commit drop;

-- One Normal room of each league: six pages started, none mastered.
insert into public.multiplayer_results (
  room_id, room_code, competition, user_id, display_name, final_rank,
  engine_version, server_verified, human_count, stars, encyclopedia, season_started_at
)
select gen_random_uuid(), 'DBLEAGUEBONUS', family,
  '00000000-0000-4000-8000-000000000003', 'Passport fixture', 1,
  5, true, 4, false, false, now()
from unnest(array['bundesliga', 'seriea', 'ligue1', 'ligamx', 'argentina', 'mls']) family;
-- @standings
do $$
declare
  v_started bigint;
  v_started_mastered bigint;
  v_started_families bigint;
  v_started_complete boolean;
  v_started_total bigint;
  v_started_points bigint;
begin
  select count(*) filter (where rooms_played = 1 and normal_completed and not mastered
        and family in ('bundesliga', 'seriea', 'ligue1', 'ligamx', 'argentina', 'mls')),
      count(*) filter (where mastered), sum(contribution_points)
    into v_started, v_started_mastered, v_started_points
  from public.multiplayer_passport_status();
  select families_played, passport_complete, total_points
    into v_started_families, v_started_complete, v_started_total
  from public.multiplayer_season_ranking_rows()
  where user_id = '00000000-0000-4000-8000-000000000003';
  insert into smoke_league_bonus_started (points) values (v_started_points);
  perform pg_temp.assert_true(
    v_started = 6 and v_started_mastered = 13 and v_started_families = 19,
    'six started league pages are six more families of the season and no mastered page'
  );
  perform pg_temp.assert_true(
    v_started_complete is true and v_started_total = floor(v_started_points * 1.10),
    'started league pages keep the twelve-family completion bonus'
  );
end;
$$;

-- The Estrelas and the Enciclopédia room of each league: the six pages mastered.
insert into public.multiplayer_results (
  room_id, room_code, competition, user_id, display_name, final_rank,
  engine_version, server_verified, human_count, stars, encyclopedia, season_started_at
)
select gen_random_uuid(), 'DBLEAGUEBONUS', family,
  '00000000-0000-4000-8000-000000000003', 'Passport fixture', 1,
  5, true, 4, variant = 2, variant = 3, now()
from unnest(array['bundesliga', 'seriea', 'ligue1', 'ligamx', 'argentina', 'mls']) family
cross join generate_series(2, 3) variant;
-- @standings
do $$
declare
  v_started_points bigint := (select points from smoke_league_bonus_started);
  v_league_mastered bigint;
  v_mastered bigint;
  v_families bigint;
  v_complete boolean;
  v_total bigint;
  v_points bigint;
begin
  select count(*) filter (where mastered and rooms_played = 3
        and family in ('bundesliga', 'seriea', 'ligue1', 'ligamx', 'argentina', 'mls')),
      count(*) filter (where mastered), sum(contribution_points)
    into v_league_mastered, v_mastered, v_points
  from public.multiplayer_passport_status();
  select families_played, passport_complete, total_points into v_families, v_complete, v_total
  from public.multiplayer_season_ranking_rows()
  where user_id = '00000000-0000-4000-8000-000000000003';
  perform pg_temp.assert_true(
    v_league_mastered = 6 and v_mastered = 19 and v_families = 19 and v_points > v_started_points,
    'the six league pages expose the three completed styles and add their points'
  );
  perform pg_temp.assert_true(
    v_complete is true,
    'mastered league pages keep passport_complete'
  );
  perform pg_temp.assert_true(
    v_total = floor(v_points * 1.10),
    'mastered league pages keep the ten percent completion bonus'
  );
end;
$$;
rollback to savepoint smoke_league_bonus;
release savepoint smoke_league_bonus;
select pg_temp.assert_true(
  not exists (select 1 from public.multiplayer_results where room_code = 'DBLEAGUEBONUS'),
  'the league bonus fixture rows are gone before the next Passport block'
);

-- The real start of engine v8 is back for the rest of the file.
do $$
begin
  execute (select definition from smoke_engine_v8_start);
  perform pg_temp.assert_true(
    pg_get_functiondef('public.engine_version_starts_at(integer)'::regprocedure) = (select definition from smoke_engine_v8_start),
    'the smoke puts back the real start of engine v8'
  );
  execute (select definition from smoke_pass_start);
  perform pg_temp.assert_true(
    pg_get_functiondef('public.multiplayer_pass_starts_at()'::regprocedure) = (select definition from smoke_pass_start)
      and public.multiplayer_pass_starts_at() = '2026-11-30T03:00:00Z'::timestamptz,
    'the smoke puts back the real start of the Passport miles, the start of season 7'
  );
end;
$$;

-- Recomputing a pre-S3 season preserves its original ten-competition Passport.
insert into public.multiplayer_results (
  room_id, room_code, competition, user_id, display_name, final_rank,
  engine_version, server_verified, human_count, stars, encyclopedia, season_started_at
)
select gen_random_uuid(), 'DBPASSPORTS2', family,
  '00000000-0000-4000-8000-000000000003', 'Passport fixture', 1,
  5, true, 4, variant = 2, variant = 3, '2026-09-01T12:00:00Z'::timestamptz
from unnest(array[
  'worldcup', 'worldcup2026', 'brasileirao', 'brasileirao2026',
  'brasileirao_knockout', 'copadobrasil', 'english', 'champions', 'libertadores', 'euro'
]) family cross join generate_series(1, 3) variant;

select pg_temp.assert_true(
  (select families_played = 10 and passport_complete is true
    from public.multiplayer_season_ranking_rows_for_window(
      '2026-08-22T03:00:00Z'::timestamptz,
      '2026-09-06T03:00:00Z'::timestamptz,
      '2026-08-22'
    )
    where user_id = '00000000-0000-4000-8000-000000000003'),
  'S2 recomputation keeps the ten-family completion rule'
);

-- Exercise both capacities before the v3 scoring cutover in every ranking function.
insert into auth.users (id, email, raw_app_meta_data, raw_user_meta_data)
values ('00000000-0000-4000-8000-000000001109', 'db-capacity@example.invalid', '{}', '{}');
insert into public.profiles (id, paid) values ('00000000-0000-4000-8000-000000001109', false)
on conflict (id) do nothing;

create function pg_temp.smoke_capacity_room(p_competition text, p_capacity integer) returns void language sql as $$
  insert into public.multiplayer_results (
    room_id, room_code, competition, user_id, display_name, final_rank,
    engine_version, server_verified, human_count, created_at
  ) values (
    gen_random_uuid(), 'DBCAPACITY', p_competition, '00000000-0000-4000-8000-000000001109', 'Capacity fixture', 1,
    5, true, p_capacity, '2026-07-30T12:00:00Z'
  );
$$;
-- p_expected: the overall total after this room, 150 more than after the room before it.
create function pg_temp.smoke_capacity_check(p_competition text, p_capacity integer, p_expected bigint)
returns void language plpgsql as $$
declare
  v_user uuid := '00000000-0000-4000-8000-000000001109';
begin
  perform pg_temp.assert_true(
    (select total_points = p_expected
      from public.multiplayer_overall_ranking_rows('all') where user_id = v_user),
    'overall ranking rows uses capacity ' || p_capacity::text
  );
  perform pg_temp.assert_true(
    (select total_points = p_expected
      from public.multiplayer_overall_ranking('all', 100, v_user, 0) where user_id = v_user),
    'overall ranking uses capacity ' || p_capacity::text
  );
  perform pg_temp.assert_true(
    (select total = 150
      from public.multiplayer_competition_ranking(p_competition, 'all', 100, v_user, 0)
      where user_id = v_user),
    'competition ranking uses capacity ' || p_capacity::text
  );
end;
$$;

select pg_temp.smoke_capacity_room('copaamerica', 16);
-- @standings
select pg_temp.smoke_capacity_check('copaamerica', 16, 150);
select pg_temp.smoke_capacity_room('clubworldcup', 32);
-- @standings
select pg_temp.smoke_capacity_check('clubworldcup', 32, 300);

-- Copa Sudamericana has its own competition ranking, with capacity 32 in the pre-v3 CASE.
select pg_temp.smoke_capacity_room('sudamericana', 32);
-- @standings
select pg_temp.assert_true(
  (select total = 150
    from public.multiplayer_competition_ranking('sudamericana', 'all', 100, '00000000-0000-4000-8000-000000001109', 0)
    where user_id = '00000000-0000-4000-8000-000000001109'),
  'competition ranking lists Copa Sudamericana with capacity 32'
);

-- The rollback removes every fixture and lets this file run twice.
-- Email funnel v2: behavior and authorization against actual PostgreSQL functions.
do $$
declare
  u uuid := '00000000-0000-4000-8000-000000001110';
  other_user uuid := '00000000-0000-4000-8000-000000001111';
  tok uuid;
  expired uuid;
  chosen uuid;
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  insert into auth.users(id,email,created_at,email_confirmed_at) values(u,'funnel@example.invalid',now()-interval '3 days',now()-interval '3 days'),(other_user,'other-funnel@example.invalid',now()-interval '3 days',now()-interval '3 days');
  insert into public.profiles(id,paid) values(u,false),(other_user,false) on conflict(id) do update set paid=false, paid_until=null;
  insert into public.email_sends(user_id,campaign,status,sent_at,funnel_version) values(u,'welcome-d0-v1','sent',now()-interval '2 days','v2');
  perform pg_temp.assert_true(exists(select 1 from public.email_welcome_candidates('welcome-d2-v1',100) c where c.user_id=u),'D0 no longer blocks D2');
  select id,attribution_token into chosen,tok from public.claim_email_send(u,'welcome-d2-v1');
  perform pg_temp.assert_true(chosen is not null,'D2 can be claimed');
  perform pg_temp.assert_true(not exists(select 1 from public.claim_email_send(u,'welcome-d2-v1')),'same send cannot be claimed twice');
  update public.email_sends set status='sent',funnel_version='v2' where id=chosen;
  perform pg_temp.assert_true(not exists(select 1 from public.claim_email_send(u,'checkout-abandoned-v1')),'24-hour minimum protects recipient');
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  perform pg_temp.assert_true(public.record_email_funnel_event(tok,'visited'),'anonymous landing accepted');
  perform pg_temp.assert_true(not public.record_email_funnel_event(tok,'checkout_started','pix','monthly'),'anonymous checkout rejected');
  perform set_config('request.jwt.claims', json_build_object('role','authenticated','sub',other_user)::text, true);
  perform pg_temp.assert_true(not public.record_email_funnel_event(tok,'checkout_started','pix','monthly'),'forwarded token cannot attribute another member');
  perform set_config('request.jwt.claims', json_build_object('role','authenticated','sub',u)::text, true);
  perform pg_temp.assert_true(not public.record_email_funnel_event(tok,'checkout_started','cash','monthly'),'invalid method rejected');
  perform pg_temp.assert_true(public.record_email_funnel_event(tok,'checkout_started','pix','monthly'),'recipient checkout accepted');
  perform pg_temp.assert_true((select converted_at is null from public.email_sends where id=chosen),'checkout alone is not conversion');
  update public.profiles set paid=true, paid_until=now()+interval '30 days' where id=u;
  perform pg_temp.assert_true((select converted_at is not null and checkout_was_member=false from public.email_sends where id=chosen),'entitlement activation attributed');
  update public.profiles set paid=true, paid_until=now()+interval '30 days' where id=u;
  perform pg_temp.assert_true((select count(*)=1 from public.email_sends where user_id=u and converted_at is not null),'duplicate grant does not double count');
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform pg_temp.assert_true(not exists(select 1 from public.claim_email_send(u,'active-nonmember-v1')),'active members suppressed from acquisition');
  insert into public.email_suppressions(user_id,reason) values(other_user,'unsubscribed');
  perform pg_temp.assert_true(not exists(select 1 from public.claim_email_send(other_user,'welcome-d2-v1')),'unsubscribe enforced atomically');
  insert into public.email_sends(user_id,campaign,status,sent_at,funnel_version) values(u,'pix-renewal-v1:test','sent',now()-interval '8 days','v2') returning attribution_token into expired;
  perform pg_temp.assert_true(not public.record_email_funnel_event(expired,'visited'),'expired attribution rejected');
  perform pg_temp.assert_true((select sum(new_members)=1 and sum(renewals)=0 from public.email_funnel_report(now()-interval '10 days',now()+interval '1 day') where campaign in ('welcome-d0-v1','welcome-d2-v1','pix-renewal-v1')),'report counts one acquisition');
  perform pg_temp.assert_true((select sum(mature_accepted)=1 and sum(mature_new_members)=0 from public.email_funnel_report(now()-interval '10 days',now()+interval '1 day') where campaign in ('welcome-d0-v1','welcome-d2-v1','pix-renewal-v1')),'mature cohort excludes fresh sends');
  update public.email_sends set checkout_started_at=now()-interval '1 minute' where id=chosen;
  update public.email_sends set sent_at=now()-interval '1 hour' where attribution_token=expired;
  perform public.record_email_funnel_event(expired,'visited');
  perform set_config('request.jwt.claims', json_build_object('role','authenticated','sub',u)::text, true);
  perform public.record_email_funnel_event(expired,'checkout_started','pix','monthly');
  update public.profiles set paid_until=now()+interval '60 days' where id=u;
  perform pg_temp.assert_true((select converted_at is not null and checkout_was_member=true from public.email_sends where attribution_token=expired),'renewal separately attributed');
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
end; $$;

-- The 1-in-10 rule of the control group by itself, written again here so the tests can pick the
-- send keys an account notice would lose if it had a control group.
create function pg_temp.email_holdout_bucket(p_user_id uuid, p_campaign text) returns boolean
language sql immutable as $$
  select ('x' || substr(md5(p_user_id::text || ':' || p_campaign), 1, 8))::bit(32)::bigint % 10 = 0;
$$;

-- Email delivery hygiene (0192): confirmed addresses only, no sales email to a school address,
-- the 10% control group of the sales automations (never an account notice), the member audiences
-- by is_member() and the active audiences.
do $$
declare
  ok_user uuid := '00000000-0000-4000-8000-000000001920';
  unconfirmed uuid := '00000000-0000-4000-8000-000000001921';
  school uuid := '00000000-0000-4000-8000-000000001922';
  held uuid := '00000000-0000-4000-8000-000000001923';
  lapsed uuid := '00000000-0000-4000-8000-000000001924';
  quiet uuid := '00000000-0000-4000-8000-000000001925';
  everyone uuid[];
  sent_key text;
  held_key text;
  held_other_key text;
  retry_key text;
  notice_key text;
  school_notice_key text;
  n integer;
  held_out integer;
  rate numeric;
  claimed uuid;
  v_bad text;
begin
  everyone := array[ok_user, unconfirmed, school, held, lapsed, quiet];
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);

  -- What a school address is.
  foreach v_bad in array array[
    'a@escola.pr.gov.br', 'a@al.educacao.sp.gov.br', 'a@edu.mt.gov.br', 'a@aluno.senai.br',
    'a@uni9.edu.br', 'a@mail.fae.edu', 'A@ESTUDANTE.RS.GOV.BR', 'a@colegiogusmao.g12.br',
    'a@stu.mefis.k12.tr', 'a@portalsesisp.org.br', 'a@sesi-es.org.br', 'a@mail.bomjesus.br',
    'a@cnsrosario.com.br', ' a@escola.pr.gov.br ', 'a@academico.ifsul.edu.br', 'a@discente.ufg.br',
    'a@senaimgaluno.com.br', 'a@students.ocps.net', 'a@cesar.school', 'a@santamariaensino.com.br'
  ] loop
    perform pg_temp.assert_true(public.email_is_school_address(v_bad), 'school address not recognized: ' || v_bad);
  end loop;
  foreach v_bad in array array[
    'a@gmail.com', 'a@hotmail.com', 'a@privaterelay.appleid.com', 'a@icloud.com', 'a@yahoo.com.br',
    'escola@gmail.com', 'aluno.edu@outlook.com', 'a@eduardo.com.br', 'a@pr.gov.br', 'a@obsesion.com',
    'a@notbomjesus.br', '', 'not-an-address'
  ] loop
    perform pg_temp.assert_true(not public.email_is_school_address(v_bad), 'address taken for a school: ' || v_bad);
  end loop;
  perform pg_temp.assert_true(public.email_is_school_address(null) is false, 'a missing address is not a school');
  perform pg_temp.assert_true(
    public.email_campaign_is_account_notice('pix-renewal-v1')
      and public.email_campaign_is_account_notice('pix-renewal-v1:abc')
      and not public.email_campaign_is_account_notice('member-expired-v1:abc')
      and not public.email_campaign_is_account_notice('welcome-d0-v1')
      and not public.email_campaign_is_account_notice(null),
    'only the Pix renewal reminder is an account notice');

  -- The control group is 1 in 10 and never changes its answer.
  select count(*) filter (where public.email_automation_holdout(gen_random_uuid(), 'welcome-d0-v1'))::numeric / count(*)
    into rate from generate_series(1, 20000);
  perform pg_temp.assert_true(rate between 0.085 and 0.115, 'the control group is about 10% of the candidates');
  perform pg_temp.assert_true(
    (select bool_and(public.email_automation_holdout(held, 'k' || i) = public.email_automation_holdout(held, 'k' || i))
      from generate_series(1, 50) i)
      and not public.email_automation_holdout(null, 'welcome-d0-v1'),
    'the control group answer is stable');
  select 'member-expired-v1:' || i into held_key from generate_series(1, 500) i
    where public.email_automation_holdout(held, 'member-expired-v1:' || i) order by i limit 1;
  select 'member-expired-v1:' || i into held_other_key from generate_series(1, 500) i
    where not public.email_automation_holdout(held, 'member-expired-v1:' || i) order by i limit 1;
  select 'member-expired-v1:' || i into retry_key from generate_series(1, 500) i
    where public.email_automation_holdout(quiet, 'member-expired-v1:' || i) order by i limit 1;
  select 'member-expired-v1:' || i into sent_key from generate_series(1, 500) i
    where not public.email_automation_holdout(ok_user, 'member-expired-v1:' || i)
      and not public.email_automation_holdout(school, 'member-expired-v1:' || i)
      and not public.email_automation_holdout(unconfirmed, 'member-expired-v1:' || i) order by i limit 1;
  perform pg_temp.assert_true(
    held_key is not null and held_other_key is not null and retry_key is not null and sent_key is not null,
    'the control group fixtures found their send keys');

  -- An account notice has no control group. The keys below are the ones the 1-in-10 rule alone
  -- would hold out, so they are the reminders a control group would have swallowed.
  select 'pix-renewal-v1:' || i into notice_key from generate_series(1, 500) i
    where pg_temp.email_holdout_bucket(held, 'pix-renewal-v1:' || i) order by i limit 1;
  select 'pix-renewal-v1:' || i into school_notice_key from generate_series(1, 500) i
    where pg_temp.email_holdout_bucket(school, 'pix-renewal-v1:' || i) order by i limit 1;
  perform pg_temp.assert_true(
    notice_key is not null and school_notice_key is not null,
    'the account notice fixtures found a send key in the 10% bucket');
  select count(*) filter (where pg_temp.email_holdout_bucket(u, 'pix-renewal-v1:' || i)),
      count(*) filter (where public.email_automation_holdout(u, 'pix-renewal-v1:' || i))
    into n, held_out
    from (select gen_random_uuid() as u, i from generate_series(1, 20000) i) keys;
  perform pg_temp.assert_true(
    n between 1700 and 2300 and held_out = 0,
    'no Pix renewal reminder is held out, not even the 10% the bucket rule alone would take');
  perform pg_temp.assert_true(
    not public.email_automation_holdout(held, notice_key)
      and not public.email_automation_holdout(school, school_notice_key)
      and not exists (select 1 from generate_series(1, 500) i
        where public.email_automation_holdout(held, 'pix-renewal-v1:' || i)),
    'the Pix renewal reminder is outside the control group');
  -- The bucket rule of the test is the rule of the migration: on a sales key the two agree.
  perform pg_temp.assert_true(
    (select bool_and(pg_temp.email_holdout_bucket(u, c || ':' || i) = public.email_automation_holdout(u, c || ':' || i))
        and count(*) filter (where public.email_automation_holdout(u, c || ':' || i)) between 500 and 700
      from (select gen_random_uuid() as u, i from generate_series(1, 1000) i) keys,
        unnest(array['checkout-abandoned-v1', 'welcome-d0-v1', 'daily-lost-v1', 'member-expired-v1',
          'cta-winback-v1', 'annual-switch-v1']) c),
    'every sales automation keeps its 10% control group');

  insert into auth.users(id, email, created_at, email_confirmed_at) values
    (ok_user, 'hygiene-ok@example.invalid', now() - interval '3 hours', now() - interval '3 hours'),
    (unconfirmed, 'hygiene-typo@example.invalid', now() - interval '3 hours', null),
    (school, 'hygiene@escola.pr.gov.br', now() - interval '3 hours', now() - interval '3 hours'),
    (held, 'hygiene-held@example.invalid', now() - interval '3 hours', now() - interval '3 hours'),
    (lapsed, 'hygiene-lapsed@example.invalid', now() - interval '200 days', now() - interval '200 days'),
    (quiet, 'hygiene-quiet@example.invalid', now() - interval '200 days', now() - interval '200 days');
  insert into public.profiles(id, paid) select unnest(everyone), false
    on conflict (id) do update set paid = false, paid_until = null;
  -- The 472 accounts of the review: paid stayed true after the one-off Pix period ended.
  update public.profiles set paid = true, paid_until = now() - interval '10 days' where id = lapsed;

  -- Candidate lists drop what the claim would refuse.
  perform pg_temp.assert_true(
    (select array_agg(c.user_id order by c.user_id) = array[ok_user, held]
      from public.email_welcome_candidates('welcome-d0-v1', 400) c where c.user_id = any(everyone)),
    'the welcome email goes only to confirmed addresses outside schools');
  insert into public.email_automation_candidate_state(user_id, campaign, provider, language, attempted_at, attempt_key, source)
    select unnest(array[ok_user, unconfirmed, school, lapsed]), 'checkout-abandoned-v1', 'asaas', 'pt', now() - interval '2 days', 'db-verify', 'db-verify';
  perform pg_temp.assert_true(
    (select array_agg(c.user_id order by c.user_id) = array[ok_user, lapsed]
      from public.email_automation_candidates('checkout-abandoned-v1', 400) c where c.user_id = any(everyone)),
    'the abandoned checkout email goes only to confirmed addresses outside schools, by is_member()');
  perform pg_temp.assert_true(
    (select array_agg(r.user_id order by r.user_id) = array[ok_user, held, lapsed, quiet]
      from public.email_automation_recipients(everyone, 'member-expired-v1') r)
      and (select array_agg(r.user_id order by r.user_id) = array[ok_user, school, held, lapsed, quiet]
        from public.email_automation_recipients(everyone, 'pix-renewal-v1') r)
      and (select r.email = 'hygiene-ok@example.invalid' and r.language = 'pt'
        from public.email_automation_recipients(array[ok_user], 'daily-lost-v1') r)
      and not exists (select 1 from public.email_automation_recipients(array[]::uuid[], 'cta-winback-v1'))
      and not exists (select 1 from public.email_automation_recipients(null, 'cta-winback-v1')),
    'the recipients of an Edge-built campaign are confirmed, and a school gets only the account notice');
  foreach v_bad in array array['welcome-d0-v1', 'pix-renewal-v1:abc', 'all', ''] loop
    begin
      perform count(*) from public.email_automation_recipients(everyone, v_bad);
      perform pg_temp.assert_true(false, 'email recipients accepted the campaign: ' || v_bad);
    exception when sqlstate '22000' then
      perform pg_temp.assert_true(sqlerrm = 'invalid email campaign', 'email recipients campaign error: ' || v_bad);
    end;
  end loop;
  begin
    perform count(*) from public.email_automation_recipients(
      (select array_agg(gen_random_uuid()) from generate_series(1, 401)), 'daily-lost-v1');
    perform pg_temp.assert_true(false, 'email recipients accepted 401 accounts');
  exception when sqlstate '22000' then
    perform pg_temp.assert_true(sqlerrm = 'too-many-email-recipients', 'email recipients are bounded');
  end;
  perform pg_temp.assert_true(
    not has_function_privilege('anon', 'public.email_automation_recipients(uuid[], text)', 'execute')
      and not has_function_privilege('authenticated', 'public.email_automation_recipients(uuid[], text)', 'execute')
      and has_function_privilege('service_role', 'public.email_automation_recipients(uuid[], text)', 'execute')
      and not has_function_privilege('authenticated', 'public.email_is_school_address(text)', 'execute')
      and not has_function_privilege('authenticated', 'public.email_automation_holdout(uuid, text)', 'execute')
      and not has_function_privilege('authenticated', 'public.email_campaign_is_account_notice(text)', 'execute'),
    'the email recipient helpers stay server-only');
  perform set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', ok_user)::text, true);
  begin
    perform count(*) from public.email_automation_recipients(everyone, 'daily-lost-v1');
    perform pg_temp.assert_true(false, 'a client read the email recipients');
  exception when sqlstate '42501' then
    perform pg_temp.assert_true(sqlerrm = 'service-role-only', 'the email recipients are service-role-only');
  end;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);

  -- The claim: the last decision before a send.
  perform pg_temp.assert_true(
    not exists (select 1 from public.claim_email_send(unconfirmed, sent_key))
      and not exists (select 1 from public.email_sends where user_id = unconfirmed),
    'an unconfirmed address is never claimed and leaves no row');
  perform pg_temp.assert_true(
    not exists (select 1 from public.claim_email_send(school, sent_key))
      and not exists (select 1 from public.email_sends where user_id = school),
    'a school address gets no sales email');
  select id into claimed from public.claim_email_send(school, school_notice_key);
  perform pg_temp.assert_true(
    claimed is not null
      and (select count(*) = 1 and bool_and(status = 'pending') from public.email_sends where user_id = school),
    'a school address still gets the Pix renewal reminder, in the 10% bucket too');
  select id into claimed from public.claim_email_send(ok_user, sent_key);
  perform pg_temp.assert_true(
    claimed is not null and (select status = 'pending' from public.email_sends where id = claimed),
    'a confirmed address outside the control group is claimed');

  -- The reminder of an account in the 10% bucket is claimed to be sent, and no holdout row is left.
  select id into claimed from public.claim_email_send(held, notice_key);
  perform pg_temp.assert_true(
    claimed is not null
      and (select count(*) = 1 and bool_and(id = claimed and status = 'pending' and campaign = notice_key
          and claimed_at is not null)
        from public.email_sends where user_id = held),
    'the Pix renewal reminder of an account in the 10% bucket is claimed, never held out');
  delete from public.email_sends where user_id = held;

  perform pg_temp.assert_true(
    not exists (select 1 from public.claim_email_send(held, held_key, 'a')),
    'a candidate of the control group is not claimed');
  perform pg_temp.assert_true(
    (select count(*) = 1 and bool_and(status = 'holdout' and variant = 'a' and claimed_at is null
        and sent_at >= now() - interval '1 minute' and attempts = 0 and provider_message_id is null
        and funnel_version is null)
      from public.email_sends where user_id = held),
    'the control group is marked with one holdout row');
  perform pg_temp.assert_true(
    not exists (select 1 from public.claim_email_send(held, held_key))
      and (select count(*) = 1 from public.email_sends where user_id = held),
    'a held-out send stays held out');
  perform pg_temp.assert_true(
    not exists (select 1 from public.claim_email_send(held, held_other_key))
      and (select count(*) = 1 from public.email_sends where user_id = held),
    'a holdout row holds the cooldown of the other campaigns like a send');
  perform pg_temp.assert_true(
    not exists (select 1 from public.email_welcome_candidates('welcome-d0-v1', 400) c where c.user_id = held),
    'an account in a cooldown opened by a holdout row is no candidate');
  update public.email_sends set sent_at = now() - interval '8 days' where user_id = held;
  select id into claimed from public.claim_email_send(held, held_other_key);
  perform pg_temp.assert_true(claimed is not null, 'after the cooldown the held-out account gets other campaigns');
  -- A send that was already tried can have reached the inbox: it is retried, never moved to the control group.
  insert into public.email_sends(user_id, campaign, status, claimed_at, sent_at, attempts, next_attempt_at)
    values (quiet, retry_key, 'failed', null, now() - interval '2 hours', 1, now() - interval '1 hour');
  select id into claimed from public.claim_email_send(quiet, retry_key);
  perform pg_temp.assert_true(
    claimed is not null and (select status = 'pending' from public.email_sends where id = claimed),
    'a failed send in the 10% bucket is retried, not held out');
  begin
    insert into public.email_sends(user_id, campaign, status) values (quiet, 'db-verify-status', 'skipped');
    perform pg_temp.assert_true(false, 'an unknown email send status was accepted');
  exception when check_violation then null;
  end;
  -- The checkout queue forgets a held-out candidate like a sent one.
  insert into public.email_sends(user_id, campaign, status, sent_at)
    values (lapsed, 'checkout-abandoned-v1', 'holdout', now() - interval '30 days');
  perform pg_temp.assert_true(
    not exists (select 1 from public.email_automation_candidate_state where user_id = lapsed and campaign = 'checkout-abandoned-v1')
      and not exists (select 1 from public.email_automation_candidates('checkout-abandoned-v1', 400) c where c.user_id = lapsed),
    'a held-out checkout candidate leaves the queue');
  -- A later checkout queues the account again: the holdout row still answers for this campaign.
  insert into public.email_automation_candidate_state(user_id, campaign, provider, language, attempted_at, attempt_key, source)
    values (lapsed, 'checkout-abandoned-v1', 'asaas', 'pt', now() - interval '2 days', 'db-verify-again', 'db-verify');
  perform pg_temp.assert_true(
    exists (select 1 from public.email_automation_candidate_state where user_id = lapsed and campaign = 'checkout-abandoned-v1')
      and not exists (select 1 from public.email_automation_candidates('checkout-abandoned-v1', 400) c where c.user_id = lapsed),
    'a held-out checkout candidate is not a candidate again');
  delete from public.email_sends where user_id = any(everyone);
end; $$;

-- Broadcast audiences of 0192.
create function pg_temp.audience_ids(p_audience text) returns uuid[] language plpgsql as $$
declare ids uuid[] := '{}'; page_ids uuid[]; page integer := 1;
begin
  loop
    select array_agg(a.user_id) into page_ids from public.email_broadcast_audience_page(p_audience, page, 500) a;
    ids := ids || coalesce(page_ids[1:500], '{}');
    exit when coalesce(cardinality(page_ids), 0) <= 500;
    page := page + 1;
  end loop;
  return ids;
end; $$;
do $$
declare
  ok_user uuid := '00000000-0000-4000-8000-000000001920';
  unconfirmed uuid := '00000000-0000-4000-8000-000000001921';
  school uuid := '00000000-0000-4000-8000-000000001922';
  held uuid := '00000000-0000-4000-8000-000000001923';
  lapsed uuid := '00000000-0000-4000-8000-000000001924';
  quiet uuid := '00000000-0000-4000-8000-000000001925';
  everyone uuid[];
  mine uuid[];
begin
  everyone := array[ok_user, unconfirmed, school, held, lapsed, quiet];
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  update public.profiles set paid = true, paid_until = now() + interval '20 days' where id = held;

  select array_agg(id order by id) into mine from unnest(pg_temp.audience_ids('all')) id where id = any(everyone);
  perform pg_temp.assert_true(mine = array[ok_user, held, lapsed, quiet],
    'the whole-base audience keeps confirmed addresses outside schools');
  select array_agg(id order by id) into mine from unnest(pg_temp.audience_ids('members')) id where id = any(everyone);
  perform pg_temp.assert_true(mine = array[held], 'the members audience is who is a member now, not who has paid = true');
  select array_agg(id order by id) into mine from unnest(pg_temp.audience_ids('non-members')) id where id = any(everyone);
  perform pg_temp.assert_true(mine = array[ok_user, lapsed, quiet], 'a lapsed member is in the non-members audience');
  select array_agg(id order by id) into mine from unnest(pg_temp.audience_ids('non-members-30d')) id where id = any(everyone);
  perform pg_temp.assert_true(mine = array[ok_user], 'the recent non-members audience keeps its 30-day window');

  -- Activity: each of the three sources counts; a school and an unconfirmed address never enter.
  insert into public.trophy_room(user_id, updated_at) values
    (ok_user, now() - interval '5 days'), (school, now() - interval '1 day'), (unconfirmed, now() - interval '1 day')
    on conflict (user_id) do update set updated_at = excluded.updated_at;
  -- The anticheat trigger checks the day number of a live submission; this row is an old one.
  alter table public.daily_challenge_scores disable trigger user;
  insert into public.daily_challenge_scores(challenge_date, challenge_key, pool, daily_number, league, mode, user_id,
      display_name, points, wins, draws, losses, goal_difference, created_at)
    values (current_date - 40, (current_date - 40)::text || ':br', 'br', 1, 'brasileirao2026', 'roundRobin', lapsed, 'Hygiene', 1, 0, 1, 0, 0, now() - interval '40 days');
  alter table public.daily_challenge_scores enable trigger user;
  insert into public.multiplayer_results(room_id, room_code, competition, user_id, display_name, final_rank, created_at)
    values (gen_random_uuid(), 'DBV192', 'worldcup', held, 'Hygiene', 1, now() - interval '29 days');
  select array_agg(id order by id) into mine from unnest(pg_temp.audience_ids('active-30d')) id where id = any(everyone);
  perform pg_temp.assert_true(mine = array[ok_user, held],
    'active-30d is who played in the last 30 days, members included, outside schools');
  select array_agg(id order by id) into mine from unnest(pg_temp.audience_ids('active-90d')) id where id = any(everyone);
  perform pg_temp.assert_true(mine = array[ok_user, held, lapsed], 'active-90d is who played in the last 90 days');
  perform pg_temp.assert_true(
    (select count(*) = 2 from public.email_broadcast_audience_page('active-90d', 1, 1))
      and (select count(*) >= 1 from public.email_broadcast_audience_page('active-90d', 3, 1)),
    'the active audiences page like the named audiences');
  begin
    perform count(*) from public.email_broadcast_audience_page('active-60d', 1, 500);
    perform pg_temp.assert_true(false, 'an unknown active audience was accepted');
  exception when sqlstate '22000' then
    perform pg_temp.assert_true(sqlerrm = 'invalid-email-broadcast-audience', 'an unknown active audience is refused');
  end;

  -- An account notice: confirmed addresses only, and it still reaches a school.
  insert into public.account_notices(user_id, notice_key)
    select unnest(array[ok_user, unconfirmed, school]), 'db-verify-0192';
  select array_agg(id order by id) into mine from unnest(pg_temp.audience_ids('account-notice:db-verify-0192')) id;
  perform pg_temp.assert_true(mine = array[ok_user, school],
    'an account notice reaches a school address and never an unconfirmed one');
end; $$;

-- Provider events and the broadcast funnel (0195): what the webhook writes on a send, who it
-- suppresses, the provider ids of a broadcast batch and the report.
do $$
declare
  reader uuid := '00000000-0000-4000-8000-000000001950';
  renewer uuid := '00000000-0000-4000-8000-000000001951';
  unsubscribed uuid := '00000000-0000-4000-8000-000000001952';
  login_only uuid := '00000000-0000-4000-8000-000000001953';
  sso uuid := '00000000-0000-4000-8000-000000001954';
  refused uuid := '00000000-0000-4000-8000-000000001955';
  bystander uuid := '00000000-0000-4000-8000-000000001956';
  everyone uuid[];
  send_reader uuid;
  send_pending uuid;
  send_renewal uuid;
  send_unsubscribed uuid;
  send_refused uuid;
  send_failed uuid;
  first_delivery timestamptz := now() - interval '10 minutes';
  r jsonb;
  n integer;
  v_bad text;
begin
  everyone := array[reader, renewer, unsubscribed, login_only, sso, refused, bystander];
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  insert into auth.users(id, email, created_at, email_confirmed_at) values
    (bystander, 'provider-bystander@example.invalid', now() - interval '40 days', now() - interval '40 days'),
    (reader, 'provider-reader@example.invalid', now() - interval '40 days', now() - interval '40 days'),
    (renewer, 'provider-renewer@example.invalid', now() - interval '40 days', now() - interval '40 days'),
    (unsubscribed, 'provider-unsubscribed@example.invalid', now() - interval '40 days', now() - interval '40 days'),
    (login_only, 'provider-login@example.invalid', now() - interval '40 days', null),
    (refused, 'provider-refused@example.invalid', now() - interval '40 days', now() - interval '40 days');
  insert into auth.users(id, email, created_at, email_confirmed_at, is_sso_user) values
    (sso, 'provider-sso@example.invalid', now() - interval '40 days', now() - interval '40 days', true);
  perform public.ensure_email_broadcast_campaign('db-verify-0195-news', repeat('a', 64), true);

  insert into public.email_sends(user_id, campaign, status, sent_at, funnel_version, provider_message_id)
    values (reader, 'welcome-d0-v1', 'sent', now() - interval '1 hour', 'v2', 'resend-reader')
    returning id into send_reader;
  -- A broadcast send as the engine claims it: pending, with its token, before the provider id exists.
  insert into public.email_sends(user_id, campaign, status, claimed_at, sent_at, attempts, funnel_version)
    values (reader, 'db-verify-0195-news', 'pending', now(), now(), 1, 'v2')
    returning id into send_pending;
  insert into public.email_sends(user_id, campaign, status, sent_at, funnel_version, provider_message_id)
    values (renewer, 'pix-renewal-v1:db-verify', 'sent', now() - interval '1 hour', 'v2', 'resend-renewer')
    returning id into send_renewal;
  insert into public.email_sends(user_id, campaign, status, sent_at, funnel_version, provider_message_id)
    values (unsubscribed, 'db-verify-0195-news', 'sent', now() - interval '1 hour', 'v2', 'resend-unsubscribed')
    returning id into send_unsubscribed;
  insert into public.email_sends(user_id, campaign, status, sent_at, funnel_version, provider_message_id)
    values (refused, 'db-verify-0195-news', 'sent', now() - interval '1 hour', 'v2', 'resend-refused')
    returning id into send_refused;
  insert into public.email_suppressions(user_id, reason) values (unsubscribed, 'unsubscribe:db-verify-0195-news');

  -- Delivered, found by the tag while the engine has not stored the provider id yet.
  r := public.record_email_provider_event('delivered', ' resend-pending ', send_pending, 'provider-reader@example.invalid', first_delivery);
  perform pg_temp.assert_true(
    r = '{"matched": true, "matched_by": "send-id", "definitive": false, "suppressed": false}'::jsonb,
    'a delivered event finds its send by the send_id tag: ' || r::text);
  perform pg_temp.assert_true(
    (select delivered_at = first_delivery and provider_message_id = 'resend-pending' and status = 'pending'
        and bounced_at is null and bounce_type is null and complained_at is null
      from public.email_sends where id = send_pending),
    'a delivered event writes delivered_at and the provider id, and nothing else');
  -- The provider sends an event again when our answer is lost: the first time stays.
  perform public.record_email_provider_event('delivered', 'resend-pending', send_pending, null, now());
  perform public.record_email_provider_event('delivered', 'resend-other-id', send_pending, null, now());
  perform pg_temp.assert_true(
    (select delivered_at = first_delivery and provider_message_id = 'resend-pending' from public.email_sends where id = send_pending),
    'a repeated delivered event changes nothing');
  -- Found by the provider id when the email has no tag. No time, or a time ahead of the clock, is now.
  r := public.record_email_provider_event('delivered', 'resend-reader', null, null, now() + interval '3 days');
  perform pg_temp.assert_true(
    r = '{"matched": true, "matched_by": "message-id", "definitive": false, "suppressed": false}'::jsonb,
    'a delivered event finds its send by the provider id: ' || r::text);
  perform pg_temp.assert_true(
    (select delivered_at between now() - interval '1 minute' and now() from public.email_sends where id = send_reader),
    'an event cannot have happened after it was received');
  perform public.record_email_provider_event('delivered', 'resend-renewer');
  perform pg_temp.assert_true(
    (select delivered_at between now() - interval '1 minute' and now() from public.email_sends where id = send_renewal),
    'an event without a time happened now');
  perform pg_temp.assert_true(
    not exists (select 1 from public.email_suppressions where user_id in (reader, renewer, refused)),
    'a delivered email suppresses nobody');

  -- A temporary bounce stays on the send and suppresses nobody.
  r := public.record_email_provider_event('bounced', 'resend-reader', null, 'provider-reader@example.invalid', now(), 'Temporary', 'MailboxFull');
  perform pg_temp.assert_true(
    r = '{"matched": true, "matched_by": "message-id", "definitive": false, "suppressed": false}'::jsonb,
    'a temporary bounce is not definitive: ' || r::text);
  perform pg_temp.assert_true(
    (select bounced_at is not null and bounce_type = 'temporary' and bounce_subtype = 'mailboxfull'
      from public.email_sends where id = send_reader)
      and not exists (select 1 from public.email_suppressions where user_id = reader),
    'a temporary bounce is recorded and suppresses nobody');
  foreach v_bad in array array['Undetermined', 'Transient', '', 'permanent-ish'] loop
    r := public.record_email_provider_event('bounced', 'resend-reader', null, 'provider-reader@example.invalid', now(), v_bad, null);
    perform pg_temp.assert_true(
      (r->>'definitive')::boolean is false and not exists (select 1 from public.email_suppressions where user_id = reader),
      'only a permanent bounce suppresses: ' || v_bad);
  end loop;
  r := public.record_email_provider_event('bounced', 'resend-reader', null, null, now(), null, null);
  perform pg_temp.assert_true(
    (r->>'definitive')::boolean is false and not exists (select 1 from public.email_suppressions where user_id = reader),
    'a bounce without a type suppresses nobody');

  -- A definitive bounce suppresses the account, with the campaign in the reason.
  r := public.record_email_provider_event('bounced', 'resend-reader', null, null, now(), ' PERMANENT ', 'General');
  perform pg_temp.assert_true(
    r = '{"matched": true, "matched_by": "message-id", "definitive": true, "suppressed": true}'::jsonb,
    'a permanent bounce suppresses the account: ' || r::text);
  perform pg_temp.assert_true(
    (select reason = 'bounce:welcome-d0-v1' from public.email_suppressions where user_id = reader)
      and (select bounce_type = 'permanent' and bounce_subtype = 'general' from public.email_sends where id = send_reader),
    'the suppression names the bounce and the campaign');
  -- Again, and a later temporary bounce: one suppression row, the definitive answer stays.
  r := public.record_email_provider_event('bounced', 'resend-reader', null, null, now(), 'Permanent', 'General');
  perform pg_temp.assert_true((r->>'suppressed')::boolean is false, 'a repeated bounce suppresses once');
  perform public.record_email_provider_event('bounced', 'resend-reader', null, null, now(), 'Temporary', 'MailboxFull');
  perform pg_temp.assert_true(
    (select count(*) = 1 from public.email_suppressions where user_id = reader)
      and (select bounce_type = 'permanent' and bounce_subtype = 'general' from public.email_sends where id = send_reader),
    'a temporary bounce never replaces a permanent one');
  -- The other send of the same account is untouched.
  perform pg_temp.assert_true(
    (select bounced_at is null from public.email_sends where id = send_pending),
    'an event writes only on its own send');

  -- A spam complaint suppresses; the reason drops the key after the campaign.
  r := public.record_email_provider_event('complained', 'resend-renewer', send_renewal, 'provider-renewer@example.invalid', now());
  perform pg_temp.assert_true(
    r = '{"matched": true, "matched_by": "send-id", "definitive": true, "suppressed": true}'::jsonb,
    'a complaint suppresses the account: ' || r::text);
  perform pg_temp.assert_true(
    (select reason = 'complaint:pix-renewal-v1' from public.email_suppressions where user_id = renewer)
      and (select complained_at is not null and bounced_at is null from public.email_sends where id = send_renewal),
    'the suppression names the complaint and the campaign');
  -- An unsubscribe is what the reader asked for: its reason stays.
  r := public.record_email_provider_event('complained', 'resend-unsubscribed');
  perform pg_temp.assert_true(
    r = '{"matched": true, "matched_by": "message-id", "definitive": true, "suppressed": false}'::jsonb
      and (select reason = 'unsubscribe:db-verify-0195-news' from public.email_suppressions where user_id = unsubscribed)
      and (select complained_at is not null from public.email_sends where id = send_unsubscribed),
    'a complaint after an unsubscribe keeps the unsubscribe: ' || r::text);
  -- A send the provider refused because the address is on its own suppression list.
  r := public.record_email_provider_event('suppressed', 'resend-refused', null, null, now(), null, 'OnAccountSuppressionList');
  perform pg_temp.assert_true(
    r = '{"matched": true, "matched_by": "message-id", "definitive": true, "suppressed": true}'::jsonb
      and (select reason = 'provider-suppressed:db-verify-0195-news' from public.email_suppressions where user_id = refused)
      and (select bounced_at is not null and bounce_type = 'suppressed' and bounce_subtype = 'onaccountsuppressionlist'
        and delivered_at is null from public.email_sends where id = send_refused),
    'a send the provider suppressed suppresses the account: ' || r::text);

  -- An email no engine sent (the login code): no send row. Only a definitive event writes, by address.
  r := public.record_email_provider_event('delivered', 'resend-login-code', null, 'provider-login@example.invalid', now());
  perform pg_temp.assert_true(
    r = '{"matched": false, "matched_by": null, "definitive": false, "suppressed": false}'::jsonb,
    'a delivered login code writes nothing: ' || r::text);
  r := public.record_email_provider_event('bounced', 'resend-login-code', null, 'provider-login@example.invalid', now(), 'Temporary', 'General');
  perform pg_temp.assert_true(
    (r->>'suppressed')::boolean is false and not exists (select 1 from public.email_suppressions where user_id = login_only),
    'a temporary bounce of a login code suppresses nobody');
  r := public.record_email_provider_event('bounced', 'resend-login-code', gen_random_uuid(), '  Provider-Login@Example.INVALID ', now(), 'Permanent', 'General');
  perform pg_temp.assert_true(
    r = '{"matched": false, "matched_by": "address", "definitive": true, "suppressed": true}'::jsonb
      and (select reason = 'bounce' from public.email_suppressions where user_id = login_only),
    'a permanent bounce of a login code suppresses the account that owns the address: ' || r::text);
  select count(*) into n from public.email_suppressions;
  r := public.record_email_provider_event('complained', 'resend-nobody', null, 'provider-nobody@example.invalid', now());
  perform pg_temp.assert_true(
    r = '{"matched": false, "matched_by": null, "definitive": true, "suppressed": false}'::jsonb,
    'an address no account has suppresses nobody: ' || r::text);
  perform public.record_email_provider_event('complained', 'resend-nobody', null, null, now());
  perform public.record_email_provider_event('complained', 'resend-nobody', null, '', now());
  -- The address is compared, never matched as a pattern.
  perform public.record_email_provider_event('complained', null, null, '%', now());
  perform public.record_email_provider_event('complained', 'resend-nobody', null, 'provider-bystander%', now());
  perform public.record_email_provider_event('complained', 'resend-nobody', null, 'provider_bystander@example.invalid', now());
  perform public.record_email_provider_event('bounced', 'resend-sso', null, 'provider-sso@example.invalid', now(), 'Permanent', 'General');
  perform pg_temp.assert_true(
    (select count(*) = n from public.email_suppressions)
      and not exists (select 1 from public.email_suppressions where user_id in (sso, bystander)),
    'an event without an address, with a pattern for one, or of a single sign-on account suppresses nobody');
  -- An event with no id and no tag cannot land on a send that has no provider id.
  perform pg_temp.assert_true(
    (select count(*) = 0 from public.email_sends where user_id = any(everyone) and complained_at is not null and id not in (send_renewal, send_unsubscribed)),
    'an event without an id matches no send');

  foreach v_bad in array array['opened', 'email.bounced', 'DELIVERED', ''] loop
    begin
      perform public.record_email_provider_event(v_bad, 'resend-reader');
      perform pg_temp.assert_true(false, 'the provider event was accepted: ' || v_bad);
    exception when sqlstate '22000' then
      perform pg_temp.assert_true(sqlerrm = 'invalid-email-provider-event', 'provider event error: ' || v_bad);
    end;
  end loop;
  begin
    perform public.record_email_provider_event(null, 'resend-reader');
    perform pg_temp.assert_true(false, 'a null provider event was accepted');
  exception when sqlstate '22000' then null;
  end;

  -- The end of a broadcast batch: every pending recipient becomes sent with the id of its own email.
  insert into public.email_sends(user_id, campaign, status, claimed_at, sent_at, attempts, funnel_version)
    values (renewer, 'db-verify-0195-news', 'pending', now(), now(), 1, 'v2');
  insert into public.email_sends(user_id, campaign, status, sent_at, attempts, last_error)
    values (login_only, 'db-verify-0195-news', 'failed', now(), 1, 'resend-batch-failed')
    returning id into send_failed;
  begin
    perform public.complete_email_broadcast_batch('db-verify-0195-news', array[renewer, reader], array['only-one']);
    perform pg_temp.assert_true(false, 'a batch with one id for two recipients was accepted');
  exception when sqlstate '22000' then
    perform pg_temp.assert_true(sqlerrm = 'invalid-email-broadcast-batch', 'the batch arrays must be parallel');
  end;
  begin
    perform public.complete_email_broadcast_batch('db-verify-0195-news', array[renewer, reader], null);
    perform pg_temp.assert_true(false, 'a batch without the id array was accepted');
  exception when sqlstate '22000' then null;
  end;
  begin
    perform public.complete_email_broadcast_batch(' ', array[renewer], array['x']);
    perform pg_temp.assert_true(false, 'a batch without a campaign was accepted');
  exception when sqlstate '22000' then
    perform pg_temp.assert_true(sqlerrm = 'invalid-email-broadcast-campaign', 'the batch names its campaign');
  end;
  perform pg_temp.assert_true(
    public.complete_email_broadcast_batch('db-verify-0195-news', array[]::uuid[], array[]::text[]) = 0
      and public.complete_email_broadcast_batch('db-verify-0195-news', null, null) = 0
      and (select count(*) = 2 from public.email_sends where campaign = 'db-verify-0195-news' and status = 'pending'),
    'an empty batch completes nothing');
  -- renewer gets its id; reader's email was delivered before this call and keeps the id the webhook
  -- wrote; the failed and the already sent recipients of the same campaign are not touched.
  n := public.complete_email_broadcast_batch(
    'db-verify-0195-news',
    array[renewer, reader, login_only, unsubscribed],
    array[' resend-news-renewer ', null, 'resend-news-login', 'resend-news-other'],
    now() - interval '5 seconds');
  perform pg_temp.assert_true(n = 2, 'the batch completes its two pending sends, got ' || n);
  perform pg_temp.assert_true(
    (select status = 'sent' and provider_message_id = 'resend-news-renewer' and claimed_at is null
        and sent_at = now() - interval '5 seconds'
      from public.email_sends where user_id = renewer and campaign = 'db-verify-0195-news')
      and (select status = 'sent' and provider_message_id = 'resend-pending' and delivered_at = first_delivery
        from public.email_sends where id = send_pending)
      and (select status = 'failed' and provider_message_id is null and last_error = 'resend-batch-failed'
        from public.email_sends where id = send_failed)
      and (select provider_message_id = 'resend-unsubscribed' from public.email_sends where id = send_unsubscribed),
    'each recipient of the batch gets the id of its own email');
  perform pg_temp.assert_true(
    public.complete_email_broadcast_batch('db-verify-0195-news', array[renewer, reader], array['again-1', 'again-2']) = 0
      and (select provider_message_id = 'resend-news-renewer' from public.email_sends where user_id = renewer and campaign = 'db-verify-0195-news'),
    'a batch completes once');
  -- The broadcast send is measurable like an automation: its token records the visit.
  perform pg_temp.assert_true(
    public.record_email_funnel_event((select attribution_token from public.email_sends where id = send_pending), 'visited'),
    'the token of a broadcast send is accepted');
  perform pg_temp.assert_true(
    (select visited_at is not null from public.email_sends where id = send_pending),
    'the token of a broadcast send records the visit');

  -- The report: broadcasts next to the automations, with the delivery numbers.
  perform pg_temp.assert_true(
    (select kind = 'broadcast' and variant = 'main' and accepted = 4 and failed = 0 and pending = 0
        and delivered = 1 and bounced = 1 and complained = 1 and visited = 1 and checkouts = 0
      from public.email_funnel_report(now() - interval '1 day', now() + interval '1 day') where campaign = 'db-verify-0195-news'),
    'the report lists a broadcast with its delivery numbers: '
      || coalesce((select to_jsonb(f)::text from public.email_funnel_report(now() - interval '1 day', now() + interval '1 day') f where campaign = 'db-verify-0195-news'), 'no row'));
  perform pg_temp.assert_true(
    (select bool_and(kind = 'automation') and count(*) >= 2
      from public.email_funnel_report(now() - interval '1 day', now() + interval '1 day')
      where campaign in ('welcome-d0-v1', 'pix-renewal-v1'))
      and (select complained = 1 and delivered = 1 from public.email_funnel_report(now() - interval '1 day', now() + interval '1 day')
        where campaign = 'pix-renewal-v1' and kind = 'automation'),
    'the report keeps the automations as automations');

  perform pg_temp.assert_true(
    not has_function_privilege('anon', 'public.record_email_provider_event(text, text, uuid, text, timestamptz, text, text)', 'execute')
      and not has_function_privilege('authenticated', 'public.record_email_provider_event(text, text, uuid, text, timestamptz, text, text)', 'execute')
      and has_function_privilege('service_role', 'public.record_email_provider_event(text, text, uuid, text, timestamptz, text, text)', 'execute')
      and not has_function_privilege('anon', 'public.complete_email_broadcast_batch(text, uuid[], text[], timestamptz)', 'execute')
      and not has_function_privilege('authenticated', 'public.complete_email_broadcast_batch(text, uuid[], text[], timestamptz)', 'execute')
      and has_function_privilege('service_role', 'public.complete_email_broadcast_batch(text, uuid[], text[], timestamptz)', 'execute')
      and not has_function_privilege('anon', 'public.email_funnel_report(timestamptz, timestamptz)', 'execute')
      and not has_function_privilege('authenticated', 'public.email_funnel_report(timestamptz, timestamptz)', 'execute')
      and has_function_privilege('service_role', 'public.email_funnel_report(timestamptz, timestamptz)', 'execute'),
    'the provider event functions and the report stay server-only');
  perform set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', reader)::text, true);
  begin
    perform public.record_email_provider_event('complained', 'resend-renewer');
    perform pg_temp.assert_true(false, 'a client recorded a provider event');
  exception when sqlstate '42501' then
    perform pg_temp.assert_true(sqlerrm = 'service-role-only', 'provider events are service-role-only');
  end;
  begin
    perform public.complete_email_broadcast_batch('db-verify-0195-news', array[reader], array['x']);
    perform pg_temp.assert_true(false, 'a client completed a broadcast batch');
  exception when sqlstate '42501' then
    perform pg_temp.assert_true(sqlerrm = 'service-role-only', 'the batch completion is service-role-only');
  end;
  begin
    perform count(*) from public.email_funnel_report(now() - interval '1 day', now());
    perform pg_temp.assert_true(false, 'a client read the funnel report');
  exception when sqlstate '42501' then null;
  end;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);

  delete from public.email_sends where user_id = any(everyone);
  delete from public.email_suppressions where user_id = any(everyone);
  delete from public.email_broadcast_campaigns where campaign = 'db-verify-0195-news';
end; $$;

-- An analytics write failure must never roll back a membership grant.
create function pg_temp.break_email_attribution() returns trigger language plpgsql as $$ begin raise exception 'intentional-test-measurement-failure'; end; $$;
update public.email_sends set converted_at=null where campaign='pix-renewal-v1:test';
create trigger test_break_email_attribution before update of converted_at on public.email_sends for each row execute function pg_temp.break_email_attribution();
update public.profiles set paid_until=now()+interval '90 days' where id='00000000-0000-4000-8000-000000001110';
select pg_temp.assert_true((select paid_until > now()+interval '89 days' from public.profiles where id='00000000-0000-4000-8000-000000001110'),'measurement failure leaves granted access intact');
drop trigger test_break_email_attribution on public.email_sends;

-- Asaas payment grants use payment IDs and preserve legacy access.
do $$
declare
  v_now timestamptz := now();
  v_alias uuid := '00000000-0000-4000-8000-000000001120';
  v_renewal uuid := '00000000-0000-4000-8000-000000001121';
  v_indefinite uuid := '00000000-0000-4000-8000-000000001122';
  v_expired uuid := '00000000-0000-4000-8000-000000001123';
  v_provision uuid := '00000000-0000-4000-8000-000000001124';
  v_other uuid := '00000000-0000-4000-8000-000000001125';
  v_atomic uuid := '00000000-0000-4000-8000-000000001126';
  v_out_of_order uuid := '00000000-0000-4000-8000-000000001127';
  v_before timestamptz;
  v_result boolean;
  v_denied boolean := false;
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform pg_temp.assert_true(
    not has_function_privilege(
      'anon',
      'public.grant_asaas_payment(uuid,text,text,text,text,text,timestamptz,integer,timestamptz,jsonb,boolean,text,boolean)',
      'EXECUTE'
    ),
    'anonymous role cannot execute Asaas payment grants'
  );
  perform pg_temp.assert_true(
    has_function_privilege(
      'service_role',
      'public.grant_asaas_payment(uuid,text,text,text,text,text,timestamptz,integer,timestamptz,jsonb,boolean,text,boolean)',
      'EXECUTE'
    ),
    'service role can execute Asaas payment grants'
  );

  insert into auth.users (id, email, created_at) values
    (v_alias, 'asaas-alias@example.invalid', v_now),
    (v_renewal, 'asaas-renewal@example.invalid', v_now),
    (v_indefinite, 'asaas-indefinite@example.invalid', v_now),
    (v_expired, 'asaas-expired@example.invalid', v_now),
    (v_provision, 'asaas-provision@example.invalid', v_now),
    (v_other, 'asaas-other@example.invalid', v_now),
    (v_atomic, 'asaas-atomic@example.invalid', v_now),
    (v_out_of_order, 'asaas-out-of-order@example.invalid', v_now);
  insert into public.profiles (
    id, paid, paid_until, renews_at, asaas_customer_id, asaas_subscription_id,
    asaas_checkout_id, asaas_canceled
  ) values
    (v_alias, true, v_now + interval '10 days', null, 'cus_alias', 'sub_alias', 'chk_alias', false),
    (v_renewal, true, v_now + interval '10 days', null, 'cus_renewal', 'sub_renewal', 'chk_shared', false),
    (v_indefinite, true, null, v_now + interval '20 days', 'cus_current', 'sub_current', 'chk_current', true),
    (v_expired, true, v_now - interval '50 days', v_now - interval '49 days', 'cus_expired', 'sub_expired', 'chk_expired', true),
    (v_other, false, null, null, null, null, null, false),
    (v_atomic, false, null, null, null, null, null, false),
    (v_out_of_order, true, v_now - interval '37 days', v_now - interval '20 days', 'cus_order', 'sub_order', 'chk_order', false)
  on conflict (id) do update set
    paid = excluded.paid,
    paid_until = excluded.paid_until,
    renews_at = excluded.renews_at,
    asaas_customer_id = excluded.asaas_customer_id,
    asaas_subscription_id = excluded.asaas_subscription_id,
    asaas_checkout_id = excluded.asaas_checkout_id,
    asaas_canceled = excluded.asaas_canceled;
  delete from public.profiles where id = v_provision;

  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  begin
    perform public.grant_asaas_payment(
      v_alias, 'pay_denied', null, null, null, 'PAYMENT_RECEIVED',
      v_now, 3600, null, '{}'
    );
  exception when sqlstate '42501' then
    v_denied := true;
  end;
  perform pg_temp.assert_true(v_denied, 'Asaas payment RPC checks the active role');
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);

  insert into public.billing_webhook_events (
    provider, grant_key, event_id, event_type, user_id, created_at
  ) values (
    'asaas', 'checkout:chk_alias', 'evt_checkout', 'CHECKOUT_PAID', v_alias,
    '2026-01-10T12:00:00Z'
  );
  v_before := (select paid_until from public.profiles where id = v_alias);
  v_result := public.grant_asaas_payment(
    v_alias, 'pay_initial', 'chk_alias', 'pay_initial', 'evt_initial',
    'PAYMENT_RECEIVED', '2026-01-09T12:00:00Z', 3600, null, '{}'
  );
  perform pg_temp.assert_true(not v_result, 'initial payment alias does not grant access twice');
  perform pg_temp.assert_true(
    (select paid_until = v_before from public.profiles where id = v_alias),
    'initial payment alias keeps the previous access end'
  );
  perform pg_temp.assert_true(
    exists (
      select 1 from public.billing_webhook_events
      where provider = 'asaas'
        and grant_key = 'checkout:chk_alias'
        and event_id = 'pay_initial'
        and event_type = 'CHECKOUT_PAYMENT_ALIAS'
        and created_at = '2026-01-10T12:00:00Z'
    ) and exists (
      select 1 from public.billing_webhook_events
      where provider = 'asaas'
        and grant_key = 'payment:pay_initial'
        and created_at = '2026-01-10T12:00:00Z'
    ),
    'initial payment keeps a permanent checkout alias and the legacy timestamp'
  );
  v_result := public.grant_billing_entitlement(
    'asaas', 'checkout:chk_alias', 'evt_late_checkout', 'CHECKOUT_PAID',
    v_alias, 3600, null, '{}'
  );
  perform pg_temp.assert_true(
    not v_result and (select paid_until = v_before from public.profiles where id = v_alias),
    'late checkout fallback is idempotent after initial payment linking'
  );

  insert into public.billing_webhook_events (
    provider, grant_key, event_id, event_type, user_id, created_at
  ) values
    ('asaas', 'checkout:chk_merge', 'evt_merge_legacy', 'CHECKOUT_PAID', v_alias, '2026-02-01T12:00:00Z'),
    ('asaas', 'payment:pay_merge', null, 'PAYMENT_RECEIVED', v_alias, '2026-02-02T12:00:00Z');
  v_result := public.grant_asaas_payment(
    v_alias, 'pay_merge', 'chk_merge', 'pay_merge', 'evt_merge',
    'PAYMENT_RECEIVED', '2026-02-01T12:00:00Z', 3600, null, '{}'
  );
  perform pg_temp.assert_true(
    not v_result and exists (
      select 1 from public.billing_webhook_events
      where provider = 'asaas'
        and grant_key = 'payment:pay_merge'
        and event_id = 'evt_merge_legacy'
        and created_at = '2026-02-02T12:00:00Z'
    ) and exists (
      select 1 from public.billing_webhook_events
      where provider = 'asaas'
        and grant_key = 'checkout:chk_merge'
        and event_type = 'CHECKOUT_PAYMENT_ALIAS'
    ),
    'existing payment grant merges its legacy checkout into a permanent alias'
  );

  insert into public.asaas_checkout_sessions (checkout_id, user_id)
  values
    ('chk_shared', v_renewal),
    ('chk_other', v_other),
    ('chk_order', v_out_of_order);
  insert into public.billing_webhook_events (
    provider, grant_key, event_id, event_type, user_id, created_at
  ) values (
    'asaas', 'checkout:chk_shared', 'evt_shared', 'CHECKOUT_PAID', v_renewal, v_now - interval '10 days'
  ), (
    'asaas', 'checkout:chk_order', 'evt_order_initial', 'CHECKOUT_PAID', v_out_of_order, v_now - interval '70 days'
  );
  insert into public.billing_attempts (
    provider, attempt_key, user_id, checkout_id, payment_id, plan, status,
    event_type, amount, currency, created_at, updated_at
  ) values
    ('asaas', 'payment:pay_renewal', v_renewal, 'chk_shared', 'pay_renewal', 'card', 'approved',
      'PAYMENT_RECEIVED', 10, 'BRL', v_now, v_now),
    ('asaas', 'payment:pay_missing_initial', v_renewal, 'chk_shared', 'pay_missing_initial', 'card', 'approved',
      'PAYMENT_RECEIVED', 10, 'BRL', v_now, v_now),
    ('asaas', 'payment:pay_provision', v_provision, 'chk_provision', 'pay_provision', 'pix', 'approved',
      'PAYMENT_RECEIVED', 12, 'BRL', v_now, v_now),
    ('asaas', 'payment:pay_foreign', v_other, 'chk_other', 'pay_foreign', 'card', 'approved',
      'PAYMENT_RECEIVED', 10, 'BRL', v_now, v_now);

  v_before := (select paid_until from public.profiles where id = v_renewal);
  v_result := public.grant_asaas_payment(
    v_renewal, 'pay_renewal', 'chk_shared', 'pay_initial', 'evt_renewal',
    'PAYMENT_RECEIVED', '2026-08-15T09:00:00Z', 3600, v_now + interval '30 days', '{}'
  );
  perform pg_temp.assert_true(v_result, 'renewal with the initial checkout grants access');
  perform pg_temp.assert_true(
    (select paid_until = v_before + interval '1 hour' from public.profiles where id = v_renewal),
    'renewal with the initial checkout extends access once'
  );
  perform pg_temp.assert_true(
    (select created_at = '2026-08-15T09:00:00Z'
      from public.billing_webhook_events
      where provider = 'asaas' and grant_key = 'payment:pay_renewal'),
    'new payment grant stores the provider approval time'
  );
  v_before := (select paid_until from public.profiles where id = v_renewal);
  v_result := public.grant_asaas_payment(
    v_renewal, 'pay_renewal', 'chk_shared', 'pay_initial', 'evt_retry',
    'PAYMENT_RECEIVED', '2026-08-15T09:00:00Z', 3600, null, '{}'
  );
  perform pg_temp.assert_true(
    not v_result and (select paid_until = v_before from public.profiles where id = v_renewal),
    'payment retry does not extend access twice'
  );

  v_result := public.grant_asaas_payment(
    v_renewal, 'pay_missing_initial', 'chk_shared', null, 'evt_missing_initial',
    'PAYMENT_RECEIVED', '2026-08-16T09:00:00Z', 3600, null, '{}'
  );
  perform pg_temp.assert_true(
    v_result and (select paid_until = v_before + interval '1 hour' from public.profiles where id = v_renewal),
    'missing initial payment ID grants the distinct payment'
  );

  v_result := public.grant_asaas_payment(
    v_provision, 'pay_provision', 'chk_provision', null, 'evt_provision', 'PAYMENT_RECEIVED',
    '2026-08-20T09:00:00Z', 3600, null,
    '{"asaas_customer_id":"cus_new","asaas_checkout_id":"chk_provision"}'
  );
  perform pg_temp.assert_true(
    v_result and exists (
      select 1 from public.profiles
      where id = v_provision
        and paid is true
        and paid_until = v_now + interval '1 hour'
        and asaas_customer_id = 'cus_new'
    ),
    'normal payment provisions a missing profile'
  );
  perform pg_temp.assert_true(
    exists (
      select 1 from public.billing_webhook_events
      where provider = 'asaas'
        and grant_key = 'checkout:chk_provision'
        and event_id = 'pay_provision'
        and event_type = 'CHECKOUT_PAYMENT_ALIAS'
    ),
    'new payment creates a permanent checkout fallback alias'
  );
  v_before := (select paid_until from public.profiles where id = v_provision);
  v_result := public.grant_billing_entitlement(
    'asaas', 'checkout:chk_provision', 'evt_late_provision', 'CHECKOUT_PAID',
    v_provision, 3600, null, '{}'
  );
  perform pg_temp.assert_true(
    not v_result and (select paid_until = v_before from public.profiles where id = v_provision),
    'late checkout fallback is idempotent after a new payment grant'
  );

  v_result := public.grant_asaas_payment(
    v_indefinite, 'pay_indefinite', 'chk_current', 'pay_first', 'evt_recovery',
    'PAYMENT_RECEIVED', v_now - interval '90 days', 2851200, v_now - interval '57 days',
    '{"asaas_customer_id":"cus_old","asaas_subscription_id":"sub_old","asaas_checkout_id":"chk_old","asaas_canceled":"false"}',
    true
  );
  perform pg_temp.assert_true(
    v_result and exists (
      select 1 from public.profiles
      where id = v_indefinite
        and paid is true
        and paid_until is null
        and renews_at = v_now + interval '20 days'
        and asaas_customer_id = 'cus_current'
        and asaas_subscription_id = 'sub_current'
        and asaas_checkout_id = 'chk_current'
        and asaas_canceled is true
    ),
    'recovery preserves indefinite access and current Asaas state'
  );
  perform pg_temp.assert_true(
    (select created_at = v_now - interval '90 days'
      from public.billing_webhook_events
      where provider = 'asaas' and grant_key = 'payment:pay_indefinite'),
    'recovery stores the provider approval time'
  );

  v_result := public.grant_asaas_payment(
    v_expired, 'pay_recovered_later', 'chk_expired', 'pay_first', 'evt_recovered_later',
    'PAYMENT_RECEIVED', v_now - interval '60 days', 2851200, v_now - interval '27 days',
    '{"asaas_customer_id":"cus_old","asaas_canceled":"false"}', true
  );
  perform pg_temp.assert_true(
    v_result and exists (
      select 1 from public.profiles profile
      where profile.id = v_expired
        and profile.paid_until = v_now - interval '27 days'
        and profile.renews_at = v_now - interval '49 days'
        and profile.asaas_customer_id = 'cus_expired'
        and profile.asaas_canceled is true
        and public.is_member(profile) is false
    ),
    'recovery repairs historical access without reviving cancellation'
  );
  v_before := (select paid_until from public.profiles where id = v_expired);
  v_result := public.grant_asaas_payment(
    v_expired, 'pay_recovered_older', 'chk_expired', 'pay_first', 'evt_recovered_older',
    'PAYMENT_RECEIVED', v_now - interval '100 days', 2851200, null, '{}', true
  );
  perform pg_temp.assert_true(
    v_result and (select paid_until = v_before from public.profiles where id = v_expired),
    'older recovery payment never shortens access'
  );

  v_result := public.grant_asaas_payment(
    v_out_of_order, 'pay_order_renewal', 'chk_order', 'pay_order_initial',
    'evt_order_renewal', 'PAYMENT_RECEIVED', v_now - interval '10 days',
    2851200, v_now + interval '23 days', '{}', true
  );
  perform pg_temp.assert_true(
    v_result
      and (select renews_at = v_now + interval '23 days'
        from public.profiles where id = v_out_of_order)
      and exists (
      select 1 from public.billing_webhook_events
      where provider = 'asaas'
        and grant_key = 'checkout:chk_order'
        and event_type = 'CHECKOUT_PAID'
        and created_at = v_now - interval '70 days'
    ),
    'newest recovery advances renewal date and leaves the legacy checkout unlinked'
  );
  v_before := (select paid_until from public.profiles where id = v_out_of_order);
  v_result := public.grant_asaas_payment(
    v_out_of_order, 'pay_order_initial', 'chk_order', 'pay_order_initial',
    'evt_order_initial_recovery', 'PAYMENT_RECEIVED', v_now - interval '70 days',
    2851200, v_now - interval '37 days', '{}', true
  );
  perform pg_temp.assert_true(
    not v_result
      and (select paid_until = v_before from public.profiles where id = v_out_of_order)
      and exists (
        select 1 from public.billing_webhook_events
        where provider = 'asaas'
          and grant_key = 'payment:pay_order_initial'
          and created_at = v_now - interval '70 days'
      ) and exists (
        select 1 from public.billing_webhook_events
        where provider = 'asaas'
          and grant_key = 'checkout:chk_order'
          and event_id = 'pay_order_initial'
          and event_type = 'CHECKOUT_PAYMENT_ALIAS'
      ),
    'initial recovery links the legacy grant without adding access'
  );
  v_result := public.grant_billing_entitlement(
    'asaas', 'checkout:chk_order', 'evt_order_late', 'CHECKOUT_PAID',
    v_out_of_order, 2851200, null, '{}'
  );
  perform pg_temp.assert_true(
    not v_result and (select paid_until = v_before from public.profiles where id = v_out_of_order),
    'out-of-order recovery keeps late checkout fallback idempotent'
  );

  begin
    perform public.grant_asaas_payment(
      v_alias, 'pay_foreign', 'chk_other', 'pay_first', 'evt_foreign',
      'PAYMENT_RECEIVED', v_now, 3600, null, '{}'
    );
    raise exception 'foreign payment ownership check did not fail';
  exception when sqlstate '22000' then
    null;
  end;
  perform pg_temp.assert_true(
    not exists (
      select 1 from public.billing_webhook_events
      where provider = 'asaas' and grant_key = 'payment:pay_foreign'
    ),
    'ownership failure does not create a payment grant'
  );

  begin
    perform public.grant_asaas_payment(
      v_atomic, 'pay_atomic', null, null, 'evt_atomic', 'PAYMENT_RECEIVED',
      v_now, 3600, null, '{"asaas_canceled":"not-a-boolean"}'
    );
    raise exception 'invalid profile patch did not fail';
  exception when sqlstate '22P02' then
    null;
  end;
  perform pg_temp.assert_true(
    not exists (
      select 1 from public.billing_webhook_events
      where provider = 'asaas' and grant_key = 'payment:pay_atomic'
    ) and exists (
      select 1 from public.profiles
      where id = v_atomic and paid is false and paid_until is null
    ),
    'failed profile update rolls back its payment claim'
  );
end;
$$;

-- Account deletion retains payment totals without personal or provider identifiers.
do $$
declare
  v_user uuid := '00000000-0000-4000-8000-000000000114';
  v_before integer;
  v_history record;
begin
  insert into auth.users(id, email) values (v_user, 'deleted-payment@example.invalid');
  insert into public.billing_attempts(provider, attempt_key, user_id, email, payment_id, checkout_id,
    status, amount, currency, plan, created_at, updated_at)
  values
    ('woovi', 'attempt:private-checkout', v_user, 'deleted-payment@example.invalid', 'private-payment', 'private-checkout',
      'approved', 12, 'BRL', 'pix', '2026-09-15T13:25:00Z', '2026-09-15T13:26:00Z'),
    ('woovi', 'payment:private-payment', v_user, 'deleted-payment@example.invalid', 'private-payment', 'private-checkout',
      'approved', 12, 'BRL', 'pix', '2026-09-15T13:26:00Z', '2026-09-16T13:26:00Z');
  insert into public.billing_webhook_events(provider, grant_key, user_id, created_at)
  values ('woovi', 'charge:private-payment', v_user, '2026-09-15T13:26:00Z');
  select count(*) into v_before from public.billing_deleted_payment_history;
  begin
    delete from auth.users where id = v_user;
    raise exception 'test deletion rollback';
  exception when raise_exception then null;
  end;
  perform pg_temp.assert_true(
    exists(select 1 from auth.users where id = v_user)
      and (select count(*) from public.billing_deleted_payment_history) = v_before,
    'failed deletion rolls back its anonymous archive'
  );
  delete from auth.users where id = v_user;
  perform pg_temp.assert_true(
    not exists(select 1 from public.billing_attempts where user_id = v_user)
      and not exists(select 1 from public.billing_webhook_events where user_id = v_user)
      and (select count(*) from public.billing_deleted_payment_history) = v_before + 1,
    'successful deletion removes personal billing rows and retains one archive'
  );
  select * into v_history from public.billing_deleted_payment_history
    where attempts @> '[{"provider":"woovi","amount":12}]'::jsonb limit 1;
  perform pg_temp.assert_true(
    v_history.attempts::text not like '%private-%'
      and v_history.attempts::text not like '%deleted-payment@%'
      and v_history.attempts::text not like '%' || v_user::text || '%'
      and v_history.grants::text not like '%private-%'
      and jsonb_array_length(v_history.attempts) = 2,
    'archive contains financial fields without account or provider identifiers'
  );
  perform pg_temp.assert_true(
    v_history.grants->0->>'grantKey' = replace(
      (select a->>'attemptKey' from jsonb_array_elements(v_history.attempts) a
        where a->>'attemptKey' like 'payment:%'), 'payment:', 'charge:'),
    'anonymous keys preserve payment and grant deduplication'
  );
  perform pg_temp.assert_true(
    not has_table_privilege('anon', 'public.billing_deleted_payment_history', 'select')
      and not has_table_privilege('authenticated', 'public.billing_deleted_payment_history', 'select')
      and not has_function_privilege('authenticated', 'public.archive_deleted_payment_history(uuid)', 'execute'),
    'financial archive remains service-only'
  );
end;
$$;

do $$
begin
  perform pg_temp.assert_true(
    (select pg_get_constraintdef(oid) from pg_constraint
      where conname = 'multiplayer_medal_loadouts_frame_key_check') like '%patron_frame_key%',
    'the loadout constraint covers the patron frame'
  );
  perform pg_temp.assert_true(
    has_function_privilege('authenticated', 'public.multiplayer_equip_patron_frame(text, uuid)', 'execute')
      and not has_function_privilege('anon', 'public.multiplayer_equip_patron_frame(text, uuid)', 'execute'),
    'only a signed-in player may call the patron equip RPC'
  );
  perform pg_temp.assert_true(
    (select pg_get_function_result(p.oid) from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = '_multiplayer_profile_row') like '%is_patron%',
    'the multiplayer profile row projects the patron tier'
  );
end;
$$;

-- 0115: Patrono tier, gifts and the lifetime promo.
do $$
declare
  v_payer uuid := gen_random_uuid();
  v_friend uuid := gen_random_uuid();
  v_profile public.profiles%rowtype;
  v_claim jsonb;
  v_quote jsonb;
  v_attempt public.billing_attempts%rowtype;
  v_error text;
  v_credit record;
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  insert into auth.users(id, email) values
    (v_payer, 'patron-payer@example.invalid'),
    (v_friend, 'patron-friend@example.invalid');
  insert into public.profiles(id, display_name) values (v_payer, 'Pagador'), (v_friend, 'Amigo')
    on conflict (id) do update set display_name = excluded.display_name;
  update public.profiles set multiplayer_slug = 'amigo-teste' where id = v_friend;

  perform pg_temp.assert_true(
    public.membership_lifetime_until() = timestamptz '2999-12-31T00:00:00Z',
    'the lifetime clock uses one shared timestamp'
  );
  perform pg_temp.assert_true(
    (select count(*) from public.membership_plan_catalog()) = 24
      and (select amount from public.membership_plan_catalog() where plan = 'patron-pix') = 36
      and (select amount from public.membership_plan_catalog() where plan = 'patron-card') = 30
      and (select amount from public.membership_plan_catalog() where plan = 'lifetime-patron') = 270,
    'the SQL plan catalog carries every price'
  );
  perform pg_temp.assert_true(
    -- Black Friday (0178) opens its own rows when it ships; the lifetime rows start closed.
    (select count(*) from public.membership_promo_status() where active and key like 'lifetime-%') = 0
      and (select remaining from public.membership_promo_status() where key = 'lifetime-member') = 200
      and (select remaining from public.membership_promo_status() where key = 'lifetime-patron') = 50,
    'both promos start closed with their fixed quotas'
  );
  perform pg_temp.assert_true(
    has_function_privilege('anon', 'public.membership_promo_status()', 'execute')
      and not has_function_privilege('authenticated', 'public.open_membership_promo(text, timestamptz, timestamptz)', 'execute'),
    'the promo read is public and the promo write is service-only'
  );

  -- A patron month extends both clocks. The member clock never runs shorter than the patron clock.
  perform public.grant_billing_entitlement(
    'woovi', 'charge:patron-1', null, 'OPENPIX:CHARGE_COMPLETED', v_payer,
    33 * 24 * 3600, null, '{}'::jsonb, 'patron', false
  );
  select * into v_profile from public.profiles where id = v_payer;
  perform pg_temp.assert_true(
    public.membership_tier(v_profile) = 'patron'
      and v_profile.patron_until <= v_profile.paid_until,
    'a patron grant moves both clocks'
  );

  -- A lifetime grant pins both clocks and counts the promo sale.
  perform public.grant_billing_entitlement(
    'woovi', 'charge:lifetime-1', null, 'OPENPIX:CHARGE_COMPLETED', v_payer,
    20000 * 24 * 3600, null, '{"_membership_promo_key":"lifetime-patron"}'::jsonb, 'patron', true
  );
  select * into v_profile from public.profiles where id = v_payer;
  perform pg_temp.assert_true(
    v_profile.paid_until = public.membership_lifetime_until()
      and v_profile.patron_until = public.membership_lifetime_until()
      and (select sold from public.membership_promos where key = 'lifetime-patron') = 1,
    'a lifetime grant pins both clocks and counts the sale'
  );

  -- A later monthly grant must not push a lifetime clock past the lifetime timestamp.
  perform public.grant_billing_entitlement(
    'woovi', 'charge:patron-2', null, 'OPENPIX:CHARGE_COMPLETED', v_payer,
    33 * 24 * 3600, null, '{}'::jsonb, 'patron', false
  );
  select * into v_profile from public.profiles where id = v_payer;
  perform pg_temp.assert_true(
    v_profile.paid_until = public.membership_lifetime_until()
      and v_profile.patron_until = public.membership_lifetime_until(),
    'a lifetime clock never moves again'
  );

  -- 0199: the one-off Patrono PIX takes no pro-rata credit any more. Until then 15 member days
  -- credited R$6.00 (12/30 a day) and the charge was R$30.
  update public.profiles set paid = true, paid_until = now() + interval '15 days',
    patron_until = null, asaas_subscription_id = null, woovi_subscription_id = null
  where id = v_friend;
  select * into v_profile from public.profiles where id = v_friend;
  perform pg_temp.assert_true(
    public.membership_upgrade_from(v_profile) = 'pix',
    'a one-off member upgrades from the pix rail'
  );
  select * into v_credit from public.membership_upgrade_credit(v_profile, 'patron-pix');
  perform pg_temp.assert_true(
    v_credit.credit_days = 0 and v_credit.credit_brl = 0 and v_credit.charged_brl = 36,
    'a one-off member with 15 days left pays the catalog R$36 for the one-off Patrono PIX (0199)'
  );
  -- The quote old website tabs and app bundles still read: no credit and no price below the catalog,
  -- so no screen prints less than the server charges.
  perform set_config('request.jwt.claims', json_build_object('role','authenticated','sub',v_friend)::text, true);
  v_quote := public.membership_upgrade_quote();
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform pg_temp.assert_true(
    v_quote->>'from' = 'pix'
      and (v_quote->>'creditDays')::integer = 0
      and (v_quote->>'creditBrl')::numeric = 0
      and jsonb_typeof(v_quote->'plans') = 'array'
      and not exists (
        select 1 from jsonb_array_elements(v_quote->'plans') as quoted(entry)
        where (entry->>'chargedBrl')::numeric is distinct from (entry->>'amountBrl')::numeric
          or entry->>'key' = 'patron-upgrade-pix'
      ),
    'the quote of a one-off member shows no credit and no discounted plan (0199)'
  );
  perform pg_temp.assert_true(
    (select (entry->>'amountBrl')::numeric = 36 and (entry->>'chargedBrl')::numeric = 36
      from jsonb_array_elements(v_quote->'plans') as quoted(entry) where entry->>'key' = 'patron-pix'),
    'the quote of a one-off member carries the one-off Patrono PIX at the catalog price (0199)'
  );

  -- The same 15 days on a recurring card member credit R$5.00 on the 10/30 basis.
  update public.profiles set asaas_subscription_id = 'sub_card', asaas_canceled = false
  where id = v_friend;
  select * into v_profile from public.profiles where id = v_friend;
  perform pg_temp.assert_true(
    public.membership_upgrade_from(v_profile) = 'card',
    'an Asaas subscriber upgrades from the card rail'
  );
  select * into v_credit from public.membership_upgrade_credit(v_profile, 'patron-upgrade-pix');
  perform pg_temp.assert_true(
    v_credit.credit_days = 15 and v_credit.credit_brl = 5.00 and v_credit.charged_brl = 25.00,
    'a card member pays R$25 to upgrade with 15 days left'
  );
  -- 0199 leaves the upgrade charge of a recurring member alone: the same quote and the same claim.
  select * into v_credit from public.membership_upgrade_credit(v_profile, 'patron-pix');
  perform pg_temp.assert_true(
    v_credit.credit_days = 0 and v_credit.credit_brl = 0 and v_credit.charged_brl = 36,
    'a card member gets no credit on the one-off Patrono PIX either (0199)'
  );
  perform set_config('request.jwt.claims', json_build_object('role','authenticated','sub',v_friend)::text, true);
  v_quote := public.membership_upgrade_quote();
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform pg_temp.assert_true(
    v_quote->>'from' = 'card'
      and (v_quote->>'creditDays')::integer = 15
      and (v_quote->>'creditBrl')::numeric = 5.00
      and jsonb_array_length(v_quote->'plans') = 1
      and v_quote->'plans'->0->>'key' = 'patron-upgrade-pix'
      and (v_quote->'plans'->0->>'amountBrl')::numeric = 30
      and (v_quote->'plans'->0->>'chargedBrl')::numeric = 25.00,
    'the quote of a recurring member still prices the upgrade charge pro rata (0199)'
  );
  v_claim := public.claim_woovi_checkout_attempt(
    'attempt:' || v_friend::text || ':u1', v_friend, 'patron-friend@example.invalid',
    v_friend::text || ':u1', 'patron-upgrade-pix', 30
  );
  select * into v_attempt from public.billing_attempts where attempt_key = 'attempt:' || v_friend::text || ':u1';
  perform pg_temp.assert_true(
    v_claim->>'claimed' = 'true'
      and (v_claim->>'amount')::numeric = 25.00
      and (v_claim->>'creditBrl')::numeric = 5.00
      and (v_claim->>'creditDays')::integer = 15
      and v_claim->>'upgradeFrom' = 'card'
      and v_attempt.amount = 25.00 and v_attempt.credit_brl = 5.00 and v_attempt.credit_days = 15
      and v_attempt.upgrade_from = 'card' and v_attempt.tier = 'patron',
    'the claim of the upgrade charge still prices and records the pro-rata credit (0199)'
  );

  -- The upgrade grants the REST of the running cycle, never another free month on either clock.
  perform public.grant_billing_entitlement(
    'woovi', 'charge:upgrade-1', null, 'OPENPIX:CHARGE_COMPLETED', v_friend,
    33 * 24 * 3600, null, '{"_membership_patron_until_sync":"true"}'::jsonb, 'patron', false
  );
  select * into v_profile from public.profiles where id = v_friend;
  perform pg_temp.assert_true(
    v_profile.patron_until = v_profile.paid_until
      and v_profile.paid_until < now() + interval '16 days',
    'a pro-rata upgrade matches the patron clock to the member clock'
  );

  -- A lifetime member takes no credit; only the discounted plan applies.
  update public.profiles set paid_until = public.membership_lifetime_until(),
    patron_until = null, asaas_subscription_id = null
  where id = v_friend;
  select * into v_profile from public.profiles where id = v_friend;
  select * into v_credit from public.membership_upgrade_credit(v_profile, 'patron-pix-lifetime-member');
  perform pg_temp.assert_true(
    v_credit.credit_days = 0 and v_credit.credit_brl = 0 and v_credit.charged_brl = 24,
    'a lifetime member gets no pro-rata credit'
  );
  -- A full member period on the clock changes nothing either (0199; it used to credit R$13.20).
  update public.profiles set paid_until = now() + interval '33 days' where id = v_friend;
  select * into v_profile from public.profiles where id = v_friend;
  select * into v_credit from public.membership_upgrade_credit(v_profile, 'patron-pix');
  perform pg_temp.assert_true(
    v_credit.credit_days = 0 and v_credit.credit_brl = 0 and v_credit.charged_brl = 36,
    'a one-off member with a full period left still pays the catalog R$36 (0199)'
  );
  update public.profiles set paid_until = null, patron_until = null, asaas_subscription_id = null,
    asaas_canceled = false where id = v_friend;

  -- A never-expiring member (Stripe carries no paid_until) must keep an open member clock when a
  -- gift or a patron month lands on the account.
  update public.profiles set paid = true, paid_until = null, patron_until = null where id = v_friend;
  perform public.grant_billing_entitlement(
    'woovi', 'charge:gift-open-clock', null, 'OPENPIX:CHARGE_COMPLETED', v_friend,
    33 * 24 * 3600, null, '{}'::jsonb, 'member', false
  );
  select * into v_profile from public.profiles where id = v_friend;
  perform pg_temp.assert_true(
    v_profile.paid is true and v_profile.paid_until is null,
    'a timed grant never closes an open member clock'
  );
  perform public.grant_billing_entitlement(
    'woovi', 'charge:patron-open-clock', null, 'OPENPIX:CHARGE_COMPLETED', v_friend,
    33 * 24 * 3600, null, '{"_membership_paid_until":"2030-01-01T00:00:00Z"}'::jsonb, 'patron', false
  );
  select * into v_profile from public.profiles where id = v_friend;
  perform pg_temp.assert_true(
    v_profile.paid_until is null
      and v_profile.patron_until > now()
      and public.membership_tier(v_profile) = 'patron',
    'an open member clock stays open while the patron clock extends'
  );
  update public.profiles set paid_until = null, patron_until = null where id = v_friend;

  -- The discounted patron price needs a lifetime member clock, which this payer now holds.
  v_claim := public.claim_woovi_checkout_attempt(
    'attempt:' || v_payer::text || ':a1', v_payer, 'patron-payer@example.invalid',
    v_payer::text || ':a1', 'patron-pix-lifetime-member', 24
  );
  perform pg_temp.assert_true(v_claim->>'claimed' = 'true', 'a lifetime member may buy the reduced patron price');

  begin
    perform public.claim_woovi_checkout_attempt(
      'attempt:' || v_friend::text || ':a2', v_friend, 'patron-friend@example.invalid',
      v_friend::text || ':a2', 'patron-pix-lifetime-member', 24
    );
    v_error := 'accepted';
  exception when others then v_error := sqlerrm;
  end;
  perform pg_temp.assert_true(v_error = 'billing-plan-not-eligible', 'a normal member cannot buy the reduced price');

  begin
    perform public.claim_woovi_checkout_attempt(
      'attempt:' || v_payer::text || ':a3', v_payer, 'patron-payer@example.invalid',
      v_payer::text || ':a3', 'patron-pix-recurring', 12
    );
    v_error := 'accepted';
  exception when others then v_error := sqlerrm;
  end;
  perform pg_temp.assert_true(v_error = 'billing-plan-amount-mismatch', 'the claim rejects a wrong price');

  -- The server prices the one-off Patrono PIX itself: a client amount is ignored, never trusted.
  -- 0199: a member with 15 days left is charged the catalog amount, and the attempt carries no credit
  -- (it was R$30.00 with a R$6.00 credit for the 15 days).
  update public.profiles set paid = true, paid_until = now() + interval '15 days',
    patron_until = null, asaas_subscription_id = null, woovi_subscription_id = null
  where id = v_payer;
  v_claim := public.claim_woovi_checkout_attempt(
    'attempt:' || v_payer::text || ':a7', v_payer, 'patron-payer@example.invalid',
    v_payer::text || ':a7', 'patron-pix', 1
  );
  select * into v_attempt from public.billing_attempts where attempt_key = 'attempt:' || v_payer::text || ':a7';
  perform pg_temp.assert_true(
    v_claim->>'claimed' = 'true'
      and (v_claim->>'amount')::numeric = 36
      and (v_claim->>'creditBrl')::numeric = 0
      and (v_claim->>'creditDays')::integer = 0
      and v_claim->>'upgradeFrom' is null,
    'the claim charges a member the catalog amount for the one-off Patrono PIX (0199)'
  );
  perform pg_temp.assert_true(
    v_attempt.amount = 36 and v_attempt.tier = 'patron'
      and coalesce(v_attempt.credit_brl, 0) = 0 and coalesce(v_attempt.credit_days, 0) = 0
      and v_attempt.upgrade_from is null,
    'the attempt of the one-off Patrono PIX stores the catalog amount and no credit (0199)'
  );
  -- The amount woovi-checkout sends (the catalog one) gives the same claim.
  v_claim := public.claim_woovi_checkout_attempt(
    'attempt:' || v_payer::text || ':a8', v_payer, 'patron-payer@example.invalid',
    v_payer::text || ':a8', 'patron-pix', 36
  );
  perform pg_temp.assert_true(
    v_claim->>'claimed' = 'true' and (v_claim->>'amount')::numeric = 36 and (v_claim->>'creditBrl')::numeric = 0,
    'the claim accepts the catalog amount of the one-off Patrono PIX (0199)'
  );
  update public.profiles set paid_until = public.membership_lifetime_until() where id = v_payer;

  begin
    perform public.claim_woovi_checkout_attempt(
      'attempt:' || v_payer::text || ':a4', v_payer, 'patron-payer@example.invalid',
      v_payer::text || ':a4', 'gift-pix', 12, null, 'amigo-teste'
    );
    v_error := 'accepted';
  exception when others then v_error := sqlerrm;
  end;
  perform pg_temp.assert_true(v_error = 'accepted', 'a gift resolves the recipient by slug');

  begin
    perform public.claim_woovi_checkout_attempt(
      'attempt:' || v_friend::text || ':a5', v_friend, 'patron-friend@example.invalid',
      v_friend::text || ':a5', 'gift-pix', 12, null, 'amigo-teste'
    );
    v_error := 'accepted';
  exception when others then v_error := sqlerrm;
  end;
  perform pg_temp.assert_true(v_error = 'billing-gift-self', 'the claim rejects a self-gift');

  begin
    perform public.claim_woovi_checkout_attempt(
      'attempt:' || v_payer::text || ':a6', v_payer, 'patron-payer@example.invalid',
      v_payer::text || ':a6', 'lifetime-member', 90
    );
    v_error := 'accepted';
  exception when others then v_error := sqlerrm;
  end;
  perform pg_temp.assert_true(v_error = 'billing-promo-closed', 'a closed promo blocks the claim');

  -- Asaas is the Brazilian card rail, so a patron card payment must move the patron clock too.
  update public.profiles set paid = true, paid_until = now() + interval '10 days', patron_until = null
  where id = v_friend;
  perform public.grant_asaas_payment(
    v_friend, 'asaas_pay_patron', null, 'asaas_pay_patron', null, 'PAYMENT_CONFIRMED',
    now(), 33 * 24 * 3600, now() + interval '30 days', '{"asaas_customer_id":"cus_patron"}'::jsonb,
    false, 'patron', false
  );
  select * into v_profile from public.profiles where id = v_friend;
  perform pg_temp.assert_true(
    public.membership_tier(v_profile) = 'patron'
      and v_profile.patron_until > now()
      and v_profile.patron_until <= v_profile.paid_until,
    'an Asaas patron card payment extends both clocks'
  );
  perform pg_temp.assert_true(
    (select count(*) from public.membership_plan_catalog()
      where plan in ('patron-card', 'patron-card-lifetime-member') and method = 'card') = 2,
    'the catalog carries both patron card plans'
  );
  update public.profiles set paid_until = null, patron_until = null where id = v_friend;

  perform public.record_membership_gift(
    'charge:gift-1', v_payer, v_friend, 'gift-pix', 'member', 33 * 24 * 3600, 'boa sorte'
  );
  perform public.record_membership_gift(
    'charge:gift-1', v_payer, v_friend, 'gift-pix', 'member', 33 * 24 * 3600, 'boa sorte'
  );
  perform pg_temp.assert_true(
    (select count(*) from public.membership_gifts where grant_key = 'charge:gift-1') = 1,
    'one gift row survives a replayed grant'
  );

  perform set_config('request.jwt.claims', json_build_object('role','authenticated','sub',v_friend)::text, true);
  perform pg_temp.assert_true(
    (select payer_name from public.membership_my_gifts() limit 1) = 'Pagador'
      and public.membership_gift_mark_seen((select id from public.membership_gifts limit 1)),
    'the recipient reads the gift and marks it seen'
  );
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform pg_temp.assert_true(
    not has_table_privilege('anon', 'public.membership_gifts', 'select')
      and not has_table_privilege('authenticated', 'public.membership_promos', 'select'),
    'gift and promo tables stay closed to anonymous readers'
  );
end;
$$;


-- Ligas: the member gate, the limits and the closed-table contract.
-- From 2026-11-30 only a Patrono creates, renames and reopens a league (0205). This block keeps
-- checking the rule from before that date, whatever the day it runs: it moves the start of the
-- Patrono rule far ahead and puts the function of the migration back at its end. The rule from
-- that date on is covered by supabase/tests/patron-leagues.sql.
do $$
declare
  v_owner uuid := '00000000-0000-4000-8000-000000000501';
  v_guest uuid := '00000000-0000-4000-8000-000000000502';
  v_key text;
  v_extra text;
  v_error text;
  v_count bigint;
  v_rule_start_definition text :=
    pg_get_functiondef('public.multiplayer_league_patron_rule_starts_at()'::regprocedure);
begin
  create or replace function public.multiplayer_league_patron_rule_starts_at()
  returns timestamptz language sql stable set search_path = ''
  as 'select timestamptz ''infinity''';

  insert into auth.users (
    instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
    confirmation_token, email_change, email_change_token_new, recovery_token
  ) values
    ('00000000-0000-0000-0000-000000000000', v_owner, 'authenticated', 'authenticated',
      'league-owner@example.invalid', '', now(), '{"provider":"email","providers":["email"]}', '{}',
      now(), now(), '', '', '', ''),
    ('00000000-0000-0000-0000-000000000000', v_guest, 'authenticated', 'authenticated',
      'league-guest@example.invalid', '', now(), '{"provider":"email","providers":["email"]}', '{}',
      now(), now(), '', '', '', '')
  on conflict (id) do nothing;

  insert into public.profiles (id, paid, paid_until, patron_until, display_name)
  values
    (v_owner, true, now() + interval '30 days', null, 'Dona da Liga'),
    (v_guest, false, null, null, 'Convidada')
  on conflict (id) do update set
    paid = excluded.paid,
    paid_until = excluded.paid_until,
    patron_until = excluded.patron_until,
    display_name = excluded.display_name;

  -- A free account never creates a league.
  perform set_config('request.jwt.claims', json_build_object('role','authenticated','sub',v_guest)::text, true);
  begin
    perform public.multiplayer_league_create('Liga do Convidado');
    v_error := 'accepted';
  exception when others then v_error := sqlerrm;
  end;
  perform pg_temp.assert_true(v_error = 'multiplayer-league-member-only', 'only a member creates a league');

  -- A member without the Patrono tier creates a league.
  perform set_config('request.jwt.claims', json_build_object('role','authenticated','sub',v_owner)::text, true);
  select created.key into v_key from public.multiplayer_league_create('Liga dos Craques') created;
  perform pg_temp.assert_true(
    v_key ~ '^[A-HJ-NP-Z2-9]{8}$',
    'the league key uses the alphabet without 0, O, 1 and I'
  );

  begin
    perform public.multiplayer_league_create('ab');
    v_error := 'accepted';
  exception when others then v_error := sqlerrm;
  end;
  perform pg_temp.assert_true(v_error = 'multiplayer-league-invalid-name', 'a short name is refused');

  select created.key into v_extra from public.multiplayer_league_create('Liga Dois') created;
  perform public.multiplayer_league_create('Liga Tres');
  begin
    perform public.multiplayer_league_create('Liga Quatro');
    v_error := 'accepted';
  exception when others then v_error := sqlerrm;
  end;
  perform pg_temp.assert_true(v_error = 'multiplayer-league-owner-limit', 'an owner keeps three open leagues');

  -- The guest joins by key and reads the standings.
  perform set_config('request.jwt.claims', json_build_object('role','authenticated','sub',v_guest)::text, true);
  perform pg_temp.assert_true(public.multiplayer_league_join(lower(v_key)), 'the join accepts a lowercase key');
  select count(*) into v_count from public.multiplayer_league_standings(v_key, 'current');
  perform pg_temp.assert_true(v_count = 2, 'the standings list every member');
  select count(*) into v_count from public.multiplayer_my_leagues();
  perform pg_temp.assert_true(v_count = 1, 'my leagues lists the joined league');
  perform pg_temp.assert_true(
    (select standings.rank from public.multiplayer_league_standings(v_key, 'current') standings
      where standings.is_owner) between 1 and 2,
    'the owner holds a rank inside the league'
  );

  begin
    perform public.multiplayer_league_rename(v_key, 'Liga Roubada');
    v_error := 'accepted';
  exception when others then v_error := sqlerrm;
  end;
  perform pg_temp.assert_true(v_error = 'multiplayer-league-owner-only', 'only the owner renames the league');

  begin
    perform public.multiplayer_league_leave(v_key);
    v_error := 'accepted';
  exception when others then v_error := sqlerrm;
  end;
  perform pg_temp.assert_true(v_error = 'accepted', 'a member leaves the league');

  -- The owner closes the league and reopens it.
  perform set_config('request.jwt.claims', json_build_object('role','authenticated','sub',v_owner)::text, true);
  perform pg_temp.assert_true(public.multiplayer_league_close(v_key), 'the owner closes the league');
  perform pg_temp.assert_true(
    (select public_row.is_open from public.multiplayer_league_public(v_key) public_row) is false,
    'the public card reports the closed league'
  );

  perform set_config('request.jwt.claims', json_build_object('role','authenticated','sub',v_guest)::text, true);
  begin
    perform public.multiplayer_league_join(v_key);
    v_error := 'accepted';
  exception when others then v_error := sqlerrm;
  end;
  perform pg_temp.assert_true(v_error = 'multiplayer-league-closed', 'a closed league refuses a new member');

  perform set_config('request.jwt.claims', json_build_object('role','authenticated','sub',v_owner)::text, true);
  perform pg_temp.assert_true(public.multiplayer_league_reopen(v_key), 'the owner reopens the league');

  perform pg_temp.assert_true(public.multiplayer_league_rename(v_key, 'Liga Renomeada'), 'a member renames the league');

  -- An expired member keeps the league but stops renaming and reopening it.
  update public.profiles set paid_until = now() - interval '1 day' where id = v_owner;
  begin
    perform public.multiplayer_league_rename(v_key, 'Liga Renovada');
    v_error := 'accepted';
  exception when others then v_error := sqlerrm;
  end;
  perform pg_temp.assert_true(v_error = 'multiplayer-league-member-only', 'an expired member stops renaming');
  perform pg_temp.assert_true(public.multiplayer_league_close(v_key), 'an expired member still closes the league');
  begin
    perform public.multiplayer_league_reopen(v_key);
    v_error := 'accepted';
  exception when others then v_error := sqlerrm;
  end;
  perform pg_temp.assert_true(v_error = 'multiplayer-league-member-only', 'an expired member stops reopening');
  perform pg_temp.assert_true(
    (select public_row.member_count from public.multiplayer_league_public(v_key) public_row) >= 1,
    'an expired member keeps the league'
  );

  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform pg_temp.assert_true(
    not has_table_privilege('anon', 'public.multiplayer_leagues', 'select')
      and not has_table_privilege('authenticated', 'public.multiplayer_leagues', 'select')
      and not has_table_privilege('authenticated', 'public.multiplayer_league_members', 'select'),
    'league tables stay closed to the browser roles'
  );
  perform pg_temp.assert_true(v_extra is not null, 'the second league keeps its own key');

  execute v_rule_start_definition;
  perform pg_temp.assert_true(
    public.multiplayer_league_patron_rule_starts_at() = timestamptz '2026-11-30T03:00:00Z',
    'the start of the Patrono league rule is back to the start of season 7');
end;
$$;


-- 0118: subscription management read and scheduled downgrade.
do $$
declare
  v_user uuid := gen_random_uuid();
  v_profile public.profiles%rowtype;
  v_status jsonb;
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  insert into auth.users(id, email) values (v_user, 'manage@example.invalid');
  insert into public.profiles(id, display_name) values (v_user, 'Gerente')
    on conflict (id) do update set display_name = excluded.display_name;

  -- The rail follows whichever provider column is set, in priority order.
  update public.profiles set paid = true, paid_until = now() + interval '20 days',
    patron_until = now() + interval '5 days', asaas_subscription_id = null,
    woovi_subscription_id = null, stripe_customer_id = null, native_store_platform = null
  where id = v_user;
  select * into v_profile from public.profiles where id = v_user;
  perform pg_temp.assert_true(
    public.membership_subscription_rail(v_profile) = 'pix-once',
    'a one-off member lands on the pix-once rail'
  );
  -- 20 member days against 5 patron days is 15 days already paid past the patron clock.
  perform pg_temp.assert_true(
    public.membership_saved_member_days(v_profile) = 15,
    'saved member days count the clock gap'
  );

  update public.profiles set stripe_customer_id = 'cus_stripe' where id = v_user;
  select * into v_profile from public.profiles where id = v_user;
  perform pg_temp.assert_true(
    public.membership_subscription_rail(v_profile) = 'stripe-card'
      and public.membership_current_plan_key(v_profile) = 'patron-card',
    'a Stripe customer lands on the card rail at the patron plan'
  );

  update public.profiles set asaas_subscription_id = 'sub_card', asaas_canceled = false,
    asaas_plan = 'patron-card' where id = v_user;
  select * into v_profile from public.profiles where id = v_user;
  perform pg_temp.assert_true(
    public.membership_subscription_rail(v_profile) = 'asaas-card'
      and public.membership_current_plan_key(v_profile) = 'patron-card',
    'an Asaas subscription outranks Stripe and reports its stored plan'
  );

  update public.profiles set woovi_subscription_id = 'sub_pix', woovi_canceled = false
  where id = v_user;
  select * into v_profile from public.profiles where id = v_user;
  perform pg_temp.assert_true(
    public.membership_subscription_rail(v_profile) = 'woovi-pix-recurring'
      and public.membership_current_plan_key(v_profile) = 'patron-pix-recurring',
    'an active PIX mandate wins and falls back to the patron mandate plan'
  );

  update public.profiles set native_store_platform = 'apple' where id = v_user;
  select * into v_profile from public.profiles where id = v_user;
  perform pg_temp.assert_true(
    public.membership_subscription_rail(v_profile) = 'native',
    'a store entitlement is managed by the store'
  );

  update public.profiles set native_store_platform = null, woovi_subscription_id = null,
    asaas_subscription_id = null, stripe_customer_id = null,
    paid_until = public.membership_lifetime_until(), patron_until = null
  where id = v_user;
  select * into v_profile from public.profiles where id = v_user;
  perform pg_temp.assert_true(
    public.membership_subscription_rail(v_profile) = 'lifetime'
      and public.membership_current_plan_key(v_profile) is null
      and public.membership_saved_member_days(v_profile) = 0,
    'a lifetime member has no rail to manage and no saved days'
  );

  update public.profiles set paid = false, paid_until = null where id = v_user;
  select * into v_profile from public.profiles where id = v_user;
  perform pg_temp.assert_true(
    public.membership_subscription_rail(v_profile) = 'none',
    'a non-member has no rail'
  );

  -- The page read must never leak an account id, an email or a provider id.
  update public.profiles set paid = true, paid_until = now() + interval '20 days',
    patron_until = now() + interval '20 days', asaas_subscription_id = 'sub_card',
    asaas_canceled = false, asaas_plan = 'patron-card', asaas_customer_id = 'cus_secret'
  where id = v_user;
  insert into public.billing_attempts(provider, attempt_key, user_id, plan, status, amount, currency)
  values ('asaas', 'payment:manage_1', v_user, 'patron-card', 'approved', 30, 'BRL');

  perform set_config('request.jwt.claims', json_build_object('role','authenticated','sub',v_user)::text, true);
  v_status := public.membership_subscription_status();
  perform pg_temp.assert_true(
    v_status->>'tier' = 'patron'
      and v_status->>'rail' = 'asaas-card'
      and (v_status->>'subscriptionActive')::boolean
      and v_status->>'currentPlanKey' = 'patron-card'
      and jsonb_array_length(v_status->'payments') = 1
      and v_status->'payments'->0->>'plan' = 'patron-card',
    'the status read reports the rail, the plan and the recent payments'
  );
  perform pg_temp.assert_true(
    v_status::text not like '%' || v_user::text || '%'
      and v_status::text not like '%cus_secret%'
      and v_status::text not like '%sub_card%'
      and v_status::text not like '%manage@example.invalid%',
    'the status read exposes no account id, provider id or email'
  );

  -- A scheduled downgrade applies only once it comes due.
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform public.membership_set_pending_plan_change(v_user, 'member', now() + interval '20 days');
  perform set_config('request.jwt.claims', json_build_object('role','authenticated','sub',v_user)::text, true);
  v_status := public.membership_subscription_status();
  perform pg_temp.assert_true(
    v_status->'pendingChange'->>'kind' = 'downgrade-member'
      and v_status->'pendingChange'->>'effectiveAt' is not null,
    'the status read reports a scheduled downgrade'
  );

  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform pg_temp.assert_true(
    public.membership_apply_due_plan_changes() = 0,
    'a downgrade that is not due yet changes nothing'
  );
  select * into v_profile from public.profiles where id = v_user;
  perform pg_temp.assert_true(
    public.is_patron(v_profile),
    'the player keeps Patrono until the cycle ends'
  );

  update public.profiles set pending_plan_change_at = now() - interval '1 minute' where id = v_user;

  -- A Woovi downgrade waits for the replacement mandate. While it is unauthorized the R$30 mandate
  -- keeps charging, so dropping the tier would bill Patrono and deliver Membro.
  update public.profiles set woovi_subscription_id = 'sub_pix_patron', woovi_canceled = false,
    pending_subscription_id = 'sub_pix_member', pending_subscription_plan = 'pix-recurring'
  where id = v_user;
  perform pg_temp.assert_true(
    public.membership_apply_due_plan_changes() = 0,
    'a due downgrade waits for the replacement PIX mandate'
  );
  select * into v_profile from public.profiles where id = v_user;
  perform pg_temp.assert_true(
    public.is_patron(v_profile) and v_profile.pending_plan_change = 'member',
    'an unauthorized mandate keeps the player on Patrono and keeps the schedule'
  );

  -- The mandate swap clears the pointer; the next run applies the downgrade.
  update public.profiles set woovi_subscription_id = 'sub_pix_member',
    pending_subscription_id = null, pending_subscription_plan = null
  where id = v_user;
  perform pg_temp.assert_true(
    public.membership_apply_due_plan_changes() = 1,
    'a due downgrade is applied once the replacement mandate is active'
  );
  select * into v_profile from public.profiles where id = v_user;
  perform pg_temp.assert_true(
    v_profile.pending_plan_change is null and public.is_patron(v_profile) is not true
      and public.is_member(v_profile),
    'the downgrade drops Patrono and keeps Membro'
  );

  perform pg_temp.assert_true(
    not exists (select 1 from pg_extension where extname = 'pg_cron')
      or exists (select 1 from cron.job where jobname = 'membership-apply-plan-changes'),
    'the scheduled downgrade has a cron job to apply it'
  );
  perform pg_temp.assert_true(
    not has_function_privilege('anon', 'public.membership_subscription_status()', 'execute')
      and has_function_privilege('authenticated', 'public.membership_subscription_status()', 'execute')
      and not has_function_privilege(
        'authenticated',
        'public.membership_set_pending_plan_change(uuid,text,timestamptz,text,text)',
        'execute'
      ),
    'the page read is caller-scoped and the write stays service-only'
  );
end;
$$;

-- 0186: a Stripe renewal canceled at the end of the paid period.
do $$
declare
  v_user uuid := gen_random_uuid();
  v_status jsonb;
  v_paid_until timestamptz;
  v_renews_at timestamptz;
  v_patron_until timestamptz;
  v_stripe_canceled boolean;
  v_other text;
  v_canceled_answers int := 0;
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  insert into auth.users(id, email) values (v_user, 'stripe-renewal@example.invalid');
  insert into public.profiles(id, display_name) values (v_user, 'Renovação')
    on conflict (id) do update set display_name = excluded.display_name;
  -- A Stripe member: paid with no paid_until, the period Stripe charged ends at renews_at.
  update public.profiles set paid = true, paid_until = null, patron_until = null,
    renews_at = now() + interval '12 days', stripe_customer_id = 'cus_renewal',
    asaas_subscription_id = null, woovi_subscription_id = null, native_store_platform = null
  where id = v_user;
  perform pg_temp.assert_true(
    (select stripe_canceled is false from public.profiles where id = v_user),
    'a profile starts with its Stripe renewal on'
  );

  -- stripe-webhook writes the flag only while stripe_event_created_at is the event it applied:
  -- grant_billing_entitlement stamps a newer Stripe event and never an older one.
  perform pg_temp.assert_true(
    public.grant_billing_entitlement('stripe', 'evt_renewal_200', 'evt_renewal_200', 'customer.subscription.updated',
      v_user, 0, now() + interval '12 days',
      jsonb_build_object('_stripe_event_created_at', 200, '_membership_paid', true, 'stripe_customer_id', 'cus_renewal')),
    'a newer Stripe event applies'
  );
  perform pg_temp.assert_true(
    not public.grant_billing_entitlement('stripe', 'evt_renewal_150', 'evt_renewal_150', 'customer.subscription.updated',
      v_user, 0, now() + interval '12 days',
      jsonb_build_object('_stripe_event_created_at', 150, '_membership_paid', true, 'stripe_customer_id', 'cus_renewal')),
    'an older Stripe event does not apply'
  );
  perform pg_temp.assert_true(
    (select stripe_event_created_at = 200 and paid from public.profiles where id = v_user),
    'the profile keeps the stamp of the newest Stripe event, the key of the renewal write'
  );

  perform set_config('request.jwt.claims', json_build_object('role','authenticated','sub',v_user)::text, true);
  v_status := public.membership_subscription_status();
  perform pg_temp.assert_true(
    v_status->>'rail' = 'stripe-card'
      and (v_status->>'subscriptionActive')::boolean
      and not (v_status->>'subscriptionCanceled')::boolean,
    'a renewing Stripe subscription reads active'
  );
  perform pg_temp.assert_true(
    v_status->>'paidUntil' is null,
    'a renewing Stripe subscription sends paidUntil as stored, empty for a Stripe member'
  );

  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  update public.profiles set stripe_canceled = true where id = v_user;
  perform set_config('request.jwt.claims', json_build_object('role','authenticated','sub',v_user)::text, true);
  v_status := public.membership_subscription_status();
  perform pg_temp.assert_true(
    v_status->>'rail' = 'stripe-card'
      and v_status->>'tier' = 'member'
      and not (v_status->>'subscriptionActive')::boolean
      and (v_status->>'subscriptionCanceled')::boolean
      and (v_status->>'renewsAt')::timestamptz > now(),
    'a Stripe renewal canceled at the period end reads canceled, with the access until renews_at'
  );
  -- Clients built before 0186 date a canceled renewal by patronUntil ?? paidUntil: a Stripe member
  -- has neither, and they printed "Vence em null".
  perform pg_temp.assert_true(
    (v_status->>'paidUntil')::timestamptz = (select renews_at from public.profiles where id = v_user)
      and (select paid_until is null from public.profiles where id = v_user)
      and v_status->>'patronUntil' is null,
    'a canceled Stripe renewal also sends its end (renews_at) as paidUntil, for clients built before 0186'
  );
  -- A paid_until left by another rail keeps the account paid past the Stripe end: it goes first.
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  update public.profiles set paid_until = now() + interval '40 days' where id = v_user;
  perform set_config('request.jwt.claims', json_build_object('role','authenticated','sub',v_user)::text, true);
  v_status := public.membership_subscription_status();
  perform pg_temp.assert_true(
    v_status->>'rail' = 'stripe-card'
      and (v_status->>'subscriptionCanceled')::boolean
      and (v_status->>'paidUntil')::timestamptz = (select paid_until from public.profiles where id = v_user),
    'a canceled Stripe renewal sends the paid_until of another rail as paidUntil'
  );
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  update public.profiles set paid_until = null where id = v_user;
  -- An end that is not known yet (stripe-cancel answered before stripe-webhook wrote renews_at): the
  -- renewal reads as before 0186, so the answer is never canceled without a date.
  update public.profiles set renews_at = null where id = v_user;
  perform set_config('request.jwt.claims', json_build_object('role','authenticated','sub',v_user)::text, true);
  v_status := public.membership_subscription_status();
  perform pg_temp.assert_true(
    v_status->>'rail' = 'stripe-card'
      and (v_status->>'subscriptionActive')::boolean
      and not (v_status->>'subscriptionCanceled')::boolean
      and v_status->>'paidUntil' is null,
    'a canceled Stripe renewal with no known end yet reads as before 0186, never canceled without a date'
  );
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  update public.profiles set renews_at = now() + interval '12 days' where id = v_user;

  -- The flag speaks for the Stripe rail only. A website rail that outranks it keeps its own state.
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  update public.profiles set asaas_subscription_id = 'sub_card_renewal', asaas_canceled = false where id = v_user;
  perform set_config('request.jwt.claims', json_build_object('role','authenticated','sub',v_user)::text, true);
  v_status := public.membership_subscription_status();
  perform pg_temp.assert_true(
    v_status->>'rail' = 'asaas-card'
      and (v_status->>'subscriptionActive')::boolean
      and not (v_status->>'subscriptionCanceled')::boolean,
    'a canceled Stripe renewal leaves an active Asaas subscription active'
  );
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  update public.profiles set asaas_subscription_id = null, woovi_subscription_id = 'sub_pix_renewal',
    woovi_canceled = false where id = v_user;
  perform set_config('request.jwt.claims', json_build_object('role','authenticated','sub',v_user)::text, true);
  v_status := public.membership_subscription_status();
  perform pg_temp.assert_true(
    v_status->>'rail' = 'woovi-pix-recurring'
      and (v_status->>'subscriptionActive')::boolean
      and not (v_status->>'subscriptionCanceled')::boolean,
    'a canceled Stripe renewal leaves an active PIX Automático mandate active'
  );

  -- No answer is canceled without a date where every Minha assinatura reads it (patronUntil ??
  -- paidUntil): one built before 0186 prints "Vence em null" otherwise. Every clock, renewal flag and
  -- website rail: 80 states.
  for v_paid_until, v_renews_at, v_patron_until, v_stripe_canceled, v_other in
    select pu.at, ra.at, pt.at, sc.off, rail.kind
    from unnest(array[null, now() + interval '40 days']::timestamptz[]) as pu(at),
      unnest(array[null, now() + interval '12 days']::timestamptz[]) as ra(at),
      unnest(array[null, now() + interval '15 days']::timestamptz[]) as pt(at),
      unnest(array[false, true]) as sc(off),
      unnest(array['stripe', 'asaas', 'asaas-canceled', 'woovi', 'woovi-canceled']) as rail(kind)
  loop
    perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
    update public.profiles set paid_until = v_paid_until, renews_at = v_renews_at, patron_until = v_patron_until,
      stripe_canceled = v_stripe_canceled,
      asaas_subscription_id = case when v_other like 'asaas%' then 'sub_card_matrix' end,
      asaas_canceled = v_other = 'asaas-canceled',
      woovi_subscription_id = case when v_other like 'woovi%' then 'sub_pix_matrix' end,
      woovi_canceled = v_other = 'woovi-canceled'
    where id = v_user;
    perform set_config('request.jwt.claims', json_build_object('role','authenticated','sub',v_user)::text, true);
    v_status := public.membership_subscription_status();
    perform pg_temp.assert_true(
      not (v_status->>'subscriptionCanceled')::boolean
        or coalesce(v_status->>'patronUntil', v_status->>'paidUntil') is not null,
      'no answer is canceled without a date where clients built before 0186 read it (patronUntil ?? paidUntil)'
    );
    if (v_status->>'subscriptionCanceled')::boolean then
      v_canceled_answers := v_canceled_answers + 1;
    end if;
  end loop;
  -- A Stripe rail (3 of the 5 rail states), its renewal off, a known end (3 of 4), with or without Patrono.
  perform pg_temp.assert_true(
    v_canceled_answers = 18,
    'the 80 states read canceled exactly where a Stripe renewal is off and its end is known (18)'
  );
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);

  -- Only the server writes it. The owner reads it with the rest of the profile row.
  perform pg_temp.assert_true(
    not has_column_privilege('authenticated', 'public.profiles', 'stripe_canceled', 'update')
      and not has_column_privilege('anon', 'public.profiles', 'stripe_canceled', 'update')
      and not has_column_privilege('authenticated', 'public.profiles', 'stripe_canceled', 'insert')
      and not has_column_privilege('anon', 'public.profiles', 'stripe_canceled', 'insert')
      and has_column_privilege('authenticated', 'public.profiles', 'stripe_canceled', 'select'),
    'only the server writes stripe_canceled and the owner can read it'
  );
end;
$$;

-- 0120: favorite club on the profile, written only through the caller-scoped RPC.
do $$
declare
  v_user uuid := gen_random_uuid();
  v_profile public.profiles%rowtype;
  v_first_prompt timestamptz;
  v_rejected boolean := false;
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  insert into auth.users(id, email) values (v_user, 'torcedor@example.invalid');
  insert into public.profiles(id) values (v_user) on conflict (id) do nothing;
  select * into v_profile from public.profiles where id = v_user;
  perform pg_temp.assert_true(
    v_profile.favorite_club is null and v_profile.favorite_club_prompted_at is null,
    'a new profile has no favorite club and was not asked yet'
  );

  perform set_config('request.jwt.claims', json_build_object('role','authenticated','sub',v_user)::text, true);
  perform public.set_favorite_club(' Flamengo ');
  select * into v_profile from public.profiles where id = v_user;
  perform pg_temp.assert_true(
    v_profile.favorite_club = 'flamengo' and v_profile.favorite_club_prompted_at is not null,
    'the RPC stores the normalized club id and the prompt time'
  );
  v_first_prompt := v_profile.favorite_club_prompted_at;

  perform public.set_favorite_club(null);
  select * into v_profile from public.profiles where id = v_user;
  perform pg_temp.assert_true(
    v_profile.favorite_club is null and v_profile.favorite_club_prompted_at = v_first_prompt,
    'a null id clears the club and keeps the first prompt time'
  );

  begin
    perform public.set_favorite_club('Flamengo; drop table profiles');
  exception when sqlstate '22023' then
    v_rejected := true;
  end;
  perform pg_temp.assert_true(v_rejected, 'the RPC rejects a malformed club id');

  perform pg_temp.assert_true(
    not has_function_privilege('anon', 'public.set_favorite_club(text)', 'execute')
      and has_function_privilege('authenticated', 'public.set_favorite_club(text)', 'execute'),
    'only a signed-in player can set a favorite club'
  );
end;
$$;

-- 0123: the weekly growth report counts complete Sao Paulo weeks and stays service-only.
do $$
declare
  v_week date := date_trunc('week', now() at time zone 'America/Sao_Paulo')::date - 7;
  v_start timestamptz;
  v_member uuid := gen_random_uuid();
  v_friend uuid := gen_random_uuid();
  v_early uuid := gen_random_uuid();
  v_late uuid := gen_random_uuid();
  v_room uuid := gen_random_uuid();
  v_before record;
  v_before_old record;
  v_after record;
  v_after_old record;
  v_rejected boolean := false;
  v_source text := $cmd$select net.http_post(
    url := 'https://example.supabase.co/functions/v1/email-automation',
    headers := jsonb_build_object('Authorization', 'Bearer anon', 'x-cron-secret', 'cron-secret'),
    body := '{}'::jsonb
  );$cmd$;
  v_expected text := $cmd$select net.http_post(
    url := 'https://example.supabase.co/functions/v1/discord-growth-weekly',
    headers := jsonb_build_object('Authorization', 'Bearer anon', 'x-cron-secret', 'cron-secret'),
    body := '{}'::jsonb
  );$cmd$;
begin
  v_start := v_week::timestamp at time zone 'America/Sao_Paulo';
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  -- Other fixtures can fall in the same weeks, so the checks compare before and after.
  select * into v_before from public.growth_weekly_report(2) report where report.week_start = v_week;
  select * into v_before_old from public.growth_weekly_report(2) report where report.week_start = v_week - 7;

  insert into auth.users (id, email) values
    (v_member, 'growth-member@example.invalid'),
    (v_friend, 'growth-friend@example.invalid'),
    (v_early, 'growth-early@example.invalid'),
    (v_late, 'growth-late@example.invalid');
  -- Monday 00:00 in Sao Paulo opens a week. The next Monday 00:00 is outside it.
  insert into public.profiles (id, created_at) values
    (v_member, v_start),
    (v_friend, v_start + interval '7 days' - interval '1 microsecond'),
    (v_early, v_start - interval '1 microsecond'),
    (v_late, v_start + interval '7 days')
  on conflict (id) do update set created_at = excluded.created_at;

  -- Woovi, Asaas and Stripe audit rows for three payments in the week and one in the week before.
  insert into public.billing_attempts (
    provider, attempt_key, user_id, payment_id, checkout_id, plan, status, event_type, amount,
    currency, created_at, updated_at
  ) values
    ('woovi', 'attempt:growth', v_member, 'growth-charge', 'growth-correlation', 'pix', 'approved',
      null, 12, 'BRL', v_start + interval '1 day', v_start + interval '1 day'),
    ('woovi', 'event:growth', v_member, null, 'growth-correlation', 'pix', 'approved',
      'OPENPIX:CHARGE_COMPLETED', null, 'BRL', v_start + interval '1 day', v_start + interval '1 day'),
    ('woovi', 'payment:growth-charge', v_member, 'growth-charge', 'growth-correlation', 'pix', 'approved',
      null, 12, 'BRL', v_start + interval '1 day', v_start + interval '1 day'),
    ('asaas', 'checkout:growth-session', v_member, null, 'growth-session', 'card', 'approved',
      'CHECKOUT_PAID', 10, 'BRL', v_start + interval '1 day', v_start + interval '1 day'),
    ('asaas', 'payment:growth-payment', v_member, 'growth-payment', 'growth-session', 'card', 'approved',
      'PAYMENT_CONFIRMED', 10, 'BRL', v_start + interval '1 day', v_start + interval '1 day'),
    ('stripe', 'checkout:growth-usd', v_member, null, 'growth-usd', 'card', 'approved',
      'checkout.session.completed', 5, 'USD', v_start + interval '2 days', v_start + interval '2 days'),
    ('stripe', 'subscription:growth-sub', v_member, null, null, 'card', 'approved',
      'customer.subscription.updated', null, 'USD', v_start + interval '2 days', v_start + interval '2 days'),
    ('asaas', 'checkout:growth-started', v_friend, null, 'growth-started', 'pix', 'started',
      null, 12, 'BRL', v_start + interval '3 days', v_start + interval '3 days'),
    ('asaas', 'payment:growth-early', v_early, 'growth-early', null, 'pix', 'approved',
      'PAYMENT_CONFIRMED', 12, 'BRL', v_start - interval '1 day', v_start - interval '1 day');
  -- The first paid transition takes member_since from the earliest approved payment.
  update public.profiles set paid = true, paid_until = now() + interval '30 days' where id = v_member;
  -- This PIX member lapsed inside the week and did not renew.
  update public.profiles set paid = true, paid_until = v_start + interval '2 days' where id = v_friend;
  update public.profiles set paid = true, paid_until = now() + interval '5 days' where id = v_late;

  insert into public.membership_cta_events (user_id, source, created_at)
  select v_member, 'growth_test_' || lpad(n::text, 2, '0'), v_start + interval '2 days'
  from generate_series(1, 9) n;
  insert into public.membership_cta_events (user_id, source, created_at) values
    (v_member, 'growth_test_00', v_start + interval '2 days'),
    (v_member, 'growth_test_00', v_start + interval '3 days'),
    (v_friend, 'growth_test_00', v_start + interval '3 days'),
    (v_early, 'growth_test_00', v_start - interval '1 hour');

  insert into public.multiplayer_results (
    room_id, room_code, competition, user_id, display_name, final_rank,
    engine_version, server_verified, human_count, stars, encyclopedia, season_started_at, created_at
  ) values
    (v_room, 'DBGROWTH', 'worldcup', v_member, 'Growth A', 1, 5, true, 2, false, false, v_start,
      v_start + interval '4 days'),
    (v_room, 'DBGROWTH', 'worldcup', v_friend, 'Growth B', 2, 5, true, 2, false, false, v_start,
      v_start + interval '4 days'),
    (gen_random_uuid(), 'DBSOLO', 'worldcup', v_member, 'Growth A', 1, 5, true, 1, false, false, v_start,
      v_start + interval '5 days'),
    (gen_random_uuid(), 'DBEARLY', 'worldcup', v_early, 'Growth C', 1, 5, true, 2, false, false, v_start,
      v_start - interval '1 hour');

  -- The score triggers check the submission clock. The fixture writes past dates directly.
  alter table public.daily_challenge_scores disable trigger user;
  insert into public.daily_challenge_scores (
    challenge_date, challenge_key, pool, daily_number, league, mode, user_id, display_name,
    points, wins, draws, losses, goal_difference
  ) values
    (v_week, v_week::text || ':growth', 'br', 1, 'brasileirao2026', 'roundRobin', v_member, 'Growth A', 3, 1, 0, 0, 1),
    (v_week + 6, (v_week + 6)::text || ':growth', 'br', 1, 'brasileirao2026', 'roundRobin', v_member, 'Growth A', 3, 1, 0, 0, 1),
    (v_week + 6, (v_week + 6)::text || ':growth', 'br', 1, 'brasileirao2026', 'roundRobin', v_friend, 'Growth B', 0, 0, 0, 1, -1),
    (v_week - 1, (v_week - 1)::text || ':growth', 'br', 1, 'brasileirao2026', 'roundRobin', v_early, 'Growth C', 3, 1, 0, 0, 1),
    (v_week + 7, (v_week + 7)::text || ':growth', 'br', 1, 'brasileirao2026', 'roundRobin', v_late, 'Growth D', 3, 1, 0, 0, 1);
  alter table public.daily_challenge_scores enable trigger user;

  insert into public.friendships (user_a_id, user_b_id, status, requested_by, created_at, updated_at) values
    (least(v_member, v_friend), greatest(v_member, v_friend), 'accepted', v_member,
      v_start + interval '1 day', v_start + interval '2 days'),
    (least(v_member, v_early), greatest(v_member, v_early), 'pending', v_early,
      v_start + interval '1 day', v_start + interval '1 day');
  insert into public.membership_gifts (
    payer_user_id, recipient_user_id, plan, tier, access_seconds, grant_key, created_at
  ) values (v_member, v_friend, 'pix', 'member', 2592000, 'growth-weekly-gift', v_start + interval '4 days');

  insert into public.email_sends (user_id, campaign, status, sent_at, visited_at, converted_at) values
    (v_member, 'growth-weekly-a', 'sent', v_start + interval '1 day', v_start + interval '1 day 1 hour',
      v_start + interval '2 days'),
    (v_friend, 'growth-weekly-a', 'sent', v_start + interval '6 days', null, null),
    (v_friend, 'growth-weekly-b', 'failed', v_start + interval '6 days', null, null),
    (v_early, 'growth-weekly-a', 'sent', v_start - interval '1 minute', null, null);

  insert into public.user_presence (user_id, state, last_seen_at) values
    (v_member, 'online', now() - interval '1 day'),
    (v_early, 'afk', now() - interval '8 days')
  on conflict (user_id) do update set last_seen_at = excluded.last_seen_at;

  select * into v_after from public.growth_weekly_report(2) report where report.week_start = v_week;
  select * into v_after_old from public.growth_weekly_report(2) report where report.week_start = v_week - 7;

  perform pg_temp.assert_true(
    v_after.new_accounts - v_before.new_accounts = 2
      and v_after_old.new_accounts - v_before_old.new_accounts = 1,
    'an account falls in the Sao Paulo week of its creation, and Monday 00:00 opens the week'
  );
  perform pg_temp.assert_true(
    v_after.new_members - v_before.new_members = 1,
    'the first approved payment in the week makes one new member'
  );
  perform pg_temp.assert_true(
    v_after.approved_payments - v_before.approved_payments = 3
      and v_after.approved_brl - v_before.approved_brl = 22
      and v_after_old.approved_payments - v_before_old.approved_payments = 1
      and v_after_old.approved_brl - v_before_old.approved_brl = 12,
    'audit aliases, subscriptions and started attempts are not payments, and only BRL adds revenue'
  );
  perform pg_temp.assert_true(
    coalesce((v_after.approved_by_plan->>'pix')::integer, 0)
        - coalesce((v_before.approved_by_plan->>'pix')::integer, 0) = 1
      and coalesce((v_after.approved_by_plan->>'card')::integer, 0)
        - coalesce((v_before.approved_by_plan->>'card')::integer, 0) = 2,
    'approved_by_plan counts each payment once for its plan'
  );
  perform pg_temp.assert_true(
    v_after.cta_users - v_before.cta_users = 2
      and (select count(*) from jsonb_object_keys(v_after.cta_by_source)) = 8
      and v_after.cta_by_source->>'growth_test_00' = '2'
      and not (v_after.cta_by_source ? 'growth_test_09'),
    'CTA users are distinct people, and cta_by_source keeps the top 8 sources'
  );
  perform pg_temp.assert_true(
    v_after.multiplayer_humans - v_before.multiplayer_humans = 2
      and v_after.multiplayer_rooms - v_before.multiplayer_rooms = 1
      and v_after_old.multiplayer_rooms - v_before_old.multiplayer_rooms = 1,
    'multiplayer counts distinct players and only rooms with two or more people'
  );
  perform pg_temp.assert_true(
    v_after.daily_submitters - v_before.daily_submitters = 2
      and v_after_old.daily_submitters - v_before_old.daily_submitters = 1,
    'Daily Challenge submitters use the Sao Paulo challenge date'
  );
  perform pg_temp.assert_true(
    v_after.friendships_accepted - v_before.friendships_accepted = 1
      and v_after.gifts - v_before.gifts = 1,
    'only accepted friendships count, and each gift counts'
  );
  perform pg_temp.assert_true(
    v_after.emails_sent - v_before.emails_sent = 2
      and v_after.emails_visited - v_before.emails_visited = 1
      and v_after.emails_converted - v_before.emails_converted = 1
      and v_after_old.emails_sent - v_before_old.emails_sent = 1,
    'email counts follow the send week and skip failed sends'
  );
  perform pg_temp.assert_true(
    v_after.pix_expired_no_renewal - v_before.pix_expired_no_renewal = 1,
    'a membership that ended in the week without renewal counts once'
  );
  perform pg_temp.assert_true(
    v_after.presence_7d - v_before.presence_7d = 1 and v_after_old.presence_7d is null,
    'presence is a snapshot on the most recent week only'
  );
  perform pg_temp.assert_true(
    v_after.share_links_created = 0 and v_after.share_link_opens = 0
      and v_after.referral_accounts = 0 and v_after.referral_members = 0,
    'the L1 and L5 placeholder columns stay 0'
  );

  perform pg_temp.assert_true(
    (select count(*) from public.growth_weekly_report()) = 8
      and (select count(*) from public.growth_weekly_report(0)) = 1
      and (select count(*) from public.growth_weekly_report(500)) = 52,
    'the report returns 8 weeks by default and between 1 and 52 weeks'
  );
  perform pg_temp.assert_true(
    extract(isodow from v_week) = 1
      and (select array_agg(report.week_start) from public.growth_weekly_report(3) report)
        = array[v_week, v_week - 7, v_week - 14],
    'the report lists complete weeks that start on Monday, most recent first'
  );

  perform set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', v_member)::text, true);
  begin
    perform public.growth_weekly_report(1);
  exception when sqlstate '42501' then
    v_rejected := true;
  end;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform pg_temp.assert_true(v_rejected, 'a signed-in player cannot read the growth report');
  perform pg_temp.assert_true(
    not has_function_privilege('anon', 'public.growth_weekly_report(integer)', 'execute')
      and not has_function_privilege('authenticated', 'public.growth_weekly_report(integer)', 'execute')
      and has_function_privilege('service_role', 'public.growth_weekly_report(integer)', 'execute')
      and not has_function_privilege('authenticated', 'public.discord_growth_weekly_cron_command(text)', 'execute'),
    'only the service role can execute the growth report'
  );

  perform pg_temp.assert_true(
    public.discord_growth_weekly_cron_command(v_source) = v_expected,
    'the weekly job copies the email automation command and changes only the function name'
  );
  perform pg_temp.assert_true(
    public.discord_growth_weekly_cron_command(replace(v_source, 'x-cron-secret', 'x-other')) is null
      and public.discord_growth_weekly_cron_command(replace(v_source, 'x-cron-secret', 'X-Cron-Secret'))
        = replace(v_expected, 'x-cron-secret', 'X-Cron-Secret')
      and public.discord_growth_weekly_cron_command(replace(v_source, '/email-automation''', '/email-broadcast''')) is null
      and public.discord_growth_weekly_cron_command(null) is null,
    'a source command without the cron secret or the email automation URL schedules nothing, and header case does not matter'
  );
  perform pg_temp.assert_true(
    not exists (select 1 from pg_extension where extname = 'pg_cron')
      or exists (select 1 from cron.job where jobname = 'discord-growth-weekly')
        = exists (select 1 from cron.job where jobname = 'email-automation-hourly'),
    'the weekly job exists only when its source job exists'
  );
end;
$$;

-- 0124: the public member count counts active members only, and every visitor can read it.
do $$
declare
  v_active uuid := gen_random_uuid();
  v_lifetime uuid := gen_random_uuid();
  v_expired uuid := gen_random_uuid();
  v_free uuid := gen_random_uuid();
  v_before integer;
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  v_before := public.public_member_count();
  insert into auth.users(id, email) values
    (v_active, 'count-active@example.invalid'),
    (v_lifetime, 'count-lifetime@example.invalid'),
    (v_expired, 'count-expired@example.invalid'),
    (v_free, 'count-free@example.invalid');
  insert into public.profiles(id) values (v_active), (v_lifetime), (v_expired), (v_free)
    on conflict (id) do nothing;
  update public.profiles set paid = true, paid_until = now() + interval '10 days' where id = v_active;
  update public.profiles set paid = true, paid_until = public.membership_lifetime_until() where id = v_lifetime;
  update public.profiles set paid = true, paid_until = now() - interval '1 day' where id = v_expired;
  update public.profiles set paid = false, paid_until = null where id = v_free;

  perform pg_temp.assert_true(
    public.public_member_count() = v_before + 2,
    'the public member count adds active and lifetime members and skips expired and free accounts'
  );
  perform pg_temp.assert_true(
    has_function_privilege('anon', 'public.public_member_count()', 'execute')
      and has_function_privilege('authenticated', 'public.public_member_count()', 'execute'),
    'a signed-out visitor and a signed-in player can read the public member count'
  );
  perform pg_temp.assert_true(
    exists (
      select 1 from pg_proc
      where oid = 'public.public_member_count()'::regprocedure
        and prosecdef
        and provolatile = 's'
    ),
    'the public member count is a stable security definer function'
  );
end;
$$;

-- 0125: short share links. Anonymous and signed-in callers create links through the RPC only.
do $$
declare
  v_user uuid := gen_random_uuid();
  v_payload jsonb := '{"token":"MXwxfDJ8MTIzfDB8MHwxMHw1fDN8MTJ8MnxGbGFtZW5nb3x8Mg","outcome":"out","stage":"round16"}';
  v_other jsonb := '{"token":"MXwxfDJ8MTIzfDB8MHwxMHw1fDN8MTJ8MnxGbGFtZW5nb3x8Mg","outcome":"champion"}';
  v_first jsonb;
  v_again jsonb;
  v_read jsonb;
  v_link public.share_links%rowtype;
  v_user_link jsonb;
  v_rejected boolean;
  v_limited boolean := false;
  v_bad jsonb;
begin
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  v_first := public.create_share_link('challenge', v_payload, 'b2c3d4f5g6h7-j8k9m0n1p2q3');
  perform pg_temp.assert_true(
    v_first->>'id' ~ '^[0-9bcdfghjkmnpqrstvwxyz]{7}$' and (v_first->>'created')::boolean,
    'an anonymous caller creates a 7-character link id without vowels'
  );

  v_again := public.create_share_link('challenge', v_payload, 'B2C3D4F5G6H7-J8K9M0N1P2Q3');
  perform pg_temp.assert_true(
    v_again->>'id' = v_first->>'id' and not (v_again->>'created')::boolean,
    'the same client request id returns the same link'
  );

  v_rejected := false;
  begin
    perform public.create_share_link('challenge', v_other, 'b2c3d4f5g6h7-j8k9m0n1p2q3');
  exception when sqlstate '22023' then
    v_rejected := true;
  end;
  perform pg_temp.assert_true(v_rejected, 'a reused request id with another payload is rejected');

  foreach v_bad in array array[
    '{"token":"abc","outcome":"out","extra":1}'::jsonb,
    '{"token":"abc","outcome":"won"}'::jsonb,
    '{"token":"abc","outcome":"out","stage":"final"}'::jsonb,
    '{"token":"abc","outcome":"finished","trophies":11}'::jsonb,
    '{"token":"a b","outcome":"out"}'::jsonb,
    '{"outcome":"out"}'::jsonb,
    '["token"]'::jsonb
  ] loop
    v_rejected := false;
    begin
      perform public.create_share_link('challenge', v_bad, 'zzzzzzzzzzzz-bbbbbbbbbbbb');
    exception when sqlstate '22023' then
      v_rejected := true;
    end;
    perform pg_temp.assert_true(v_rejected, 'a malformed payload is rejected: ' || v_bad::text);
  end loop;

  v_read := public.share_link(v_first->>'id');
  select * into v_link from public.share_links where id = v_first->>'id';
  perform pg_temp.assert_true(
    v_read->>'kind' = 'challenge'
      and v_read->'payload' = v_payload
      and v_read->>'author_key' ~ '^[0-9a-f]{16}$'
      and v_link.opens = 1
      and v_link.author_user_id is null,
    'share_link returns the payload and the author key, and counts one open'
  );
  perform pg_temp.assert_true(
    not (v_read ? 'author_user_id') and not (v_read ? 'client_request_id'),
    'share_link exposes no account or request identity'
  );

  v_read := public.share_link(upper(v_first->>'id'), false);
  select * into v_link from public.share_links where id = v_first->>'id';
  perform pg_temp.assert_true(
    v_read->'payload' = v_payload and v_link.opens = 1,
    'the preview read accepts capitals and does not count an open'
  );
  perform pg_temp.assert_true(
    public.share_link('zzzzzzz') is null and public.share_link('aaaaaaa') is null
      and public.share_link(null) is null,
    'an unknown or malformed id returns null'
  );

  -- Ten links per anonymous device key in 24 hours; the eleventh is refused.
  for v_index in 1 .. 9 loop
    perform public.create_share_link(
      'challenge', v_payload, 'b2c3d4f5g6h7-' || lpad(v_index::text, 12, 'b')
    );
  end loop;
  begin
    perform public.create_share_link('challenge', v_payload, 'b2c3d4f5g6h7-cccccccccccc');
  exception when sqlstate 'P0001' then
    v_limited := true;
  end;
  perform pg_temp.assert_true(v_limited, 'an anonymous device key is limited to 10 links a day');
  perform pg_temp.assert_true(
    (public.create_share_link('challenge', v_payload, 'dddddddddddd-cccccccccccc')->>'created')::boolean,
    'another device key keeps its own anonymous limit'
  );

  -- 0203: the Copa Sudamericana play-off is a stage a shared campaign can end in.
  perform pg_temp.assert_true(
    (public.create_share_link(
      'challenge', v_payload || '{"stage":"playoff"}'::jsonb, 'ffffffffffff-cccccccccccc'
    )->>'created')::boolean,
    'a campaign that ends in the Copa Sudamericana play-off can be shared'
  );

  -- Signed-in callers own their links and have a limit of 30.
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  insert into auth.users(id, email) values (v_user, 'share-link@example.invalid');
  perform set_config(
    'request.jwt.claims',
    json_build_object('role', 'authenticated', 'sub', v_user)::text,
    true
  );
  v_user_link := public.create_share_link('challenge', v_payload, 'ffffffffffff-bbbbbbbbbbbb');
  select * into v_link from public.share_links where id = v_user_link->>'id';
  perform pg_temp.assert_true(
    v_link.author_user_id = v_user
      and v_link.author_key ~ '^[0-9a-f]{16}$'
      and v_link.author_key <> (public.share_link(v_first->>'id', false)->>'author_key'),
    'a signed-in link stores the user and its own pseudonymous author key'
  );
  for v_index in 1 .. 29 loop
    perform public.create_share_link(
      'challenge', v_payload, 'gggggggggggg-' || lpad(v_index::text, 12, 'b')
    );
  end loop;
  v_limited := false;
  begin
    perform public.create_share_link('challenge', v_payload, 'gggggggggggg-cccccccccccc');
  exception when sqlstate 'P0001' then
    v_limited := true;
  end;
  perform pg_temp.assert_true(v_limited, 'a signed-in user is limited to 30 links a day');

  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform pg_temp.assert_true(
    not has_table_privilege('anon', 'public.share_links', 'select')
      and not has_table_privilege('authenticated', 'public.share_links', 'select')
      and not has_table_privilege('anon', 'public.share_links', 'insert')
      and has_function_privilege('anon', 'public.create_share_link(text,jsonb,text)', 'execute')
      and has_function_privilege('authenticated', 'public.create_share_link(text,jsonb,text)', 'execute')
      and has_function_privilege('anon', 'public.share_link(text,boolean)', 'execute')
      and has_function_privilege('anon', 'public.room_share_summary(text)', 'execute'),
    'share links stay service-only behind the three public RPCs'
  );
end;
$$;

-- 0125: the room preview shows competition, seats, status and host name, and no ids.
insert into public.multiplayer_rooms (
  id, code, visibility, competition, league, mode, capacity, status,
  seed, settings, engine_version, created_at, updated_at
) values (
  '10000000-0000-4000-8000-000000001250', 'DBSHARE', 'private',
  'brasileirao', 'brasileirao', 'roundRobin', 20, 'lobby',
  1250, '{}', 8,
  current_setting('db_verify.now')::timestamptz,
  current_setting('db_verify.now')::timestamptz
);

insert into public.multiplayer_players (
  id, room_id, slot_number, display_name, guest_token_hash, last_seen_at, joined_at
) values
  (
    '20000000-0000-4000-8000-000000001251',
    '10000000-0000-4000-8000-000000001250',
    1, 'Share Host', 'share-host-token',
    current_setting('db_verify.now')::timestamptz,
    current_setting('db_verify.now')::timestamptz
  ),
  (
    '20000000-0000-4000-8000-000000001252',
    '10000000-0000-4000-8000-000000001250',
    2, 'Share Away', 'share-away-token',
    current_setting('db_verify.now')::timestamptz - interval '10 minutes',
    current_setting('db_verify.now')::timestamptz - interval '10 minutes'
  );

update public.multiplayer_rooms
set host_player_id = '20000000-0000-4000-8000-000000001251'
where id = '10000000-0000-4000-8000-000000001250';

do $$
declare
  v_summary jsonb;
begin
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  v_summary := public.room_share_summary(' dbshare ');
  perform pg_temp.assert_true(
    v_summary->>'competition' = 'brasileirao'
      and (v_summary->>'capacity')::integer = 20
      and v_summary->>'status' = 'lobby'
      and (v_summary->>'online_humans')::integer = 1
      and v_summary->>'host_name' = 'Share Host',
    'room_share_summary reports competition, seats, status and host name'
  );
  perform pg_temp.assert_true(
    v_summary::text not like '%10000000-0000-4000-8000-000000001250%'
      and v_summary::text not like '%20000000-0000-4000-8000-00000000125%'
      and v_summary::text not like '%share-host-token%'
      and not (v_summary ? 'code'),
    'room_share_summary exposes no room, player or token ids'
  );
  perform pg_temp.assert_true(
    public.room_share_summary('NOPE99') is null and public.room_share_summary('x') is null,
    'an unknown or short room code returns null'
  );
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
end;
$$;

-- 0126: a gift paid inside a room announces itself once and marks the recipient's open seats.
do $$
declare
  v_payer uuid := gen_random_uuid();
  v_friend uuid := gen_random_uuid();
  v_room uuid := gen_random_uuid();
  v_other_room uuid := gen_random_uuid();
  v_done_room uuid := gen_random_uuid();
  v_now timestamptz := current_setting('db_verify.now')::timestamptz;
  v_result jsonb;
  v_settings jsonb;
  v_events jsonb;
  v_rejected boolean := false;
  i integer;
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  insert into auth.users(id, email) values
    (v_payer, 'room-gift-payer@example.invalid'),
    (v_friend, 'room-gift-friend@example.invalid');
  insert into public.profiles(id, display_name) values (v_payer, 'Perfil Pagador'), (v_friend, 'Perfil Amigo')
  on conflict (id) do update set display_name = excluded.display_name;

  insert into public.multiplayer_rooms (
    id, code, visibility, competition, league, mode, capacity, status,
    seed, settings, creator_auth_user_id, engine_version, created_at, updated_at
  ) values
    (v_room, 'DBGIFTA', 'private', 'brasileirao2026', 'brasileirao2026', 'roundRobin', 20, 'drafting',
      611, '{"roundSpeed":"fast"}', v_payer, 8, v_now, v_now),
    (v_other_room, 'DBGIFTB', 'private', 'brasileirao2026', 'brasileirao2026', 'roundRobin', 20, 'lobby',
      612, '{}', v_friend, 8, v_now, v_now),
    (v_done_room, 'DBGIFTC', 'private', 'brasileirao2026', 'brasileirao2026', 'roundRobin', 20, 'finished',
      613, '{}', v_friend, 8, v_now, v_now);
  insert into public.multiplayer_players (
    room_id, slot_number, display_name, guest_token_hash, auth_user_id, draft_status, last_seen_at, joined_at
  ) values
    (v_room, 1, 'Pagador na Sala', 'gift-token-payer', v_payer, 'drafting', v_now, v_now),
    (v_room, 2, 'Amigo na Sala', 'gift-token-friend', v_friend, 'drafting', v_now, v_now),
    (v_other_room, 1, 'Amigo Lobby', 'gift-token-friend-lobby', v_friend, 'joined', v_now, v_now),
    (v_done_room, 1, 'Amigo Fim', 'gift-token-friend-done', v_friend, 'confirmed', v_now, v_now);

  v_result := public.record_multiplayer_room_gift(v_room, 'charge:room_gift_1', v_payer, v_friend, 'member');
  select settings into v_settings from public.multiplayer_rooms where id = v_room;
  v_events := v_settings -> 'giftEvents';
  perform pg_temp.assert_true(
    v_result ->> 'recorded' = 'true'
      and jsonb_array_length(v_events) = 1
      and v_events -> 0 ->> 'id' = md5('charge:room_gift_1')
      and v_events -> 0 ->> 'payerName' = 'Pagador na Sala'
      and v_events -> 0 ->> 'recipientName' = 'Amigo na Sala'
      and v_events -> 0 ->> 'tier' = 'member'
      and (v_events -> 0 ->> 'at') ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$'
      and v_settings ->> 'roundSpeed' = 'fast',
    'a room gift appends one public event with the seat names and keeps other settings'
  );
  perform pg_temp.assert_true(
    position('room_gift_1' in v_events::text) = 0,
    'a room gift event never exposes the provider charge id'
  );
  perform pg_temp.assert_true(
    (select bool_and(is_member) from public.multiplayer_players
      where auth_user_id = v_friend and room_id in (v_room, v_other_room))
      and not (select is_member from public.multiplayer_players where auth_user_id = v_friend and room_id = v_done_room)
      and not (select is_member from public.multiplayer_players where auth_user_id = v_payer and room_id = v_room)
      and (v_result ->> 'seats')::integer = 2,
    'a room gift marks every open seat of the recipient and nothing else'
  );

  v_result := public.record_multiplayer_room_gift(v_room, 'charge:room_gift_1', v_payer, v_friend, 'member');
  perform pg_temp.assert_true(
    v_result ->> 'recorded' = 'false'
      and v_result ->> 'reason' = 'duplicate'
      and jsonb_array_length((select settings -> 'giftEvents' from public.multiplayer_rooms where id = v_room)) = 1,
    'a replayed grant key never announces the gift twice'
  );

  -- The multiplayer-room function writes settings from an earlier read. That copy must not drop the list.
  update public.multiplayer_rooms set settings = '{"roundSpeed":"normal"}'::jsonb where id = v_room;
  select settings into v_settings from public.multiplayer_rooms where id = v_room;
  perform pg_temp.assert_true(
    jsonb_array_length(v_settings -> 'giftEvents') = 1 and v_settings ->> 'roundSpeed' = 'normal',
    'a stale settings write keeps the gift events'
  );

  for i in 2..25 loop
    perform public.record_multiplayer_room_gift(v_room, 'charge:room_gift_' || i, v_payer, v_friend, 'patron');
  end loop;
  v_events := (select settings -> 'giftEvents' from public.multiplayer_rooms where id = v_room);
  perform pg_temp.assert_true(
    jsonb_array_length(v_events) = 20
      and v_events -> 0 ->> 'id' = md5('charge:room_gift_6')
      and v_events -> 19 ->> 'id' = md5('charge:room_gift_25')
      and v_events -> 19 ->> 'tier' = 'patron',
    'a room keeps only the newest 20 gift events'
  );

  v_result := public.record_multiplayer_room_gift(v_done_room, 'charge:room_gift_done', v_payer, v_friend, 'member');
  perform pg_temp.assert_true(
    v_result ->> 'recorded' = 'false'
      and v_result ->> 'reason' = 'room-finished'
      and not ((select settings from public.multiplayer_rooms where id = v_done_room) ? 'giftEvents'),
    'a finished room gets no gift event'
  );
  v_result := public.record_multiplayer_room_gift(gen_random_uuid(), 'charge:room_gift_lost', v_payer, v_friend, 'member');
  perform pg_temp.assert_true(
    v_result ->> 'recorded' = 'false' and v_result ->> 'reason' = 'room-not-found',
    'an unknown room gets no gift event'
  );

  begin
    insert into public.billing_attempts (provider, attempt_key, status, context)
    values ('woovi', 'attempt:room-gift-context-text', 'started', '"DBGIFTA"'::jsonb);
  exception when check_violation then
    v_rejected := true;
  end;
  perform pg_temp.assert_true(v_rejected, 'the checkout context must be a JSON object');
  insert into public.billing_attempts (provider, attempt_key, status, context)
  values ('woovi', 'attempt:room-gift-context-ok', 'started',
    jsonb_build_object('room_id', v_room, 'room_code', 'DBGIFTA'));

  perform pg_temp.assert_true(
    not has_function_privilege('anon', 'public.record_multiplayer_room_gift(uuid,text,uuid,uuid,text)', 'execute')
      and not has_function_privilege('authenticated', 'public.record_multiplayer_room_gift(uuid,text,uuid,uuid,text)', 'execute')
      and has_function_privilege('service_role', 'public.record_multiplayer_room_gift(uuid,text,uuid,uuid,text)', 'execute'),
    'only the service role announces a room gift'
  );
end;
$$;

-- The campaign popup is claimed once per account, with no table access for clients.
do $$
begin
  update public.membership_promos set starts_at = now() - interval '1 day',
    ends_at = now() + interval '1 day', quota = greatest(sold + 1, 25)
  where key in ('lifetime-member', 'lifetime-patron');
  perform set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-4000-8000-000000000001"}', true);
  perform pg_temp.assert_true(public.claim_lifetime_promo_notice('lifetime-2026-10-05'),
    'first visit claims the popup');
  perform pg_temp.assert_true(not public.claim_lifetime_promo_notice('lifetime-2026-10-05'),
    'second device cannot claim the same popup');
  perform pg_temp.assert_true(not public.claim_lifetime_promo_notice('unknown-campaign'),
    'unknown campaigns cannot create notice records');
  perform set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-4000-8000-000000000002"}', true);
  update public.membership_promos set ends_at = now() - interval '1 second'
  where key in ('lifetime-member', 'lifetime-patron');
  perform pg_temp.assert_true(not public.claim_lifetime_promo_notice('lifetime-2026-10-05'),
    'expired campaign does not consume the account notice');
  update public.membership_promos set ends_at = now() + interval '1 day', sold = quota
  where key in ('lifetime-member', 'lifetime-patron');
  perform pg_temp.assert_true(not public.claim_lifetime_promo_notice('lifetime-2026-10-05'),
    'sold out campaign does not consume the account notice');
  perform pg_temp.assert_true(
    not has_function_privilege('anon', 'public.claim_lifetime_promo_notice(text)', 'execute')
      and has_function_privilege('authenticated', 'public.claim_lifetime_promo_notice(text)', 'execute')
      and not has_table_privilege('authenticated', 'public.membership_promo_notices', 'select')
      and not has_table_privilege('authenticated', 'public.membership_promo_notices', 'insert'),
    'only the caller-scoped RPC exposes the campaign notice');
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
end;
$$;

-- Séries: the first draw slices the final ranking. A later draw moves the top and the bottom of
-- each série and keeps every série size. Small sizes (A 2, B 3, C 4) and 1 move keep the case short.
do $$
declare
  v_users uuid[];
  v_key_1 constant text := '2099-01-01';
  v_key_2 constant text := '2099-01-22';
  v_key_3 constant text := '2099-02-12';
  v_result jsonb;
  v_current_key text;
begin
  select array_agg(gen_random_uuid()) into v_users from generate_series(1, 16);
  insert into auth.users (id, email)
  select v_users[n], 'series-' || n || '@db-verify.local' from generate_series(1, 16) n;

  insert into public.multiplayer_season_closures (season_key, season_number, season_start, season_end, ranked_players)
  values
    (v_key_1, 901, '2099-01-01T03:00:00Z', '2099-01-22T03:00:00Z', 14),
    (v_key_2, 902, '2099-01-22T03:00:00Z', '2099-02-12T03:00:00Z', 12);

  -- Season 901: players 1-14 finish in order. Players 15 and 16 never play.
  insert into public.multiplayer_season_ranking_snapshots (
    season_key, season_number, season_start, season_end, rank, user_id, display_name, is_member,
    total_points, titles, rooms_played, families_played, passport_complete
  )
  select v_key_1, 901, '2099-01-01T03:00:00Z', '2099-01-22T03:00:00Z', n, v_users[n], 'P' || n, false,
    1000 - n, 0, 1, 1, false
  from generate_series(1, 14) n;

  perform pg_temp.assert_true(
    public.multiplayer_series_roll(v_key_2, v_key_1, array[2, 3, 4], 1) = 9,
    'the first série draw stores A, B and C only');
  perform pg_temp.assert_true(
    (select array_agg(assignments.series order by assignments.seed_rank)
      from public.multiplayer_series_assignments assignments where assignments.season_key = v_key_2)
      = array['A', 'A', 'B', 'B', 'B', 'C', 'C', 'C', 'C'],
    'the first série draw slices the final ranking by size');
  perform pg_temp.assert_true(
    (select bool_and(assignments.movement = 'seeded' and assignments.previous_series is null
        and assignments.user_id = v_users[assignments.seed_rank])
      from public.multiplayer_series_assignments assignments where assignments.season_key = v_key_2),
    'the first série draw follows the final rank');
  perform pg_temp.assert_true(
    public.multiplayer_series_roll(v_key_2, v_key_1, array[2, 3, 4], 1) = 0,
    'a second série draw for the same season changes nothing');

  -- Season 902 standings. A: 1, then 2 without points. B: 5, 3, 4. C: 9, 6, 7, then 8 without
  -- points. D (ranked players outside A-C): 10, 12, 11, 15.
  insert into public.multiplayer_season_ranking_snapshots (
    season_key, season_number, season_start, season_end, rank, user_id, display_name, is_member,
    total_points, titles, rooms_played, families_played, passport_complete
  )
  select v_key_2, 902, '2099-01-22T03:00:00Z', '2099-02-12T03:00:00Z', ranks.rank, v_users[ranks.player],
    'P' || ranks.player, false, 1000 - ranks.rank, 0, 1, 1, false
  from (values (5, 1), (9, 2), (3, 3), (6, 4), (1, 5), (7, 6), (4, 7), (10, 8), (12, 9), (11, 10), (15, 11), (13, 12))
    as ranks(player, rank);

  perform pg_temp.assert_true(
    public.multiplayer_series_roll(v_key_3, v_key_2, array[2, 3, 4], 1) = 10,
    'the second série draw stores A, B, C and the player who fell to D');
  perform pg_temp.assert_true(
    (select string_agg(ranks.player::text || ':' || assignments.series || ':' || assignments.movement, ',' order by ranks.player)
      from public.multiplayer_series_assignments assignments
      join unnest(v_users) with ordinality as ranks(user_id, player) on ranks.user_id = assignments.user_id
      where assignments.season_key = v_key_3)
      = '1:A:stayed,2:B:relegated,3:B:stayed,4:C:relegated,5:A:promoted,6:C:stayed,7:C:stayed,8:D:relegated,9:B:promoted,10:C:promoted',
    'the second série draw moves the top and the bottom of each série');
  perform pg_temp.assert_true(
    (select array_agg(assignments.series order by assignments.seed_rank)
      from public.multiplayer_series_assignments assignments
      where assignments.season_key = v_key_3 and assignments.series <> 'D')
      = array['A', 'A', 'B', 'B', 'B', 'C', 'C', 'C', 'C'],
    'the second série draw keeps every série size');

  -- The table of the current season. Before the draw it is not ready.
  select season_window.season_key into v_current_key
  from public.multiplayer_season_window_at(now()) season_window;
  delete from public.multiplayer_series_assignments where season_key = v_current_key;
  v_result := public.multiplayer_series_table(null, 30, v_users[1]);
  perform pg_temp.assert_true(
    (v_result->>'ready')::boolean = false and jsonb_array_length(v_result->'rows') = 0,
    'the série table is not ready before the draw');

  insert into public.multiplayer_series_assignments (season_key, user_id, series, seed_rank, movement, display_name)
  values
    (v_current_key, v_users[1], 'A', 1, 'seeded', 'P1'),
    (v_current_key, v_users[2], 'A', 2, 'seeded', 'P2'),
    (v_current_key, v_users[3], 'B', 3, 'seeded', 'P3');

  v_result := public.multiplayer_series_table(null, 30, v_users[2]);
  perform pg_temp.assert_true(
    (v_result->>'ready')::boolean
      and v_result->>'series' = 'A'
      and (v_result->>'size')::integer = 2
      and (v_result->>'promotion_spots')::integer = 0
      and (v_result->>'relegation_spots')::integer = 4
      and jsonb_array_length(v_result->'rows') = 2
      and v_result->'caller'->>'series' = 'A'
      and (v_result->'caller'->>'position')::integer = 2
      and (v_result->>'extra_promotion_spots')::integer = 0
      and v_result->'rows'->1->>'zone' = 'relegation'
      and v_result->'rows'->1->>'display_name' = 'P2'
      and (v_result->'rows'->1->>'is_caller')::boolean,
    'the série table lists every member of the caller série, with or without points');

  v_result := public.multiplayer_series_table('d', 30, v_users[16]);
  perform pg_temp.assert_true(
    v_result->>'series' = 'D'
      and v_result->'caller'->>'series' = 'D'
      and v_result->'caller'->'position' = 'null'::jsonb
      and (v_result->>'relegation_spots')::integer = 0,
    'a caller without a série and without points is in Série D');

  perform pg_temp.assert_true(
    not has_table_privilege('anon', 'public.multiplayer_series_assignments', 'select')
      and not has_table_privilege('authenticated', 'public.multiplayer_series_assignments', 'select')
      and has_function_privilege('anon', 'public.multiplayer_series_table(text, integer, uuid)', 'execute')
      and has_function_privilege('authenticated', 'public.multiplayer_series_table(text, integer, uuid)', 'execute')
      and not has_function_privilege('authenticated', 'public.multiplayer_series_roll(text, text, integer[], integer)', 'execute')
      and not has_function_privilege('authenticated', 'public.roll_multiplayer_season_series()', 'execute'),
    'only the série table RPC is public');
end;
$$;

-- 0156: a player without points in A, B or C goes down. Each such player outside the relegation
-- zone frees one more promotion spot in the série below. Sizes A 2, B 3, C 4 and 1 move.
do $$
declare
  v_users uuid[];
  v_previous constant text := '2099-03-05';
  v_next constant text := '2099-03-26';
begin
  select array_agg(gen_random_uuid()) into v_users from generate_series(1, 12);
  insert into auth.users (id, email)
  select v_users[n], 'zero-points-' || n || '@db-verify.local' from generate_series(1, 12) n;

  insert into public.multiplayer_season_closures (season_key, season_number, season_start, season_end, ranked_players)
  values (v_previous, 905, '2099-03-05T03:00:00Z', '2099-03-26T03:00:00Z', 10);
  -- A: 1, 2. B: 3, 4, 5. C: 6, 7, 8, 9. Players 10-12 are in D.
  insert into public.multiplayer_series_assignments (season_key, user_id, series, seed_rank, movement, display_name)
  select v_previous, v_users[n], case when n <= 2 then 'A' when n <= 5 then 'B' else 'C' end, n, 'seeded', 'Z' || n
  from generate_series(1, 9) n;
  -- Players 4 and 5 (Série B) end without points, so the snapshot has no row for them.
  insert into public.multiplayer_season_ranking_snapshots (
    season_key, season_number, season_start, season_end, rank, user_id, display_name, is_member,
    total_points, titles, rooms_played, families_played, passport_complete
  )
  select v_previous, 905, '2099-03-05T03:00:00Z', '2099-03-26T03:00:00Z', ranks.rank, v_users[ranks.player],
    'Z' || ranks.player, false, 1000 - ranks.rank, 0, 1, 1, false
  from (values (1, 1), (2, 2), (3, 3), (6, 4), (7, 5), (8, 6), (9, 7), (10, 8), (11, 9), (12, 10))
    as ranks(player, rank);

  perform pg_temp.assert_true(
    public.multiplayer_series_roll(v_next, v_previous, array[2, 3, 4], 1) = 10,
    'the zero-points draw stores A, B, C and the player who fell to D');
  perform pg_temp.assert_true(
    (select string_agg(ranks.player::text || ':' || assignments.series || ':' || assignments.movement, ',' order by ranks.player)
      from public.multiplayer_series_assignments assignments
      join unnest(v_users) with ordinality as ranks(user_id, player) on ranks.user_id = assignments.user_id
      where assignments.season_key = v_next)
      = '1:A:stayed,2:B:relegated,3:A:promoted,4:C:relegated,5:C:relegated,6:B:promoted,7:B:promoted,8:C:stayed,9:D:relegated,10:C:promoted',
    'a player without points goes down and the next player below goes up');
  perform pg_temp.assert_true(
    (select array_agg(assignments.series order by assignments.seed_rank)
      from public.multiplayer_series_assignments assignments
      where assignments.season_key = v_next and assignments.series <> 'D')
      = array['A', 'A', 'B', 'B', 'B', 'C', 'C', 'C', 'C'],
    'the zero-points draw keeps every série size');
  perform pg_temp.assert_true(
    (select array_agg(array[rules.promotion_spots, rules.relegation_spots] order by rules.tier)
      from public.multiplayer_series_rules() rules)
      = array[array[0, 4], array[4, 6], array[6, 8], array[8, 0]],
    'D sends 8 up, C sends 6 up, B sends 4 up, and the relegation spots match');
end;
$$;

-- 0157: division frames. The closure snapshot gives the final position. The next draw gives the
-- movement. Season 907 is a test number.
do $$
declare
  v_users uuid[];
  v_key constant text := '2099-05-07';
  v_end constant timestamptz := '2099-05-28T03:00:00Z';
  v_next text;
begin
  select array_agg(gen_random_uuid()) into v_users from generate_series(1, 16);
  insert into auth.users (id, email)
  select v_users[n], 'division-frame-' || n || '@db-verify.local' from generate_series(1, 16) n;
  select next_window.season_key into v_next from public.multiplayer_season_window_at(v_end) next_window;

  insert into public.multiplayer_season_closures (season_key, season_number, season_start, season_end, ranked_players)
  values (v_key, 907, '2099-05-07T03:00:00Z', v_end, 15);
  -- A: 1-5. B: 6, 7, 8. C: 9, 12, 13, 16. D (ranked, without a row): 10, 11, 14, 15.
  insert into public.multiplayer_series_assignments (season_key, user_id, series, seed_rank, movement, display_name)
  select v_key, v_users[players.player], players.series, players.player, 'seeded', 'F' || players.player
  from (values (1, 'A'), (2, 'A'), (3, 'A'), (4, 'A'), (5, 'A'), (6, 'B'), (7, 'B'), (8, 'B'),
    (9, 'C'), (12, 'C'), (13, 'C'), (16, 'C')) as players(player, series);
  -- Player 8 ends without points.
  insert into public.multiplayer_season_ranking_snapshots (
    season_key, season_number, season_start, season_end, rank, user_id, display_name, is_member,
    total_points, titles, rooms_played, families_played, passport_complete
  )
  select v_key, 907, '2099-05-07T03:00:00Z', v_end, ranks.rank, v_users[ranks.player],
    'F' || ranks.player, false, 1000 - ranks.rank, 0, 1, 1, false
  from (values (1, 1), (2, 2), (3, 3), (4, 4), (5, 5), (6, 6), (7, 7), (9, 8), (10, 9), (11, 10),
    (12, 11), (13, 12), (14, 13), (15, 14), (16, 15)) as ranks(player, rank);

  perform pg_temp.assert_true(
    public.grant_multiplayer_series_season_medals(907) = 0,
    'the division frames wait for the next draw');

  insert into public.multiplayer_series_assignments (season_key, user_id, series, seed_rank, movement, display_name)
  select v_next, v_users[players.player], players.series, players.seed, 'stayed', 'F' || players.player
  from (values (1, 'A', 1), (2, 'A', 2), (3, 'A', 3), (4, 'A', 4), (6, 'A', 5),
    (5, 'B', 6), (7, 'B', 7), (9, 'B', 8), (12, 'B', 9), (13, 'B', 10),
    (8, 'C', 11), (16, 'C', 12), (10, 'C', 13), (11, 'C', 14), (14, 'C', 15)) as players(player, series, seed);

  perform pg_temp.assert_true(
    public.grant_multiplayer_series_season_medals(907) = 16,
    'every member of A, B and C and every ranked Série D player gets one division frame');
  perform pg_temp.assert_true(
    (select string_agg(ranks.player::text || ':' || awards.medal_key, ',' order by ranks.player)
      from public.multiplayer_medal_awards awards
      join unnest(v_users) with ordinality as ranks(user_id, player) on ranks.user_id = awards.user_id
      where awards.season_key = 'series-season-907')
      = '1:series_s907_a_champion,2:series_s907_a_runner_up,3:series_s907_a_g4,4:series_s907_a_g4,'
        '5:series_s907_a_relegated,6:series_s907_b_champion,7:series_s907_b_runner_up,8:series_s907_b_relegated,'
        '9:series_s907_c_champion,10:series_s907_d_champion,11:series_s907_d_runner_up,12:series_s907_c_runner_up,'
        '13:series_s907_c_g6,14:series_s907_d_g8,15:series_s907_d_participant,16:series_s907_c_participant',
    'the division frame follows the final position and the next draw');
  perform pg_temp.assert_true(
    (select count(*) = 14 from public.multiplayer_medal_loadouts loadouts
      where loadouts.user_id = any(v_users) and loadouts.frame_key = 'medal')
      and not exists (select 1 from public.multiplayer_medal_loadouts loadouts
        where loadouts.user_id in (v_users[5], v_users[8])),
    'every new frame is equipped except the relegation frame');
  perform pg_temp.assert_true(
    public.release_multiplayer_season_rewards(907) = 0,
    'the release of a séries season grants the division frames once and no Passport medal');
  perform pg_temp.assert_true(
    not exists (select 1 from public.multiplayer_medal_awards awards
      where awards.user_id = any(v_users) and awards.season_key = 'passport-season-907'),
    'a séries season grants no Passport medal');
end;
$$;

-- 0130: every Ranking board keeps its old columns and grants, and adds the frame, the displayed
-- medal and the Patrono flag after them. The loadout rule is the league standings rule.
do $$
declare
  v_member uuid := '00000000-0000-4000-8000-000000013001';
  v_medal uuid := '00000000-0000-4000-8000-000000013002';
  v_patron uuid := '00000000-0000-4000-8000-000000013003';
  v_plain uuid := '00000000-0000-4000-8000-000000013004';
  v_players uuid[] := array[
    '00000000-0000-4000-8000-000000013001'::uuid,
    '00000000-0000-4000-8000-000000013002'::uuid,
    '00000000-0000-4000-8000-000000013003'::uuid,
    '00000000-0000-4000-8000-000000013004'::uuid
  ];
  v_expected constant text :=
    'Moldura Medalha:v3_top_10:v3_top_10:false,Moldura Membro:member:-:false,'
    'Moldura Patrono:patron_aurora:v3_champion:true,Sem Moldura:-:-:false';
  v_medal_award uuid;
  v_patron_award uuid;
  v_today date := (now() at time zone 'America/Sao_Paulo')::date;
  v_contract record;
  v_frames text;
  v_count bigint;
begin
  -- 1. The result type of every table function: the old columns in order, then the three new ones.
  --    The season board also adds the série of each row, after the loadout columns, and then the
  --    Passport level and the "Passaporte completo" seal (0225). The board of the previous season
  --    adds the level and the seal too (0225), with no série.
  for v_contract in
    select * from (values
      ('public.daily_challenge_overall_ranking(text,integer,uuid,integer)',
        'rank bigint, user_id uuid, user_key text, display_name text, is_member boolean, total_points bigint, goal_difference bigint, wins bigint, challenges_played bigint, titles bigint'),
      ('public.multiplayer_season_ranking(integer,uuid,integer)',
        'rank bigint, user_id uuid, display_name text, is_member boolean, total_points bigint, titles bigint, rooms_played bigint, families_played bigint, passport_complete boolean, season_key text, season_ends_at timestamp with time zone'),
      ('public.multiplayer_previous_season_ranking(integer,uuid,integer)',
        'rank bigint, user_id uuid, display_name text, is_member boolean, total_points bigint, titles bigint, rooms_played bigint, families_played bigint, passport_complete boolean, season_key text, season_ends_at timestamp with time zone'),
      ('public.multiplayer_classic_ranking(integer,uuid,integer)',
        'rank bigint, user_id uuid, display_name text, is_member boolean, total_points bigint, titles bigint, rooms_played bigint'),
      ('public.multiplayer_daily_ranking(text,integer,uuid,integer)',
        'rank bigint, user_id uuid, display_name text, is_member boolean, total_points bigint, stars integer, attempts_used bigint'),
      ('public.multiplayer_goals_ranking(text,integer,uuid,integer)',
        'rank bigint, user_id uuid, user_key text, display_name text, is_member boolean, total bigint, rooms_played bigint'),
      ('public.multiplayer_assists_ranking(text,integer,uuid,integer)',
        'rank bigint, user_id uuid, user_key text, display_name text, is_member boolean, total bigint, rooms_played bigint'),
      ('public.multiplayer_competition_ranking(text,text,integer,uuid,integer)',
        'rank bigint, user_id uuid, user_key text, display_name text, is_member boolean, total bigint, rooms_played bigint')
    ) contracts(signature, old_columns)
  loop
    perform pg_temp.assert_true(
      pg_get_function_result(v_contract.signature::regprocedure)
        = 'TABLE(' || v_contract.old_columns || ', is_patron boolean, equipped_frame_key text, equipped_medal_key text'
          || case v_contract.signature
               when 'public.multiplayer_season_ranking(integer,uuid,integer)'
                 then ', series text, passport_level integer, passport_all_competitions boolean'
               when 'public.multiplayer_previous_season_ranking(integer,uuid,integer)'
                 then ', passport_level integer, passport_all_competitions boolean'
               else '' end
          || ')',
      v_contract.signature || ' keeps the old columns and adds the loadout columns last'
    );
    perform pg_temp.assert_true(
      has_function_privilege('anon', v_contract.signature, 'execute')
        and has_function_privilege('authenticated', v_contract.signature, 'execute')
        and not exists (
          select 1
          from pg_proc procs
          cross join lateral aclexplode(procs.proacl) acl
          where procs.oid = v_contract.signature::regprocedure
            and acl.grantee = 0
        ),
      v_contract.signature || ' keeps the anon and authenticated grants and no PUBLIC grant'
    );
  end loop;
  perform pg_temp.assert_true(
    not has_function_privilege('anon', 'public.multiplayer_player_loadout(uuid)', 'execute')
      and not has_function_privilege('authenticated', 'public.multiplayer_player_loadout(uuid)', 'execute')
      and has_function_privilege('anon', 'public.multiplayer_series_table(text,integer,uuid)', 'execute'),
    'the loadout helper stays internal and the série table stays public'
  );

  -- 2. Four players: a member frame, a medal frame, a Patrono frame with a displayed medal, no frame.
  insert into auth.users (id, email) values
    (v_member, 'frame-member@example.invalid'),
    (v_medal, 'frame-medal@example.invalid'),
    (v_patron, 'frame-patron@example.invalid'),
    (v_plain, 'frame-plain@example.invalid');
  insert into public.profiles (id, paid, paid_until, patron_until, display_name) values
    (v_member, true, now() + interval '30 days', null, 'Moldura Membro'),
    (v_medal, false, null, null, 'Moldura Medalha'),
    (v_patron, true, now() + interval '30 days', now() + interval '30 days', 'Moldura Patrono'),
    (v_plain, false, null, null, 'Sem Moldura')
  on conflict (id) do update set
    paid = excluded.paid,
    paid_until = excluded.paid_until,
    patron_until = excluded.patron_until,
    display_name = excluded.display_name;
  insert into public.multiplayer_medal_awards (user_id, medal_key, season_key, final_rank)
  values (v_medal, 'v3_top_10', 'db-verify-frames', 7)
  returning id into v_medal_award;
  insert into public.multiplayer_medal_awards (user_id, medal_key, season_key, final_rank)
  values (v_patron, 'v3_champion', 'db-verify-frames', 1)
  returning id into v_patron_award;
  insert into public.multiplayer_medal_loadouts (user_id, award_id, frame_key, patron_frame_key) values
    (v_member, null, 'member', null),
    (v_medal, v_medal_award, 'medal', null),
    (v_patron, v_patron_award, 'patron', 'patron_aurora');

  select string_agg(
    profiles.display_name || ':' || coalesce(loadout.equipped_frame_key, '-') || ':'
      || coalesce(loadout.equipped_medal_key, '-') || ':' || loadout.is_patron::text,
    ',' order by profiles.display_name)
  into v_frames
  from public.profiles profiles
  cross join lateral public.multiplayer_player_loadout(profiles.id) loadout
  where profiles.id = any(v_players);
  perform pg_temp.assert_true(v_frames = v_expected, 'the loadout helper follows the league standings rule');

  -- 3. The Daily Challenge board.
  alter table public.daily_challenge_scores disable trigger user;
  insert into public.daily_challenge_scores (
    challenge_date, challenge_key, pool, daily_number, league, mode, user_id, display_name,
    points, wins, draws, losses, goal_difference
  )
  select v_today, v_today::text || ':br', 'br', 1, 'brasileirao2026', 'roundRobin', profiles.id,
    profiles.display_name, 3, 1, 0, 0, 1
  from public.profiles profiles
  where profiles.id = any(v_players);
  alter table public.daily_challenge_scores enable trigger user;

  select string_agg(
    ranking.display_name || ':' || coalesce(ranking.equipped_frame_key, '-') || ':'
      || coalesce(ranking.equipped_medal_key, '-') || ':' || ranking.is_patron::text,
    ',' order by ranking.display_name)
  into v_frames
  from public.daily_challenge_overall_ranking('day', 100, null, 0) ranking
  where ranking.user_id = any(v_players);
  perform pg_temp.assert_true(v_frames = v_expected, 'the Daily Challenge board returns each frame');

  select count(*) into v_count
  from public.daily_challenge_overall_ranking('day', 1, v_patron, 0) ranking
  where ranking.user_id = v_patron
    and ranking.rank > 1
    and ranking.equipped_frame_key = 'patron_aurora';
  perform pg_temp.assert_true(v_count = 1, 'the caller row outside the page also returns the frame');

  -- 4. The multiplayer boards read one verified room of the current season.
  insert into public.multiplayer_results (
    room_id, room_code, competition, user_id, display_name, final_rank,
    engine_version, server_verified, human_count, gf, camp_assists, season_started_at
  )
  select '00000000-0000-4000-8000-000000013099'::uuid, 'DBFRAMES', 'worldcup', profiles.id,
    profiles.display_name, players.position, 5, true, 4, 10 - players.position, 5 - players.position, now()
  from unnest(v_players) with ordinality as players(user_id, position)
  join public.profiles profiles on profiles.id = players.user_id;
end;
$$;
-- @standings
-- The same block goes on: the boards read that room.
do $$
declare
  v_member uuid := '00000000-0000-4000-8000-000000013001';
  v_patron uuid := '00000000-0000-4000-8000-000000013003';
  v_players uuid[] := array[
    '00000000-0000-4000-8000-000000013001'::uuid,
    '00000000-0000-4000-8000-000000013002'::uuid,
    '00000000-0000-4000-8000-000000013003'::uuid,
    '00000000-0000-4000-8000-000000013004'::uuid
  ];
  v_expected constant text :=
    'Moldura Medalha:v3_top_10:v3_top_10:false,Moldura Membro:member:-:false,'
    'Moldura Patrono:patron_aurora:v3_champion:true,Sem Moldura:-:-:false';
  v_today date := (now() at time zone 'America/Sao_Paulo')::date;
  v_season_key text;
  v_previous record;
  v_frames text;
  v_count bigint;
  v_result jsonb;
  v_series_key text;
begin
  select string_agg(
    ranking.display_name || ':' || coalesce(ranking.equipped_frame_key, '-') || ':'
      || coalesce(ranking.equipped_medal_key, '-') || ':' || ranking.is_patron::text,
    ',' order by ranking.display_name)
  into v_frames
  from public.multiplayer_season_ranking(100, null, 0) ranking
  where ranking.user_id = any(v_players);
  perform pg_temp.assert_true(v_frames = v_expected, 'the season board returns each frame');

  -- The season board gives each row its série. Before the draw the column is null.
  select season_window.season_key into v_series_key
  from public.multiplayer_season_window_at(now()) season_window;
  delete from public.multiplayer_series_assignments where season_key = v_series_key;
  perform pg_temp.assert_true(
    not exists (
      select 1 from public.multiplayer_season_ranking(100, null, 0) ranking
      where ranking.user_id = any(v_players) and ranking.series is not null
    ),
    'the season board shows no série before the draw');
  insert into public.multiplayer_series_assignments (season_key, user_id, series, seed_rank, movement)
  values (v_series_key, v_players[1], 'B', 1, 'seeded');
  perform pg_temp.assert_true(
    (
      select bool_and(ranking.series = case when ranking.user_id = v_players[1] then 'B' else 'D' end)
      from public.multiplayer_season_ranking(100, null, 0) ranking
      where ranking.user_id = any(v_players)
    ) is true,
    'the season board gives each row its série, and Série D to a player without an assignment');
  delete from public.multiplayer_series_assignments where season_key = v_series_key;

  select string_agg(
    ranking.display_name || ':' || coalesce(ranking.equipped_frame_key, '-') || ':'
      || coalesce(ranking.equipped_medal_key, '-') || ':' || ranking.is_patron::text,
    ',' order by ranking.display_name)
  into v_frames
  from public.multiplayer_goals_ranking('all', 100, null, 0) ranking
  where ranking.user_id = any(v_players);
  perform pg_temp.assert_true(v_frames = v_expected, 'the goals board returns each frame');

  select string_agg(
    ranking.display_name || ':' || coalesce(ranking.equipped_frame_key, '-') || ':'
      || coalesce(ranking.equipped_medal_key, '-') || ':' || ranking.is_patron::text,
    ',' order by ranking.display_name)
  into v_frames
  from public.multiplayer_assists_ranking('all', 100, null, 0) ranking
  where ranking.user_id = any(v_players);
  perform pg_temp.assert_true(v_frames = v_expected, 'the assists board returns each frame');

  select string_agg(
    ranking.display_name || ':' || coalesce(ranking.equipped_frame_key, '-') || ':'
      || coalesce(ranking.equipped_medal_key, '-') || ':' || ranking.is_patron::text,
    ',' order by ranking.display_name)
  into v_frames
  from public.multiplayer_competition_ranking('worldcup', 'all', 100, null, 0) ranking
  where ranking.user_id = any(v_players);
  perform pg_temp.assert_true(v_frames = v_expected, 'the competition board returns each frame');

  select count(*) into v_count
  from public.multiplayer_daily_ranking('multi-daily:' || v_today::text, 20, v_patron, 0) ranking;
  perform pg_temp.assert_true(v_count >= 0, 'the Arena board runs with the loadout join');

  -- 5. The Classic Era board reads its frozen snapshot.
  insert into public.multiplayer_classic_ranking_snapshot (
    user_id, rank, display_name, is_member, total_points, titles, rooms_played
  )
  select profiles.id, 9000 + players.position, profiles.display_name, false, 10, 0, 1
  from unnest(v_players) with ordinality as players(user_id, position)
  join public.profiles profiles on profiles.id = players.user_id;

  select count(*) into v_count
  from public.multiplayer_classic_ranking(1, v_patron, 0) ranking
  where ranking.user_id = v_patron
    and ranking.equipped_frame_key = 'patron_aurora'
    and ranking.equipped_medal_key = 'v3_champion'
    and ranking.is_patron;
  perform pg_temp.assert_true(v_count = 1, 'the Classic Era board returns the frame of the caller row');

  -- 6. The closed season board reads the snapshot of the previous season.
  select * into v_previous from public.multiplayer_previous_season_window();
  -- The chain replay at a later date closes old windows with the 15-day seasons of 0094 (season 4
  -- as 2026-09-21, season 5 as 2026-10-06, ...). Production closed those seasons on the real
  -- dates, so it never held these rows. multiplayer_previous_season_ranking runs the closure job,
  -- which closes every ended season again with today's windows, and a stale row with the same
  -- number breaks the unique season_number. Drop every closure (and its snapshots, by cascade)
  -- that does not match today's window for its number. The fixtures of this file use numbers
  -- from 900 up and keep their rows. This keeps the test valid on any date.
  delete from public.multiplayer_season_closures closures
  where closures.season_number < 900
    and not exists (
      select 1
      from public.multiplayer_season_window_at(closures.season_start) season_window
      where season_window.season_key = closures.season_key
        and season_window.season_number = closures.season_number
        and season_window.season_start = closures.season_start
        and season_window.season_end = closures.season_end
    );
  insert into public.multiplayer_season_closures (season_key, season_number, season_start, season_end, ranked_players)
  values (v_previous.season_key, v_previous.season_number, v_previous.season_start, v_previous.season_end, 4)
  on conflict (season_key) do nothing;
  insert into public.multiplayer_season_ranking_snapshots (
    season_key, season_number, season_start, season_end, rank, user_id, display_name, is_member,
    total_points, titles, rooms_played, families_played, passport_complete
  )
  select v_previous.season_key, v_previous.season_number, v_previous.season_start, v_previous.season_end,
    9000 + players.position, profiles.id, profiles.display_name, false, 10, 0, 1, 1, false
  from unnest(v_players) with ordinality as players(user_id, position)
  join public.profiles profiles on profiles.id = players.user_id;

  select count(*) into v_count
  from public.multiplayer_previous_season_ranking(1, v_patron, 0) ranking
  where ranking.user_id = v_patron
    and ranking.equipped_frame_key = 'patron_aurora'
    and ranking.equipped_medal_key = 'v3_champion'
    and ranking.is_patron;
  perform pg_temp.assert_true(v_count = 1, 'the closed season board returns the frame of the caller row');

  -- 7. The Séries board adds the three keys to each row object.
  select season_window.season_key into v_season_key
  from public.multiplayer_season_window_at(now()) season_window;
  insert into public.multiplayer_series_assignments (season_key, user_id, series, seed_rank, movement, display_name)
  select v_season_key, profiles.id, 'B', 900 + players.position, 'seeded', profiles.display_name
  from unnest(v_players) with ordinality as players(user_id, position)
  join public.profiles profiles on profiles.id = players.user_id
  on conflict (season_key, user_id) do update set series = excluded.series;

  v_result := public.multiplayer_series_table('B', 30, v_patron);
  select string_agg(
    series_row->>'display_name' || ':' || coalesce(series_row->>'equipped_frame_key', '-') || ':'
      || coalesce(series_row->>'equipped_medal_key', '-') || ':' || (series_row->>'is_patron'),
    ',' order by series_row->>'display_name')
  into v_frames
  from jsonb_array_elements(v_result->'rows') series_row
  where (series_row->>'user_id')::uuid = any(v_players);
  perform pg_temp.assert_true(
    (v_result->>'ready')::boolean and v_frames = v_expected,
    'the série table returns each frame'
  );

  -- 8. The SQL callers of the changed functions still run.
  perform pg_temp.assert_true(
    (select count(*) from public.daily_challenge_classic_champion()) <= 1,
    'the classic champion still reads the Daily Challenge board'
  );
  perform set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', v_member)::text, true);
  perform pg_temp.assert_true(
    (select count(*) from public.multiplayer_daily_status('multi-daily:' || v_today::text)) = 1,
    'the Arena status still reads the Arena board'
  );
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
end;
$$;

-- Arena uses the classic placement base without changing Passport or Weekend.
do $$
declare
  v_rank integer;
  v_arena_points numeric;
  v_passport_points numeric;
  v_quarterfinal_points numeric;
  v_round_of_16_points numeric;
  v_signature text;
  v_definition text;
  -- On the bodies of the read switch (0244) the Arena status, the Passport and the Weekend ranking
  -- answer from the standings the writer stored and score nothing themselves.
  v_standings constant boolean := current_setting('db_verify.standings', true) is not distinct from 'writer';
begin
  for v_rank in 1..4 loop
    v_arena_points := public.multiplayer_arena_result_score(
      v_rank, 20, v_rank, null, null, null, null, null,
      null, null, false, false, false
    );
    v_passport_points := public.multiplayer_v4_result_score(
      v_rank, 20, v_rank, null, null, null, null, null,
      null, null, false, false, false
    );
    perform pg_temp.assert_true(
      v_arena_points = v_passport_points,
      format('Arena preserves the existing score for human rank %s', v_rank)
    );
  end loop;

  perform pg_temp.assert_true(
    public.multiplayer_arena_result_score(
      1, 20, 1, null, null, null, null, null,
      null, null, false, false, false
    ) = 150::numeric
      and public.multiplayer_arena_result_score(
        2, 20, 2, null, null, null, null, null,
        null, null, false, false, false
      ) = 90::numeric
      and public.multiplayer_arena_result_score(
        3, 20, 3, null, null, null, null, null,
        null, null, false, false, false
      ) = 30::numeric
      and public.multiplayer_arena_result_score(
        4, 20, 4, null, null, null, null, null,
        null, null, false, false, false
      ) = 30::numeric,
    'Arena uses the 150, 90, 30, 30 placement scale'
  );
  perform pg_temp.assert_true(
    public.multiplayer_arena_result_score(
      5, 20, 5, null, null, null, null, null,
      null, null, false, false, false
    ) = 0::numeric,
    'Arena gives no participation floor from human rank five'
  );
  perform pg_temp.assert_true(
    public.multiplayer_arena_result_score(
      5, 20, 5, null, null, null, null, null,
      null, null, true, true, true
    ) = 9::numeric,
    'Arena keeps all three individual extras outside the top four'
  );
  perform pg_temp.assert_true(
    public.multiplayer_v4_result_score(
      5, 20, 5, null, null, null, null, null,
      null, null, false, false, false
    ) = 7.5::numeric,
    'Passport and Weekend keep the participation floor'
  );

  -- These values model two players from one room. The later finisher has human rank three.
  v_quarterfinal_points := public.multiplayer_arena_result_score(
    3, 20, 5, 0, 0, 5, 0, 8, 0, 15, false, false, false
  );
  v_round_of_16_points := public.multiplayer_arena_result_score(
    4, 20, 9, 3, 0, 1, 10, 2, 9, 12, true, true, true
  );
  perform pg_temp.assert_true(
    v_round_of_16_points > v_quarterfinal_points,
    'same-room round-of-16 performance and extras can beat a quarterfinalist'
  );

  foreach v_signature in array array[
    'public.multiplayer_daily_status(text)',
    'public.multiplayer_arena_ranking_rows_for_window(timestamptz,timestamptz)',
    'public.award_multiplayer_daily_arena_champions_with_global_lock(date)'
  ] loop
    v_definition := pg_get_functiondef(v_signature::regprocedure);
    if v_standings and v_signature = 'public.multiplayer_daily_status(text)' then
      perform pg_temp.assert_true(
        position('public.multiplayer_arena_standings ' in v_definition) > 0
          and position('multiplayer_arena_result_score(' in v_definition) = 0
          and position('multiplayer_v4_result_score(' in v_definition) = 0,
        'the Arena status reads the Arena standings and scores nothing'
      );
    else
      perform pg_temp.assert_true(
        position('public.multiplayer_arena_result_score(' in v_definition) > 0
          and position('public.multiplayer_v4_result_score(' in v_definition) = 0,
        'each Arena score consumer uses the Arena helper'
      );
    end if;
  end loop;

  v_definition := pg_get_functiondef(
    'public.award_multiplayer_daily_arena_champions_with_global_lock(date)'::regprocedure
  );
  perform pg_temp.assert_true(
    position('pg_advisory_xact_lock' in v_definition) > 0
      and position('on conflict do nothing' in lower(v_definition)) > 0,
    'the Arena award keeps its lock and idempotent medal insert'
  );
  perform pg_temp.assert_true(
    has_function_privilege(
      'authenticated', 'public.multiplayer_daily_status(text)', 'execute'
    )
      and not has_function_privilege(
        'anon', 'public.multiplayer_daily_status(text)', 'execute'
      )
      and not has_function_privilege(
        'authenticated',
        'public.multiplayer_arena_ranking_rows_for_window(timestamptz,timestamptz)',
        'execute'
      )
      and not has_function_privilege(
        'service_role',
        'public.award_multiplayer_daily_arena_champions_with_global_lock(date)',
        'execute'
      ),
    'the replaced Arena functions keep their existing grants'
  );

  v_definition := pg_get_functiondef('public.multiplayer_passport_status()'::regprocedure);
  if v_standings then
    perform pg_temp.assert_true(
      position('public.multiplayer_season_family_standings' in v_definition) > 0
        and position('multiplayer_v4_result_score(' in v_definition) = 0
        and position('multiplayer_arena_result_score(' in v_definition) = 0,
      'the Passport reads the family standings and scores nothing'
    );
  else
    perform pg_temp.assert_true(
      position('public.multiplayer_v4_result_score(' in v_definition) > 0
        and position('public.multiplayer_arena_result_score(' in v_definition) = 0,
      'Passport keeps the participation-floor helper'
    );
  end if;
  v_definition := pg_get_functiondef('public.weekend_league_ranking(text)'::regprocedure);
  if v_standings then
    perform pg_temp.assert_true(
      position('public.weekend_league_standings' in v_definition) > 0
        and position('multiplayer_v4_result_score(' in v_definition) = 0
        and position('multiplayer_arena_result_score(' in v_definition) = 0,
      'the Weekend ranking reads the Weekend standings and scores nothing'
    );
  else
    perform pg_temp.assert_true(
      position('public.multiplayer_v4_result_score(' in v_definition) > 0
        and position('weekend_points_multiplier' in v_definition) > 0
        and position('public.multiplayer_arena_result_score(' in v_definition) = 0,
      'Weekend keeps its participation floor and multiplier'
    );
  end if;
end;
$$;

-- Arena reservations preserve retries and enforce both membership limits.
do $$
declare
  v_user uuid := '00000000-0000-4000-8000-000000000001';
  v_date date := '2026-09-28';
  v_key text := 'multi-daily:2026-09-28';
  v_room uuid := gen_random_uuid();
  v_attempt integer;
begin
  delete from public.multiplayer_daily_attempts where user_id = v_user and challenge_key = v_key;
  for v_attempt in 1..3 loop
    perform pg_temp.assert_true(
      public.reserve_multiplayer_daily_attempt(v_key, v_date, gen_random_uuid(), v_user, 3) = v_attempt,
      'free Arena accepts attempts one through three'
    );
  end loop;
  perform pg_temp.assert_true(
    public.reserve_multiplayer_daily_attempt(v_key, v_date, gen_random_uuid(), v_user, 3) is null,
    'free Arena rejects attempt four'
  );
  perform pg_temp.assert_true(
    public.reserve_multiplayer_daily_attempt(v_key, v_date, v_room, v_user, 5) = 4,
    'membership upgrade preserves three used attempts'
  );
  perform pg_temp.assert_true(
    public.reserve_multiplayer_daily_attempt(v_key, v_date, v_room, v_user, 5) = 4,
    'reservation retry does not consume an attempt'
  );
  perform pg_temp.assert_true(
    public.reserve_multiplayer_daily_attempt(v_key, v_date, gen_random_uuid(), v_user, 5) = 5,
    'member Arena accepts attempt five'
  );
  perform pg_temp.assert_true(
    public.reserve_multiplayer_daily_attempt(v_key, v_date, gen_random_uuid(), v_user, 5) is null,
    'member Arena rejects attempt six'
  );
end;
$$;

-- 0132: a provider charge retains its original quote; recover only the proven overwrite.
do $$
declare
  v_user uuid := gen_random_uuid();
  v_correlation text;
  v_claim jsonb;
  v_version timestamptz;
  v_repaired integer;
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  insert into auth.users(id, email) values (v_user, 'pix-integrity@example.invalid');
  insert into public.profiles(id, paid, paid_until) values (v_user, true, now() + interval '33 days')
    on conflict (id) do update set paid = true, paid_until = excluded.paid_until;
  -- 0199: a new claim of the one-off Patrono PIX no longer takes the 33-day credit (it priced 22.80).
  v_correlation := v_user::text || ':' || gen_random_uuid()::text;
  v_claim := public.claim_woovi_checkout_attempt('attempt:' || v_correlation, v_user,
    'pix-integrity@example.invalid', v_correlation, 'patron-pix', 36);
  perform pg_temp.assert_true((v_claim->>'amount')::numeric = 36 and (v_claim->>'creditBrl')::numeric = 0
    and (v_claim->>'creditDays')::integer = 0 and v_claim->>'upgradeFrom' is null,
    'a member with 33 days left is charged the catalog price for a new one-off Patrono PIX (0199)');
  -- A charge claimed at the pro-rata price BEFORE 0199 keeps it: this is the row the claim wrote then
  -- (33 member days, R$13.20 of credit, R$22.80 charged), and the rest of the block is its retry and
  -- its recovery, unchanged.
  v_correlation := v_user::text || ':' || gen_random_uuid()::text;
  insert into public.billing_attempts (
    provider, attempt_key, user_id, email, checkout_id, plan, status,
    provider_status, amount, currency, tier, lifetime, credit_brl, credit_days, upgrade_from, updated_at
  ) values (
    'woovi', 'attempt:' || v_correlation, v_user, 'pix-integrity@example.invalid', v_correlation, 'patron-pix', 'started',
    'CREATING', 22.80, 'BRL', 'patron', false, 13.20, 33, 'pix', now()
  );
  select updated_at into v_version from public.billing_attempts where attempt_key = 'attempt:' || v_correlation;
  update public.profiles set paid_until = now() - interval '1 day' where id = v_user;
  v_claim := public.claim_woovi_checkout_attempt('attempt:' || v_correlation, v_user,
    'pix-integrity@example.invalid', v_correlation, 'patron-pix', 36, v_version);
  perform pg_temp.assert_true(v_claim->>'claimed' = 'true' and (v_claim->>'amount')::numeric = 22.80
    and (v_claim->>'creditBrl')::numeric = 13.20 and (v_claim->>'creditDays')::integer = 33
    and v_claim->>'upgradeFrom' = 'pix' and v_claim->>'tier' = 'patron',
    'reopening a PIX keeps the original price and credit even after membership expires');
  perform pg_temp.assert_true(
    (select amount = 22.80 and credit_brl = 13.20 and credit_days = 33 and upgrade_from = 'pix'
      from public.billing_attempts where attempt_key = 'attempt:' || v_correlation),
    'the retry of a charge claimed pro rata before 0199 leaves its attempt row as it was');
  v_claim := public.claim_woovi_checkout_attempt('attempt:' || v_correlation, v_user,
    'pix-integrity@example.invalid', v_correlation, 'patron-pix', 36, v_version);
  perform pg_temp.assert_true(v_claim->>'claimed' = 'false', 'stale concurrent retry cannot claim the charge');

  update public.billing_attempts set amount = 36, status = 'error', error = 'woovi-charge-query-mismatch'
    where attempt_key = 'attempt:' || v_correlation;
  insert into public.woovi_reconcile_targets(correlation_id, user_id, plan, state, failures, last_error)
    values(v_correlation, v_user, 'patron-pix', 'error', 9, 'woovi-charge-query-mismatch');
  -- Audit rows and approved history must not be rewritten by recovery.
  insert into public.billing_attempts(provider, attempt_key, user_id, checkout_id, plan, amount, credit_brl, status)
    values ('woovi', 'event:' || v_correlation, v_user, v_correlation, 'patron-pix', 36, 13.2, 'error'),
      ('woovi', 'attempt:' || v_correlation || ':approved', v_user, v_correlation || ':approved', 'patron-pix', 36, 13.2, 'approved');
  v_repaired := public.repair_woovi_discounted_checkouts();
  perform pg_temp.assert_true(v_repaired >= 1 and
    (select amount = 22.80 and status = 'started' and error is null from public.billing_attempts
      where attempt_key = 'attempt:' || v_correlation), 'recovery restores the charged amount and clears the known error');
  perform pg_temp.assert_true(
    (select state = 'pending' and failures = 0 and last_error is null and next_reconcile_at <= clock_timestamp()
      from public.woovi_reconcile_targets where correlation_id = v_correlation),
    'recovery schedules a provider check instead of granting access');
  perform pg_temp.assert_true((select patron_until is null from public.profiles where id = v_user),
    'recovery never grants Patrono without provider confirmation');
  perform pg_temp.assert_true((select count(*) = 2 from public.billing_attempts
    where attempt_key in ('event:' || v_correlation, 'attempt:' || v_correlation || ':approved') and amount = 36),
    'recovery leaves audit rows and approved history intact');
  perform pg_temp.assert_true(public.repair_woovi_discounted_checkouts() = 0, 'recovery is idempotent');
  perform pg_temp.assert_true(not has_function_privilege('anon', 'public.repair_woovi_discounted_checkouts()', 'execute')
    and not has_function_privilege('authenticated', 'public.repair_woovi_discounted_checkouts()', 'execute'),
    'only the service role can invoke billing recovery');
end;
$$;

-- 0199: only the credit of the one-off Patrono PIX ends. The copy below is the 0115 body of
-- membership_upgrade_credit(), as it priced until 0199: the upgrade charge of a recurring member must
-- give the same three numbers in every state, and no other plan may take a credit.
create function pg_temp.membership_upgrade_credit_0115(p public.profiles, p_plan text)
returns table (credit_days integer, credit_brl numeric, charged_brl numeric)
language plpgsql
stable
set search_path = public
as $$
declare
  v_amount numeric;
  v_basis numeric;
  v_floor numeric;
  v_days integer;
  v_credit numeric;
begin
  select catalog.amount into v_amount
  from public.membership_plan_catalog() catalog
  where catalog.plan = p_plan;
  if not found then
    return;
  end if;

  -- No credit outside the upgrade plans, and never for a lifetime purchase.
  if not (p_plan = any (public.membership_upgrade_plans())) then
    return query select 0, 0::numeric, v_amount;
    return;
  end if;

  -- A recurring member paid R$10 for the running month; a one-off member paid R$12 for 30 days.
  if p_plan = 'patron-upgrade-pix' then
    v_basis := 10;
    v_floor := 5;
  else
    v_basis := 12;
    v_floor := 12;
  end if;

  if p.paid_until is null
     or p.paid_until = public.membership_lifetime_until()
     or p.paid_until <= now()
     or public.is_member(p) is not true then
    v_days := 0;
  else
    v_days := least(ceil(extract(epoch from (p.paid_until - now())) / 86400)::integer, 33);
  end if;

  -- Round the credit DOWN to cents. Divide by 30 LAST: a pre-divided daily rate truncates in
  -- numeric (10/30 = 0.333...) and would quietly credit R$4.99 instead of R$5.00 for 15 days.
  v_credit := floor(v_days * v_basis * 100 / 30) / 100;
  return query select v_days, v_credit, greatest(v_amount - v_credit, v_floor);
end;
$$;

do $$
declare
  v_user uuid := gen_random_uuid();
  v_profile public.profiles%rowtype;
  v_until timestamptz;
  v_paid boolean;
  v_plan record;
  v_new record;
  v_old record;
  v_states integer := 0;
  v_credited integer := 0;
  v_repriced integer := 0;
begin
  insert into auth.users(id, email) values (v_user, 'patron-no-credit@example.invalid');
  insert into public.profiles(id) values (v_user) on conflict (id) do nothing;
  for v_until, v_paid in
    select clock.at, flag.paid
    from unnest(array[
      null, now() - interval '1 day', now() + interval '12 hours', now() + interval '15 days',
      now() + interval '29 days 23 hours', now() + interval '33 days', now() + interval '400 days',
      public.membership_lifetime_until()
    ]::timestamptz[]) as clock(at), unnest(array[true, false]) as flag(paid)
  loop
    update public.profiles set paid = v_paid, paid_until = v_until, patron_until = null where id = v_user;
    select * into v_profile from public.profiles where id = v_user;
    v_states := v_states + 1;
    for v_plan in select plan, amount from public.membership_plan_catalog() loop
      select * into v_new from public.membership_upgrade_credit(v_profile, v_plan.plan);
      select * into v_old from pg_temp.membership_upgrade_credit_0115(v_profile, v_plan.plan);
      if v_plan.plan = 'patron-upgrade-pix' then
        perform pg_temp.assert_true(
          v_new.credit_days = v_old.credit_days and v_new.credit_brl = v_old.credit_brl
            and v_new.charged_brl = v_old.charged_brl,
          'the upgrade charge of a recurring member keeps its 0115 credit in every state (0199)'
        );
        if v_new.credit_brl > 0 then
          v_credited := v_credited + 1;
        end if;
      else
        perform pg_temp.assert_true(
          v_new.credit_days = 0 and v_new.credit_brl = 0 and v_new.charged_brl = v_plan.amount,
          'no plan but the upgrade charge takes a credit: each is charged its catalog amount (0199)'
        );
        if v_old.charged_brl is distinct from v_new.charged_brl then
          perform pg_temp.assert_true(
            v_plan.plan in ('patron-pix', 'patron-pix-lifetime-member') and v_old.charged_brl < v_new.charged_brl,
            'only the one-off Patrono PIX prices change, and only upward to the catalog amount (0199)'
          );
          v_repriced := v_repriced + 1;
        end if;
      end if;
    end loop;
  end loop;
  -- Five of the sixteen states hold member days (paid, with a finite clock ahead): the upgrade charge
  -- is credited in each, and the two one-off Patrono PIX prices are the ones 0199 raised there.
  perform pg_temp.assert_true(
    v_states = 16 and v_credited = 5 and v_repriced = 10,
    'the credit matrix covers the states with member days (0199)'
  );
end;
$$;

-- A cached PIX cannot silently gift a different player on a retry.
do $$
declare
  payer uuid := '00000000-0000-4000-8000-000000000001';
  recipient_a uuid := gen_random_uuid();
  recipient_b uuid := gen_random_uuid();
  correlation text := payer::text || ':' || gen_random_uuid()::text;
  claim jsonb;
  version timestamptz;
  public_key text;
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  insert into auth.users(id) values (recipient_a), (recipient_b);
  insert into public.profiles(id,display_name,multiplayer_slug)
    values (recipient_a,'Gift A','gift-smoke-a'),(recipient_b,'Gift B','gift-smoke-b')
    on conflict (id) do update set display_name=excluded.display_name,multiplayer_slug=excluded.multiplayer_slug;
  claim := public.claim_woovi_checkout_attempt('attempt:'||correlation,payer,null,correlation,'gift-pix',12,null,'gift-smoke-a');
  perform pg_temp.assert_true(claim->>'recipientName'='Gift A','gift claim resolves the intended recipient');
  select updated_at into version from public.billing_attempts where attempt_key='attempt:'||correlation;
  begin
    perform public.claim_woovi_checkout_attempt('attempt:'||correlation,payer,null,correlation,'gift-pix',12,version,'gift-smoke-b');
    raise exception 'wrong recipient was accepted';
  exception when sqlstate '22023' then
    perform pg_temp.assert_true(sqlerrm='billing-gift-recipient-mismatch','cached gift reports the recipient mismatch');
  end;
  perform pg_temp.assert_true((select beneficiary_user_id=recipient_a and updated_at=version from public.billing_attempts
    where attempt_key='attempt:'||correlation),'mismatch preserves original gift and retry version');
  select user_key into public_key from public.profiles where id=recipient_a;
  claim := public.claim_woovi_checkout_attempt('attempt:'||correlation,payer,null,correlation,'gift-pix',12,version,public_key);
  perform pg_temp.assert_true(claim->>'claimed'='true' and claim->>'recipientName'='Gift A',
    'same recipient can resume by public key instead of slug');
end;
$$;

-- 0134: app launch notices are account-scoped, atomic and isolated from lifetime notices.
do $$
declare u uuid := gen_random_uuid();
begin
  insert into auth.users(id) values (u);
  perform set_config('request.jwt.claim.sub',u::text,true);
  perform pg_temp.assert_true(public.claim_app_launch_notice('iphone-launch-2026-09'),'first app notice claim');
  perform pg_temp.assert_true(not public.claim_app_launch_notice('iphone-launch-2026-09'),'app notice never repeats');
  perform pg_temp.assert_true(not public.claim_app_launch_notice('unknown'),'unknown app campaign rejected');
  perform pg_temp.assert_true((select count(*)=1 from public.membership_promo_notices where user_id=u),'only app receipt inserted');
  perform pg_temp.assert_true(not has_function_privilege('anon','public.claim_app_launch_notice(text)','execute'),'anonymous cannot claim account receipt');
  perform pg_temp.assert_true(has_function_privilege('authenticated','public.claim_app_launch_notice(text)','execute'),'authenticated may claim own receipt');
  perform set_config('request.jwt.claim.sub','',true);
  perform pg_temp.assert_true(not public.claim_app_launch_notice('iphone-launch-2026-09'),'missing user rejected');
end;
$$;

-- 0183: an account notice opens once for the accounts on its list, on the first device that asks.
-- The browser roles never reach the table, and the email audience of a notice is its whole list.
do $$
declare
  listed uuid := gen_random_uuid();
  other_listed uuid := gen_random_uuid();
  stranger uuid := gen_random_uuid();
  audience uuid[];
begin
  -- The email audience keeps only confirmed addresses (0192).
  insert into auth.users(id, email, created_at, email_confirmed_at) values
    (listed, 'listed-notice@example.invalid', now() - interval '2 days', now() - interval '2 days'),
    (other_listed, 'other-listed-notice@example.invalid', now() - interval '1 day', now() - interval '1 day'),
    (stranger, 'stranger-notice@example.invalid', now() - interval '3 days', now() - interval '3 days');
  insert into public.account_notices(user_id, notice_key) values
    (listed, 'db-verify-notice'), (other_listed, 'db-verify-notice'), (listed, 'db-verify-other');

  perform set_config('request.jwt.claim.sub', listed::text, true);
  perform pg_temp.assert_true(public.claim_account_notice('db-verify-notice'), 'a listed account claims its account notice');
  perform pg_temp.assert_true(not public.claim_account_notice('db-verify-notice'), 'another device does not show the account notice again');
  perform pg_temp.assert_true(not public.claim_account_notice('db-verify-unknown'), 'an account notice off the list is refused');
  perform pg_temp.assert_true(not public.claim_account_notice(null), 'a null account notice is refused');
  perform pg_temp.assert_true(
    (select shown_at is not null from public.account_notices where user_id = listed and notice_key = 'db-verify-notice')
      and (select shown_at is null from public.account_notices where user_id = listed and notice_key = 'db-verify-other')
      and (select shown_at is null from public.account_notices where user_id = other_listed),
    'the claim marks only the caller''s row of that notice');
  perform pg_temp.assert_true(
    (select count(*) = 3 from public.account_notices where user_id in (listed, other_listed, stranger)),
    'a claim never adds an account to a notice');

  perform set_config('request.jwt.claim.sub', stranger::text, true);
  perform pg_temp.assert_true(not public.claim_account_notice('db-verify-notice'), 'an account off the list gets no account notice');
  perform set_config('request.jwt.claim.sub', other_listed::text, true);
  perform pg_temp.assert_true(public.claim_account_notice('db-verify-notice'), 'each account on the list claims its own account notice');
  perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.assert_true(not public.claim_account_notice('db-verify-other'), 'a request without an account claims nothing');

  perform pg_temp.assert_true(
    not has_function_privilege('anon', 'public.claim_account_notice(text)', 'execute')
      and has_function_privilege('authenticated', 'public.claim_account_notice(text)', 'execute'),
    'only a signed-in client may claim its account notice');
  perform pg_temp.assert_true(
    (select relrowsecurity from pg_class where oid = 'public.account_notices'::regclass)
      and not exists (
        select 1
        from (values ('anon'), ('authenticated')) as roles(grantee)
        cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE')) as privileges(privilege)
        where has_table_privilege(roles.grantee, 'public.account_notices', privileges.privilege)
      ),
    'the browser roles neither read nor write account notices');
  perform pg_temp.assert_true(
    not has_function_privilege('authenticated', 'public.email_broadcast_audience_page(text, integer, integer, text)', 'execute')
      and has_function_privilege('service_role', 'public.email_broadcast_audience_page(text, integer, integer, text)', 'execute'),
    'the email audience stays server-only');

  -- The smoke session runs as service_role (top of the file).
  select array_agg(page.user_id order by page.created_at, page.user_id) into audience
  from public.email_broadcast_audience_page('account-notice:db-verify-notice', 1, 500) page;
  perform pg_temp.assert_true(audience = array[listed, other_listed],
    'the email audience of an account notice is its list, seen or not, oldest account first');
  perform pg_temp.assert_true(
    (select array_agg(page.user_id) = array[listed] from public.email_broadcast_audience_page('account-notice:db-verify-other', 1, 500) page)
      and (select count(*) = 2 from public.email_broadcast_audience_page('account-notice:db-verify-notice', 1, 1))
      and (select array_agg(page.user_id) = array[other_listed] from public.email_broadcast_audience_page('account-notice:db-verify-notice', 2, 1) page)
      and not exists (select 1 from public.email_broadcast_audience_page('account-notice:db-verify-unknown', 1, 500)),
    'the email audience of an account notice pages like the named audiences');
  perform count(*) from public.email_broadcast_audience_page('non-members-30d', 1, 1);
  declare
    v_bad text;
  begin
    foreach v_bad in array array['account-notice:', 'account-notice:DB-Verify', 'account-notice:a b',
      'account-notice:' || repeat('a', 101), 'account-notices:db-verify-notice', 'db-verify-notice'] loop
      begin
        perform count(*) from public.email_broadcast_audience_page(v_bad, 1, 500);
        perform pg_temp.assert_true(false, 'invalid email audience accepted: ' || v_bad);
      exception when sqlstate '22000' then
        perform pg_temp.assert_true(sqlerrm = 'invalid-email-broadcast-audience', 'invalid email audience error: ' || v_bad);
      end;
    end loop;
  end;
  begin
    perform count(*) from public.email_broadcast_audience_page(null, 1, 500);
    perform pg_temp.assert_true(false, 'a null email audience was accepted');
  exception when sqlstate '22000' then
    perform pg_temp.assert_true(sqlerrm = 'invalid-email-broadcast-audience', 'a null email audience is refused');
  end;
  perform set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', listed)::text, true);
  begin
    perform count(*) from public.email_broadcast_audience_page('account-notice:db-verify-notice', 1, 500);
    perform pg_temp.assert_true(false, 'a client read the email audience of an account notice');
  exception when sqlstate '42501' then
    perform pg_temp.assert_true(sqlerrm = 'service-role-only', 'the email audience of an account notice is service-role-only');
  end;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
end;
$$;


-- 0135: invitations require ownership and friendship, and remain recipient-scoped.
do $$
declare owner_id uuid := gen_random_uuid(); recipient uuid := gen_random_uuid(); stranger uuid := gen_random_uuid();
  league uuid; invite uuid; target_key text;
begin
  insert into auth.users(id) values(owner_id),(recipient),(stranger);
  insert into public.profiles(id) values(owner_id),(recipient),(stranger) on conflict do nothing;
  select user_key into target_key from public.profiles where id=recipient;
  insert into public.multiplayer_leagues(key,name,owner_id) values('ABCDEFGH','Invite test',owner_id) returning id into league;
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  begin
    perform public.league_invite_send('ABCDEFGH',target_key);
    raise exception 'nonfriend invitation accepted';
  exception when insufficient_privilege then null; end;
  insert into public.friendships(user_a_id,user_b_id,status,requested_by)
    values(least(owner_id,recipient),greatest(owner_id,recipient),'accepted',owner_id);
  perform public.league_invite_send('ABCDEFGH',target_key);
  perform public.league_invite_send('ABCDEFGH',target_key);
  perform pg_temp.assert_true((select count(*)=1 from public.league_invites where league_id=league),'duplicate invitations do not repeat');
  select id into invite from public.league_invites where league_id=league;
  perform pg_temp.assert_true((select count(*)=0 from public.league_invites_list()),'owner cannot read recipient inbox');
  perform public.league_invite_dismiss(invite);
  perform pg_temp.assert_true((select dismissed_at is null from public.league_invites where id=invite),'sender cannot dismiss recipient invitation');
  perform set_config('request.jwt.claim.sub',stranger::text,true);
  begin
    perform public.league_invite_send('ABCDEFGH',target_key);
    raise exception 'nonowner invitation accepted';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claim.sub',recipient::text,true);
  perform pg_temp.assert_true((select count(*)=1 from public.league_invites_list()),'recipient sees invitation');
  insert into public.user_blocks(blocker_id,blocked_id) values(recipient,owner_id);
  perform pg_temp.assert_true((select count(*)=0 from public.league_invites_list()),'blocked owner is hidden');
  delete from public.user_blocks where blocker_id=recipient and blocked_id=owner_id;
  update public.multiplayer_leagues set closed_at=now() where id=league;
  perform pg_temp.assert_true((select count(*)=0 from public.league_invites_list()),'closed league is hidden');
  update public.multiplayer_leagues set closed_at=null where id=league;
  insert into public.multiplayer_league_members(league_id,user_id) values(league,recipient);
  perform pg_temp.assert_true((select count(*)=0 from public.league_invites_list()),'joined invitation is hidden');
  delete from public.multiplayer_league_members where league_id=league and user_id=recipient;
  perform public.league_invite_dismiss(invite);
  perform pg_temp.assert_true((select count(*)=0 from public.league_invites_list()),'dismissed invitation is hidden');
  perform pg_temp.assert_true(not has_function_privilege('anon','public.league_invite_send(text,text)','execute'),'anonymous cannot invite');
  perform pg_temp.assert_true(not has_table_privilege('authenticated','public.league_invites','select'),'inbox table is private');
end;
$$;

-- 0136: referral claims are immutable; commission is first paid charge only and reversals reduce balance.
do $$
declare influencer uuid := gen_random_uuid(); buyer uuid := gen_random_uuid(); prior uuid := gen_random_uuid(); future_buyer uuid := gen_random_uuid(); unpaid uuid := gen_random_uuid(); partial_buyer uuid := gen_random_uuid();
  delayed_buyer uuid := gen_random_uuid(); unknown_buyer uuid := gen_random_uuid(); historic_claimant uuid := gen_random_uuid(); uncertain_buyer uuid := gen_random_uuid();
  code_id uuid; result jsonb; payout_id uuid;
begin
  insert into auth.users(id,email) values(influencer,'influencer-smoke@example.com'),(buyer,'buyer-smoke@example.com'),(prior,'prior-smoke@example.com'),(future_buyer,'future-smoke@example.com'),(unpaid,'unpaid-smoke@example.com'),(partial_buyer,'partial-smoke@example.com'),(delayed_buyer,'delayed-smoke@example.com'),(unknown_buyer,'unknown-smoke@example.com'),(historic_claimant,'historic-claim-smoke@example.com'),(uncertain_buyer,'uncertain-smoke@example.com');
  insert into public.profiles(id) values(influencer),(buyer),(prior),(future_buyer),(unpaid),(partial_buyer),(delayed_buyer),(unknown_buyer),(historic_claimant),(uncertain_buyer) on conflict do nothing;
  insert into public.referral_codes(code,influencer_name,influencer_email,influencer_user_id)
    values('SMOKE-REF','Smoke Influencer','influencer-smoke@example.com',influencer) returning id into code_id;
  perform set_config('request.jwt.claim.role','authenticated',true);
  perform set_config('request.jwt.claim.sub',influencer::text,true);
  result := public.referral_claim_code('SMOKE-REF','manual');
  perform pg_temp.assert_true(result->>'status'='signup-only','legacy referral code RPC is closed');
  perform set_config('request.jwt.claim.sub',buyer::text,true);
  result := public.referral_claim_code('smoke-ref','link');
  perform pg_temp.assert_true(result->>'status'='signup-only','direct link claim cannot attach');
  insert into public.referral_attributions(user_id,code_id,source) values(buyer,code_id,'link');
  result := public.referral_claim_code('OTHER-CODE','manual');
  perform pg_temp.assert_true(result->>'status'='signup-only','direct code cannot overwrite attribution');
  perform set_config('request.jwt.claim.role','service_role',true);
  perform set_config('request.jwt.claim.sub','',true);
  perform pg_temp.assert_true(public.referral_record_payment(buyer,'asaas','pay-first',10.00,'BRL',now(),null,'pay-first',null)='commission-recorded','first payment earns');
  perform pg_temp.assert_true(public.referral_record_payment(buyer,'asaas','pay-first',10.00,'BRL',now(),null,'pay-first',null)='duplicate','replayed payment is idempotent');
  perform pg_temp.assert_true(public.referral_record_payment(buyer,'asaas','pay-renewal',10.00,'BRL')='later-purchase','renewal earns nothing');
  perform pg_temp.assert_true((select commission=2.00 from public.referral_first_purchases where user_id=buyer),'20 percent of paid value');
  payout_id := public.referral_record_payout(code_id,'BRL',1.00,'smoke-transfer',null,now(),'admin@example.com');
  perform pg_temp.assert_true(payout_id is not null,'manual payout recorded');
  begin
    perform public.referral_record_payout(code_id,'BRL',2.00,'too-much',null,now(),'admin@example.com');
    raise exception 'excess payout accepted';
  exception when sqlstate '22023' then null; end;
  perform pg_temp.assert_true(not public.referral_reverse_payment('asaas','pay-removed','PAYMENT_DELETED'),'a removed later charge reverses nothing');
  perform pg_temp.assert_true((select commission=2.00 and reversed_at is null from public.referral_first_purchases where user_id=buyer),'the paid first purchase keeps its commission');
  perform pg_temp.assert_true(public.referral_reverse_payment('asaas','pay-first','refund'),'refund reverses first purchase');
  perform pg_temp.assert_true(not public.referral_reverse_payment('asaas','pay-first','refund'),'reversal is idempotent');
  perform pg_temp.assert_true((select reversed_at is not null from public.referral_first_purchases where user_id=buyer),'reversal retained evidence');
  perform set_config('request.jwt.claim.role','authenticated',true);
  perform set_config('request.jwt.claim.sub',future_buyer::text,true);
  result := public.referral_claim_code('SMOKE-REF','manual');
  insert into public.referral_attributions(user_id,code_id,source) values(future_buyer,code_id,'manual');
  perform set_config('request.jwt.claim.role','service_role',true);
  perform set_config('request.jwt.claim.sub','',true);
  perform pg_temp.assert_true(not public.referral_reverse_payment('stripe','in_early','refund-before-webhook'),'early refund persists without purchase');
  perform pg_temp.assert_true(public.referral_record_payment(future_buyer,'stripe','pi_early',5.00,'USD',now(),null,'pi_early',null,'in_early')='reversed','early refund prevents commission');
  perform pg_temp.assert_true((select commission=0 and reversed_at is not null from public.referral_first_purchases where user_id=future_buyer),'early refund keeps purchase evidence');
  perform set_config('request.jwt.claim.role','authenticated',true);
  perform set_config('request.jwt.claim.sub',partial_buyer::text,true);
  result := public.referral_claim_code('SMOKE-REF','manual');
  insert into public.referral_attributions(user_id,code_id,source) values(partial_buyer,code_id,'manual');
  perform set_config('request.jwt.claim.role','service_role',true);
  perform set_config('request.jwt.claim.sub','',true);
  perform pg_temp.assert_true(public.referral_record_payment(partial_buyer,'stripe','pi_partial',10.00,'USD',now(),null,'pi_partial',null,'in_partial')='commission-recorded','USD first purchase earns separately');
  perform pg_temp.assert_true(public.referral_record_refund('stripe','in_partial','re_partial_a',2.00,'refund.succeeded'),'partial refund recorded');
  perform pg_temp.assert_true(not public.referral_record_refund('stripe','in_partial','re_partial_a',2.00,'refund.succeeded'),'refund replay does not double subtract');
  perform pg_temp.assert_true((select commission=1.60 and refunded_amount=2.00 and reversed_at is null from public.referral_first_purchases where user_id=partial_buyer),'partial refund reduces commission');
  perform pg_temp.assert_true(public.referral_record_refund('stripe','in_partial','re_partial_b',8.00,'refund.succeeded'),'second refund recorded');
  perform pg_temp.assert_true((select commission=0 and refunded_amount=10.00 and reversed_at is not null from public.referral_first_purchases where user_id=partial_buyer),'full refund clears commission');
  perform set_config('request.jwt.claim.role','authenticated',true);
  perform set_config('request.jwt.claim.sub',delayed_buyer::text,true);
  result := public.referral_claim_code('SMOKE-REF','manual');
  insert into public.referral_attributions(user_id,code_id,source) values(delayed_buyer,code_id,'manual');
  perform set_config('request.jwt.claim.role','service_role',true);
  perform set_config('request.jwt.claim.sub','',true);
  perform pg_temp.assert_true(public.referral_record_payment(delayed_buyer,'woovi','later-charge',20.00,'BRL',now()+interval '20 seconds')='commission-recorded','later cross-provider charge initially appears first');
  perform pg_temp.assert_true(public.referral_record_payment(delayed_buyer,'asaas','actual-first',10.00,'BRL',now()+interval '10 seconds')='commission-recorded','delayed earlier charge replaces later charge');
  perform pg_temp.assert_true((select provider='asaas' and payment_key='actual-first' and commission=2.00 from public.referral_first_purchases where user_id=delayed_buyer),'first by purchase time, not webhook arrival');
  perform pg_temp.assert_true(public.referral_record_payment(delayed_buyer,'woovi','later-charge',20.00,'BRL',now()+interval '20 seconds')='later-purchase','later charge replay does not re-earn');
  perform set_config('request.jwt.claim.role','authenticated',true);
  perform set_config('request.jwt.claim.sub',unknown_buyer::text,true);
  result := public.referral_claim_code('SMOKE-REF','manual');
  insert into public.referral_attributions(user_id,code_id,source) values(unknown_buyer,code_id,'manual');
  perform set_config('request.jwt.claim.role','service_role',true);
  perform set_config('request.jwt.claim.sub','',true);
  perform pg_temp.assert_true(public.referral_record_payment(unknown_buyer,'asaas','unknown-first',null,null,now()+interval '10 seconds',null,'unknown-first',null,null,false)='unattributed','unknown paid amount still reserves first position');
  perform pg_temp.assert_true(public.referral_record_payment(unknown_buyer,'asaas','renewal-after-unknown',20.00,'BRL',now()+interval '20 seconds',null,'renewal-after-unknown',null,null,false)='later-purchase','renewal cannot inherit missing first amount');
  perform pg_temp.assert_true((select amount is null and commission=0 from public.referral_first_purchases where user_id=unknown_buyer),'unknown first charge has no commission');
  perform pg_temp.assert_true(public.referral_record_payment(unknown_buyer,'asaas','unknown-first',10.00,'BRL',now()+interval '10 seconds',null,'unknown-first',null,null,true)='commission-recorded','reconciled first charge fills amount');
  perform pg_temp.assert_true((select commission=2.00 from public.referral_first_purchases where user_id=unknown_buyer),'only reconciled initial charge earns');
  perform set_config('request.jwt.claim.role','authenticated',true);
  perform set_config('request.jwt.claim.sub',uncertain_buyer::text,true);
  result := public.referral_claim_code('SMOKE-REF','manual');
  insert into public.referral_attributions(user_id,code_id,source) values(uncertain_buyer,code_id,'manual');
  perform set_config('request.jwt.claim.role','service_role',true);
  perform set_config('request.jwt.claim.sub','',true);
  perform pg_temp.assert_true(public.referral_record_payment(uncertain_buyer,'asaas','first-uncertain',10.00,'BRL',now()+interval '10 seconds',null,'first-uncertain',null,null,false)='unattributed','uncertain first installment stays uncommissioned');
  perform pg_temp.assert_true(public.referral_record_payment(uncertain_buyer,'asaas','first-uncertain',10.00,'BRL',now()+interval '10 seconds',null,'first-uncertain',null,null,true)='commission-recorded','verified first installment replay can repair eligibility');
  perform set_config('request.jwt.claim.role','authenticated',true);
  perform set_config('request.jwt.claim.sub',historic_claimant::text,true);
  result := public.referral_claim_code('SMOKE-REF','manual');
  insert into public.referral_attributions(user_id,code_id,source) values(historic_claimant,code_id,'manual');
  perform set_config('request.jwt.claim.role','service_role',true);
  perform set_config('request.jwt.claim.sub','',true);
  insert into public.billing_attempts(provider,attempt_key,user_id,status,provider_status,amount,created_at)
    values('woovi','historic-paid',historic_claimant,'approved','COMPLETED',null,now()+interval '10 seconds');
  perform pg_temp.assert_true(public.referral_record_payment(historic_claimant,'asaas','historic-later',20.00,'BRL',now()+interval '20 seconds',null,'historic-later',null,null,true)='unattributed','historical paid audit prevents a later separate charge award');
  perform pg_temp.assert_true((select commission=0 from public.referral_first_purchases where user_id=historic_claimant),'historical buyer has no renewal commission');
  insert into public.billing_attempts(provider,attempt_key,user_id,status,amount) values('asaas','historic-smoke',prior,'approved',9.00);
  perform set_config('request.jwt.claim.role','authenticated',true);
  perform set_config('request.jwt.claim.sub',prior::text,true);
  result := public.referral_claim_code('SMOKE-REF','manual');
  perform pg_temp.assert_true(result->>'status'='signup-only','old buyer cannot use legacy claim');
  insert into public.billing_attempts(provider,attempt_key,user_id,status,provider_status,amount)
    values('stripe','unpaid-smoke',unpaid,'approved','unpaid',10.00);
  perform set_config('request.jwt.claim.sub',unpaid::text,true);
  result := public.referral_claim_code('SMOKE-REF','manual');
  perform pg_temp.assert_true(result->>'status'='signup-only','unpaid existing account cannot use legacy claim');
  perform pg_temp.assert_true(not has_table_privilege('authenticated','public.referral_first_purchases','select'),'buyers cannot read commission ledger');
  perform pg_temp.assert_true(not has_function_privilege('authenticated','public.referral_record_payment(uuid,text,text,numeric,text,timestamptz,text,text,text,text,boolean)','execute'),'buyers cannot record payments');
  delete from auth.users where id=buyer;
  perform pg_temp.assert_true((select count(*)=1 from public.referral_first_purchases where user_id=buyer),'financial evidence survives account deletion');
end;
$$;

-- 0137: only a server-issued intent predating auth.users creation can attach a new account.
do $$
#variable_conflict use_variable
declare
  email_user uuid := gen_random_uuid(); old_user uuid := gen_random_uuid();
  after_user uuid := gen_random_uuid(); tamper_user uuid := gen_random_uuid();
  google_user uuid := gen_random_uuid(); apple_user uuid := gen_random_uuid();
  replay_user uuid := gen_random_uuid(); late_flow_user uuid := gen_random_uuid();
  later_login_user uuid := gen_random_uuid(); expired_user uuid := gen_random_uuid();
  paused_user uuid := gen_random_uuid(); self_user uuid := gen_random_uuid(); grandfather_user uuid := gen_random_uuid();
  code_id uuid; other_id uuid; token uuid; other_token uuid; flow_id uuid; result jsonb;
begin
  insert into public.referral_codes(code,influencer_name,influencer_email)
    values('NEW-ONLY','New Account Test','new-only-influencer@example.com') returning id into code_id;
  insert into public.referral_codes(code,influencer_name,influencer_email)
    values('OTHER-NEW','Other Account Test','other-new-influencer@example.com') returning id into other_id;
  perform set_config('request.jwt.claim.role','anon',true);
  result := public.referral_begin_signup('not a code','manual','email','new-account@example.com');
  perform pg_temp.assert_true(result->>'status'='invalid','malformed code cannot mint an intent');
  result := public.referral_begin_signup('NEW-ONLY','link','email','new-account@example.com');
  token := (result->>'token')::uuid;
  perform pg_temp.assert_true(result->>'status'='issued' and token is not null,'anonymous email intent issued before signup');
  insert into auth.users(id,email,created_at,raw_user_meta_data,raw_app_meta_data)
    values(email_user,'new-account@example.com',clock_timestamp(),
      jsonb_build_object('referral_signup_intent',token::text),'{"provider":"email"}'::jsonb);
  perform set_config('request.jwt.claim.role','authenticated',true);
  perform set_config('request.jwt.claim.sub',email_user::text,true);
  result := public.referral_claim_signup(token);
  perform pg_temp.assert_true(result->>'status'='applied','new email account claims pre-signup intent');
  perform pg_temp.assert_true((select a.code_id=code_id from public.referral_attributions a where a.user_id=email_user),'email attribution persisted');
  perform pg_temp.assert_true(public.referral_claim_signup(token)->>'status'='already','same account replay is immutable');
  perform pg_temp.assert_true(public.referral_claim_code('OTHER-NEW','manual')->>'status'='signup-only','legacy direct code RPC cannot change attribution');
  perform pg_temp.assert_true(not has_function_privilege('authenticated','public.referral_claim_code(text,text)','execute'),'legacy direct RPC is revoked');
  perform pg_temp.assert_true(has_function_privilege('anon','public.referral_begin_signup(text,text,text,text)','execute'),'anonymous browser can start a signup intent');
  perform pg_temp.assert_true(not has_function_privilege('authenticated','public.referral_begin_signup(text,text,text,text)','execute'),'signed-in account cannot mint signup intent');
  perform pg_temp.assert_true(not has_function_privilege('anon','public.referral_claim_signup(uuid)','execute'),'anonymous browser cannot claim intent');
  perform pg_temp.assert_true(not has_table_privilege('anon','public.referral_signup_intents','select'),'intent tokens are private');
  perform pg_temp.assert_true(not has_table_privilege('authenticated','public.referral_signup_bindings','update'),'signup binding is immutable to users');
  insert into auth.users(id,email,created_at,raw_user_meta_data)
    values(old_user,'old-free-account@example.com',clock_timestamp()-interval '1 day','{}'::jsonb);
  perform set_config('request.jwt.claim.role','anon',true);
  result := public.referral_begin_signup('NEW-ONLY','manual','email','old-free-account@example.com');
  token := (result->>'token')::uuid;
  perform set_config('request.jwt.claim.role','authenticated',true);
  perform set_config('request.jwt.claim.sub',old_user::text,true);
  result := public.referral_claim_signup(token);
  perform pg_temp.assert_true(result->>'status'='not-new-account','never-paying old account is rejected');
  perform pg_temp.assert_true(not exists(select 1 from public.referral_attributions where user_id=old_user),'old account has no attribution');
  insert into auth.users(id,email,created_at) values(after_user,'after-signup@example.com',clock_timestamp());
  perform set_config('request.jwt.claim.role','anon',true);
  result := public.referral_begin_signup('NEW-ONLY','manual','email','after-signup@example.com');
  token := (result->>'token')::uuid;
  perform set_config('request.jwt.claim.role','authenticated',true);
  perform set_config('request.jwt.claim.sub',after_user::text,true);
  perform pg_temp.assert_true(public.referral_claim_signup(token)->>'status'='not-new-account','intent minted after account creation is rejected');
  insert into auth.users(id,email,created_at) values(grandfather_user,'grandfather-ref@example.com',clock_timestamp()-interval '1 day');
  insert into public.referral_attributions(user_id,code_id,source) values(grandfather_user,code_id,'manual');
  perform set_config('request.jwt.claim.sub',grandfather_user::text,true);
  perform pg_temp.assert_true(public.referral_claim_signup(token)->>'status'='already','grandfathered attribution remains immutable');
  perform set_config('request.jwt.claim.role','anon',true);
  result := public.referral_begin_signup('NEW-ONLY','manual','email','tamper@example.com');
  token := (result->>'token')::uuid;
  result := public.referral_begin_signup('OTHER-NEW','manual','email','tamper@example.com');
  other_token := (result->>'token')::uuid;
  insert into auth.users(id,email,created_at,raw_user_meta_data,raw_app_meta_data)
    values(tamper_user,'tamper@example.com',clock_timestamp(),
      jsonb_build_object('referral_signup_intent',token::text),'{"provider":"email"}'::jsonb);
  update auth.users set raw_user_meta_data=jsonb_build_object('referral_signup_intent',other_token::text)
    where id=tamper_user;
  perform set_config('request.jwt.claim.role','authenticated',true);
  perform set_config('request.jwt.claim.sub',tamper_user::text,true);
  perform pg_temp.assert_true(public.referral_claim_signup(other_token)->>'status'='not-bound','edited metadata cannot swap a preissued code');
  perform pg_temp.assert_true(public.referral_claim_signup(token)->>'status'='applied','original creation-time email intent remains valid');
  perform set_config('request.jwt.claim.role','anon',true);
  result := public.referral_begin_signup('NEW-ONLY','link','google',null);
  token := (result->>'token')::uuid;
  result := public.referral_begin_signup('OTHER-NEW','manual','google',null);
  other_token := (result->>'token')::uuid;
  flow_id := gen_random_uuid();
  insert into auth.flow_state(id,provider_type,authentication_method,created_at,referrer)
    values(flow_id,'google','oauth',clock_timestamp(),
      'https://38zero.com.br/?referral_signup_intent='||token::text);
  insert into auth.users(id,email,created_at,raw_app_meta_data)
    values(google_user,'new-google@example.com',clock_timestamp(),'{"provider":"google"}'::jsonb);
  update auth.flow_state set user_id=google_user where id=flow_id;
  perform set_config('request.jwt.claim.role','authenticated',true);
  perform set_config('request.jwt.claim.sub',google_user::text,true);
  perform pg_temp.assert_true(public.referral_claim_signup(other_token)->>'status'='not-bound',
    'another preissued OAuth token cannot replace the creation flow');
  perform pg_temp.assert_true(public.referral_claim_signup(token)->>'status'='applied','new Google account claims intent');
  perform set_config('request.jwt.claim.role','anon',true);
  result := public.referral_begin_signup('NEW-ONLY','link','apple',null);
  token := (result->>'token')::uuid;
  flow_id := gen_random_uuid();
  insert into auth.flow_state(id,provider_type,authentication_method,created_at,referrer)
    values(flow_id,'apple','oauth',clock_timestamp(),
      'zero38://auth/callback?referral_signup_intent='||token::text);
  insert into auth.users(id,email,created_at,raw_app_meta_data)
    values(apple_user,'new-apple@example.com',clock_timestamp(),'{"provider":"apple"}'::jsonb);
  update auth.flow_state set user_id=apple_user where id=flow_id;
  perform set_config('request.jwt.claim.role','authenticated',true);
  perform set_config('request.jwt.claim.sub',apple_user::text,true);
  perform pg_temp.assert_true(public.referral_claim_signup(token)->>'status'='applied','new Apple account claims intent');
  perform pg_temp.assert_true((select count(*)=1 from public.referral_signup_bindings b where b.token=token),
    'the OAuth token binds to one account');
  perform set_config('request.jwt.claim.role','anon',true);
  result := public.referral_begin_signup('OTHER-NEW','manual','google',null);
  other_token := (result->>'token')::uuid;
  insert into auth.users(id,email,created_at,raw_app_meta_data)
    values(late_flow_user,'late-flow@example.com',clock_timestamp(),'{"provider":"google"}'::jsonb);
  flow_id := gen_random_uuid();
  insert into auth.flow_state(id,provider_type,authentication_method,created_at,referrer)
    values(flow_id,'google','oauth',clock_timestamp(),
      'https://38zero.com.br/?referral_signup_intent='||other_token::text);
  update auth.flow_state set user_id=late_flow_user where id=flow_id;
  perform set_config('request.jwt.claim.role','authenticated',true);
  perform set_config('request.jwt.claim.sub',late_flow_user::text,true);
  perform pg_temp.assert_true(public.referral_claim_signup(other_token)->>'status'='not-bound',
    'a later OAuth flow cannot attach a preissued token to another signup');
  perform set_config('request.jwt.claim.role','anon',true);
  result := public.referral_begin_signup('OTHER-NEW','manual','google',null);
  other_token := (result->>'token')::uuid;
  flow_id := gen_random_uuid();
  insert into auth.flow_state(id,provider_type,authentication_method,created_at,referrer)
    values(flow_id,'google','oauth',clock_timestamp(),
      'https://38zero.com.br/?referral_signup_intent='||other_token::text);
  insert into auth.users(id,email,created_at,raw_app_meta_data)
    values(later_login_user,'later-login@example.com',clock_timestamp(),'{"provider":"google"}'::jsonb);
  -- Simulate a later OAuth request: a fresh user-row version cannot change its INSERT transaction.
  update public.referral_signup_creations set creation_xid='1'::xid8 where user_id=later_login_user;
  update auth.users set raw_user_meta_data='{"later_login":true}'::jsonb where id=later_login_user;
  update auth.flow_state set user_id=later_login_user where id=flow_id;
  perform set_config('request.jwt.claim.role','authenticated',true);
  perform set_config('request.jwt.claim.sub',later_login_user::text,true);
  perform pg_temp.assert_true(public.referral_claim_signup(other_token)->>'status'='not-bound',
    'a later login cannot bind a token issued before account creation');
  insert into auth.users(id,email,created_at,raw_app_meta_data)
    values(replay_user,'replay-new@example.com',clock_timestamp(),'{"provider":"google"}'::jsonb);
  perform set_config('request.jwt.claim.sub',replay_user::text,true);
  perform pg_temp.assert_true(public.referral_claim_signup((select i.token from public.referral_signup_intents i where i.consumed_by=google_user))->>'status'='used','another new user cannot replay consumed intent');
  perform set_config('request.jwt.claim.role','anon',true);
  result := public.referral_begin_signup('NEW-ONLY','manual','email','expired-new@example.com');
  token := (result->>'token')::uuid;
  update public.referral_signup_intents set created_at=clock_timestamp()-interval '2 hours',
    expires_at=clock_timestamp()-interval '1 hour' where referral_signup_intents.token=token;
  insert into auth.users(id,email,created_at,raw_user_meta_data,raw_app_meta_data)
    values(expired_user,'expired-new@example.com',clock_timestamp(),
      jsonb_build_object('referral_signup_intent',token::text),'{"provider":"email"}'::jsonb);
  perform set_config('request.jwt.claim.role','authenticated',true);
  perform set_config('request.jwt.claim.sub',expired_user::text,true);
  perform pg_temp.assert_true(public.referral_claim_signup(token)->>'status'='expired','expired intent is rejected');
  perform set_config('request.jwt.claim.role','anon',true);
  result := public.referral_begin_signup('NEW-ONLY','manual','email','paused-new@example.com');
  token := (result->>'token')::uuid;
  update public.referral_codes set active=false where id=code_id;
  insert into auth.users(id,email,created_at,raw_user_meta_data,raw_app_meta_data)
    values(paused_user,'paused-new@example.com',clock_timestamp(),
      jsonb_build_object('referral_signup_intent',token::text),'{"provider":"email"}'::jsonb);
  perform set_config('request.jwt.claim.role','authenticated',true);
  perform set_config('request.jwt.claim.sub',paused_user::text,true);
  perform pg_temp.assert_true(public.referral_claim_signup(token)->>'status'='invalid','paused code cannot be claimed');
  update public.referral_codes set active=true where id=code_id;
  perform set_config('request.jwt.claim.role','anon',true);
  result := public.referral_begin_signup('NEW-ONLY','manual','email','new-only-influencer@example.com');
  token := (result->>'token')::uuid;
  insert into auth.users(id,email,created_at,raw_user_meta_data,raw_app_meta_data)
    values(self_user,'new-only-influencer@example.com',clock_timestamp(),
      jsonb_build_object('referral_signup_intent',token::text),'{"provider":"email"}'::jsonb);
  perform set_config('request.jwt.claim.role','authenticated',true);
  perform set_config('request.jwt.claim.sub',self_user::text,true);
  perform pg_temp.assert_true(public.referral_claim_signup(token)->>'status'='self-referral','self-referral is rejected at claim');
  perform pg_temp.assert_true((select count(*)=1 from public.referral_attributions where user_id=email_user),'existing linked account remains linked');
end;
$$;

-- 0138: the reminder excludes owners and replaces pending announcements.
do $$
declare u uuid := gen_random_uuid();
begin
  insert into auth.users(id) values (u);
  insert into public.profiles(id, paid_until) values (u, public.membership_lifetime_until())
    on conflict (id) do update set paid_until = excluded.paid_until;
  perform set_config('request.jwt.claim.sub', u::text, true);
  update public.membership_promos set starts_at = now() - interval '1 day',
    ends_at = now() + interval '1 day', quota = sold + 2
    where key in ('lifetime-member', 'lifetime-patron');
  perform pg_temp.assert_true(not public.claim_lifetime_promo_notice('lifetime-reminder-2026-09-30'), 'lifetime members excluded');
  update public.profiles set paid_until = null, patron_until = public.membership_lifetime_until() where id = u;
  perform pg_temp.assert_true(not public.claim_lifetime_promo_notice('lifetime-reminder-2026-09-30'), 'lifetime patrons excluded');
  perform pg_temp.assert_true(not exists(select 1 from public.membership_promo_notices where user_id = u), 'owners receive no receipt');
  update public.profiles set patron_until = null where id = u;
  perform pg_temp.assert_true(public.claim_lifetime_promo_notice('lifetime-reminder-2026-09-30'), 'eligible account receives reminder');
  perform pg_temp.assert_true(not public.claim_lifetime_promo_notice('lifetime-reminder-2026-09-30'), 'reminder never repeats');
  perform pg_temp.assert_true(not public.claim_lifetime_promo_notice('lifetime-2026-10-05'), 'pending lifetime announcement replaced');
  perform pg_temp.assert_true(not public.claim_app_launch_notice('iphone-launch-2026-09'), 'pending app announcement replaced');
  delete from public.membership_promo_notices where user_id = u and campaign = 'lifetime-reminder-2026-09-30';
  perform pg_temp.assert_true(public.claim_lifetime_promo_notice('lifetime-reminder-2026-09-30'), 'old receipts allow new reminder');
  delete from public.membership_promo_notices where user_id = u and campaign = 'lifetime-reminder-2026-09-30';
  update public.membership_promos set ends_at = now() - interval '1 second' where key in ('lifetime-member', 'lifetime-patron');
  perform pg_temp.assert_true(not public.claim_lifetime_promo_notice('lifetime-reminder-2026-09-30'), 'expired reminder excluded');
  update public.membership_promos set ends_at = now() + interval '1 day', sold = quota where key in ('lifetime-member', 'lifetime-patron');
  perform pg_temp.assert_true(not public.claim_lifetime_promo_notice('lifetime-reminder-2026-09-30'), 'sold out reminder excluded');
  perform set_config('request.jwt.claim.sub', '', true);
end;
$$;

-- Name resets remain private and preserve account access.
do $$
declare
  v_user uuid := gen_random_uuid();
  v_name text;
begin
  insert into auth.users(id, email) values(v_user, 'name-reset@example.invalid');
  insert into public.profiles(id, display_name, paid, display_name_changed_at)
    values(v_user, 'ResetTestName', true, now())
    on conflict(id) do update set display_name = excluded.display_name, paid = true, display_name_changed_at = now();
  v_name := public.admin_reset_display_name(v_user, v_user);
  perform pg_temp.assert_true(v_name like 'Jogador%' and length(v_name) <= 24, 'reset creates a valid neutral name');
  perform pg_temp.assert_true((select display_name = v_name and paid and display_name_changed_at is null
    from public.profiles where id = v_user), 'reset preserves membership and permits a new name');
  perform pg_temp.assert_true((select count(*) = 1 from public.display_name_resets
    where user_id = v_user and previous_name = 'ResetTestName' and actor_id = v_user), 'reset records the actor and previous name');
  perform pg_temp.assert_true(not has_function_privilege('authenticated', 'public.admin_reset_display_name(uuid,uuid)', 'execute'), 'users cannot reset names');
  perform pg_temp.assert_true(not has_function_privilege('anon', 'public.admin_reset_display_name(uuid,uuid)', 'execute'), 'guests cannot reset names');
end;
$$;

-- Club customization validates permissions and preserves paid selections after expiry.
do $$
declare
 u uuid := '00000000-0000-4000-8000-000000004501';
 c jsonb := '{}'::jsonb;
 result jsonb;
begin
 insert into auth.users(id,email) values(u,'club-test@example.invalid');
 insert into public.profiles(id,display_name,paid) values(u,'ClubTester',false) on conflict(id) do update set paid=false;
 perform set_config('request.jwt.claim.sub',u::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',u,'role','authenticated')::text,true);
 result:=public.club_update('club-tester','Bio','midnight',c,'none');
 perform pg_temp.assert_true(result->>'slug'='club-tester','club saves free identity');
 perform pg_temp.assert_true(result->>'equipped_frame_key'='none','club hides automatic frame');
 perform pg_temp.assert_true((select equipped_frame_key='none' from public.multiplayer_player_loadout(u)),'ranking respects hidden frame');
 perform pg_temp.assert_true(not has_column_privilege('authenticated','public.profiles','club_identity','UPDATE'),'cosmetics require validated RPC');
 perform pg_temp.assert_true(
  not has_table_privilege('anon','public.profiles','UPDATE')
   and not has_table_privilege('authenticated','public.profiles','UPDATE')
   and not has_any_column_privilege('anon','public.profiles','UPDATE')
   and not has_any_column_privilege('authenticated','public.profiles','UPDATE')
   and not has_column_privilege('authenticated','public.profiles','native_subscription_purchased_at','UPDATE'),
  'profiles are written only by the server');
 begin
  perform public.club_update('club-tester','Bio','classic','{"primary":"#ff0000"}','none');
  raise exception 'free color accepted';
 exception when insufficient_privilege then null; end;
 begin
  perform public.club_update('club-tester','Bio','classic','{"title":"passport_master"}','none');
  raise exception 'unearned title accepted';
 exception when insufficient_privilege then null; end;
 update public.profiles set paid=true,paid_until=now()+interval '1 month' where id=u;
 c:='{"title":"professor"}';
 result:=public.club_update('club-tester','Bio','gold',c,'member');
 perform pg_temp.assert_true(result#>>'{club_identity,title}'='professor','member title persisted');
 begin
  perform public.club_update('club-tester','Bio','gold',c||'{"primary":"#123abc"}','member');
  raise exception 'member color accepted';
 exception when insufficient_privilege then null; end;
 begin
  perform public.club_update('club-tester','Bio','gold',c||'{"shape":"diamond","initials":"ABC"}','member');
  raise exception 'member crest accepted';
 exception when insufficient_privilege then null; end;
 begin
  perform public.club_update('club-tester','Bio','gold',c||'{"entrance":"fireworks"}','member');
  raise exception 'member entrance accepted';
 exception when insufficient_privilege then null; end;
 begin
  perform public.club_update('club-tester','Bio','gold',c||'{"stadium":"My stadium"}','member');
  raise exception 'member stadium accepted';
 exception when insufficient_privilege then null; end;
 begin
  perform public.club_update('club-tester','Bio','gold',c||'{"pitch":"circles"}','member');
  raise exception 'member pitch accepted';
 exception when insufficient_privilege then null; end;
 begin
  perform public.club_update('club-tester','Bio','gold',c||'{"pitch":"striped"}','member');
  raise exception 'member striped pitch accepted';
 exception when insufficient_privilege then null; end;
 update public.profiles set patron_until=now()+interval '1 month' where id=u;
 result:=public.club_update('club-tester','Bio','gold',c||'{"entrance":"fireworks","title":"legend","stadium":"My stadium","pitch":"circles","primary":"#123abc","shape":"diamond","initials":"ABC"}','none');
 perform pg_temp.assert_true(result#>>'{club_identity,entrance}'='fireworks','patron entrance persisted');
 perform pg_temp.assert_true(result#>>'{club_identity,stadium}'='My stadium' and result#>>'{club_identity,pitch}'='circles','patron stadium persisted');
 perform pg_temp.assert_true(result#>>'{club_identity,primary}'='#123abc' and result#>>'{club_identity,shape}'='diamond','patron crest and colors persisted');
 update public.profiles set patron_until=now()-interval '1 day' where id=u;
 perform pg_temp.assert_true((select public.club_identity_visible(p)->>'stadium'='' and public.club_identity_visible(p)->>'pitch'='plain' and public.club_identity_visible(p)->>'primary'='#245b3d' and public.club_identity_visible(p)->>'shape'='shield' from public.profiles p where id=u),'expired Patron stadium hidden from members');
 update public.profiles set paid=false,paid_until=now()-interval '1 day',patron_until=now()-interval '1 day' where id=u;
 perform set_config('request.jwt.claim.sub','',true);
 perform set_config('request.jwt.claims','{"role":"anon"}',true);
 result:=public.club_profile('club-tester');
 perform pg_temp.assert_true(result#>>'{club_identity,title}'='coach' and result#>>'{club_identity,entrance}' is null,'expired paid cosmetics hidden');
 begin
  perform public.club_update('club-tester','Bio','classic','{}','none');
  raise exception 'anonymous update accepted';
 exception when insufficient_privilege then null; end;
end;
$$;

-- A held season keeps its medals until the manual release. The release grants the Passport
-- and the Arena season medals once, and equips them for players without a frame. Season 904 is
-- a test number: the chain replay at a later date can close old windows, so the case owns its rows.
do $$
declare
  v_users uuid[];
begin
  select array_agg(gen_random_uuid()) into v_users from generate_series(1, 2);
  insert into auth.users (id, email)
  select v_users[n], 'season-hold-' || n || '@db-verify.local' from generate_series(1, 2) n;

  perform pg_temp.assert_true(
    exists (select 1 from public.multiplayer_season_reward_holds where season_number = 4 and released_at is null),
    'the migration holds the season 4 medals');
  insert into public.multiplayer_season_reward_holds (season_number) values (904);
  perform pg_temp.assert_true(public.multiplayer_season_rewards_held(904), 'a hold row holds the season');
  perform pg_temp.assert_true(not public.multiplayer_season_rewards_held(905), 'a season without a hold row is free');

  begin
    perform public.release_multiplayer_season_rewards(904);
    raise exception 'an open season was released';
  exception when invalid_parameter_value then null; end;

  insert into public.multiplayer_season_closures (season_key, season_number, season_start, season_end, ranked_players)
  values ('2099-09-27', 904, '2099-09-27T03:00:00Z', '2099-10-19T03:00:00Z', 2);
  insert into public.multiplayer_season_ranking_snapshots (
    season_key, season_number, season_start, season_end, rank, user_id, display_name, is_member,
    total_points, titles, rooms_played, families_played, passport_complete
  )
  select '2099-09-27', 904, '2099-09-27T03:00:00Z', '2099-10-19T03:00:00Z', n, v_users[n], 'H' || n, false,
    100 - n, 0, 1, 1, false
  from generate_series(1, 2) n;
  insert into public.multiplayer_arena_season_closures (season_key, season_number, season_start, season_end, ranked_players)
  values ('arena-season-904', 904, '2099-09-27T03:00:00Z', '2099-10-19T03:00:00Z', 1);
  insert into public.multiplayer_arena_season_ranking_snapshots (
    season_key, season_number, season_start, season_end, rank, user_id, display_name, is_member,
    total_points, stars, attempts_used
  ) values ('arena-season-904', 904, '2099-09-27T03:00:00Z', '2099-10-19T03:00:00Z', 1, v_users[2], 'H2', false, 50, 3, 1);

  perform pg_temp.assert_true(
    not exists (select 1 from public.multiplayer_medal_awards where user_id = any(v_users)),
    'a held season has no medals before the release');
  perform pg_temp.assert_true(
    public.release_multiplayer_season_rewards(904) = 3,
    'the release grants two Passport medals and one Arena medal');
  perform pg_temp.assert_true(not public.multiplayer_season_rewards_held(904), 'the release ends the hold');
  perform pg_temp.assert_true(
    (select array_agg(medal_key order by medal_key) from public.multiplayer_medal_awards where user_id = any(v_users))
      = array['arena_season_s904_champion', 'passport_s904_champion', 'passport_s904_runner_up'],
    'the release uses the medal keys of the season');
  perform pg_temp.assert_true(
    (select count(*) = 2 from public.multiplayer_medal_loadouts where user_id = any(v_users) and frame_key = 'medal'),
    'the release equips a medal for players without a frame');
  perform pg_temp.assert_true(
    public.release_multiplayer_season_rewards(904) = 0,
    'a second release grants nothing');
end;
$$;

-- Weekend Passport (0164): from Season 5, each weekend result fills any of the three lanes.
-- Every other family and every older season window keeps the decay result.
do $$
declare
  v_s4 constant timestamptz := '2026-09-27T03:00:00Z';
  v_s5 constant timestamptz := '2026-10-19T03:00:00Z';
  v_scores numeric[] := array[100, 90, 80, 70, 60, 50, 40]::numeric[];
  v_stars boolean[] := array[true, false, true, true, false, true, true];
  v_encyclopedia boolean[] := array[false, true, false, true, false, false, false];
  v_family record;
  v_decay record;
  v_error text;
begin
  -- Seven mixed scores: 100+90+80 + 0.75*(70+60+50) + 0.5625*40 = 427.5. The decay gives 407.5.
  select * into v_family from public.multiplayer_family_portfolio('weekend', v_scores, v_stars, v_encyclopedia, v_s5);
  select * into v_decay from public.multiplayer_decay_portfolio(v_scores, v_stars, v_encyclopedia);
  perform pg_temp.assert_true(
    v_family.contribution_points = 427.5 and v_decay.contribution_points = 407.5
      and v_family.normal_completed and v_family.encyclopedia_completed and v_family.stars_completed,
    'seven mixed weekend scores in Season 5 fill three lanes in score order');

  perform pg_temp.assert_true(
    (select (portfolio.contribution_points, portfolio.normal_completed, portfolio.encyclopedia_completed, portfolio.stars_completed)
        = (v_decay.contribution_points, v_decay.normal_completed, v_decay.encyclopedia_completed, v_decay.stars_completed)
      from public.multiplayer_family_portfolio('champions', v_scores, v_stars, v_encyclopedia, v_s5) portfolio),
    'a non-weekend family in Season 5 keeps the decay result');
  perform pg_temp.assert_true(
    (select (portfolio.contribution_points, portfolio.normal_completed, portfolio.encyclopedia_completed, portfolio.stars_completed)
        = (v_decay.contribution_points, v_decay.normal_completed, v_decay.encyclopedia_completed, v_decay.stars_completed)
      from public.multiplayer_family_portfolio('weekend', v_scores, v_stars, v_encyclopedia, v_s4) portfolio),
    'a weekend family before Season 5 keeps the decay result');
  perform pg_temp.assert_true(
    (select (portfolio.contribution_points, portfolio.normal_completed, portfolio.encyclopedia_completed, portfolio.stars_completed)
        = (v_decay.contribution_points, v_decay.normal_completed, v_decay.encyclopedia_completed, v_decay.stars_completed)
      from public.multiplayer_family_portfolio('weekend', v_scores, v_stars, v_encyclopedia, null) portfolio),
    'a weekend family without a season start keeps the decay result');

  -- Live-draft rooms are all Stars. One room keeps its Stars stamp, and each room adds one stamp.
  perform pg_temp.assert_true(
    (select contribution_points = 100 and not normal_completed and not encyclopedia_completed and stars_completed
      from public.multiplayer_family_portfolio('weekend', array[100]::numeric[], array[true], array[false], v_s5)),
    'one weekend room gives one stamp and keeps the Stars stamp');
  perform pg_temp.assert_true(
    (select contribution_points = 180 and normal_completed and not encyclopedia_completed and stars_completed
      from public.multiplayer_family_portfolio('weekend', array[100, 80]::numeric[], array[true, true], array[false, false], v_s5)),
    'two weekend rooms give two stamps at full value');
  perform pg_temp.assert_true(
    (select contribution_points = 240 and normal_completed and encyclopedia_completed and stars_completed
      from public.multiplayer_family_portfolio('weekend', array[100, 80, 60]::numeric[], array[true, true, true], array[false, false, false], v_s5)),
    'three weekend rooms give three stamps at full value');
  perform pg_temp.assert_true(
    (select contribution_points = 90 and normal_completed and encyclopedia_completed and stars_completed
      from public.multiplayer_family_portfolio('weekend', array[null, -5, 90]::numeric[],
        array[false, false, false], array[false, true, false], v_s5)),
    'null and negative weekend scores give zero points but still fill a stamp');

  begin
    perform * from public.multiplayer_family_portfolio('weekend', array[1, 2]::numeric[], array[true], array[false, false], v_s5);
    raise exception 'the weekend portfolio accepted mismatched arrays';
  exception when others then
    get stacked diagnostics v_error = message_text;
    perform pg_temp.assert_true(v_error = 'multiplayer-decay-array-mismatch',
      'the weekend portfolio keeps the array-mismatch guard');
  end;

  perform pg_temp.assert_true(
    not has_function_privilege('anon', 'public.multiplayer_family_portfolio(text,numeric[],boolean[],boolean[],timestamptz)', 'EXECUTE')
      and not has_function_privilege('authenticated', 'public.multiplayer_family_portfolio(text,numeric[],boolean[],boolean[],timestamptz)', 'EXECUTE'),
    'clients cannot call the family portfolio directly');
end;
$$;

-- Both callers pass the family and the season start, so the gate reaches the Passport and the ranking.
do $$
declare
  v_user constant uuid := '00000000-0000-4000-8000-000000000164';
  v_s4_start constant timestamptz := '2026-09-27T03:00:00Z';
begin
  insert into auth.users (id, email) values (v_user, 'weekend-passport@example.invalid');

  -- Three live-draft weekend rooms (Stars only) in the current window and the same three in Season 4.
  insert into public.multiplayer_results (
    room_id, room_code, competition, user_id, display_name, final_rank,
    engine_version, server_verified, human_count, stars, encyclopedia, season_started_at,
    wins, draws, losses, gf, ga, camp_pts, camp_max_pts, top_scorer, top_assister, best_squad
  )
  select gen_random_uuid(), 'DBWKPASS', 'weekend', v_user, 'Weekend Passport', fixture.final_rank,
    5, true, 4, true, false, season.started_at,
    fixture.wins, 1, 1, fixture.wins * 2, 3, fixture.wins * 3 + 1, 18, false, false, false
  from (values (1, 5), (2, 4), (3, 3)) fixture(final_rank, wins)
  cross join (values (now()), (v_s4_start + interval '1 day')) season(started_at);
end;
$$;
-- @standings
do $$
declare
  v_user constant uuid := '00000000-0000-4000-8000-000000000164';
  v_s4_start constant timestamptz := '2026-09-27T03:00:00Z';
  v_s4_end constant timestamptz := '2026-10-19T03:00:00Z';
  v_window record;
  v_scores numeric[];
  v_decay numeric;
  v_s4_total bigint;
  v_s5_total bigint;
  v_passport record;
begin
  select * into v_window from public.multiplayer_current_season_window();

  select array_agg(score order by score desc) into v_scores
  from (
    select public.multiplayer_v4_result_score(1, 4, fixture.final_rank, fixture.wins, 1, 1,
      fixture.wins * 2, 3, fixture.wins * 3 + 1, 18, false, false, false) as score
    from (values (1, 5), (2, 4), (3, 3)) fixture(final_rank, wins)
  ) scored;
  select decay.contribution_points into v_decay
  from public.multiplayer_decay_portfolio(v_scores, array[true, true, true], array[false, false, false]) decay;

  perform set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', v_user)::text, true);
  select * into v_passport from public.multiplayer_passport_status() where family = 'weekend';
  perform pg_temp.assert_true(
    v_window.season_start >= '2026-10-19T03:00:00Z'::timestamptz
      and v_passport.rooms_played = 3
      and v_passport.normal_completed and v_passport.encyclopedia_completed and v_passport.stars_completed
      and v_passport.mastered
      and v_passport.contribution_points = floor(v_scores[1] + v_scores[2] + v_scores[3]),
    'the Passport gives three weekend stamps and full points for three Stars rooms');

  select total_points into v_s5_total
  from public.multiplayer_season_portfolio_rows_for_users(v_window.season_start, v_window.season_end, v_window.season_key, array[v_user]);
  select total_points into v_s4_total
  from public.multiplayer_season_portfolio_rows_for_users(v_s4_start, v_s4_end, '2026-09-27', array[v_user]);
  perform pg_temp.assert_true(
    v_s5_total = v_passport.contribution_points
      and v_s4_total = floor(v_decay)
      and v_s4_total < v_s5_total,
    'the season ranking uses the weekend lanes from Season 5 and the decay before it');
end;
$$;

-- Issue #1 Phase 0 (0165): the two dead multiplayer functions are gone, nothing still names them,
-- and the 5-argument reservation that multiplayer-room calls is still there.
do $$
begin
  perform pg_temp.assert_true(
    to_regprocedure('public.multiplayer_result_category(boolean, boolean)') is null,
    'multiplayer_result_category is dropped');
  perform pg_temp.assert_true(
    to_regprocedure('public.reserve_multiplayer_daily_attempt(text, date, uuid, uuid)') is null,
    'the 4-argument reserve_multiplayer_daily_attempt is dropped');
  perform pg_temp.assert_true(
    to_regprocedure('public.reserve_multiplayer_daily_attempt(text, date, uuid, uuid, integer)') is not null,
    'the 5-argument reserve_multiplayer_daily_attempt stays');
  perform pg_temp.assert_true(
    not exists (
      select 1
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public'
        and p.prosrc like '%multiplayer_result_category%'
    ),
    'no function body calls multiplayer_result_category');
end;
$$;

-- 0172: the "do not send usage statistics" choice on the profile. Only the caller's own row is
-- written, only through set_analytics_opt_out; the browser roles cannot write the column.
do $$
declare
  v_user uuid := gen_random_uuid();
  v_other uuid := gen_random_uuid();
  v_no_profile uuid := gen_random_uuid();
  v_rejected boolean := false;
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  insert into auth.users(id, email) values
    (v_user, 'sem-estatisticas@example.invalid'),
    (v_other, 'com-estatisticas@example.invalid');
  insert into public.profiles(id) values (v_user), (v_other) on conflict (id) do nothing;
  perform pg_temp.assert_true(
    (select count(*) = 2 and bool_and(analytics_opt_out = false)
       from public.profiles where id in (v_user, v_other)),
    'a profile gets server analytics until the player opts out');

  perform set_config('request.jwt.claims', json_build_object('role','authenticated','sub',v_user)::text, true);
  perform pg_temp.assert_true(public.set_analytics_opt_out(true), 'the opt-out reports the written row');
  perform pg_temp.assert_true(
    (select analytics_opt_out from public.profiles where id = v_user)
      and not (select analytics_opt_out from public.profiles where id = v_other),
    'the RPC writes the caller''s own profile only');
  perform pg_temp.assert_true(public.set_analytics_opt_out(true), 'repeating the same choice still reports the row');
  perform pg_temp.assert_true(public.set_analytics_opt_out(false), 'the opt-in reports the written row');
  perform pg_temp.assert_true(
    not (select analytics_opt_out from public.profiles where id = v_user),
    'the player can opt back in');

  begin
    perform public.set_analytics_opt_out(null);
  exception when sqlstate '22023' then
    v_rejected := true;
  end;
  perform pg_temp.assert_true(v_rejected, 'the RPC rejects a null choice');

  -- A session whose account has no profile row: nothing to write, and the client keeps trying.
  perform set_config('request.jwt.claims', json_build_object('role','authenticated','sub',v_no_profile)::text, true);
  perform pg_temp.assert_true(not public.set_analytics_opt_out(true), 'the RPC reports a missing profile row');
  perform pg_temp.assert_true(
    not exists (select 1 from public.profiles where id = v_no_profile),
    'the RPC creates no profile');

  v_rejected := false;
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  begin
    perform public.set_analytics_opt_out(true);
  exception when sqlstate '42501' then
    v_rejected := true;
  end;
  perform pg_temp.assert_true(v_rejected, 'the RPC needs a signed-in caller');
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);

  perform pg_temp.assert_true(
    not has_function_privilege('public', 'public.set_analytics_opt_out(boolean)', 'execute')
      and not has_function_privilege('anon', 'public.set_analytics_opt_out(boolean)', 'execute')
      and has_function_privilege('authenticated', 'public.set_analytics_opt_out(boolean)', 'execute'),
    'only a signed-in player can call set_analytics_opt_out');
  perform pg_temp.assert_true(
    (select p.prosecdef and p.proconfig = array['search_path=""']
       from pg_proc p where p.oid = 'public.set_analytics_opt_out(boolean)'::regprocedure),
    'set_analytics_opt_out is security definer with an empty search_path');
  perform pg_temp.assert_true(
    not has_column_privilege('anon', 'public.profiles', 'analytics_opt_out', 'update')
      and not has_column_privilege('authenticated', 'public.profiles', 'analytics_opt_out', 'update')
      and not has_column_privilege('anon', 'public.profiles', 'analytics_opt_out', 'insert')
      and not has_column_privilege('authenticated', 'public.profiles', 'analytics_opt_out', 'insert'),
    'the browser roles cannot write analytics_opt_out directly');
  perform pg_temp.assert_true(
    (select relrowsecurity from pg_class where oid = 'public.profiles'::regclass)
      and not exists (
        select 1 from pg_policies
        where schemaname = 'public' and tablename = 'profiles' and cmd in ('INSERT', 'UPDATE', 'DELETE', 'ALL')
      ),
    'profiles keeps RLS on, with no browser write policy');
end;
$$;

-- 0240: the Patrono streak shield. Only the definer functions touch the table; the rule itself is
-- tested in supabase/tests/daily-streak-shields.sql.
do $$
begin
  perform pg_temp.assert_true(
    (select relrowsecurity from pg_class where oid = 'public.daily_streak_shields'::regclass)
      and not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'daily_streak_shields')
      and not has_table_privilege('anon', 'public.daily_streak_shields', 'select, insert, update, delete')
      and not has_table_privilege('authenticated', 'public.daily_streak_shields', 'select, insert, update, delete'),
    'daily_streak_shields keeps RLS on, with no policy and no browser grant');
  perform pg_temp.assert_true(
    has_function_privilege('authenticated', 'public.daily_streak_shield_use(integer)', 'execute')
      and not has_function_privilege('anon', 'public.daily_streak_shield_use(integer)', 'execute')
      and has_function_privilege('service_role', 'public.daily_streak_shield_use_at(uuid, integer, timestamptz)', 'execute')
      and not has_function_privilege('authenticated', 'public.daily_streak_shield_use_at(uuid, integer, timestamptz)', 'execute')
      and not has_function_privilege('anon', 'public.daily_streak_shield_use_at(uuid, integer, timestamptz)', 'execute'),
    'only a signed-in player spends a streak shield, and only through the now() wrapper');
end;
$$;

rollback;

\echo 'All database smoke assertions passed.'
