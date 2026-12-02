-- Allow the Daily Challenge to persist the Euro pool used by scheduled duels.
alter table public.daily_challenge_scores
  drop constraint if exists daily_challenge_scores_pool_check;

alter table public.daily_challenge_scores
  add constraint daily_challenge_scores_pool_check
  check (pool in ('br', 'en', 'wc', 'lib', 'ch', 'euro', 'season', 'sbr', 'sen'));
