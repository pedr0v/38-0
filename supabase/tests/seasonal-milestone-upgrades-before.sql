\set ON_ERROR_STOP on
-- Capture the actual installation immediately before 0262, not before 0244.
create view db_verify.milestone_upgrade_functions as
select expected.signature, to_jsonb(p) - 'oid' as attributes,
  pg_get_functiondef(p.oid) as definition
from (values
    ('public._multiplayer_profile_row(uuid)'),
    ('public.club_update(text,text,text,jsonb,text,uuid)'),
    ('public.multiplayer_my_medals()'),
    ('public._multiplayer_grant_season_milestones(public.multiplayer_season_milestones,uuid)'),
    ('public.multiplayer_achievements(uuid)'),
    ('public.multiplayer_equip_medal(uuid)'),
    ('public.multiplayer_equip_patron_frame(text,uuid)'),
    ('public.multiplayer_equip_achievement_frame(uuid)')
) as expected(signature)
left join pg_proc p on p.oid = to_regprocedure(expected.signature);

create table db_verify.milestone_upgrade_baseline as
select * from db_verify.milestone_upgrade_functions;

do $$
begin
  if exists (select 1 from db_verify.milestone_upgrade_baseline where definition is null) then
    raise exception 'db:verify assertion failed: every function replaced by 0262 must exist before it';
  end if;
end;
$$;

create function db_verify.assert_milestone_upgrade_functions(restored boolean) returns void
language plpgsql as $$
declare
  mismatch text;
begin
  select string_agg(b.signature, ', ') into mismatch
  from db_verify.milestone_upgrade_baseline b
  join db_verify.milestone_upgrade_functions a using (signature)
  where case
    when restored then a.attributes is distinct from b.attributes or a.definition is distinct from b.definition
    -- The collection adds one OUT column. Its role grants, ownership, and
    -- other metadata are still checked alongside the unchanged signatures.
    when a.signature = 'public.multiplayer_my_medals()' then
      (a.attributes - array['prosrc', 'proallargtypes', 'proargmodes', 'proargnames']) is distinct from
      (b.attributes - array['prosrc', 'proallargtypes', 'proargmodes', 'proargnames'])
    -- The private writer needs a statement boundary so promotion sees its new award.
    when a.signature = 'public._multiplayer_grant_season_milestones(public.multiplayer_season_milestones,uuid)' then
      (a.attributes - array['prosrc', 'prolang']) is distinct from (b.attributes - array['prosrc', 'prolang'])
    else (a.attributes - 'prosrc') is distinct from (b.attributes - 'prosrc')
  end;
  if mismatch is not null then
    raise exception 'db:verify assertion failed: 0262 function check (restored=%): %', restored, mismatch;
  end if;
  if restored and (to_regprocedure('public.multiplayer_room_player_medals(uuid)') is not null
    or to_regprocedure('public._multiplayer_promote_milestone_preferences(uuid)') is not null
    or to_regprocedure('public._multiplayer_resolve_medal_award(uuid,uuid)') is not null
    or to_regprocedure('public._multiplayer_visible_medal_awards(uuid)') is not null
    or to_regprocedure('public._multiplayer_milestone_tier(text,text)') is not null) then
    raise exception 'db:verify assertion failed: 0262 rollback left a helper behind';
  end if;
end;
$$;
