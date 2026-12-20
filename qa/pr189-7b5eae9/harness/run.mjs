// QA PR #189 (card 2309): one scenario per run. Usage: QA_VARIANT=main|pr QA_SHELL=web|webapp QA_SCRIPT=<scenario> node run.mjs
import { writeFileSync } from 'node:fs'
import { launch, device, sleep, APP, OUT, L, VARIANT, SHELL } from './lib.mjs'
import { seeded, sql, IDS, userKey, faults, rpcLog, mainText, tablists, clickTab } from './lib2.mjs'
const SC = process.env.QA_SCRIPT
const marks = []
let d, p, calls, seen = 0, fixtureHits = []
async function mark(name, { full = false } = {}) {
  await sleep(300)
  const n = d.net
  const m = { step: name, url: p.url().replace(/^https?:\/\/[^/]+/, ''), rpc: calls.slice(seen), text: await mainText(p), pageerror: [...n.pageerror], console: n.console.map((c) => c.replace(/^\S+ /, '')), official: n.official.length, other: n.other.length }
  seen = calls.length
  marks.push(m); L('MARK', name, JSON.stringify({ ...m, text: m.text.slice(0, 400) }).slice(0, 1200))
  await p.screenshot({ path: `${OUT}/${String(marks.length).padStart(2, '0')}-${name.replace(/[^a-z0-9-]+/gi, '_').slice(0, 60)}.png`, fullPage: full }).catch(() => {})
}
// The previous season board does not answer on a fresh local stack (season closure conflict), so it gets a valid body
// shaped like the real return type, identical for both builds.
function previousSeason() {
  const rows = Array.from({ length: 20 }, (_, i) => ({ rank: i + 1, user_id: IDS['p' + String(i + 1).padStart(2, '0')], display_name: 'QA Player ' + String(i + 1).padStart(2, '0'), is_member: i % 3 === 0, total_points: 2000 - i * 37, titles: i % 4, rooms_played: 30 - i, families_played: 1 + (i % 6), passport_complete: i === 0, season_key: '2026-11-09', season_ends_at: '2026-11-30T03:00:00+00:00', is_patron: i === 1, equipped_frame_key: i === 1 ? 'patron' : null, equipped_medal_key: i === 0 ? 'v3_champion' : null, passport_level: 1 + (i % 5), passport_all_competitions: i === 0 }))
  rows.push({ rank: 33, user_id: IDS.me, display_name: 'QA Me', is_member: true, total_points: 120, titles: 0, rooms_played: 4, families_played: 2, passport_complete: false, season_key: '2026-11-09', season_ends_at: '2026-11-30T03:00:00+00:00', is_patron: true, equipped_frame_key: null, equipped_medal_key: null, passport_level: 1, passport_all_competitions: false })
  return rows
}
// Malformed bodies per surface (the PR's only intended behavior change).
const JUNK_LIST = [null, 'junk', 7, { rank: 1, user_id: null, display_name: 'Row with nulls' }]
const MALFORMED = {
  ranking: ['daily_challenge_overall_ranking', 'daily_challenge_era_overall_ranking', 'daily_challenge_monthly_ranking', 'daily_challenge_weekly_ranking', 'daily_challenge_club_ranking', 'multiplayer_season_ranking', 'multiplayer_previous_season_ranking', 'multiplayer_classic_ranking', 'multiplayer_daily_ranking', 'multiplayer_head_to_head', 'multiplayer_current_season_window', 'multiplayer_goals_ranking', 'multiplayer_assists_ranking', 'multiplayer_competition_ranking'],
  passport: ['multiplayer_passport_status'],
  medals: ['multiplayer_my_medals'],
  leagues: ['multiplayer_my_leagues', 'multiplayer_league_public', 'multiplayer_league_standings'],
  profile: ['multiplayer_public_profile', 'multiplayer_public_profile_by_user_key', 'multiplayer_my_public_profile'],
  daily: ['daily_challenge_attempts_used', 'daily_duel_result'],
}
function badBody(kind) { return kind === 'list' ? JUNK_LIST : kind === 'object' ? { unexpected: true } : kind === 'string' ? 'not json rows' : null }

