-- The default address of a new profile, 'jogador-' plus 6 hex chars of its user_key, has only 24 bits:
-- two accounts can share it, and the unique index (0087) then refused the second signup. Previous
-- definition: 0091. New: a taken default address takes more chars of the same user_key, like the 0091
-- backfill, and past 16 chars the -pN suffix of multiplayer_slug_from_name (0242). A free default
-- address, a slug given in the insert and the slugs already stored stay as they are.
create or replace function public.set_profile_user_key()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_base text;
  v_candidate text;
  v_hex_length integer := 6;
  v_suffix bigint := 2;
begin
  if new.user_key is null then
    new.user_key := encode(
      extensions.digest(
        convert_to('38-0:moderation:' || new.id::text, 'UTF8'),
        'sha256'
      ),
      'hex'
    );
  end if;
  if new.multiplayer_slug is null then
    v_base := 'jogador-' || substr(new.user_key, 1, 6);
    v_candidate := v_base;
    -- The row of this id is skipped: an insert ... on conflict (id) do nothing for an existing
    -- profile keeps computing the address that profile already has.
    while exists (
      select 1 from public.profiles existing
      where existing.multiplayer_slug = v_candidate
        and existing.id <> new.id
    ) loop
      if v_hex_length < 16 then
        v_hex_length := v_hex_length + 2;
        v_candidate := 'jogador-' || substr(new.user_key, 1, v_hex_length);
      else
        v_candidate := v_base || '-p' || v_suffix::text;
        v_suffix := v_suffix + 1;
      end if;
    end loop;
    new.multiplayer_slug := v_candidate;
  end if;
  return new;
end;
$$;

revoke execute on function public.set_profile_user_key() from public, anon, authenticated;
