// @vitest-environment jsdom
// Two browsers of one account, from the page to the server: the real checkout screen and the real
// `src/wooviBilling.ts` call the real `woovi-checkout` entrypoint (`pixWorld()`), with one fake
// Woovi behind it. Only the transport is replaced: `functions.invoke` hands the body to the
// entrypoint and answers the way supabase-js does (a non-2xx becomes an error with the response).
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { setLang } from '../src/i18n'
import { account, pixWorld, tabA, tabB, tabC, type Row } from './woovi-pix-world'

const server = vi.hoisted(() => ({ invoke: vi.fn() }))

vi.mock('../src/lib/supabase', () => ({
  cloudEnabled: true,
  getSupabase: async () => ({
    auth: { getSession: async () => ({ data: { session: { user: { id: 'signed-in' } } } }) },
    functions: { invoke: server.invoke },
  }),
}))
vi.mock('../src/native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/native')>()),
  nativeStoreProvider: () => null,
}))
vi.mock('../src/analytics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/analytics')>()),
  trackPosthogEvent: vi.fn(),
}))
vi.mock('qrcode', () => ({ toDataURL: async () => 'data:image/png;base64,cXI=' }))

import { WooviPixCheckout } from '../src/components/WooviPixCheckout'
import { getOrCreateWooviAttempt } from '../src/wooviAttempt'

type World = ReturnType<typeof pixWorld>

/** The page's requests reach the entrypoint of `w`; the status poll says the code still waits. */
function connect(w: World) {
  server.invoke.mockImplementation(async (name: string, options: { body: Row }) => {
    if (name === 'woovi-status') return { data: { ok: true, status: 'pending', paid: false }, error: null }
    if (name !== 'woovi-checkout') throw new Error(`unexpected function ${name}`)
    const { status, body } = await w.request(options.body)
    return status >= 200 && status < 300
      ? { data: body, error: null }
      : { data: null, error: { context: Response.json(body, { status }) } }
  })
}

const checkoutCalls = () => server.invoke.mock.calls.filter(([name]) => name === 'woovi-checkout').map(([, options]) => options.body.attemptId)
const statusCalls = () => server.invoke.mock.calls.filter(([name]) => name === 'woovi-status').map(([, options]) => options.body.attemptId)

/** A browser opens the checkout of a plan. A browser with no storage of its own starts a new attempt. */
function openPage(attemptId: string, plan: 'pix' | 'patron-pix' = 'pix') {
  return render(<WooviPixCheckout plan={plan} attemptId={attemptId} onPaid={() => {}} onBack={() => {}} />)
}

/** A browser opens the gift of a month to one player, with the note it typed. */
function openGift(attemptId: string, message?: string) {
  return render(<WooviPixCheckout plan="gift-pix" attemptId={attemptId} recipient="ana" message={message} onPaid={() => {}} onBack={() => {}} />)
}

const bankCode = async (code: string) => expect(await screen.findByDisplayValue(code)).toBeTruthy()
const KEPT_NOTE = {
  pt: 'Já existe um PIX aberto para esse presente, com o recado anterior.',
  en: 'There is already an open PIX for this gift, with the earlier note.',
  es: 'Ya hay un PIX abierto para este regalo, con la nota anterior.',
} as const

