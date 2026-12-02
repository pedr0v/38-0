// @vitest-environment jsdom
//
// useMultiplayerCreateLocks (src/multiplayerCreateLock.ts): a screen that is open when a lock on the
// creation of a room starts or ends draws itself again at that moment, by a timer of its own. The
// component here has no other reason to draw again, so the test fails if the timer does not fire.
import './dom-setup'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { multiplayerCreateLockTier, setMultiplayerCreateLockNowForTests, useMultiplayerCreateLocks } from '../src/multiplayerCreateLock'

const SEASON_7 = Date.parse('2026-11-30T03:00:00.000Z')
const SEASON_8 = Date.parse('2026-12-21T03:00:00.000Z')

let draws = 0

// The Bundesliga is a Patrono room until season 8 starts; the Libertadores has no lock.
function Probe() {
  useMultiplayerCreateLocks()
  draws++
  return (
    <>
      <p data-testid="tier">{multiplayerCreateLockTier('bundesliga') ?? 'open'}</p>
      <p data-testid="libertadores">{multiplayerCreateLockTier('libertadores') ?? 'open'}</p>
    </>
  )
}

const tier = () => screen.getByTestId('tier').textContent
const libertadores = () => screen.getByTestId('libertadores').textContent

afterEach(() => {
  cleanup()
  setMultiplayerCreateLockNowForTests(null)
  draws = 0
})

describe('useMultiplayerCreateLocks', () => {
  it('has nothing to draw again at the start of season 7: no lock starts there', async () => {
    // The clock of the lock stands still 300 ms before season 7. The Libertadores had a lock that
    // started at this moment; it has none now, so the next change is the start of season 8.
    setMultiplayerCreateLockNowForTests(SEASON_7 - 300)
    render(<Probe />)
    expect(libertadores()).toBe('open')
    expect(tier()).toBe('patron')
    const settled = draws

    setMultiplayerCreateLockNowForTests(SEASON_7)
    await new Promise((resolve) => setTimeout(resolve, 700))
    expect(draws).toBe(settled)
    expect(libertadores()).toBe('open')
    expect(tier()).toBe('patron')
  })

  it('draws the screen again when a lock ends, and arms nothing after the last change', async () => {
    // The timer is armed for the start of season 8, 300 ms ahead.
    setMultiplayerCreateLockNowForTests(SEASON_8 - 300)
    render(<Probe />)
    expect(tier()).toBe('patron')
    const before = draws

    // The moment arrives. Nothing else touches the component.
    setMultiplayerCreateLockNowForTests(SEASON_8)
    await waitFor(() => expect(tier()).toBe('open'))
    expect(draws).toBeGreaterThan(before)
    expect(libertadores()).toBe('open')

    // No lock is left to start or end: the screen stays as it is.
    const settled = draws
    await new Promise((resolve) => setTimeout(resolve, 700))
    expect(draws).toBe(settled)
    expect(tier()).toBe('open')
  })

  it('does not draw again while no lock changes', async () => {
    setMultiplayerCreateLockNowForTests(SEASON_7 + 86_400_000)
    render(<Probe />)
    const settled = draws
    await new Promise((resolve) => setTimeout(resolve, 700))
    expect(draws).toBe(settled)
    expect(tier()).toBe('patron')
    expect(libertadores()).toBe('open')
  })
})