async function walk(prefix, seenLists, depth) {
  const lists = (await tablists(p)).filter((l) => l.label && !seenLists.includes(l.label))
  if (!lists.length || depth > 3) { await leaf(prefix); return }
  const list = lists[0]
  for (let i = 0; i < list.tabs.length; i++) {
    await clickTab(p, list.label, i); await sleep(2500)
    await walk(`${prefix}/${list.tabs[i].slice(0, 18)}`, [...seenLists, list.label], depth + 1)
  }
}
async function leaf(name) {
  await mark('tab' + name)
  // Selects inside the board (Statistics board, competition): every option of the first one, first option of the next.
  const selects = await p.evaluate(() => [...document.querySelectorAll('main select[aria-label]')].filter((e) => e.offsetParent).map((e) => ({ label: e.getAttribute('aria-label'), options: [...e.options].map((o) => o.value) })))
  if (selects.length && /stat/i.test(name)) {
    const s = selects[0]
    for (const v of s.options.slice(1)) { await p.selectOption(`main select[aria-label="${s.label}"]`, v).catch(() => {}); await sleep(2500); await mark(`tab${name}/${s.label}=${v}`) }
    await p.selectOption(`main select[aria-label="${s.label}"]`, s.options[0]).catch(() => {}); await sleep(1500)
  }
}
async function pager(name) {
  const next = p.locator('.ranking-pager button').nth(1)
  if (await next.isEnabled().catch(() => false)) { await next.click(); await sleep(2500); await mark(name + '-page2'); await p.locator('.ranking-pager button').nth(0).click().catch(() => {}); await sleep(2500); await mark(name + '-page1-again') } else L('pager next disabled/absent at', name)
}
async function resetMe() {
  sql(`delete from public.multiplayer_medal_loadouts where user_id='${IDS.me}'; update public.profiles set club_identity=coalesce(club_identity,'{}'::jsonb)-'featuredMedalKey', multiplayer_bio=null, multiplayer_theme='classic', multiplayer_slug='qa2324-me' where id='${IDS.me}'; delete from public.multiplayer_league_season_rows where league_id in (select id from public.multiplayer_leagues where owner_id='${IDS.me}'); delete from public.multiplayer_league_seasons where league_id in (select id from public.multiplayer_leagues where owner_id='${IDS.me}'); delete from public.multiplayer_league_members where league_id in (select id from public.multiplayer_leagues where owner_id='${IDS.me}'); delete from public.multiplayer_leagues where owner_id='${IDS.me}';`)
}

