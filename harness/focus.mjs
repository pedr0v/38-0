import { sleep } from './lib.mjs'
// Describes document.activeElement relative to a container selector.
export const fx = (page, sel) => page.evaluate((sel) => {
  const a = document.activeElement
  const d = (e) => e ? (e.tagName.toLowerCase() + (e.className && typeof e.className === 'string' ? '.' + e.className.trim().split(/\s+/).slice(0, 2).join('.') : '') + '|' + (e.getAttribute('aria-label') || e.getAttribute('placeholder') || e.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 28)) : 'null'
  const c = sel ? document.querySelector(sel) : null
  return { el: d(a), hid: !!(a && a.closest && a.closest("[hidden]")), body: a === document.body || !a, inside: !!(c && c.contains(a)), inert: !!(a && a.closest && a.closest('[inert]')), open: !!c }
}, sel)
export async function walk(page, sel, key, n, log, tag) {
  const seq = []
  for (let i = 0; i < n; i++) { await page.keyboard.press(key); await sleep(120); const f = await fx(page, sel); seq.push(f); log.push({ tag, key, i, ...f }) }
  const leaks = seq.filter((f) => !f.inside || f.inert || f.hid)
  return { visited: [...new Set(seq.map((f) => f.el))], leaks: leaks.map((f) => f.el + (f.hid ? ' [hidden]' : '') + (f.inert ? ' [inert]' : '') + (f.body ? ' [body]' : '')), ok: leaks.length === 0 }
}
export const ring = (page) => page.evaluate(() => { const a = document.activeElement; if (!a || a === document.body) return null; const s = getComputedStyle(a); return { el: a.tagName + '.' + String(a.className).slice(0, 30), focusVisible: a.matches(':focus-visible'), outline: s.outlineStyle + ' ' + s.outlineWidth + ' ' + s.outlineColor, shadow: s.boxShadow.slice(0, 60) } })
