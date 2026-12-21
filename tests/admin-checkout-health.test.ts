import { expect, it } from 'vitest'
import { adminCheckoutAttempts } from '../supabase/functions/_shared/adminPayments'
import { checkoutHealth } from '../supabase/functions/_shared/adminCheckoutHealth'

const now = Date.parse('2026-01-03T00:00:00Z')
const opened = (id: string) => ({ provider: 'asaas', userId: 'one', checkoutId: id, attemptKey: `checkout:${id}`,
  plan: 'card', status: 'started', createdAt: '2026-01-01T00:00:00Z' })

it('counts distinct checkouts opened within 48 hours, including the boundary, by method', () => {
  const attempts = [opened('a'), opened('a'), opened('b'),
    { ...opened('old'), createdAt: '2025-12-31T23:59:59Z', updatedAt: '2026-01-02T23:00:00Z' },
    { ...opened('future'), createdAt: '2026-01-03T00:00:01Z' }, { ...opened('bad'), createdAt: null },
    { ...opened('pix'), provider: 'woovi', plan: 'pix', attemptKey: 'attempt:pix' },
    { ...opened('a'), attemptKey: 'trial:s', status: 'ignored', eventType: 'TRIAL_STARTED' },
    { ...opened('b'), attemptKey: 'trial:t', status: 'ignored', eventType: 'TRIAL_REFUSED' },
    { ...opened('b'), attemptKey: 'trial:u', userId: 'other', eventType: 'TRIAL_STARTED' },
    { ...opened('renewal'), attemptKey: 'payment:r', status: 'approved' }]
  const checkouts = adminCheckoutAttempts(attempts, [{ provider: 'woovi', checkoutId: 'pix', userId: 'one' }])
  expect(checkoutHealth(checkouts, attempts, now)).toMatchObject({
    card: { opened: 2, completed: 1, alert: false }, pix: { opened: 1, completed: 1, alert: false },
    store: { opened: 0, completed: 0, alert: false }, unknown: { opened: 0, completed: 0, alert: false },
  })
})

it('warns only when five or more checkouts of one method have no completion', () => {
  const rows = Array.from({ length: 5 }, (_, index) => opened(String(index)))
  expect(checkoutHealth(rows.slice(1), [], now).card.alert).toBe(false)
  expect(checkoutHealth(rows, [], now).card.alert).toBe(true)
  rows[0].status = 'approved'
  expect(checkoutHealth(rows, [], now).card).toEqual({ opened: 5, completed: 1, alert: false })
})

it('matches completions and deduplicates checkouts within the same account', () => {
  const rows = ['a', 'b', 'c', 'd', 'e'].map(opened)
  const payment = { ...opened('a'), attemptKey: 'payment:p', status: 'approved' }
  const other = { ...payment, userId: 'two' }
  expect(checkoutHealth(adminCheckoutAttempts(rows, [other]), rows, now).card)
    .toEqual({ opened: 5, completed: 0, alert: true })
  expect(checkoutHealth(adminCheckoutAttempts(rows, [payment]), rows, now).card)
    .toEqual({ opened: 5, completed: 1, alert: false })
  const both = [...rows, { ...opened('a'), userId: 'two' }]
  expect(checkoutHealth(adminCheckoutAttempts(both, [other]), both, now).card)
    .toEqual({ opened: 6, completed: 1, alert: false })
})
