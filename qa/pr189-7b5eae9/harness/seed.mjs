// QA #2309 seed: local Supabase only (127.0.0.1:57401). Never prints a key or token.
// Creates 26 accounts @qa2324.example.com and real rows behind the ranking, passport, medal, h2h and Daily RPCs.
import { readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
const env = Object.fromEntries(readFileSync('/Volumes/SSD/qa-aistudio-2324/run/sb.env', 'utf8').trim().split('\n').map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, '')] }))
const SB = env.API_URL
const H = { apikey: env.SERVICE_ROLE_KEY, Authorization: 'Bearer ' + env.SERVICE_ROLE_KEY, 'content-type': 'application/json' }
async function user(name) {
  const email = `${name}@qa2324.example.com`
  let r = await fetch(SB + '/auth/v1/admin/users', { method: 'POST', headers: H, body: JSON.stringify({ email, password: 'qa-' + name + '-local-only-2309', email_confirm: true }) })
  let j = await r.json()
  if (!j.id) {
    const l = await (await fetch(SB + '/auth/v1/admin/users?per_page=200', { headers: H })).json()
    j = l.users.find((u) => u.email === email)
  }
  return j.id
}
const names = ['me', 'rival', ...Array.from({ length: 24 }, (_, i) => 'p' + String(i + 1).padStart(2, '0'))]
const ids = {}
for (const n of names) ids[n] = await user(n)
const q = (s) => "'" + String(s).replace(/'/g, "''") + "'"
const display = (n) => n === 'me' ? 'QA Me' : n === 'rival' ? 'QA Rival' : 'QA Player ' + n.slice(1)
const sql = ['begin;', 'set local session_replication_role = replica;']
const clubs = ['flamengo', 'palmeiras', 'corinthians', 'santos']
names.forEach((n, i) => {
  const paid = n === 'me' || i % 3 === 0
  sql.push(`update public.profiles set display_name=${q(display(n))}, paid=${paid}, patron_until=${n === 'me' ? "now()+interval '30 days'" : 'null'}, favorite_club=${q(clubs[i % 4])}, favorite_club_prompted_at=now(), multiplayer_slug=${q('qa2324-' + n)}, member_since=now()-interval '90 days' where id=${q(ids[n])};`)
})
// Daily: 6 days back from yesterday, pool br. Points: players rank above "me" so "me" is outside page 1 of 20.
const today = new Date(); today.setUTCHours(0, 0, 0, 0)
for (let back = 1; back <= 6; back++) {
  const d = new Date(today.getTime() - back * 86400000); const ds = d.toISOString().slice(0, 10)
  const dn = Math.round((d - Date.UTC(2026, 5, 16)) / 86400000) + 1
  names.forEach((n, i) => {
    const pts = n === 'me' ? 5 + back : 60 - i + back
    sql.push(`insert into public.daily_challenge_scores (challenge_date, challenge_key, pool, daily_number, league, mode, user_id, display_name, points, wins, draws, losses, goal_difference, final_position, won_title, is_perfect, is_member, verified, duel_side) values (${q(ds)}, ${q(ds + ':br')}, 'br', ${dn}, 'brasileirao', 'roundRobin', ${q(ids[n])}, ${q(display(n))}, ${pts}, ${Math.floor(pts / 3)}, 1, 1, ${pts - 20}, ${i + 1}, ${i === 2}, false, ${i % 3 === 0}, true, ${i % 2 ? "'A'" : "'B'"});`)
  })
}
// Season family standings for the current season (2026-11-30): feeds the season ranking and the Passport.
const fams = ['brasileirao', 'english', 'champions', 'libertadores']
names.forEach((n, i) => {
  const famsFor = n === 'me' ? fams : fams.slice(0, 1 + (i % 4))
  famsFor.forEach((f, k) => {
    const pts = n === 'me' ? 40 + k * 5 : 300 - i * 5 + k
    sql.push(`insert into public.multiplayer_season_family_standings (season_key, user_id, family, family_points, contribution_points, best_points, second_points, third_points, rooms_played, titles, normal_completed, encyclopedia_completed, stars_completed, mastered, formula_version, results_counted) values ('2026-11-30', ${q(ids[n])}, ${q(f)}, ${pts}, ${pts}, ${Math.ceil(pts / 2)}, ${Math.floor(pts / 3)}, ${Math.floor(pts / 6)}, ${3 + k}, ${k === 0 ? 1 : 0}, true, ${k % 2 === 0}, false, false, coalesce((select max(formula_version) from public.multiplayer_season_family_standings), 1), 3);`)
  })
})
// Classic snapshot.
names.forEach((n, i) => sql.push(`insert into public.multiplayer_classic_ranking_snapshot (user_id, rank, display_name, is_member, total_points, titles, rooms_played, season_key, frozen_at) values (${q(ids[n])}, ${n === 'me' ? 26 : i}, ${q(display(n))}, ${i % 3 === 0}, ${n === 'me' ? 10 : 900 - i * 10}, ${i % 4}, ${10 + i}, '2026-11-02', now());`))
// Head-to-head: me vs rival, 3 matches.
const meFirst = ids.me < ids.rival
const [A, B] = meFirst ? ['me', 'rival'] : ['rival', 'me']
for (let k = 0; k < 3; k++) {
  const meG = [2, 1, 0][k], rvG = [1, 1, 3][k]
  const aG = A === 'me' ? meG : rvG, bG = A === 'me' ? rvG : meG
  const win = aG > bG ? 'a.id' : bG > aG ? 'b.id' : 'null'
  sql.push(`insert into public.multiplayer_head_to_head_matches (room_id, fixture_id, competition, round_number, user_a_id, user_b_id, user_a_key, user_b_key, user_a_display_name, user_b_display_name, user_a_is_member, user_b_is_member, user_a_goals, user_b_goals, winner_user_id, played_at) select gen_random_uuid(), 'qa-f${k}', 'brasileirao', ${k + 1}, a.id, b.id, a.user_key, b.user_key, ${q(display(A))}, ${q(display(B))}, ${A === 'me'}, ${B === 'me'}, ${aG}, ${bG}, ${win}, now() - interval '${k + 1} days' from public.profiles a, public.profiles b where a.id=${q(ids[A])} and b.id=${q(ids[B])};`)
}
// Medals for "me": champion of season 5, top 10 of season 6.
sql.push(`insert into public.multiplayer_medal_awards (user_id, medal_key, season_key, final_rank, awarded_at, source_season_number) values (${q(ids.me)}, 'v3_champion', '2026-10-05', 1, now()-interval '40 days', 5), (${q(ids.me)}, 'v3_top_10', '2026-11-02', 7, now()-interval '20 days', 6);`)
sql.push('commit;')
writeFileSync('/Volumes/SSD/qa-aistudio-2324/run/seed.sql', sql.join('\n'))
const out = execFileSync('docker', ['exec', '-i', 'supabase_db_qa-aistudio-2324', 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q'], { input: sql.join('\n'), env: { ...process.env, DOCKER_HOST: 'unix:///Users/villaca/.colima/default/docker.sock' } }).toString()
console.log(out.slice(0, 500))
writeFileSync('/Volumes/SSD/qa-aistudio-2324/run/ids.json', JSON.stringify(ids, null, 1))
console.log('seeded', Object.keys(ids).length, 'accounts')
