alter table public.email_sends
  add column if not exists variant text;
