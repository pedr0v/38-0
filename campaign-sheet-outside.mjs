// Usage: PW_FROM=<dir with playwright> node campaign-sheet-outside-2548.mjs <baseUrl> <outDir> <label>
// Opens the Home campaign sheet ("Ficha da campanha") from the World Cup chip with the keyboard,
// then clicks (1366) or taps (390) beside the sheet, and reports where the focus is.
import { createRequire } from 'node:module'
const require = createRequire(process.env.PW_FROM + '/')
const { chromium } = require('playwright')
const [base, out, label] = process.argv.slice(2)
const viewports = [
  { id: '1366', width: 1366, height: 800, touch: false },
  { id: '390', width: 390, height: 844, touch: true },
]
const results = []
const browser = await chromium.launch(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : {})
for (const vp of viewports) {
  const ctx = await browser.newContext({
    viewport: { width: vp.width, height: vp.height },
    hasTouch: vp.touch, isMobile: vp.touch,
    recordVideo: { dir: out, size: { width: vp.width, height: vp.height } },
  })
  await ctx.addInitScript(() => {
    localStorage.setItem('38-0:flags:override:v1', JSON.stringify({ desktop_shell: false, mobile_web_shell: false }))
    localStorage.setItem('38-0:onboarding:v1', JSON.stringify({ v: 1, stage: 'done', at: Date.now() }))
  })
  const page = await ctx.newPage()
  page.setDefaultTimeout(180000)
  await page.goto(base, { waitUntil: 'load' })
  const chip = page.locator('[data-competition="copa-do-mundo"]').first()
  await chip.waitFor()
  await chip.scrollIntoViewIfNeeded()
  await page.evaluate(() => {
    const tag = document.createElement('div')
    tag.id = 'focus-tag'
    tag.style.cssText = 'position:fixed;left:8px;top:8px;z-index:2147483647;background:#000c;color:#fff;font:14px monospace;padding:6px 10px;border-radius:6px;pointer-events:none'
    document.documentElement.appendChild(tag)
    const show = () => {
      const a = document.activeElement
      tag.textContent = 'activeElement: ' + (a === document.body ? 'BODY' : a.tagName.toLowerCase() + (a.className ? '.' + String(a.className).split(' ')[0] : '') + (a.textContent && a.textContent.length < 20 ? ' "' + a.textContent.trim() + '"' : ''))
    }
    document.addEventListener('focusin', show, true); document.addEventListener('focusout', () => setTimeout(show), true); setInterval(show, 100); show()
  })
  await chip.focus()
  await page.keyboard.press('Enter')
  const sheet = page.locator('section.home-config-sheet[role="dialog"]')
  await sheet.waitFor()
  await page.waitForTimeout(900)
  const before = await page.evaluate(() => document.activeElement?.textContent?.trim() ?? null)
  const point = await sheet.evaluate((node) => {
    const r = node.getBoundingClientRect()
    if (r.top > 40) return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top / 2) }
    return { x: Math.max(10, Math.round(r.left / 2)), y: Math.round(r.top + r.height / 2) }
  })
  await page.waitForTimeout(400)
  if (vp.touch) await page.touchscreen.tap(point.x, point.y)
  else await page.mouse.click(point.x, point.y)
  await page.waitForTimeout(900)
  const after = await page.evaluate(() => {
    const a = document.activeElement
    const s = document.querySelector('section.home-config-sheet[role="dialog"]')
    return { open: !!s, body: a === document.body, inSheet: !!s && s.contains(a), text: a === document.body ? 'BODY' : (a?.textContent?.trim().slice(0, 30) ?? null) }
  })
  await page.screenshot({ path: `${out}/${label}-campaign-sheet-${vp.id}.png` })
  // Typing after the press still lands in the sheet: Escape closes it only when the focus is inside.
  await page.waitForTimeout(500)
  results.push({ viewport: vp.id, focusBefore: before, point, ...after })
  await page.close()
  await ctx.close()
}
await browser.close()
console.log(JSON.stringify(results, null, 2))
