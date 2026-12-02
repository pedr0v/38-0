import { describe, expect, it, vi } from 'vitest'

import { wooviCorrelationId } from '../supabase/functions/_shared/woovi'
import { processWooviPayment } from '../supabase/functions/_shared/wooviBilling'

// One paid Pix is one payment (t_8359e8e2). Before, the paid checkout approved EVERY open row of its
// correlation: the claim (`attempt:`), and the status reads recorded while the QR was pending
// (`event:`, no payment id, no amount). Each Pix then read as two or three approved payments.

const userId = '00000000-0000-4000-8000-000000000011'
const attemptId = '00000000-0000-4000-8000-000000000012'
const correlationID = wooviCorrelationId(userId, attemptId)
const otherCorrelation = wooviCorrelationId(userId, '00000000-0000-4000-8000-000000000013')

type Row = Record<string, unknown>

/** billing_attempts as rows, with the filters processWooviPayment uses (eq, in, maybeSingle, upsert). */
function attemptsTable(rows: Row[], options: { failClaimUpdate?: boolean } = {}) {
  const matches = (row: Row, filters: Array<(row: Row) => boolean>) => filters.every((filter) => filter(row))
  const updates: Array<{ patch: Row; filters: string[]; changed: number }> = []
  const select = () => {
    const filters: Array<(row: Row) => boolean> = []
    const query = {
      eq: (column: string, value: unknown) => { filters.push((row) => row[column] === value); return query },
      in: (column: string, values: readonly unknown[]) => { filters.push((row) => values.includes(row[column])); return query },
      order: () => query,
      limit: () => query,
      maybeSingle: async () => ({ data: rows.find((row) => matches(row, filters)) ?? null, error: null }),
      then: (resolve: (value: { data: Row[]; error: null }) => unknown) =>
        Promise.resolve({ data: rows.filter((row) => matches(row, filters)), error: null }).then(resolve),
    }
    return query
  }
  const update = (patch: Row) => {
    const filters: Array<(row: Row) => boolean> = []
    const described: string[] = []
    const mutation = {
      eq: (column: string, value: unknown) => {
        filters.push((row) => row[column] === value)
        described.push(`${column}=${String(value)}`)
        return mutation
      },
      in: (column: string, values: readonly unknown[]) => {
        filters.push((row) => values.includes(row[column]))
        described.push(`${column} in ${values.join(',')}`)
        return mutation
      },
      then: (resolve: (value: { error: { code: string } | null }) => unknown) => {
        const claimUpdate = described.some((filter) => filter.startsWith('attempt_key=attempt:'))
        if (options.failClaimUpdate && claimUpdate) {
          return Promise.resolve({ error: { code: '57014' } }).then(resolve)
        }
        let changed = 0
        for (const row of rows) {
          if (!matches(row, filters)) continue
          Object.assign(row, patch)
          changed += 1
        }
        updates.push({ patch, filters: described, changed })
        return Promise.resolve({ error: null }).then(resolve)
      },
    }
    return mutation
  }
  const upsert = async (row: Row) => {
    const existing = rows.find((current) => current.provider === row.provider && current.attempt_key === row.attempt_key)
    if (existing) Object.assign(existing, row)
    else rows.push({ ...row })
    return { error: null }
  }
  const rpc = vi.fn(async (name: string) => ({ data: name === 'grant_billing_entitlement' ? true : null, error: null }))
  const db = { from: () => ({ select, update, upsert, insert: upsert }), rpc }
  return { db: db as never, rows, updates, rpc }
}

function checkoutRows(): Row[] {
  return [
    // The claim woovi-checkout wrote; the charge id was saved on it once Woovi created the charge.
    {
      provider: 'woovi', attempt_key: `attempt:${correlationID}`, status: 'started', user_id: userId,
      checkout_id: correlationID, payment_id: 'charge_1', plan: 'pix', amount: 12, email: 'member@example.com',
    },
    // A status poll while the QR was pending (woovi-status -> recordNonGrant).
    {
      provider: 'woovi', attempt_key: 'event:WOOVI:CHARGE_STATUS:poll-1', status: 'started', user_id: userId,
      checkout_id: correlationID, plan: 'pix', provider_status: 'ACTIVE', event_type: 'WOOVI:CHARGE_STATUS',
    },
    // A status poll that failed: its reason stays as evidence.
    {
      provider: 'woovi', attempt_key: 'event:WOOVI:CHARGE_STATUS:poll-2', status: 'error', user_id: userId,
      checkout_id: correlationID, plan: 'pix', error: 'woovi-status-read-failed', event_type: 'WOOVI:CHARGE_STATUS',
    },
    // Another checkout of the same player, still open: untouched.
    {
      provider: 'woovi', attempt_key: `attempt:${otherCorrelation}`, status: 'started', user_id: userId,
      checkout_id: otherCorrelation, plan: 'pix', amount: 12,
    },
  ]
}

