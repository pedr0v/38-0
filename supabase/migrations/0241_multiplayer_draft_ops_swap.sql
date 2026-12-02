-- "Drag to swap" in a room's draft (and in every draft a server replays): the trace of a seat
-- (multiplayer_players.draft_ops) gains the op ['s', fromSlot, toSlot], the signed player of one
-- slot moved to another. The shape check of the ledger must know it, or record_multiplayer_draft_progress
-- (0100/0105/0151) treats a trace with a move as malformed and silently keeps the stored ops: the
-- draft would then resume, after a reload, from before the first move.
--
-- Same body as 0100 with one more op. Whether a move is legal is not a question for this function:
-- the room function replays the trace with the engine's own rule at confirm (src/engine/draftSwap.ts),
-- as it does for a signing. The cap stays at 80 ops: the draft screen stops offering the move long
-- before a trace gets there (src/draftTraceSwaps.ts).
--
-- Apply before the functions and the front end: a server that knows the op with a database that
-- does not would lose the stored progress described above (nothing is refused, the confirm still
-- verifies the whole submitted trace).
create or replace function public.multiplayer_draft_ops_valid(p_ops jsonb)
returns boolean
language plpgsql
immutable
security definer
set search_path = ''
as $$
declare
  v_op jsonb;
  v_first_index numeric;
  v_second_index numeric;
begin
  if jsonb_typeof(p_ops) is distinct from 'array'
     or jsonb_array_length(p_ops) > 80 then
    return false;
  end if;

  for v_op in select value from jsonb_array_elements(p_ops)
  loop
    if jsonb_typeof(v_op) is distinct from 'array' then
      return false;
    end if;
    if v_op->>0 = 'r' and jsonb_array_length(v_op) = 1 then
      continue;
    end if;
    -- ['p', playerIndex, slotIndex] and ['s', fromSlot, toSlot]: two whole numbers from zero up.
    if jsonb_typeof(v_op->0) is distinct from 'string'
       or v_op->>0 not in ('p', 's')
       or jsonb_array_length(v_op) <> 3
       or jsonb_typeof(v_op->1) is distinct from 'number'
       or jsonb_typeof(v_op->2) is distinct from 'number' then
      return false;
    end if;
    v_first_index := (v_op->>1)::numeric;
    v_second_index := (v_op->>2)::numeric;
    if v_first_index < 0 or v_first_index <> trunc(v_first_index)
       or v_second_index < 0 or v_second_index <> trunc(v_second_index) then
      return false;
    end if;
  end loop;
  return true;
exception
  when numeric_value_out_of_range or invalid_text_representation then
    return false;
end;
$$;

revoke all on function public.multiplayer_draft_ops_valid(jsonb)
  from public, anon, authenticated;
grant execute on function public.multiplayer_draft_ops_valid(jsonb)
  to service_role;
