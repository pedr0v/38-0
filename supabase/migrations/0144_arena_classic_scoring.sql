-- Arena uses the classic placement scale. Keep the participation floor for
-- Passport/Weekend callers; all three policies share the same campaign math.
-- Live Arena totals recompute from stored results. Closed snapshots/medals stay intact.

create or replace function public.multiplayer_campaign_result_score(
  p_human_rank integer,
  p_human_count integer,
  p_final_rank integer,
  p_wins integer,
  p_draws integer,
  p_losses integer,
  p_gf integer,
  p_ga integer,
  p_camp_pts integer,
  p_camp_max_pts integer,
  p_top_scorer boolean,
  p_top_assister boolean,
  p_best_squad boolean,
  p_placement_floor numeric
)
returns numeric
language sql
immutable
set search_path = public
as $$
  select
    greatest(
      public.multiplayer_result_points(greatest(coalesce(p_human_rank, 1), 1))::numeric,
      p_placement_floor
    )
      * 30::numeric
      * factors.human_factor
      * factors.quality_multiplier
      * case
          when factors.aproveitamento = 1::numeric and p_final_rank = 1 then 1.20::numeric
          when coalesce(p_losses, 0) = 0
            and coalesce(p_wins, 0) + coalesce(p_draws, 0) + coalesce(p_losses, 0) > 0
            then 1.05::numeric
          else 1::numeric
        end
      + case when p_top_scorer is true then 4::numeric * factors.human_factor else 0::numeric end
      + case when p_top_assister is true then 3::numeric * factors.human_factor else 0::numeric end
      + case when p_best_squad is true then 2::numeric * factors.human_factor else 0::numeric end
  from lateral (
    select
      least(coalesce(p_human_count, 0) - 1, 19)::numeric / 19::numeric
        + 0.5::numeric * greatest(coalesce(p_human_count, 0) - 20, 0)::numeric / 28::numeric as human_factor,
      case
        when p_camp_pts is null
          or p_camp_max_pts is null
          or p_camp_max_pts <= 0
          or p_wins is null
          or p_draws is null
          or p_losses is null
          or p_gf is null
          or p_ga is null
          or p_wins + p_draws + p_losses <= 0
          then 1::numeric
        else 0.85::numeric
          + 0.25::numeric * least(greatest(
              p_camp_pts::numeric / nullif(p_camp_max_pts, 0),
              0::numeric
            ), 1::numeric)
          + 0.03::numeric * least(greatest(
              (p_gf - p_ga)::numeric / nullif(p_wins + p_draws + p_losses, 0),
              -1.5::numeric
            ), 1.5::numeric) / 1.5::numeric
      end as quality_multiplier,
      case
        when p_camp_pts is null or p_camp_max_pts is null or p_camp_max_pts <= 0 then null::numeric
        else least(greatest(
          p_camp_pts::numeric / nullif(p_camp_max_pts, 0),
          0::numeric
        ), 1::numeric)
      end as aproveitamento
  ) factors;
$$;

revoke all on function public.multiplayer_campaign_result_score(integer, integer, integer, integer, integer, integer, integer, integer, integer, integer, boolean, boolean, boolean, numeric) from public, anon, authenticated;

create or replace function public.multiplayer_v4_result_score(
  p_human_rank integer,
  p_human_count integer,
  p_final_rank integer,
  p_wins integer,
  p_draws integer,
  p_losses integer,
  p_gf integer,
  p_ga integer,
  p_camp_pts integer,
  p_camp_max_pts integer,
  p_top_scorer boolean,
  p_top_assister boolean,
  p_best_squad boolean
)
returns numeric
language sql
immutable
set search_path = public
as $$
  select public.multiplayer_campaign_result_score(p_human_rank, p_human_count, p_final_rank, p_wins, p_draws, p_losses, p_gf, p_ga, p_camp_pts, p_camp_max_pts, p_top_scorer, p_top_assister, p_best_squad, 0.25::numeric);
$$;
revoke all on function public.multiplayer_v4_result_score(integer, integer, integer, integer, integer, integer, integer, integer, integer, integer, boolean, boolean, boolean) from public, anon, authenticated;

create or replace function public.multiplayer_arena_result_score(
  p_human_rank integer,
  p_human_count integer,
  p_final_rank integer,
  p_wins integer,
  p_draws integer,
  p_losses integer,
  p_gf integer,
  p_ga integer,
  p_camp_pts integer,
  p_camp_max_pts integer,
  p_top_scorer boolean,
  p_top_assister boolean,
  p_best_squad boolean
)
returns numeric
language sql
immutable
set search_path = public
as $$
  select public.multiplayer_campaign_result_score(p_human_rank, p_human_count, p_final_rank, p_wins, p_draws, p_losses, p_gf, p_ga, p_camp_pts, p_camp_max_pts, p_top_scorer, p_top_assister, p_best_squad, 0::numeric);
$$;
revoke all on function public.multiplayer_arena_result_score(integer, integer, integer, integer, integer, integer, integer, integer, integer, integer, boolean, boolean, boolean) from public, anon, authenticated;

-- Replace only Arena consumers, retaining their signatures, grants, locks,
-- reservation checks and daily-best/tie-break rules from previous migrations.
do $$
declare
  signature text;
  definition text;
begin
  foreach signature in array array[
    'public.multiplayer_daily_status(text)',
    'public.multiplayer_arena_ranking_rows_for_window(timestamptz,timestamptz)',
    'public.award_multiplayer_daily_arena_champions_with_global_lock(date)'
  ] loop
    definition := pg_get_functiondef(signature::regprocedure);
    if position('public.multiplayer_arena_result_score(' in definition) > 0 then
      continue;
    end if;
    if position('public.multiplayer_v4_result_score(' in definition) = 0 then
      raise exception 'Arena scoring call missing in %', signature;
    end if;
    execute replace(definition,
      'public.multiplayer_v4_result_score(',
      'public.multiplayer_arena_result_score(');
  end loop;
end;
$$;