const b = await launch()
try {
  const me = await seeded('me')
  if (SC === 'ranking') {
    d = await device(b, SC, { session: me, video: true }); p = d.page; calls = rpcLog(p)
    await faults(d.ctx, { multiplayer_previous_season_ranking: previousSeason() }, fixtureHits)
    await p.goto(APP + '/ranking', { waitUntil: 'load' }); await sleep(6000); await mark('landing')
    await walk('', [], 0)
    // Pager and own row outside the page: Daily players (overall) and multiplayer season (current).
    const pick = async (re) => { for (const l of await tablists(p)) { const i = l.tabs.findIndex((t) => re.test(t)); if (i >= 0) { await clickTab(p, l.label, i); await sleep(2500); return true } } L('tab not found', String(re)); return false }
    await pick(/daily challenge/i); await pick(/^players$/i); await pick(/^overall$/i)
    await mark('daily-players-overall', { full: true }); await pager('daily-players-overall')
    const link = p.locator('main button.ranking-name-text').first()
    if (await link.isVisible().catch(() => false)) { L('player link', await link.innerText()); await link.click(); await sleep(5000); await mark('player-from-ranking', { full: true }); await p.goBack(); await sleep(4000) } else L('NO player link visible')
    await pick(/multiplayer/i); await pick(/^season$/i); await pick(/^current$/i)
    await mark('multi-season-current', { full: true }); await pager('multi-season-current')
    await pick(/^closed$/i); await mark('multi-season-closed', { full: true }); await pager('multi-season-closed')
    await pick(/^current$/i)
  } else if (SC === 'passport') {
    d = await device(b, SC, { session: me, video: true }); p = d.page; calls = rpcLog(p)
    await p.goto(APP + '/passaporte', { waitUntil: 'load' }); await sleep(7000); await mark('passport', { full: true })
    const lists = await tablists(p)
    for (const l of lists) for (let i = 0; i < Math.min(l.tabs.length, 4); i++) { await clickTab(p, l.label, i); await sleep(2000); await mark(`passport/${l.tabs[i].slice(0, 18)}`) }
  } else if (SC === 'profile') {
    resetMe()
    d = await device(b, SC, { session: me, video: true }); p = d.page; calls = rpcLog(p)
    const v = await device(b, 'visitor', { video: false }); const vp = v.page
    const vmark = async (name, path) => { await vp.goto(APP + path, { waitUntil: 'load' }); await sleep(6000); marks.push({ step: name, url: vp.url().replace(/^https?:\/\/[^/]+/, ''), text: await mainText(vp), pageerror: [...v.net.pageerror], console: v.net.console.map((c) => c.replace(/^\S+ /, '')) }); await vp.screenshot({ path: `${OUT}/${String(marks.length).padStart(2, '0')}-${name}.png`, fullPage: true }) }
    const loadout = () => sql(`select coalesce(l.frame_key,'-')||' '||coalesce(l.patron_frame_key,'-')||' '||coalesce(a.medal_key,'-') from public.multiplayer_medal_loadouts l left join public.multiplayer_medal_awards a on a.id=l.award_id where l.user_id='${IDS.me}'`) + ' | ' + sql(`select coalesce(multiplayer_bio,'-')||' | '||coalesce(multiplayer_theme,'-') from public.profiles where id='${IDS.me}'`)
    await p.goto(APP + '/multi/profile', { waitUntil: 'load' }); await sleep(7000); await mark('my-profile', { full: true })
    await p.goto(APP + '/medals', { waitUntil: 'load' }); await sleep(7000); await mark('medals-editor', { full: true })
    const save = async (label) => { const btn = p.locator('footer.club-savebar button.green'); if (await btn.isEnabled().catch(() => false)) { await btn.click(); await sleep(4000) } else L('SAVE disabled at', label); await mark(label, { full: true }); L('db', label, loadout()) }
    const pickIn = async (fs, re) => { const btn = p.locator(`#${fs} button`).filter({ hasText: re }).first(); if (await btn.isVisible().catch(() => false)) { await btn.click(); await sleep(800); return true } L('NOT FOUND', fs, String(re)); return false }
    await pickIn('club-frame', /royal aurora/i); await save('patron-frame-no-medal')
    await vmark('visitor-patron-frame-no-medal', '/u/qa2324-me')
    await pickIn('club-medal', /classic era champion/i); await save('patron-frame-with-medal')
    await vmark('visitor-patron-frame-with-medal', '/u/qa2324-me')
    await pickIn('club-frame', /classic era champion/i); await save('medal-as-frame')
    await pickIn('club-frame', /^\s*\S*\s*member\s*$/i) || await pickIn('club-frame', /member/i); await save('member-frame')
    await vmark('visitor-member-frame', '/u/qa2324-me')
    await p.locator('#club-identity textarea').fill('QA 2309 bio ' + VARIANT + ' ' + SHELL).catch((e) => L('bio', e.message.slice(0, 80)))
    await pickIn('club-theme', /midnight/i); await save('bio-and-theme')
    await vmark('visitor-bio-theme', '/u/qa2324-me')
    await p.goto(APP + '/u/qa2324-rival', { waitUntil: 'load' }); await sleep(6000); await mark('public-by-slug-rival', { full: true })
    await p.goto(APP + '/u/' + userKey('rival'), { waitUntil: 'load' }); await sleep(6000); await mark('public-by-userkey-rival', { full: true })
    await p.goto(APP + '/u/qa2324-nobody', { waitUntil: 'load' }); await sleep(5000); await mark('public-unknown-slug')
    await v.ctx.close().catch(() => {})
  } else if (SC === 'leagues') {
    resetMe()
    d = await device(b, SC, { session: me, video: true }); p = d.page; calls = rpcLog(p)
    await p.goto(APP + '/ligas', { waitUntil: 'load' }); await sleep(6000); await mark('my-leagues-empty', { full: true })
    const name = `QA League ${VARIANT} ${SHELL}`
    await p.getByLabel(/league name/i).first().fill(name).catch((e) => L('name fill', e.message.slice(0, 80)))
    await p.getByRole('button', { name: /create league/i }).last().click().catch((e) => L('create click', e.message.slice(0, 80)))
    await sleep(4000); await mark('after-create', { full: true })
    const key = sql(`select key from public.multiplayer_leagues where owner_id='${IDS.me}' order by created_at desc limit 1`)
    L('league key', key)
    // Rival joins so the standings have two rows.
    if (key) sql(`insert into public.multiplayer_league_members (league_id, user_id, role) select id, '${IDS.rival}', 'member' from public.multiplayer_leagues where key='${key}' on conflict do nothing;`)
    await p.goto(APP + '/ligas', { waitUntil: 'load' }); await sleep(5000); await mark('my-leagues-one', { full: true })
    await p.goto(APP + '/liga/' + key, { waitUntil: 'load' }); await sleep(6000); await mark('league-owner-view', { full: true })
    const lists = await tablists(p)
    for (const l of lists) for (let i = 0; i < l.tabs.length; i++) { await clickTab(p, l.label, i); await sleep(2500); await mark(`league/${l.tabs[i].slice(0, 18)}`) }
    // Same public page for a visitor (no session).
    const v = await device(b, 'visitor', { video: false }); const vp = v.page
    await vp.goto(APP + '/liga/' + key, { waitUntil: 'load' }); await sleep(6000)
    marks.push({ step: 'league-visitor', text: await mainText(vp), pageerror: v.net.pageerror, console: v.net.console })
    await vp.screenshot({ path: `${OUT}/90-league-visitor.png`, fullPage: true })
    await vp.goto(APP + '/liga/ZZZZZZZZ', { waitUntil: 'load' }); await sleep(5000)
    marks.push({ step: 'league-unknown-key', text: await mainText(vp), pageerror: v.net.pageerror })
    await vp.screenshot({ path: `${OUT}/91-league-unknown.png` })
  } else if (SC === 'daily-home') {
    d = await device(b, SC, { session: me, video: true }); p = d.page; calls = rpcLog(p)
    await p.goto(APP + '/', { waitUntil: 'load' }); await sleep(8000); await mark('home', { full: true })
  } else if (SC.startsWith('probe-')) {
    // probe-<h2h|season>-<nullsonly|prependnull>: one board, one body shape, both builds.
    // #2324: boards h2h|season|medals|passport; kinds nullsonly|mixed|prependnull|partialmix.
    const [, board, kind] = SC.split('-')
    const fn = { h2h: 'multiplayer_head_to_head', season: 'multiplayer_season_ranking', medals: 'multiplayer_my_medals', passport: 'multiplayer_passport_status' }[board]
    const PARTIAL = { rank: 1, user_id: null, display_name: 'Row with nulls' }
    d = await device(b, SC, { session: me, video: false }); p = d.page; calls = rpcLog(p)
    await d.ctx.route(new RegExp('/rest/v1/rpc/' + fn + '(\\?|$)'), async (route) => {
      fixtureHits.push(fn)
      if (kind === 'nullsonly') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([PARTIAL]) })
      if (kind === 'mixed') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(JUNK_LIST) })
      const r = await route.fetch(); const real = await r.json().catch(() => []); const rows = Array.isArray(real) ? real : []
      L('probe real rows', fn, rows.length)
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(kind === 'partialmix' ? [...rows, PARTIAL] : [null, ...rows]) })
    })
    if (board === 'medals') {
      resetMe()
      await p.goto(APP + '/multi/profile', { waitUntil: 'load' }); await sleep(7000); await mark('my-profile', { full: true })
      await p.goto(APP + '/medals', { waitUntil: 'load' }); await sleep(6000); await mark('medals-screen', { full: true })
      const fs = p.locator('#club-frame, #club-medal'); if (await fs.count()) { await fs.first().scrollIntoViewIfNeeded().catch(() => {}); await sleep(800); await mark('medals-fieldset') }
      throw new Error('probe-done')
    }
    if (board === 'passport') { await p.goto(APP + '/passaporte', { waitUntil: 'load' }); await sleep(7000); await mark('passport', { full: true }); throw new Error('probe-done') }
    await p.goto(APP + '/ranking', { waitUntil: 'load' }); await sleep(6000)
    const pick = async (re) => { for (const l of await tablists(p)) { const i = l.tabs.findIndex((t) => re.test(t)); if (i >= 0) { await clickTab(p, l.label, i); await sleep(3000); return true } } L('tab not found', String(re)); return false }
    await pick(/multiplayer/i)
    await pick(board === 'h2h' ? /head-to-head/i : /^season$/i)
    if (board === 'season') await pick(/^current$/i)
    else await pick(/^overall$/i)
    await mark('board', { full: true })
  } else if (SC.startsWith('malformed-')) {
    // malformed-<surface>-<list|object|string>
    const [, surface, kind] = SC.split('-')
    const map = Object.fromEntries(MALFORMED[surface].map((fn) => [fn, badBody(kind)]))
    if (surface === 'daily' && kind === 'string') map.daily_challenge_attempts_used = '3'
    d = await device(b, SC, { session: me, video: false }); p = d.page; calls = rpcLog(p)
    await faults(d.ctx, map, fixtureHits)
    const path = { ranking: '/ranking', passport: '/passaporte', medals: '/multi/profile', leagues: '/ligas', profile: '/u/qa2324-rival', daily: '/' }[surface]
    await p.goto(APP + path, { waitUntil: 'load' }); await sleep(7000); await mark(surface + '-landing', { full: true })
    if (surface === 'ranking') await walk('', [], 0)
    if (surface === 'profile') { await p.goto(APP + '/u/' + userKey('rival'), { waitUntil: 'load' }); await sleep(5000); await mark('by-user-key'); await p.goto(APP + '/multi/profile', { waitUntil: 'load' }); await sleep(5000); await mark('my-profile') }
    if (surface === 'leagues') { await p.goto(APP + '/liga/ABCDEFGH', { waitUntil: 'load' }); await sleep(5000); await mark('league-page') }
    if (surface === 'medals') { await p.goto(APP + '/medals', { waitUntil: 'load' }); await sleep(5000); await mark('medals-screen') }
  }
} catch (e) { L('SCENARIO ERROR', String(e).slice(0, 400)) } finally {
  writeFileSync(`${OUT}/marks.json`, JSON.stringify({ variant: VARIANT, shell: SHELL, scenario: SC, fixtureHits: fixtureHits.length, marks }, null, 1))
  await d?.ctx.close().catch(() => {}); await b.close()
  L('done', SC, marks.length)
}