beforeEach(() => {
  setLang('pt')
  localStorage.clear()
  server.invoke.mockReset()
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('one-off Pix on the page: two browsers of one account', () => {
  it('shows the second browser the code the first one opened, and follows that code from then on', async () => {
    const w = pixWorld()
    connect(w)
    openPage(tabA)
    await bankCode('code-charge-1')
    cleanup()

    // Another browser of the account: nothing in its storage, so the page starts a new attempt.
    localStorage.clear()
    const storageKey = `38-0:woovi-attempt:${account}:pix`
    localStorage.setItem(storageKey, tabB)
    expect(getOrCreateWooviAttempt(account, 'pix')).toBe(tabB)
    server.invoke.mockClear()
    openPage(tabB)

    // The same bank code, and no second charge at Woovi.
    await bankCode('code-charge-1')
    expect(w.charges.size).toBe(1)
    expect(checkoutCalls()).toEqual([tabB, tabA])
    // It polls the open code, never its own attempt, and a reload of this browser resumes that code.
    await waitFor(() => expect(statusCalls()).toContain(tabA))
    expect(statusCalls()).not.toContain(tabB)
    expect(localStorage.getItem(storageKey)).toBe(tabA)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('gives the second browser a new code once the first one expired', async () => {
    const w = pixWorld()
    connect(w)
    openPage(tabA)
    await bankCode('code-charge-1')
    cleanup()
    w.chargeOf(tabA)!.status = 'EXPIRED'

    openPage(tabB)
    await bankCode('code-charge-2')
    expect(w.payable().map((charge) => charge.brCode)).toEqual(['code-charge-2'])
    expect(w.claimOf(tabA)).toMatchObject({ status: 'canceled', error: 'pix-expired' })
  })

  it('opens another plan next to the open code', async () => {
    const w = pixWorld()
    connect(w)
    openPage(tabA)
    await bankCode('code-charge-1')
    cleanup()

    openPage(tabB, 'patron-pix')
    await bankCode('code-charge-2')
    expect(w.payable()).toHaveLength(2)
    expect(w.claimOf(tabB)).toMatchObject({ plan: 'patron-pix', status: 'started' })
  })
})

describe('a gift on the page: the open charge keeps the note it was opened with', () => {
  it.each(['pt', 'en', 'es'] as const)('says so when another browser asks for the same gift with another note (%s)', async (lang) => {
    setLang(lang)
    const w = pixWorld()
    connect(w)
    openGift(tabA, 'Parabéns!')
    await bankCode('code-charge-1')
    // The charge carries the note of this page: nothing to say.
    expect(screen.queryByText(KEPT_NOTE[lang])).toBeNull()
    cleanup()

    openGift(tabB, 'Feliz aniversário')
    await bankCode('code-charge-1')
    const note = screen.getByText(KEPT_NOTE[lang])
    expect(note.getAttribute('role')).toBe('status')
    // The same code and one charge: the notice is no error, and the code can be paid.
    expect(w.charges.size).toBe(1)
    expect(w.claimOf(tabA)).toMatchObject({ gift_message: 'Parabéns!' })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('says nothing when the note is the same, or when the gift is for another player', async () => {
    const w = pixWorld()
    connect(w)
    openGift(tabA, 'Parabéns!')
    await bankCode('code-charge-1')
    cleanup()

    openGift(tabB, 'Parabéns!')
    await bankCode('code-charge-1')
    expect(screen.queryByText(KEPT_NOTE.pt)).toBeNull()
    cleanup()

    render(<WooviPixCheckout plan="gift-pix" attemptId={tabC} recipient="bia" message="Feliz aniversário" onPaid={() => {}} onBack={() => {}} />)
    await bankCode('code-charge-2')
    expect(screen.queryByText(KEPT_NOTE.pt)).toBeNull()
  })

  it('says it too when this browser opens its own gift again with another note', async () => {
    const w = pixWorld()
    connect(w)
    openGift(tabA)
    await bankCode('code-charge-1')
    cleanup()

    openGift(tabA, 'Bom jogo')
    await bankCode('code-charge-1')
    expect(screen.getByText(KEPT_NOTE.pt)).toBeTruthy()
    expect(w.claimOf(tabA)).toMatchObject({ gift_message: null })
  })
})

// QA of #145 (t_c8c795c3): a browser that opens the checkout while another one's charge is still being
// created at Woovi was sent to that attempt, got `409 woovi-checkout-in-progress` and read "O PIX não
// abriu". The page now waits 1.5 s and asks again, up to four times, saying the PIX is being prepared.
describe('one-off Pix on the page: a browser that arrives while the code is being created', () => {
  const PREPARING = 'Preparando seu PIX…'
  const NOT_OPENED = 'O PIX não abriu'
  const BEING_PREPARED = 'Seu PIX está sendo preparado. Aguarde alguns segundos e tente novamente.'

  /**
   * The clock of a race, in milliseconds from the first click. It keeps the two things the race is
   * made of: the 1.5 s a page waits before it asks again (the page's own `setTimeout`) and the time
   * Woovi takes to answer a create (`at`). Every other timer runs as usual.
   */
  function raceClock() {
    const realSetTimeout = window.setTimeout.bind(window)
    let now = 0
    const due: Array<{ at: number; run: () => void; wait: boolean }> = []
    vi.spyOn(window, 'setTimeout').mockImplementation(((handler: TimerHandler, delay?: number, ...rest: unknown[]) => {
      if (delay !== 1_500) return realSetTimeout(handler, delay, ...rest)
      due.push({ at: now + delay, run: handler as () => void, wait: true })
      return 0
    }) as typeof window.setTimeout)
    return {
      at: (ms: number, run: () => void) => { due.push({ at: ms, run, wait: false }) },
      /** When the waits the pages are in end. */
      waitsEndAt: () => due.filter((entry) => entry.wait).map((entry) => entry.at).sort((a, b) => a - b),
      /** Moves the clock to `ms` and runs what falls due on the way, in order. */
      advanceTo: async (ms: number) => {
        for (;;) {
          due.sort((a, b) => a.at - b.at)
          if (!due.length || due[0].at > ms) break
          const next = due.shift()!
          now = next.at
          await act(async () => { next.run() })
        }
        now = ms
      },
    }
  }

  /** Every alert a page showed, however briefly: the race must end without one. */
  function alertsOf(container: HTMLElement) {
    const seen: string[] = []
    const look = () => container.querySelectorAll('[role="alert"]').forEach((alert) => seen.push(alert.textContent ?? ''))
    new MutationObserver(look).observe(container, { childList: true, subtree: true, characterData: true })
    return seen
  }

  const codeOn = (page: { container: HTMLElement }) => within(page.container).findByDisplayValue('code-charge-1')
  /**
   * The charges Woovi was asked for, by correlation ID. A page that resumes an attempt asks for the
   * charge of that attempt again, and Woovi answers with the one it holds.
   */
  const chargesAsked = (w: World) => [...new Set(w.create.mock.calls.map(([, , , init]) => String((JSON.parse(String(init.body)) as Row).correlationID)))]
  const preparing = (page: { container: HTMLElement }) => within(page.container).queryByText(PREPARING)

  it('shows the same code, with no error on the way, to a browser that came 500 ms later while Woovi took 2.5 s', async () => {
    const clock = raceClock()
    const w = pixWorld()
    connect(w)

    // 0 ms: browser A asks for its code. Woovi answers that create 2.5 s later.
    w.hold()
    const pageA = openPage(tabA)
    await waitFor(() => expect(w.create).toHaveBeenCalledTimes(1))
    clock.at(2_500, () => w.release())

    // 500 ms: browser B, with an attempt of its own. The server sends it to A's attempt, and that
    // one is still being created.
    await clock.advanceTo(500)
    const pageB = openPage(tabB)
    const alertsB = alertsOf(pageB.container)
    await waitFor(() => expect(checkoutCalls()).toEqual([tabA, tabB, tabA]))
    await waitFor(() => expect(clock.waitsEndAt()).toEqual([2_000]))
    expect(preparing(pageB)).toBeTruthy()
    expect(within(pageB.container).queryByRole('alert')).toBeNull()

    // 2000 ms: B asks again. Woovi has not answered A yet, so B waits once more.
    await clock.advanceTo(2_000)
    await waitFor(() => expect(checkoutCalls()).toEqual([tabA, tabB, tabA, tabA]))
    await waitFor(() => expect(clock.waitsEndAt()).toEqual([3_500]))
    expect(preparing(pageB)).toBeTruthy()
    expect(w.charges.size).toBe(0)

    // 2500 ms: Woovi answers A, and A shows its code. B is still waiting.
    await clock.advanceTo(2_500)
    await codeOn(pageA)
    expect(preparing(pageB)).toBeTruthy()

    // 3500 ms: B asks again and gets the code A opened.
    await clock.advanceTo(3_500)
    await codeOn(pageB)
    expect(checkoutCalls()).toEqual([tabA, tabB, tabA, tabA, tabA])
    expect(clock.waitsEndAt()).toEqual([])
    // One charge at Woovi, one open claim, and B never read an error.
    expect(w.charges.size).toBe(1)
    expect(chargesAsked(w)).toEqual([w.correlationOf(tabA)])
    expect(w.claimOf(tabA)).toMatchObject({ status: 'started', payment_id: 'charge-1' })
    expect(w.claimOf(tabB)).toMatchObject({ status: 'ignored', error: 'pix-duplicate' })
    expect(alertsB).toEqual([])
    expect(within(pageB.container).queryByText(NOT_OPENED)).toBeNull()
    // B follows the open code from then on: its poll, and what a reload of this browser resumes.
    await waitFor(() => expect(statusCalls()).toContain(tabA))
    expect(statusCalls()).not.toContain(tabB)
  })

  it('does the same for a second tab of the same browser, which asks under the same attempt', async () => {
    const clock = raceClock()
    const w = pixWorld()
    connect(w)
    w.hold()
    const first = openPage(tabA)
    await waitFor(() => expect(w.create).toHaveBeenCalledTimes(1))
    clock.at(2_500, () => w.release())

    await clock.advanceTo(500)
    const second = openPage(tabA)
    const alerts = alertsOf(second.container)
    await waitFor(() => expect(clock.waitsEndAt()).toEqual([2_000]))
    expect(preparing(second)).toBeTruthy()

    await clock.advanceTo(2_000)
    await waitFor(() => expect(clock.waitsEndAt()).toEqual([3_500]))
    await clock.advanceTo(3_500)
    await codeOn(first)
    await codeOn(second)
    expect(checkoutCalls()).toEqual([tabA, tabA, tabA, tabA])
    expect(w.charges.size).toBe(1)
    expect(chargesAsked(w)).toEqual([w.correlationOf(tabA)])
    expect(alerts).toEqual([])
  })

  it('shows the error only after four new tries, and "Tentar novamente" then opens the same code', async () => {
    const clock = raceClock()
    const w = pixWorld()
    connect(w)
    // Woovi takes 8 s here: longer than the 6 s the page waits in all.
    w.hold()
    const pageA = openPage(tabA)
    await waitFor(() => expect(w.create).toHaveBeenCalledTimes(1))
    clock.at(8_000, () => w.release())

    await clock.advanceTo(500)
    const pageB = openPage(tabB)
    const alertsB = alertsOf(pageB.container)
    for (const end of [2_000, 3_500, 5_000, 6_500]) {
      await waitFor(() => expect(clock.waitsEndAt()).toEqual([end]))
      expect(preparing(pageB)).toBeTruthy()
      expect(alertsB).toEqual([])
      await clock.advanceTo(end)
    }

    const alert = await within(pageB.container).findByRole('alert')
    expect(alert.textContent).toContain(NOT_OPENED)
    expect(alert.textContent).toContain(BEING_PREPARED)
    // B's own attempt, then A's: once at first and once per new try. No wait is left running.
    expect(checkoutCalls()).toEqual([tabA, tabB, tabA, tabA, tabA, tabA, tabA])
    expect(clock.waitsEndAt()).toEqual([])
    expect(w.charges.size).toBe(0)

    // Woovi answers at last. The player's own retry reaches the code A opened: still one charge.
    await clock.advanceTo(8_000)
    await codeOn(pageA)
    fireEvent.click(within(pageB.container).getByRole('button', { name: 'Tentar novamente' }))
    await codeOn(pageB)
    expect(w.charges.size).toBe(1)
    expect(chargesAsked(w)).toEqual([w.correlationOf(tabA)])
    expect(within(pageB.container).queryByRole('alert')).toBeNull()
  })

  it('brings two browsers that asked at the same moment to one code, with Woovi taking 600 ms', async () => {
    const clock = raceClock()
    const w = pixWorld()
    connect(w)
    // Both claims are on record before either request looks for the other (the QA's simultaneous tabs).
    let waiting: Array<() => void> = []
    w.control.afterClaim = () => new Promise<void>((go) => {
      waiting.push(go)
      if (waiting.length === 2) { waiting.forEach((release) => release()); waiting = [] }
    })
    w.hold()
    const pageA = openPage(tabA)
    const pageB = openPage(tabB)
    const alerts = [alertsOf(pageA.container), alertsOf(pageB.container)]
    await waitFor(() => expect(w.create).toHaveBeenCalledTimes(1))
    w.control.afterClaim = null
    clock.at(600, () => w.release())

    // The one recorded later gave way and waits for the other's code.
    await waitFor(() => expect(clock.waitsEndAt()).toEqual([1_500]))
    await clock.advanceTo(1_500)
    await codeOn(pageA)
    await codeOn(pageB)
    expect(w.charges.size).toBe(1)
    expect(chargesAsked(w)).toEqual([w.correlationOf(tabA)])
    expect(alerts).toEqual([[], []])
  })
})
