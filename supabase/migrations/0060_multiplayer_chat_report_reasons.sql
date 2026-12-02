-- Add reporter-selected context to durable multiplayer chat reports. Existing reports remain
-- valid without a reason so the admin review queue keeps its pre-feature history.

alter table public.multiplayer_chat_reports
  add column if not exists reason text,
  add column if not exists reason_detail text;

alter table public.multiplayer_chat_reports
  drop constraint if exists multiplayer_chat_reports_reason_check;
alter table public.multiplayer_chat_reports
  add constraint multiplayer_chat_reports_reason_check
  check (reason in ('hate', 'harassment', 'spam', 'impersonation', 'other'));

comment on column public.multiplayer_chat_reports.reason is
  'Reporter-selected structured reason; null only for reports created before this field existed.';
comment on column public.multiplayer_chat_reports.reason_detail is
  'Optional reporter context, normalized and capped at 120 characters by the report function.';
