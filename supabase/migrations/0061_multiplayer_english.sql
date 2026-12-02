-- Multiplayer English league.

do $$
begin
  alter table public.multiplayer_rooms
    drop constraint if exists multiplayer_rooms_competition_check;
  alter table public.multiplayer_rooms
    add constraint multiplayer_rooms_competition_check check (
      competition in ('worldcup', 'worldcup2026', 'brasileirao', 'brasileirao2026', 'english', 'champions', 'libertadores')
    );

  alter table public.multiplayer_rooms
    drop constraint if exists multiplayer_rooms_check;
  alter table public.multiplayer_rooms
    add constraint multiplayer_rooms_check check (
      (competition = 'worldcup' and capacity = 48 and league = 'selecoes' and mode = 'worldcup') or
      (competition = 'worldcup2026' and capacity = 48 and league = 'wc2026' and mode = 'worldcup') or
      (competition = 'brasileirao' and capacity = 20 and league = 'brasileirao' and mode = 'roundRobin') or
      (competition = 'brasileirao2026' and capacity = 20 and league = 'brasileirao2026' and mode = 'roundRobin') or
      (competition = 'english' and capacity = 20 and league = 'english' and mode = 'roundRobin') or
      (competition = 'champions' and capacity = 36 and league = 'champions' and mode = 'champions') or
      (competition = 'libertadores' and capacity = 32 and league = 'libertadores' and mode = 'libertadores')
    );

  alter table public.multiplayer_results
    drop constraint if exists multiplayer_results_competition_check;
  alter table public.multiplayer_results
    add constraint multiplayer_results_competition_check check (
      competition in ('worldcup', 'worldcup2026', 'brasileirao', 'brasileirao2026', 'english', 'champions', 'libertadores')
    );
end $$;
