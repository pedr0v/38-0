// @vitest-environment jsdom
import './dom-setup'
import { beforeEach, expect, it, vi } from 'vitest'

beforeEach(() => { localStorage.clear(); vi.resetModules() })

it('resumes the same gift but never reuses its PIX for another recipient', async () => {
  const { getOrCreateWooviAttempt, clearWooviAttempt } = await import('../src/wooviAttempt')
  const review = getOrCreateWooviAttempt('payer', 'gift-pix', 'app-review')
  const sh3ik = getOrCreateWooviAttempt('payer', 'gift-pix', 'sh3ik')
  expect(sh3ik).not.toBe(review)
  expect(getOrCreateWooviAttempt('payer', 'gift-pix', ' SH3IK ')).toBe(sh3ik)
  clearWooviAttempt(sh3ik)
  expect(getOrCreateWooviAttempt('payer', 'gift-pix', 'sh3ik')).not.toBe(sh3ik)
  expect(getOrCreateWooviAttempt('payer', 'gift-pix', 'app-review')).toBe(review)
})

it('ignores legacy gift references while keeping ordinary PIX resumption', async () => {
  const old = '00000000-0000-4000-8000-000000000001'
  localStorage.setItem('38-0:woovi-attempt:payer:gift-pix', old)
  localStorage.setItem('38-0:woovi-attempt:payer:pix', old)
  const { getOrCreateWooviAttempt } = await import('../src/wooviAttempt')
  expect(getOrCreateWooviAttempt('payer', 'gift-pix', 'sh3ik')).not.toBe(old)
  expect(getOrCreateWooviAttempt('payer', 'pix')).toBe(old)
})

it('gives the place of an attempt that ended to the code that replaces it', async () => {
  const { getOrCreateWooviAttempt, clearWooviAttempt, replaceWooviAttempt } = await import('../src/wooviAttempt')
  const stored = '38-0:woovi-attempt:payer:pix'
  const ended = getOrCreateWooviAttempt('payer', 'pix')
  const other = getOrCreateWooviAttempt('payer', 'lifetime-member')
  clearWooviAttempt(ended)
  expect(localStorage.getItem(stored)).toBeNull()

  const next = '00000000-0000-4000-8000-000000000002'
  replaceWooviAttempt(ended, next)
  expect(localStorage.getItem(stored)).toBe(next)
  expect(getOrCreateWooviAttempt('payer', 'pix')).toBe(next)
  expect(getOrCreateWooviAttempt('payer', 'lifetime-member')).toBe(other)

  // Once only: the place now belongs to the new attempt, which can end and be replaced in turn.
  clearWooviAttempt(next)
  replaceWooviAttempt(ended, '00000000-0000-4000-8000-000000000003')
  expect(localStorage.getItem(stored)).toBeNull()
  replaceWooviAttempt(next, '00000000-0000-4000-8000-000000000004')
  expect(getOrCreateWooviAttempt('payer', 'pix')).toBe('00000000-0000-4000-8000-000000000004')
})

it('leaves the place alone when another attempt took it after the old one ended', async () => {
  const { getOrCreateWooviAttempt, clearWooviAttempt, replaceWooviAttempt } = await import('../src/wooviAttempt')
  const ended = getOrCreateWooviAttempt('payer', 'pix')
  clearWooviAttempt(ended)
  const reopened = getOrCreateWooviAttempt('payer', 'pix')
  expect(reopened).not.toBe(ended)

  replaceWooviAttempt(ended, '00000000-0000-4000-8000-000000000002')
  expect(getOrCreateWooviAttempt('payer', 'pix')).toBe(reopened)
})

it('keeps the replacement in memory when the browser has no storage', async () => {
  const { getOrCreateWooviAttempt, clearWooviAttempt, replaceWooviAttempt } = await import('../src/wooviAttempt')
  const blocked = () => { throw new Error('storage-blocked') }
  const spies = [
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(blocked),
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked),
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(blocked),
  ]
  try {
    const ended = getOrCreateWooviAttempt('payer', 'pix')
    clearWooviAttempt(ended)
    const next = '00000000-0000-4000-8000-000000000002'
    replaceWooviAttempt(ended, next)
    expect(getOrCreateWooviAttempt('payer', 'pix')).toBe(next)
  } finally {
    for (const spy of spies) spy.mockRestore()
  }
})
