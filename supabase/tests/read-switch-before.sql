\set ON_ERROR_STOP on
-- db:verify runs this right before migration 0244 (the read switch). It keeps, for each read the
-- switch replaces and for settle_weekend_league (which it re-creates), the metadata, the ACL and
-- the definition that main left:
--   * read-switch-after.sql checks right after 0244 that the metadata and the ACL did not move and
--     that every definition did;
--   * read-switch-rollback.sql checks after supabase/rollback/legacy_ranking_reads.sql that every
--     definition, metadata and ACL is back to this.
-- Comparing with the database instead of a fixed list keeps the checks right when a grant or a
-- body changes on main before the switch.
create schema db_verify;
create table db_verify.read_switch_functions as
select expected.signature, p.proacl::text as acl, p.prosecdef, p.proconfig, p.provolatile, p.prorettype,
  p.proretset, p.prolang, p.proowner, pg_get_functiondef(p.oid) as definition
from (values
    ('public.multiplayer_season_ranking(integer,uuid,integer)'),
    ('public.multiplayer_previous_season_ranking(integer,uuid,integer)'),
    ('public.multiplayer_daily_ranking(text,integer,uuid,integer)'),
    ('public.multiplayer_daily_status(text)'),
    ('public.weekend_league_ranking(text)'),
    ('public.multiplayer_competition_ranking(text,text,integer,uuid,integer)'),
    ('public.multiplayer_goals_ranking(text,integer,uuid,integer)'),
    ('public.multiplayer_assists_ranking(text,integer,uuid,integer)'),
    ('public.multiplayer_passport_status()'),
    ('public.multiplayer_series_table(text,integer,uuid)'),
    ('public._multiplayer_profile_row(uuid)'),
    ('public.club_update(text,text,text,jsonb,text,uuid)'),
    ('public.settle_weekend_league(text)')
) as expected(signature)
join pg_proc p on p.oid = expected.signature::regprocedure;

do $$
begin
  if (select count(*) from db_verify.read_switch_functions) <> 13 then
    raise exception 'db:verify assertion failed: the 12 reads of the read switch and settle_weekend_league exist before it';
  end if;
  if to_regprocedure('public.multiplayer_season_standings_rows(timestamptz,timestamptz,text,uuid)') is not null
    or to_regprocedure('public.multiplayer_arena_standings_rows(timestamptz,timestamptz,text,uuid)') is not null
    or to_regprocedure('public.multiplayer_standings_read_gate_check(timestamptz)') is not null
    or to_regprocedure('public.weekend_league_standings_gaps(text)') is not null then
    raise exception 'db:verify assertion failed: the readers of the read switch are created by 0244';
  end if;
end;
$$;
