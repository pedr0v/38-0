-- Multiplayer Champions League rooms: members can create, everyone can join.

do $$
begin
  alter table public.multiplayer_rooms
    drop constraint if exists multiplayer_rooms_competition_check;
  alter table public.multiplayer_rooms
    add constraint multiplayer_rooms_competition_check check (
      competition in ('worldcup', 'brasileirao', 'champions')
    );

  alter table public.multiplayer_rooms
    drop constraint if exists multiplayer_rooms_check;
  alter table public.multiplayer_rooms
    add constraint multiplayer_rooms_check check (
      (competition = 'worldcup' and capacity = 48 and league = 'selecoes' and mode = 'worldcup') or
      (competition = 'brasileirao' and capacity = 20 and league = 'brasileirao' and mode = 'roundRobin') or
      (competition = 'champions' and capacity = 36 and league = 'champions' and mode = 'champions')
    );
end $$;
