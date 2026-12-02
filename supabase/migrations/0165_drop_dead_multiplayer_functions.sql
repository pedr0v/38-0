-- Issue #1, Phase 0: drop two multiplayer functions that nothing calls.
--
-- multiplayer_result_category(boolean, boolean) (0083:210, 0084:6): its only callers were the
-- 0083 bodies of multiplayer_season_ranking and multiplayer_passport_status. Both were redefined
-- later (0095/0130 and 0139/0143/0164) without it.
--
-- reserve_multiplayer_daily_attempt(text, date, uuid, uuid) (0083:377, 0080:126): a wrapper that
-- passed a limit of 2 to the 5-argument version. multiplayer-room calls the 5-argument version
-- with p_attempt_limit, and so does supabase/tests/smoke.sql. The 5-argument version stays.
--
-- Both were service_role only. No CASCADE: the drop fails if anything still depends on them.
drop function if exists public.multiplayer_result_category(boolean, boolean);
drop function if exists public.reserve_multiplayer_daily_attempt(text, date, uuid, uuid);
