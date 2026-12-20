// @vitest-environment jsdom
//
// The purchase that crosses an Apple / Google redirect (useCheckoutAfterOAuth in src/checkoutSignIn.ts)
// is resumed once, when the account is there, and only on the transitions of the waiting purchase and
// of the account: a new auth object or a new `resume` callback from App starts nothing by itself.
import './dom-setup'
import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  rememberCheckoutForOAuth, useCheckoutAfterOAuth, type WaitingCheckout,
} from '../src/checkoutSignIn'

const STORAGE_KEY = '38-0:checkout-after-oauth:v1'
const WAITING: WaitingCheckout = { kind: 'intent', intent: { method: 'card', cycle: 'annual' } }

type Auth = { ready: boolean; isRegistered: boolean }
type Props = { auth: Auth; resume: (waiting: WaitingCheckout) => void }

function mount(initial: Props) {
  return renderHook(({ auth, resume }: Props) => useCheckoutAfterOAuth(auth, resume), { initialProps: initial })
}

beforeEach(() => {
  sessionStorage.clear()
})

afterEach(() => {
  history.replaceState(null, '', '/')
  sessionStorage.clear()
})

describe('a page load without the sign-in answer', () => {
  it('drops an abandoned entry on mount only, so a later render keeps the next one', () => {
    rememberCheckoutForOAuth(WAITING)
    const view = mount({ auth: { ready: false, isRegistered: false }, resume: vi.fn() })
    expect(view.result.current).toBe(false)
    expect(sessionStorage.getItem(STORAGE_KEY)).toBeNull()

    // The drawer writes the next attempt right before the redirect; App keeps rendering with new values.
    rememberCheckoutForOAuth(WAITING)
    view.rerender({ auth: { ready: true, isRegistered: false }, resume: vi.fn() })
    view.rerender({ auth: { ready: true, isRegistered: true }, resume: vi.fn() })
    view.rerender({ auth: { ready: true, isRegistered: true }, resume: vi.fn() })
    expect(sessionStorage.getItem(STORAGE_KEY)).not.toBeNull()
  })
})

describe('a page load with the sign-in answer', () => {
  beforeEach(() => {
    rememberCheckoutForOAuth(WAITING)
    history.replaceState(null, '', '/?code=abc')
  })

  it('resumes the purchase once, with the callback of the render in which the account is ready', () => {
    const first = vi.fn()
    const view = mount({ auth: { ready: false, isRegistered: false }, resume: first })
    expect(view.result.current).toBe(true)

    // New auth objects and new callbacks while the account is not ready resume nothing.
    const second = vi.fn()
    view.rerender({ auth: { ready: false, isRegistered: false }, resume: second })
    view.rerender({ auth: { ready: false, isRegistered: true }, resume: second })
    expect(sessionStorage.getItem(STORAGE_KEY)).not.toBeNull()
    expect(view.result.current).toBe(true)

    const third = vi.fn()
    view.rerender({ auth: { ready: true, isRegistered: true }, resume: third })
    expect(third).toHaveBeenCalledTimes(1)
    expect(third).toHaveBeenCalledWith(WAITING)
    expect(first).not.toHaveBeenCalled()
    expect(second).not.toHaveBeenCalled()
    expect(sessionStorage.getItem(STORAGE_KEY)).toBeNull()
    expect(view.result.current).toBe(false)

    // Once: later renders, with new objects and callbacks, resume nothing more.
    const fourth = vi.fn()
    view.rerender({ auth: { ready: true, isRegistered: true }, resume: fourth })
    view.rerender({ auth: { ready: true, isRegistered: true }, resume: third })
    expect(third).toHaveBeenCalledTimes(1)
    expect(fourth).not.toHaveBeenCalled()
  })

  it('resumes when the account becomes ready, whatever object carries it', () => {
    const resume = vi.fn()
    const view = mount({ auth: { ready: false, isRegistered: true }, resume })
    expect(resume).not.toHaveBeenCalled()

    view.rerender({ auth: { ready: true, isRegistered: true }, resume })
    expect(resume).toHaveBeenCalledTimes(1)
    expect(resume).toHaveBeenCalledWith(WAITING)
  })

  it('drops the purchase, without resuming it, when the sign-in came back without an account', () => {
    const resume = vi.fn()
    const view = mount({ auth: { ready: false, isRegistered: false }, resume })
    view.rerender({ auth: { ready: true, isRegistered: false }, resume })
    expect(resume).not.toHaveBeenCalled()
    expect(sessionStorage.getItem(STORAGE_KEY)).toBeNull()
    expect(view.result.current).toBe(false)

    // An account that arrives later does not bring the dropped purchase back.
    view.rerender({ auth: { ready: true, isRegistered: true }, resume })
    expect(resume).not.toHaveBeenCalled()
  })

  it('resumes on the first render when the account is already there', () => {
    const resume = vi.fn()
    const view = mount({ auth: { ready: true, isRegistered: true }, resume })
    expect(resume).toHaveBeenCalledTimes(1)
    view.rerender({ auth: { ready: true, isRegistered: true }, resume: vi.fn() })
    expect(resume).toHaveBeenCalledTimes(1)
  })
})
