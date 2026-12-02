// One open Pix charge per account and plan, on the server (woovi-checkout + `settleOpenPixCharge`).
// The real entrypoint runs in `pixWorld()` (tests/woovi-pix-world.ts).
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BillingDbClient } from '../supabase/functions/_shared/billing'
import { claimPrecedes, settleOpenPixCharge, wooviChargeEnded } from '../supabase/functions/_shared/promoCharges'
import { account, otherAccount, pixWorld as world, tabA, tabB, tabC, UUID, type Row } from './woovi-pix-world'

const quiet = () => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('one-off Pix: one open charge per account and plan', () => {
  it('sends a second browser back to the code the account already holds open, and that code is the same one', async () => {
    quiet()
    const w = world()
    const first = await w.open(tabA)
    expect(first).toMatchObject({ status: 200, body: { ok: true, attemptId: tabA, brCode: 'code-charge-1' } })

    // Another browser (or this one after its storage was cleared): a new attempt ID, same account and plan.
    const second = await w.open(tabB)
    expect(second).toEqual({ status: 409, body: { ok: false, error: 'woovi-active-checkout', resumeAttemptId: tabA } })
    // Nothing was created for it, and its claim is closed without counting as a purchase attempt.
    expect(w.create).toHaveBeenCalledTimes(1)
    expect(w.charges.size).toBe(1)
    expect(w.claimOf(tabB)).toMatchObject({ status: 'ignored', error: 'pix-duplicate', payment_id: null })
    expect(w.claimOf(tabA)).toMatchObject({ status: 'started', payment_id: 'charge-1' })
    // Woovi was asked about the open charge by its correlation ID, once.
    expect(w.fetchMock.mock.calls.map(([input]) => String(input)))
      .toEqual([`https://api.woovi.com/api/v1/charge/${encodeURIComponent(w.correlationOf(tabA))}`])

    // The page follows `resumeAttemptId` (src/components/WooviPixCheckout.tsx) and gets the same code.
    const resumed = await w.open(tabA)
    expect(resumed).toMatchObject({ status: 200, body: { ok: true, attemptId: tabA, brCode: 'code-charge-1' } })
    expect(w.charges.size).toBe(1)
    expect(w.rpc.mock.calls.filter(([name, args]) => name === 'upsert_woovi_reconcile_target' && args.p_state === 'pending')
      .map(([, args]) => args.p_correlation_id)).toEqual([w.correlationOf(tabA), w.correlationOf(tabA)])
  })

  it('keeps the abandoned-checkout e-mail of the account on the open charge when a duplicate claim closes', async () => {
    quiet()
    const w = world()
    await w.open(tabA)
    expect(w.reminderOf()).toBe(`attempt:${account}:${tabA}`)

    // The new attempt is on record for a moment, so the reminder moves to it. It closes as `ignored`,
    // which drops the reminder it held: the open charge must get it back.
    expect((await w.open(tabB)).body).toMatchObject({ resumeAttemptId: tabA })
    expect(w.claimOf(tabB)).toMatchObject({ status: 'ignored' })
    expect(w.reminderOf()).toBe(`attempt:${account}:${tabA}`)
    // Nothing in the open claim changed for it: the charge, the status and the last write are the same.
    const open = { ...w.claimOf(tabA)! }
    expect((await w.open(tabC)).body).toMatchObject({ resumeAttemptId: tabA })
    expect(w.reminderOf()).toBe(`attempt:${account}:${tabA}`)
    expect(w.claimOf(tabA)).toEqual(open)

    // A claim a failed status poll left in `error` holds the reminder the same way.
    Object.assign(w.claimOf(tabA)!, { status: 'error' })
    expect((await w.open('00000000-0000-4000-8000-0000000000dd')).body).toMatchObject({ resumeAttemptId: tabA })
    expect(w.reminderOf()).toBe(`attempt:${account}:${tabA}`)
    // Another account's reminder is its own.
    expect(w.reminderOf(otherAccount)).toBeNull()
  })

  it('moves the abandoned-checkout e-mail to the new charge once the open one expired', async () => {
    quiet()
    const w = world()
    await w.open(tabA)
    w.chargeOf(tabA)!.status = 'EXPIRED'
    expect((await w.open(tabB)).status).toBe(200)
    expect(w.reminderOf()).toBe(`attempt:${account}:${tabB}`)
  })

  it('opens a new charge once the open one expired, and marks the old claim as expired', async () => {
    quiet()
    const w = world()
    await w.open(tabA)
    w.chargeOf(tabA)!.status = 'EXPIRED'

    const second = await w.open(tabB)
    expect(second).toMatchObject({ status: 200, body: { ok: true, attemptId: tabB, brCode: 'code-charge-2' } })
    expect(w.claimOf(tabA)).toMatchObject({ status: 'canceled', error: 'pix-expired', payment_id: 'charge-1' })
    expect(w.claimOf(tabB)).toMatchObject({ status: 'started', payment_id: 'charge-2' })
    expect(w.payable().map((charge) => charge.globalID)).toEqual(['charge-2'])
    // The reconcile job stops asking about the charge that ended.
    expect(w.rpc).toHaveBeenCalledWith('upsert_woovi_reconcile_target', expect.objectContaining({
      p_correlation_id: w.correlationOf(tabA), p_state: 'canceled', p_error: 'pix-expired',
    }))

    // The browser that still holds the expired attempt asks again: it is sent to the open code.
    const stale = await w.open(tabA)
    expect(stale).toEqual({ status: 409, body: { ok: false, error: 'woovi-active-checkout', resumeAttemptId: tabB } })
    expect(w.create).toHaveBeenCalledTimes(2)
    expect(w.payable()).toHaveLength(1)
  })

  it('lets another plan of the same account open its own charge', async () => {
    quiet()
    const w = world()
    await w.open(tabA, 'pix')
    const patron = await w.open(tabB, 'patron-pix')
    expect(patron).toMatchObject({ status: 200, body: { ok: true, plan: 'patron-pix', attemptId: tabB, amountBrl: 36 } })
    expect(w.payable()).toHaveLength(2)
    expect(w.claimOf(tabA)).toMatchObject({ status: 'started', plan: 'pix' })
    // The check looked at the plan asked for only: Woovi was not asked about the other plan's charge.
    expect(w.fetchMock).not.toHaveBeenCalled()
  })

  it('keeps one charge when two browsers ask at the same moment and the first code is still being created', async () => {
    quiet()
    const w = world()
    w.hold()
    const first = w.open(tabA)
    await vi.waitFor(() => expect(w.create).toHaveBeenCalledTimes(1))
    expect(w.claimOf(tabA)).toMatchObject({ status: 'started', provider_status: 'CREATING' })

    // Woovi answers 404 for a charge it is still creating, which proves nothing: it is not asked.
    const second = await w.open(tabB)
    expect(second).toEqual({ status: 409, body: { ok: false, error: 'woovi-active-checkout', resumeAttemptId: tabA } })
    expect(w.fetchMock).not.toHaveBeenCalled()
    expect(w.create).toHaveBeenCalledTimes(1)

    w.release()
    expect(await first).toMatchObject({ status: 200, body: { ok: true, attemptId: tabA } })
    expect(w.payable()).toHaveLength(1)
  })

  it('keeps one charge when two new attempts put their claims on record before either looks: the later one gives way', async () => {
    quiet()
    const w = world()
    // Both claims are written, then both requests go on and look for the other.
    let waiting: Array<() => void> = []
    w.control.afterClaim = () => new Promise<void>((go) => {
      waiting.push(go)
      if (waiting.length === 2) { waiting.forEach((release) => release()); waiting = [] }
    })
    const [first, second] = await Promise.all([w.open(tabA), w.open(tabB)])
    expect(first).toMatchObject({ status: 200, body: { ok: true, attemptId: tabA } })
    expect(second).toEqual({ status: 409, body: { ok: false, error: 'woovi-active-checkout', resumeAttemptId: tabA } })
    expect(w.create).toHaveBeenCalledTimes(1)
    expect(w.payable()).toHaveLength(1)
    expect(w.claimOf(tabB)).toMatchObject({ status: 'ignored', error: 'pix-duplicate' })

    // A third attempt that arrives while both are open goes to the same code.
    w.control.afterClaim = null
    expect((await w.open(tabC)).body).toMatchObject({ error: 'woovi-active-checkout', resumeAttemptId: tabA })
    expect(w.payable()).toHaveLength(1)
  })

  it('keeps one charge when the later claim looked before the earlier one could be read, and went to Woovi', async () => {
    quiet()
    const w = world()
    // A's claim begins first (the earlier time) but is committed only after B looked for other claims.
    let commitA!: () => void
    w.control.beforeVisible = (key) => key.endsWith(tabA) ? new Promise<void>((go) => { commitA = go }) : undefined
    const first = w.open(tabA)
    await vi.waitFor(() => expect(commitA).toBeTypeOf('function'))
    w.hold()
    const second = w.open(tabB)
    // B saw no other claim and is creating its charge.
    await vi.waitFor(() => expect(w.create).toHaveBeenCalledTimes(1))
    commitA()
    // A is the earlier claim, so B would give way to it; but B is already at Woovi. A waits for what B does.
    await vi.waitFor(() => expect(w.claimOf(tabA)).toBeDefined())
    expect(Date.parse(String(w.claimOf(tabA)!.created_at))).toBeLessThan(Date.parse(String(w.claimOf(tabB)!.created_at)))
    w.release()
    expect(await second).toMatchObject({ status: 200, body: { ok: true, attemptId: tabB } })
    expect(await first).toEqual({ status: 409, body: { ok: false, error: 'woovi-active-checkout', resumeAttemptId: tabB } })
    expect(w.create).toHaveBeenCalledTimes(1)
    expect(w.payable()).toHaveLength(1)
    expect(w.claimOf(tabA)).toMatchObject({ status: 'ignored', error: 'pix-duplicate' })
  })

  it('opens nothing when a later claim neither closes nor shows a charge within the wait', async () => {
    quiet()
    const w = world()
    const now = Date.now()
    w.seed(tabA, { provider_status: 'CREATING', created_at: new Date(now - 20).toISOString(), updated_at: new Date(now - 20).toISOString() })
    w.seed(tabB, { provider_status: 'CREATING', created_at: new Date(now - 10).toISOString(), updated_at: new Date(now - 10).toISOString() })
    const decision = await settleOpenPixCharge(w.db as unknown as BillingDbClient, {
      userId: account, plan: 'pix', attemptKey: `attempt:${account}:${tabA}`, laterClaimWaitMs: 20,
    }, { wooviApiUrl: 'https://api.woovi.com', wooviAppId: 'test-only' })
    expect(decision).toEqual({ kind: 'resume', attemptKey: `attempt:${account}:${tabB}` })
    expect(w.fetchMock).not.toHaveBeenCalled()
  })

  it('sends a new attempt to a charge that was paid and not granted yet, so that page confirms the payment', async () => {
    quiet()
    const w = world()
    await w.open(tabA)
    w.chargeOf(tabA)!.status = 'COMPLETED'
    const second = await w.open(tabB)
    expect(second).toEqual({ status: 409, body: { ok: false, error: 'woovi-active-checkout', resumeAttemptId: tabA } })
    expect(w.charges.size).toBe(1)
    expect(w.claimOf(tabA)?.status).toBe('started')
  })

  it('counts a claim a failed status poll left in `error` as open: its code may still be payable', async () => {
    quiet()
    const w = world()
    await w.open(tabA)
    w.claimOf(tabA)!.status = 'error'
    expect((await w.open(tabB)).body).toEqual({ ok: false, error: 'woovi-active-checkout', resumeAttemptId: tabA })
    expect(w.charges.size).toBe(1)
  })

  it('opens no second charge when Woovi cannot say what happened to the open one', async () => {
    quiet()
    const w = world()
    await w.open(tabA)
    // Out of reach, or a status this code does not know: the open claim stays the account's charge.
    w.control.wooviDown = true
    expect((await w.open(tabB)).body).toMatchObject({ error: 'woovi-active-checkout', resumeAttemptId: tabA })
    w.control.wooviDown = false
    w.chargeOf(tabA)!.status = 'SOMETHING_NEW'
    expect((await w.open(tabC)).body).toMatchObject({ error: 'woovi-active-checkout', resumeAttemptId: tabA })
    expect(w.charges.size).toBe(1)
    expect(w.claimOf(tabA)?.status).toBe('started')
  })

  it('closes a claim whose charge was never created and opens the new one; the old attempt never creates a charge afterwards', async () => {
    quiet()
    const w = world()
    // Its create failed minutes ago: no charge ID on the claim, and Woovi knows no charge of it.
    w.seed(tabA, { provider_status: 'CREATING' })
    const second = await w.open(tabB)
    expect(second).toMatchObject({ status: 200, body: { ok: true, attemptId: tabB } })
    expect(w.claimOf(tabA)).toMatchObject({ status: 'canceled', error: 'pix-abandoned' })

    // The first browser tries its attempt again: closed, so it is sent to the open code instead.
    const retry = await w.open(tabA)
    expect(retry).toEqual({ status: 409, body: { ok: false, error: 'woovi-active-checkout', resumeAttemptId: tabB } })
    expect(w.create).toHaveBeenCalledTimes(1)
    expect([...w.charges.keys()]).toEqual([w.correlationOf(tabB)])
  })

  it('leaves a claim open when its create was asked again while the check read Woovi', async () => {
    quiet()
    const w = world()
    const old = w.seed(tabA, { provider_status: 'CREATING' })
    // Between the read of the claim and the write that would close it, the first browser asks for
    // its attempt again: the claim is written (`updated_at` moves) and its create starts.
    w.fetchMock.mockImplementationOnce(async () => {
      old.updated_at = new Date().toISOString()
      return Response.json({ error: 'Cobrança não encontrada' }, { status: 400 })
    })
    const second = await w.open(tabB)
    expect(second).toEqual({ status: 409, body: { ok: false, error: 'woovi-active-checkout', resumeAttemptId: tabA } })
    expect(w.claimOf(tabA)?.status).toBe('started')
    expect(w.claimOf(tabA)?.error).toBeUndefined()
    expect(w.create).not.toHaveBeenCalled()
  })

  it('gives a closed attempt with nothing open a fresh attempt, without a claim or a provider call', async () => {
    quiet()
    const w = world()
    w.seed(tabA, { status: 'canceled', provider_status: 'EXPIRED', payment_id: 'charge-old' })
    const answer = await w.open(tabA)
    expect(answer.status).toBe(409)
    expect(answer.body).toMatchObject({ ok: false, error: 'woovi-active-checkout' })
    expect(answer.body.resumeAttemptId).toMatch(UUID)
    expect(answer.body.resumeAttemptId).not.toBe(tabA)
    expect(w.rpc).not.toHaveBeenCalled()
    expect(w.create).not.toHaveBeenCalled()
    expect(w.fetchMock).not.toHaveBeenCalled()

    // The page retries once with it and gets a code it can pay.
    const fresh = await w.open(String(answer.body.resumeAttemptId))
    expect(fresh).toMatchObject({ status: 200, body: { ok: true, brCode: 'code-charge-1' } })
  })

  it('never sends a closed attempt to a newer code that ended too: that one closes and the page gets a fresh attempt', async () => {
    quiet()
    const w = world()
    w.seed(tabA, { status: 'canceled', provider_status: 'EXPIRED', payment_id: 'charge-a' }, 3_000)
    w.seed(tabB, { payment_id: 'charge-b' }, 2_000)
    w.charges.set(w.correlationOf(tabB), { globalID: 'charge-b', status: 'EXPIRED', value: 1200, brCode: 'code-b' })
    const answer = await w.open(tabA)
    expect(answer.status).toBe(409)
    expect(answer.body.resumeAttemptId).toMatch(UUID)
    expect([tabA, tabB]).not.toContain(answer.body.resumeAttemptId)
    expect(w.claimOf(tabB)).toMatchObject({ status: 'canceled', error: 'pix-expired' })
    expect(w.create).not.toHaveBeenCalled()
  })

  it('replaces the own code of a browser that comes back after it expired, and keeps a status it does not know on screen', async () => {
    quiet()
    const w = world()
    await w.open(tabA)
    w.chargeOf(tabA)!.status = 'EXPIRED'
    const back = await w.open(tabA)
    expect(back.status).toBe(409)
    expect(back.body).toMatchObject({ ok: false, error: 'woovi-active-checkout' })
    expect(back.body.resumeAttemptId).toMatch(UUID)
    expect(back.body.resumeAttemptId).not.toBe(tabA)
    expect(w.claimOf(tabA)).toMatchObject({ status: 'canceled', error: 'pix-expired' })
    const fresh = await w.open(String(back.body.resumeAttemptId))
    expect(fresh).toMatchObject({ status: 200, body: { ok: true, brCode: 'code-charge-2' } })
    expect(w.payable()).toHaveLength(1)

    // A status Woovi does not list as ended: the code stays, as before this rule.
    const other = world()
    await other.open(tabA)
    other.chargeOf(tabA)!.status = 'SOMETHING_NEW'
    expect(await other.open(tabA)).toMatchObject({ status: 200, body: { ok: true, attemptId: tabA, brCode: 'code-charge-1' } })
    expect(other.claimOf(tabA)?.status).toBe('started')
  })

  it('treats a gift for another player as another charge, and a second attempt for the same player as the same one', async () => {
    quiet()
    const w = world()
    expect(await w.open(tabA, 'gift-pix', { recipient: 'ana' })).toMatchObject({ status: 200, body: { ok: true, gift: true } })
    expect(await w.open(tabB, 'gift-pix', { recipient: 'bia' })).toMatchObject({ status: 200, body: { ok: true, attemptId: tabB } })
    expect(w.payable()).toHaveLength(2)
    expect((await w.open(tabC, 'gift-pix', { recipient: 'ana' })).body)
      .toEqual({ ok: false, error: 'woovi-active-checkout', resumeAttemptId: tabA })
    expect(w.payable()).toHaveLength(2)
    // The member's own PIX is a different plan: the open gifts do not hold it.
    expect((await w.open('00000000-0000-4000-8000-0000000000dd', 'pix')).status).toBe(200)
  })

  it('tells the page when a gift it resumes keeps the note it was opened with', async () => {
    quiet()
    const w = world()
    const gift = (attemptId: string, message?: string) => w.open(attemptId, 'gift-pix', { recipient: 'ana', ...(message === undefined ? {} : { message }) })
    // The charge that opens carries the note of its own request.
    expect((await gift(tabA, 'Parabéns!')).body).not.toHaveProperty('giftMessageKept')
    expect(w.claimOf(tabA)).toMatchObject({ gift_message: 'Parabéns!' })

    // Another browser, same player, another note: no second charge, and the open one keeps its note.
    expect((await gift(tabB, 'Feliz aniversário')).body).toEqual({ ok: false, error: 'woovi-active-checkout', resumeAttemptId: tabA })
    const resumed = await gift(tabA, 'Feliz aniversário')
    expect(resumed).toMatchObject({ status: 200, body: { ok: true, attemptId: tabA, brCode: 'code-charge-1', giftMessageKept: true } })
    expect(w.claimOf(tabA)).toMatchObject({ gift_message: 'Parabéns!' })
    expect(w.payable()).toHaveLength(1)

    // No note where there was one, and a note where there was none, are other notes too.
    expect((await gift(tabA)).body).toMatchObject({ ok: true, giftMessageKept: true })
    expect((await gift(tabA, '   ')).body).toMatchObject({ ok: true, giftMessageKept: true })
    // The same note (spaces around it aside) says nothing, and neither does a plan that is no gift.
    expect((await gift(tabA, 'Parabéns!')).body).not.toHaveProperty('giftMessageKept')
    expect((await gift(tabA, '  Parabéns! ')).body).not.toHaveProperty('giftMessageKept')
    await w.open(tabC, 'pix')
    expect((await w.open(tabC, 'pix', { message: 'ignored' })).body).not.toHaveProperty('giftMessageKept')
  })

  it('tells nothing about the note of a gift that was opened without one and is resumed without one', async () => {
    quiet()
    const w = world()
    await w.open(tabA, 'gift-patron-pix', { recipient: 'ana' })
    expect((await w.open(tabB, 'gift-patron-pix', { recipient: 'ana' })).body).toMatchObject({ resumeAttemptId: tabA })
    expect((await w.open(tabA, 'gift-patron-pix', { recipient: 'ana' })).body).not.toHaveProperty('giftMessageKept')
    expect((await w.open(tabA, 'gift-patron-pix', { recipient: 'ana', message: 'Bom jogo' })).body).toMatchObject({ giftMessageKept: true })
  })

  it('never looks at the open charge of another account', async () => {
    quiet()
    const w = world()
    await w.open(tabA)
    w.as(otherAccount)
    const theirs = await w.open(tabB)
    expect(theirs).toMatchObject({ status: 200, body: { ok: true, attemptId: tabB } })
    expect(w.claimOf(tabB, otherAccount)).toMatchObject({ status: 'started', user_id: otherAccount })
    expect(w.fetchMock).not.toHaveBeenCalled()
    expect(w.payable()).toHaveLength(2)
  })

  it('reads the open claims of the account alone: the claims of every other account never crowd them out', async () => {
    quiet()
    const w = world()
    await w.open(tabA)
    // More open claims of the plan, newer, than one check reads, all of another account.
    for (let index = 0; index < 40; index += 1) {
      const attemptId = `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`
      w.rows.push({ ...w.claimOf(tabA)!, attempt_key: `attempt:${otherAccount}:${attemptId}`, user_id: otherAccount,
        checkout_id: `${otherAccount}:${attemptId}`, payment_id: `theirs-${index}`, created_at: new Date(Date.now() + 60_000 + index).toISOString() })
    }
    expect((await w.open(tabB)).body).toEqual({ ok: false, error: 'woovi-active-checkout', resumeAttemptId: tabA })
    expect(w.fetchMock.mock.calls.map(([input]) => String(input)))
      .toEqual([`https://api.woovi.com/api/v1/charge/${encodeURIComponent(w.correlationOf(tabA))}`])
  })

  it('does not take the status rows of a checkout for an open charge', async () => {
    quiet()
    const w = world()
    // What a status poll and a provider event leave next to a claim that was paid since.
    const paid = w.seed(tabA, { status: 'approved', provider_status: 'COMPLETED', payment_id: 'charge-paid' })
    w.rows.push({ ...paid, attempt_key: `event:WOOVI:CHARGE_STATUS:${w.correlationOf(tabA)}`, status: 'started', payment_id: null, amount: null })
    w.rows.push({ ...paid, attempt_key: 'event:evt_1', status: 'error', payment_id: null, amount: null })
    expect(await w.open(tabB)).toMatchObject({ status: 200, body: { ok: true, attemptId: tabB } })
    expect(w.fetchMock).not.toHaveBeenCalled()
  })

  it('closes the dead claims an account left behind, newest first, and opens the charge', async () => {
    quiet()
    const w = world()
    // Twelve codes nobody paid, as "Gerar outro código" left them before the page stopped doing it.
    const stale = Array.from({ length: 12 }, (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`)
    stale.forEach((attemptId, index) => {
      w.seed(attemptId, { payment_id: `old-${index}` }, 3_000 - index)
      w.charges.set(w.correlationOf(attemptId), { globalID: `old-${index}`, status: 'EXPIRED', value: 1200, brCode: `old-${index}` })
    })
    const next = await w.open(tabB)
    expect(next).toMatchObject({ status: 200, body: { ok: true, attemptId: tabB } })
    // Ten reads of Woovi at most per request; the two oldest wait for the next one.
    expect(w.fetchMock).toHaveBeenCalledTimes(10)
    expect(stale.map((attemptId) => w.claimOf(attemptId)?.status))
      .toEqual(['started', 'started', ...Array.from({ length: 10 }, () => 'canceled')])
    expect(w.payable()).toHaveLength(1)
  })

  it('keeps the sale when the open charges cannot be read (fail-open), and says so in the log', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const w = world()
    await w.open(tabA)
    w.control.failOpenChargeReads = true
    expect(await w.open(tabB)).toMatchObject({ status: 200, body: { ok: true, attemptId: tabB } })
    expect(error).toHaveBeenCalledWith('[pix-charge] open charges not read, checkout opened without the check', 'own-claim-read-failed:XX000')
  })
})

describe('the plans the rule leaves alone', () => {
  it('still refuses a second purchase of a Black Friday offer with its own 409, before any claim', async () => {
    quiet()
    const w = world()
    w.rpc.mockImplementation(async (name: string) => name === 'membership_promo_purchased'
      ? { data: true, error: null }
      : { data: null, error: { code: 'XX000', message: 'unexpected call' } })
    const again = await w.open(tabA, 'black-2026-member-annual-pix')
    expect(again).toEqual({ status: 409, body: { error: 'billing-promo-already-used' } })
    expect(w.rpc.mock.calls.map(([name]) => name)).toEqual(['membership_promo_purchased'])
    expect(w.create).not.toHaveBeenCalled()
    expect(w.fetchMock).not.toHaveBeenCalled()
  })

  it('keeps the answers of a Black Friday claim the SQL refuses', async () => {
    quiet()
    const w = world()
    w.rpc.mockImplementation(async (name: string) => {
      if (name === 'membership_promo_purchased') return { data: false, error: null }
      if (name === 'membership_promo_open_charge') return { data: null, error: null }
      if (name === 'claim_woovi_checkout_attempt') return { data: null, error: { code: '22023', message: 'billing-promo-already-used' } }
      return { data: true, error: null }
    })
    expect(await w.open(tabA, 'black-2026-patron-annual-pix')).toEqual({ status: 409, body: { error: 'billing-promo-already-used' } })
    expect(w.create).not.toHaveBeenCalled()
  })
})

describe('a Black Friday offer keeps its own rule (0178), not this one', () => {
  const plan = 'black-2026-member-annual-pix'
  // The SQL of the offer is what says whether a charge of it is open; here it says none is.
  function blackWorld() {
    const w = world()
    const claim = w.rpc.getMockImplementation()!
    w.rpc.mockImplementation(async (name: string, args: Row) => {
      if (name === 'membership_promo_purchased') return { data: false, error: null }
      if (name === 'membership_promo_open_charge') return { data: null, error: null }
      return claim(name, args)
    })
    return w
  }

  it('opens the charge the SQL of the offer allows, whatever other claims of the plan the table holds', async () => {
    quiet()
    const w = blackWorld()
    w.seed(tabA, { plan, amount: 59, payment_id: 'charge-old' })
    w.charges.set(w.correlationOf(tabA), { globalID: 'charge-old', status: 'ACTIVE', value: 5900, brCode: 'old' })
    expect(await w.open(tabB, plan)).toMatchObject({ status: 200, body: { ok: true, attemptId: tabB, amountBrl: 59 } })
    expect(w.claimOf(tabB)).toMatchObject({ status: 'started' })
    expect(w.fetchMock).not.toHaveBeenCalled()
  })

  it('still closes its own code on any status that is neither active nor paid', async () => {
    quiet()
    const w = blackWorld()
    await w.open(tabA, plan)
    w.chargeOf(tabA)!.status = 'SOMETHING_NEW'
    const back = await w.open(tabA, plan)
    expect(back.status).toBe(409)
    expect(back.body).toMatchObject({ ok: false, error: 'woovi-active-checkout' })
    expect(w.claimOf(tabA)).toMatchObject({ status: 'canceled', error: 'promo-expired' })
  })
})

describe('the order of two claims and the states of a charge', () => {
  it('orders two claims the same way from both sides', () => {
    const early = { attemptKey: 'attempt:u:b', createdAt: '2026-11-19T12:00:00.000100+00:00' }
    const late = { attemptKey: 'attempt:u:a', createdAt: '2026-11-19T12:00:00.000900+00:00' }
    // The same millisecond: the microseconds PostgREST writes decide.
    expect(claimPrecedes(early, late)).toBe(true)
    expect(claimPrecedes(late, early)).toBe(false)
    // The same instant: the key decides, so exactly one of the two goes on.
    const twin = { attemptKey: 'attempt:u:c', createdAt: early.createdAt }
    expect(claimPrecedes(early, twin)).toBe(true)
    expect(claimPrecedes(twin, early)).toBe(false)
    expect(claimPrecedes({ attemptKey: 'x', createdAt: '2026-11-19T11:59:59Z' }, early)).toBe(true)
  })

  it('reads only the states Woovi lists for a charge nobody can pay as ended', () => {
    for (const status of ['EXPIRED', 'expired', 'DELETED', 'CANCELED', 'CANCELLED', 'REFUNDED']) expect(wooviChargeEnded(status), status).toBe(true)
    for (const status of ['ACTIVE', 'COMPLETED', 'SOMETHING_NEW', '', undefined, null]) expect(wooviChargeEnded(status), String(status)).toBe(false)
  })
})
