// @vitest-environment jsdom
import './dom-setup'
import { render, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MultiplayerRoundRail } from '../src/components/MultiplayerRoundRail'
import type { MultiplayerLiveState } from '../src/multiplayer'
import { setLang } from '../src/i18n'

afterEach(() => vi.restoreAllMocks())

describe('the moving round window', () => {
  it('keeps previous scores after a new round and reload without revealing the live result', async () => {
    setLang('en')
    sessionStorage.clear()
    const state = { roundNumber: 1, fixtures: [{ id: 'one', homePlayerId: 'other', awayPlayerId: 'me', homeName: 'Opponent', awayName: 'Me', homeGoals: 1, awayGoals: 3 }] } as MultiplayerLiveState
    const { rerender, unmount } = render(<MultiplayerRoundRail roomId="history" current={1} total={3} complete={false} playerId="me" liveState={state} />)
    expect(screen.queryByText('3 × 1')).toBeNull()
    rerender(<MultiplayerRoundRail roomId="history" current={1} total={3} complete playerId="me" liveState={state} />)
    await waitFor(() => expect(screen.getByText('3 × 1')).toBeTruthy())
    rerender(<MultiplayerRoundRail roomId="history" current={2} total={3} complete={false} playerId="me" />)
    expect(screen.getByText('Opponent')).toBeTruthy()
    expect(screen.getByText('3 × 1')).toBeTruthy()
    unmount()
    render(<MultiplayerRoundRail roomId="history" current={2} total={3} complete={false} playerId="me" />)
    expect(screen.getByText('3 × 1')).toBeTruthy()
  })

  it('moves one cell when the next round fills the window and preserves manual history access', () => {
    setLang('en')
    const scrollTo = vi.fn()
    const scrollBy = vi.fn()
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: scrollTo })
    Object.defineProperty(HTMLElement.prototype, 'scrollBy', { configurable: true, value: scrollBy })
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(700)
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(100)
    vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockImplementation(function (this: HTMLElement) {
      return this.parentElement ? Array.from(this.parentElement.children).indexOf(this) * 100 : 0
    })
    const { rerender } = render(<MultiplayerRoundRail roomId="room" current={6} total={20} complete />)
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 0, behavior: 'auto' })
    rerender(<MultiplayerRoundRail roomId="room" current={7} total={20} complete />)
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 100, behavior: 'smooth' })
    rerender(<MultiplayerRoundRail roomId="room" current={8} total={20} complete />)
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 200, behavior: 'smooth' })
    fireEvent.click(screen.getByRole('button', { name: 'Previous rounds' }))
    expect(scrollBy).toHaveBeenLastCalledWith({ left: -700, behavior: 'smooth' })
    expect(screen.getAllByRole('listitem')).toHaveLength(20)
    expect(screen.getByText('Round 8').parentElement?.getAttribute('aria-current')).toBe('step')
    scrollTo.mockClear()
    rerender(<MultiplayerRoundRail roomId="room" current={8} total={20} complete nextOpponent="Next player" />)
    expect(scrollTo).not.toHaveBeenCalled()
  })

  it('keeps the latest label of a live round once the round is over', () => {
    setLang('en')
    sessionStorage.clear()
    const live = (label: string): MultiplayerLiveState => ({ roundNumber: 1, label, createdAt: '2026-12-19T00:00:00Z', status: 'complete', speed: 'normal', fixtures: [], readyPlayerIds: [] })
    const { rerender } = render(<MultiplayerRoundRail roomId="labels" current={1} total={3} complete={false} liveState={live('Group stage')} />)
    rerender(<MultiplayerRoundRail roomId="labels" current={1} total={3} complete={false} liveState={live('Round of 16')} />)
    rerender(<MultiplayerRoundRail roomId="labels" current={2} total={3} complete={false} />)
    expect(screen.getByText('Round of 16')).toBeTruthy()
    expect(screen.queryByText('Group stage')).toBeNull()
    expect(JSON.parse(sessionStorage.getItem('38-0:round-results:labels:spectator') ?? '{}')).toEqual({ 1: { label: 'Round of 16' } })
  })

  it('writes no round history while there is no live round', () => {
    setLang('en')
    sessionStorage.clear()
    const { rerender } = render(<MultiplayerRoundRail roomId="idle" current={1} total={3} complete={false} playerId="me" />)
    rerender(<MultiplayerRoundRail roomId="idle" current={1} total={3} complete={false} playerId="me" liveState={null} />)
    expect(sessionStorage.getItem('38-0:round-results:idle:me')).toBeNull()
  })
})
