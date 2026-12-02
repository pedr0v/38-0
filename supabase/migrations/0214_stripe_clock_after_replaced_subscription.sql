-- The member clock of an account whose Stripe subscription a Patrono paid in Brazil took the place of.
--
-- A member who pays on Stripe (the card rail outside Brazil) has an open member clock: `paid` with
-- no `paid_until`, kept open by the subscription until Stripe says it ended. A Patrono payment on a
-- Brazilian rail (the card on Asaas, Pix on Woovi) leaves that clock open and moves only the
-- Patrono clock (`grant_billing_entitlement`), and until now the Stripe subscription kept charging
-- next to it.
--
-- Now that payment ends the Stripe subscription (`_shared/stripeMemberRail.ts`): it is marked as
-- replaced and cancelled at once, and stripe-webhook applies none of its last events to the
-- membership. With nothing left to close the open clock, this function gives it an end, once:
--
--   * the Patrono clock, which is what the account pays for from now on, and
--   * after it, the days Stripe had been paid for and the cancel cut short (`p_paid_through`, the
--     end of the period Stripe charged last). No money goes back and no day paid is lost: they
--     run as member days once the Patrono ends, like the member days of a card or one-off Pix
--     member who subscribes to Patrono.
--
-- From then on the account is a timed member like any other on the Brazilian rails: each renewal
-- of the Patrono adds its period to both clocks.
--
-- Only an open clock is settled, so a second call changes nothing, and only on the profile that
-- still names the Stripe customer the caller ended. It also records that the Stripe renewal is
-- off (`stripe_canceled`, 0186), which the pages read for an account whose rail is still Stripe
-- (a Patrono year paid with one Pix has no rail of its own).
--
-- Replayable: it only creates the function and its grants.
create or replace function public.settle_replaced_stripe_clock(
  p_user_id uuid,
  p_stripe_customer_id text,
  p_paid_through timestamptz default null
)
returns timestamptz
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles%rowtype;
  v_lifetime_until timestamptz := public.membership_lifetime_until();
  v_until timestamptz;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_user_id is null or nullif(btrim(p_stripe_customer_id), '') is null then
    raise exception 'invalid stripe clock settlement' using errcode = '22000';
  end if;

  select * into v_profile
  from public.profiles
  where id = p_user_id
  for update;
  -- Never the clock of an account that does not name the customer whose subscription ended.
  if not found or v_profile.stripe_customer_id is distinct from p_stripe_customer_id then
    return null;
  end if;

  if v_profile.paid is not true or v_profile.paid_until is not null then
    -- A timed clock, or no access at all: nothing was left open, and no clock is written.
    update public.profiles set stripe_canceled = true
    where id = p_user_id and stripe_canceled is not true;
    return v_profile.paid_until;
  end if;

  -- The Patrono clock, then the days Stripe was paid for and did not deliver.
  v_until := least(
    v_lifetime_until,
    greatest(coalesce(v_profile.patron_until, now()), now())
      + greatest(coalesce(p_paid_through, now()) - now(), interval '0')
  );
  update public.profiles set
    paid_until = v_until,
    stripe_canceled = true
  where id = p_user_id;
  return v_until;
end;
$$;

revoke execute on function public.settle_replaced_stripe_clock(uuid, text, timestamptz)
  from public, anon, authenticated;
grant execute on function public.settle_replaced_stripe_clock(uuid, text, timestamptz)
  to service_role;
