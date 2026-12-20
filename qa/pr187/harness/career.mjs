// Career UI helpers (PR #187 card 2290).
import { sleep, L, txt, btns } from './lib.mjs'
export async function createClub(p, mgr = 'Ana QA', club = 'QA Club') {
  await p.getByPlaceholder('What should we call you?').fill(mgr); await p.getByPlaceholder('Enter your club name').fill(club)
  await p.getByRole('button', { name: /sign contract/i }).click()
  await p.getByRole('button', { name: /draft squad/i }).waitFor({ timeout: 30000 })
}
export async function draftAll(p, n = 22) {
  for (let i = 0; i < n; i++) {
    await p.locator('.career-draft-card').first().waitFor({ timeout: 30000 })
    const before = await p.evaluate(() => {
      const kick = (document.querySelector('.career-draft-head')?.textContent || '') + (document.querySelector('.career-draft-bars')?.textContent || '')
      const cards = [...document.querySelectorAll('.career-draft-card')]
      let best = null, bw = Infinity
      for (const c of cards) { const m = c.textContent.match(/Wage\/mo\s*R\$([\d,.]+)/i); const w = m ? +m[1].replace(/[,.]/g, '') : 1e12; if (w < bw) { bw = w; best = c } }
      const btn = best && [...best.querySelectorAll('button')].find((x) => /draft to squad/i.test(x.textContent)); if (btn) btn.click()
      return kick
    })
    for (let w = 0; w < 60; w++) { await sleep(100); const now = await p.evaluate(() => (document.querySelector('.career-draft-head')?.textContent || 'gone') + (document.querySelector('.career-draft-bars')?.textContent || '')); if (now !== before) break }
  }
}
export async function dump(p, tag) { L(tag, 'url', p.url().replace(/^https?:\/\/[^/]+/, '')); L(tag, 'text', (await txt(p)).slice(0, 600)); L(tag, 'btns', (await btns(p)).filter((x) => !/^A:(About|Terms|Privacy|X ·|Discord)/.test(x)).slice(0, 40)) }
