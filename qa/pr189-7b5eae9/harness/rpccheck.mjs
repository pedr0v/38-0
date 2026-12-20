// Calls the RPCs as qa "me" on the local stack and prints row counts and the first row keys. No secrets printed.
import { readFileSync } from 'node:fs'
const env = Object.fromEntries(readFileSync('/Volumes/SSD/qa-aistudio-2324/run/sb.env', 'utf8').trim().split('\n').map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, '')] }))
const SB = env.API_URL
const who = process.argv[2] || 'me'
const s = await (await fetch(SB + '/auth/v1/token?grant_type=password', { method: 'POST', headers: { apikey: env.ANON_KEY, 'content-type': 'application/json' }, body: JSON.stringify({ email: `${who}@qa2324.example.com`, password: `qa-${who}-local-only-2309` }) })).json()
const me = s.user.id
const ids = JSON.parse(readFileSync('/Volumes/SSD/qa-aistudio-2324/run/ids.json', 'utf8'))
const rivalKey = (await (await fetch(SB + '/rest/v1/profiles?select=user_key&id=eq.' + ids.rival, { headers: { apikey: env.SERVICE_ROLE_KEY, Authorization: 'Bearer ' + env.SERVICE_ROLE_KEY } })).json())[0].user_key
const day = Math.floor((Date.now() - 86400000) / 86400000)
const calls = [
  ['daily_challenge_overall_ranking', { period: 'all', limit_n: 20, caller: me, offset_n: 0 }],
  ['daily_challenge_club_ranking', { period: 'month', limit_n: 20 }],
  ['multiplayer_season_ranking', { limit_n: 20, caller: me, offset_n: 0 }],
  ['multiplayer_previous_season_ranking', { limit_n: 20, caller: me, offset_n: 0 }],
  ['multiplayer_classic_ranking', { limit_n: 20, caller: me, offset_n: 0 }],
  ['multiplayer_current_season_window', {}],
  ['multiplayer_passport_status', {}],
  ['multiplayer_my_medals', {}],
  ['multiplayer_head_to_head', { period: 'all', opponent_key: null, limit_n: 100 }],
  ['multiplayer_head_to_head', { period: 'all', opponent_key: rivalKey, limit_n: 100 }],
  ['multiplayer_my_public_profile', {}],
  ['multiplayer_my_leagues', {}],
  ['daily_duel_result', { p_day_index: day }],
  ['multiplayer_goals_ranking', { limit_n: 20, caller: me, offset_n: 0 }],
]
for (const [fn, args] of calls) {
  const r = await fetch(SB + '/rest/v1/rpc/' + fn, { method: 'POST', headers: { apikey: env.ANON_KEY, Authorization: 'Bearer ' + s.access_token, 'content-type': 'application/json' }, body: JSON.stringify(args) })
  const t = await r.text(); let j; try { j = JSON.parse(t) } catch { j = t }
  const n = Array.isArray(j) ? j.length : typeof j
  console.log(fn, r.status, n, Array.isArray(j) && j[0] ? JSON.stringify(j[0]).slice(0, 220) : JSON.stringify(j).slice(0, 200))
}
