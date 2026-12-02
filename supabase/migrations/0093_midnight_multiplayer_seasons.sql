-- Move the first Passport rollover to Sao Paulo midnight.
-- Keep every later 15-day season aligned with that midnight boundary.

create or replace function public.multiplayer_current_season_window()
returns table (
  season_start timestamptz,
  season_end timestamptz,
  season_key text
)
language sql
stable
set search_path = public
as $$
  with anchors as (
    select
      '2026-08-06T18:29:39Z'::timestamptz as legacy_start,
      '2026-08-22T03:00:00Z'::timestamptz as midnight_anchor
  ), season_window as (
    select anchors.legacy_start,
      anchors.midnight_anchor,
      case
        when now() < anchors.midnight_anchor then anchors.legacy_start
        else anchors.midnight_anchor
          + floor(
              extract(epoch from (now() - anchors.midnight_anchor))
                / extract(epoch from interval '15 days')
            )::integer * interval '15 days'
      end as season_start
    from anchors
  )
  select season_window.season_start,
    case
      when season_window.season_start = season_window.legacy_start
        then season_window.midnight_anchor
      else season_window.season_start + interval '15 days'
    end as season_end,
    to_char(
      season_window.season_start at time zone 'America/Sao_Paulo',
      'YYYY-MM-DD'
    ) as season_key
  from season_window;
$$;

revoke execute on function public.multiplayer_current_season_window() from public;
grant execute on function public.multiplayer_current_season_window() to anon, authenticated;
