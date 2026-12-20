// Extra helpers for #2309: seeded accounts, SQL resets, RPC faults and generic walkers. Local stack only.
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { SB, L, sleep, OUT } from './lib.mjs'
const env = Object.fromEntries(readFileSync('/Volumes/SSD/qa-aistudio-2324/run/sb.env', 'utf8').trim().split('\n').map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, '')] }))
export const IDS = JSON.parse(readFileSync('/Volumes/SSD/qa-aistudio-2324/run/ids.json', 'utf8'))
export async function seeded(name) {
  const r = await fetch(SB + '/auth/v1/token?grant_type=password', { method: 'POST', headers: { apikey: env.ANON_KEY, 'content-type': 'application/json' }, body: JSON.stringify({ email: `${name}@qa2324.example.com`, password: `qa-${name}-local-only-2309` }) })
  const s = await r.json(); if (!s.access_token) throw new Error('sign-in failed ' + r.status)
  return s
}
export function sql(text) {
  return execFileSync('docker', ['exec', '-i', 'supabase_db_qa-aistudio-2324', 'psql', '-U', 'postgres', '-d', 'postgres', '-At', '-v', 'ON_ERROR_STOP=1'], { input: text, env: { ...process.env, DOCKER_HOST: 'unix:///Users/villaca/.colima/default/docker.sock' } }).toString().trim()
}
export const userKey = (name) => sql(`select user_key from public.profiles where id='${IDS[name]}'`)
// faults: { rpcName: body } — answers that RPC with this JSON body (status 200), on both builds alike.
export async function faults(ctx, map, log) {
  for (const [fn, body] of Object.entries(map)) {
    await ctx.route(new RegExp('/rest/v1/rpc/' + fn + '(\\?|$)'), (route) => { log && log.push(fn); return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) }) })
  }
}
// Every RPC call: name -> count, plus the status of the answer.
export function rpcLog(page) {
  const calls = []
  page.on('response', (r) => { const m = r.url().match(/\/rest\/v1\/rpc\/([a-z0-9_]+)/); if (m) calls.push(`${m[1]} ${r.status()}`) })
  page.on('requestfailed', (r) => { const m = r.url().match(/\/rest\/v1\/rpc\/([a-z0-9_]+)/); if (m) calls.push(`${m[1]} FAILED`) })
  return calls
}
export const mainText = (p) => p.evaluate(() => (document.querySelector('main') || document.body).innerText.replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim()).catch(() => '')
export async function tablists(p) {
  return p.evaluate(() => [...document.querySelectorAll('[role=tablist]')].filter((e) => e.offsetParent).map((e) => ({ label: e.getAttribute('aria-label') || '', tabs: [...e.querySelectorAll('[role=tab]')].filter((t) => t.offsetParent).map((t) => (t.innerText || t.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim()) })))
}
export async function clickTab(p, listLabel, i) {
  const list = p.locator(`[role=tablist][aria-label="${listLabel.replace(/"/g, '\\"')}"]`).first()
  const tab = list.locator('[role=tab]').nth(i)
  await tab.scrollIntoViewIfNeeded().catch(() => {})
  await tab.click({ timeout: 5000 }).catch((e) => L('tab click fail', listLabel, i, e.message.slice(0, 80)))
}
