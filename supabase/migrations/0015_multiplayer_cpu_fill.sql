-- Multiplayer now runs full tournaments: Brasileirão has 20 teams and World Cup has 48 teams.
-- Human players can join open seats; the host fills the rest with CPU sides when starting.

alter table public.multiplayer_players
  add column if not exists is_cpu boolean not null default false;

update public.multiplayer_rooms
set capacity = case
  when competition = 'worldcup' then 48
  when competition = 'brasileirao' then 20
  else capacity
end
where (competition = 'worldcup' and capacity <> 48)
   or (competition = 'brasileirao' and capacity <> 20);

do $$
begin
  alter table public.multiplayer_rooms
    drop constraint if exists multiplayer_rooms_check;
  alter table public.multiplayer_rooms
    add constraint multiplayer_rooms_check check (
      (competition = 'worldcup' and capacity = 48 and league = 'selecoes' and mode = 'worldcup') or
      (competition = 'brasileirao' and capacity = 20 and league = 'brasileirao' and mode = 'roundRobin')
    );
end $$;
