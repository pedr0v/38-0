-- A Pix Automático mandate that starts when the paid period ends.
--
-- A member who paid the one-off Pix (30 days) and then turned on Pix Automático used to pay the
-- first monthly charge at once, and that charge restarted the clock from the day of the payment:
-- the days already paid were charged twice. The checkout (`woovi-checkout`) now opens such a
-- mandate in Woovi's journey 2 (`ONLY_RECURRENCY`): the bank app authorizes it, nothing is charged
-- at the authorization, and the first charge is generated on the day the paid period ends.
--
-- An authorized mandate with no payment yet has no grant to carry it onto the profile (the grant
-- is what writes `woovi_subscription_id` for a mandate that charges on approval). This function is
-- that write. It moves no clock and grants nothing: `paid`, `paid_until` and `patron_until` stay as
-- they are. It records the mandate, so Minha assinatura shows Pix Automático with its cancel link,
-- the one-mandate-per-account guard of the checkout sees it, and the renewal reminders stop.
--
-- It never takes the place of another mandate that is still running, and a mandate the account
-- canceled is never put back by a late event of its own approval.
--
-- Replayable: it only defines the function and its grants.
create or replace function public.bind_woovi_mandate(
  p_user_id uuid,
  p_subscription_id text,
  p_customer_id text default null,
  p_first_charge_at timestamptz default null
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles%rowtype;
  v_subscription text := nullif(btrim(p_subscription_id), '');
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_user_id is null or v_subscription is null then
    raise exception 'invalid woovi mandate' using errcode = '22000';
  end if;

  select * into v_profile from public.profiles where id = p_user_id for update;
  if not found then
    return false;
  end if;
  -- The same mandate again (webhook, status poll and reconcile all report the approval): bound
  -- while it runs, and left alone once the account canceled it.
  if v_profile.woovi_subscription_id = v_subscription then
    return v_profile.woovi_canceled is not true;
  end if;
  -- Another mandate that still runs keeps its place.
  if v_profile.woovi_subscription_id is not null and v_profile.woovi_canceled is not true then
    return false;
  end if;

  update public.profiles set
    woovi_subscription_id = v_subscription,
    woovi_canceled = false,
    woovi_customer_id = coalesce(nullif(btrim(p_customer_id), ''), woovi_customer_id),
    -- The day of the first charge is the day the subscription renews.
    renews_at = coalesce(p_first_charge_at, renews_at)
  where id = p_user_id;
  return true;
end;
$$;

revoke execute on function public.bind_woovi_mandate(uuid, text, text, timestamptz)
  from public, anon, authenticated;
grant execute on function public.bind_woovi_mandate(uuid, text, text, timestamptz)
  to service_role;