function paidCharge(globalID = 'charge_1'): Row {
  return {
    event: 'OPENPIX:CHARGE_COMPLETED',
    charge: { status: 'COMPLETED', value: 1200, correlationID, globalID, paidAt: '2026-11-04T00:39:24Z' },
  }
}

const byKey = (rows: Row[]) => Object.fromEntries(rows.map((row) => [row.attempt_key as string, row.status]))

/** What a metric that counts approved rows with an amount sees for this checkout. */
const approvedWithAmount = (rows: Row[]) => rows.filter((row) =>
  row.checkout_id === correlationID && row.status === 'approved' && row.amount != null)

describe('a paid Woovi Pix leaves one payment on record', () => {
  it('approves the claim and the payment row, and closes the status reads as ignored', async () => {
    const table = attemptsTable(checkoutRows())
    await expect(processWooviPayment(table.db, paidCharge())).resolves.toMatchObject({ state: 'paid', userId })

    expect(byKey(table.rows)).toEqual({
      [`attempt:${correlationID}`]: 'approved',
      'event:WOOVI:CHARGE_STATUS:poll-1': 'ignored',
      'event:WOOVI:CHARGE_STATUS:poll-2': 'error',
      [`attempt:${otherCorrelation}`]: 'started',
      'payment:charge_1': 'approved',
    })
    const failedPoll = table.rows.find((row) => row.attempt_key === 'event:WOOVI:CHARGE_STATUS:poll-2')!
    expect(failedPoll.error).toBe('woovi-status-read-failed')
    // The rows with an amount are the claim and its payment, with ONE charge id between them.
    const priced = approvedWithAmount(table.rows)
    expect(priced.map((row) => row.attempt_key).sort()).toEqual([`attempt:${correlationID}`, 'payment:charge_1'])
    expect(new Set(priced.map((row) => row.payment_id))).toEqual(new Set(['charge_1']))
    // No row without a payment id is approved.
    expect(table.rows.filter((row) => row.status === 'approved' && !row.payment_id)).toEqual([])
  })

  it('approves a claim left in error by a failed poll (0178 open-claim rule)', async () => {
    const rows = checkoutRows()
    rows[0].status = 'error'
    const table = attemptsTable(rows)
    await processWooviPayment(table.db, paidCharge())
    expect(byKey(table.rows)[`attempt:${correlationID}`]).toBe('approved')
    expect(byKey(table.rows)['event:WOOVI:CHARGE_STATUS:poll-1']).toBe('ignored')
  })

  it('stays the same when the webhook, the status poll and the reconcile replay the payment', async () => {
    const table = attemptsTable(checkoutRows())
    await processWooviPayment(table.db, paidCharge())
    const once = structuredClone(table.rows)
    await processWooviPayment(table.db, paidCharge())
    await processWooviPayment(table.db, paidCharge())
    const strip = (rows: Row[]) => rows.map((row) => ({ ...row, updated_at: undefined }))
    expect(strip(table.rows)).toEqual(strip(once))
    expect(approvedWithAmount(table.rows)).toHaveLength(2)
  })

  it('never closes the claim as ignored when its own update fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const table = attemptsTable(checkoutRows(), { failClaimUpdate: true })
      await processWooviPayment(table.db, paidCharge())
      // The grant landed (fail-open), the claim stays open for the next replay, and nothing was closed.
      expect(table.rpc.mock.calls.some((call) => call[0] === 'grant_billing_entitlement')).toBe(true)
      expect(byKey(table.rows)[`attempt:${correlationID}`]).toBe('started')
      expect(byKey(table.rows)['event:WOOVI:CHARGE_STATUS:poll-1']).toBe('started')
      expect(table.updates.some((update) => update.patch.status === 'ignored')).toBe(false)
      expect(warn).toHaveBeenCalledWith('[woovi] paid checkout audit update failed', '57014')
    } finally {
      warn.mockRestore()
    }
  })

  it('touches only the rows of the paid checkout', async () => {
    const table = attemptsTable(checkoutRows())
    await processWooviPayment(table.db, paidCharge())
    for (const update of table.updates) {
      expect(update.filters).toContain('provider=woovi')
      expect(update.filters).toContain(`checkout_id=${correlationID}`)
    }
    const approving = table.updates.filter((update) => update.patch.status === 'approved')
    expect(approving.length).toBeGreaterThan(0)
    for (const update of approving) expect(update.filters).toContain(`attempt_key=attempt:${correlationID}`)
  })
})
