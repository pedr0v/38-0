-- Issue #1, Phase 0: read-only pg_stat_statements snapshot. Run it twice (start and end of the
-- window) and diff the two files with `phase0-baseline.mjs statements`. It changes nothing.
--
--   PGOPTIONS='-c default_transaction_read_only=on' \
--     psql "$DATABASE_URL" -X --csv -f scripts/mp-refactor/phase0-pg-stat-statements.sql > pgss-before.csv
select
  now() as captured_at,
  r.rolname,
  s.queryid,
  s.calls,
  s.total_exec_time,
  s.mean_exec_time,
  s.rows,
  s.query
from extensions.pg_stat_statements s
join pg_roles r on r.oid = s.userid
where s.dbid = (select oid from pg_database where datname = current_database())
order by s.total_exec_time desc
limit 5000;
