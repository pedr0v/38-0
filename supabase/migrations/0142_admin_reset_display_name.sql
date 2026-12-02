-- Only the server can reset names. Keep all public copies consistent.
create table public.display_name_resets (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  actor_id uuid not null,
  previous_name text,
  replacement_name text not null,
  created_at timestamptz not null default now()
);
alter table public.display_name_resets enable row level security;
revoke all on public.display_name_resets from anon, authenticated;

create function public.admin_reset_display_name(p_user_id uuid, p_actor_id uuid)
returns text
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_previous text;
  v_name text;
begin
  select display_name into v_previous from public.profiles where id = p_user_id for update;
  if not found then raise exception 'profile-not-found'; end if;
  if p_actor_id is null then raise exception 'invalid-admin-actor'; end if;
  loop
    v_name := 'Jogador' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 16));
    begin
      update public.profiles set display_name = v_name, display_name_changed_at = null where id = p_user_id;
      exit;
    exception when unique_violation then
      -- Generate another name if a profile already uses this name.
    end;
  end loop;
  update public.multiplayer_chat_messages set display_name = v_name
    where player_id in (select id from public.multiplayer_players where auth_user_id = p_user_id);
  update public.multiplayer_players set display_name = v_name where auth_user_id = p_user_id;
  update public.multiplayer_results set display_name = v_name where user_id = p_user_id;
  update public.daily_challenge_scores set display_name = v_name where user_id = p_user_id;
  update public.multiplayer_series_assignments set display_name = v_name where user_id = p_user_id;
  update public.multiplayer_classic_ranking_snapshot set display_name = v_name where user_id = p_user_id;
  update public.multiplayer_season_ranking_snapshots set display_name = v_name where user_id = p_user_id;
  update public.multiplayer_arena_season_ranking_snapshots set display_name = v_name where user_id = p_user_id;
  insert into public.display_name_resets(user_id, actor_id, previous_name, replacement_name)
    values (p_user_id, p_actor_id, v_previous, v_name);
  return v_name;
end;
$$;
revoke all on function public.admin_reset_display_name(uuid, uuid) from public, anon, authenticated;
grant execute on function public.admin_reset_display_name(uuid, uuid) to service_role;
