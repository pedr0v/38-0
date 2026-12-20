// QA #2309 seed part 2: current season standings and daily goal/assist stats (local stack only).
import { readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
const ids = JSON.parse(readFileSync('/Volumes/SSD/qa-aistudio-2309/run/ids.json', 'utf8'))
const names = Object.keys(ids)
const q = (s) => "'" + String(s).replace(/'/g, "''") + "'"
const display = (n) => n === 'me' ? 'QA Me' : n === 'rival' ? 'QA Rival' : 'QA Player ' + n.slice(1)
const sql = ['begin;', 'set local session_replication_role = replica;']
names.forEach((n, i) => {
  const pts = n === 'me' ? 55 : 1200 - i * 20
  sql.push(`insert into public.multiplayer_season_standings (season_key, user_id, total_points, titles, rooms_played, families_played, passport_complete, display_name, is_member, formula_version, results_counted, passport_miles, passport_level, passport_all_competitions) values ('2026-11-30', ${q(ids[n])}, ${pts}, ${i % 3}, ${5 + i}, ${1 + (i % 4)}, ${i === 1}, ${q(display(n))}, ${n === 'me' || i % 3 === 0}, coalesce((select max(formula_version) from public.multiplayer_season_family_standings),1), 3, ${pts * 2}, ${1 + (i % 5)}, ${i === 1}) on conflict do nothing;`)
  const today = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10)
  const g = n === 'me' ? 1 : 40 - i
  sql.push(`insert into public.multiplayer_user_daily_stats (day_sp, user_id, goals, goal_rooms, goal_latest_at, goal_display_name, goal_is_member, assists, assist_rooms, assist_latest_at, assist_display_name, assist_is_member, formula_version, results_counted) values (${q(today)}, ${q(ids[n])}, ${g}, 2, now(), ${q(display(n))}, ${n === 'me'}, ${Math.max(1, g - 5)}, 2, now(), ${q(display(n))}, ${n === 'me'}, 1, 2) on conflict do nothing;`)
})
sql.push('commit;')
writeFileSync('/Volumes/SSD/qa-aistudio-2309/run/seed2.sql', sql.join('\n'))
execFileSync('docker', ['exec', '-i', 'supabase_db_qa-aistudio-2309', 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q'], { input: sql.join('\n'), env: { ...process.env, DOCKER_HOST: 'unix:///Users/villaca/.colima/default/docker.sock' }, stdio: ['pipe', 'inherit', 'inherit'] })
console.log('seed2 ok')
