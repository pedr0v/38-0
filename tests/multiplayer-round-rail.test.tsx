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

  it('shows only the stored rounds that are well formed', () => {
    setLang('en')
    sessionStorage.clear()
    sessionStorage.setItem('38-0:round-results:stored:me', JSON.stringify({
      1: { opponent: 'Kept', score: '2 × 0' },
      2: { opponent: 'No score' },
      3: 'Not a result',
      4: { score: 7, label: 'Kept label' },
      5: { score: '9 × 9' },
      0: { opponent: 'Round zero', score: '1 × 1' },
      101: { opponent: 'Round 101', score: '1 × 1' },
    }))
    render(<MultiplayerRoundRail roomId="stored" current={6} total={7} complete={false} playerId="me" />)
    expect(screen.getByText('Kept')).toBeTruthy()
    expect(screen.getByText('2 × 0')).toBeTruthy()
    expect(screen.getByText('Kept label')).toBeTruthy()
    for (const text of ['No score', 'Not a result', '9 × 9', 'Round zero', 'Round 101']) expect(screen.queryByText(text)).toBeNull()
  })

  it('writes no round history while there is no live round', () => {
    setLang('en')
    sessionStorage.clear()
    const { rerender } = render(<MultiplayerRoundRail roomId="idle" current={1} total={3} complete={false} playerId="me" />)
    rerender(<MultiplayerRoundRail roomId="idle" current={1} total={3} complete={false} playerId="me" liveState={null} />)
    expect(sessionStorage.getItem('38-0:round-results:idle:me')).toBeNull()
  })

  describe('what the history keeps from session storage', () => {
    const key = '38-0:round-results:filter:me'
    const keptByRead = (stored: string): Record<string, unknown> => {
      sessionStorage.clear()
      sessionStorage.setItem(key, stored)
      // A live round rewrites the history from whatever the reader kept, so the written value shows it.
      const live: MultiplayerLiveState = { roundNumber: 50, label: 'Live', createdAt: '2026-12-19T00:00:00Z', status: 'complete', speed: 'normal', fixtures: [], readyPlayerIds: [] }
      render(<MultiplayerRoundRail roomId="filter" current={1} total={3} complete={false} playerId="me" liveState={live} />)
      return JSON.parse(sessionStorage.getItem(key) ?? '{}') as Record<string, unknown>
    }
    const valid = { opponent: 'Kept', score: '2 × 0' }

    it.each([
      ['round zero', { 0: valid }],
      ['a round above 100', { 101: valid }],
      ['a negative round', { '-1': valid }],
      ['a round that is not a number', { first: valid }],
      ['a fractional round', { '1.5': valid }],
      ['a round written in exponent form', { '1e1': valid }],
      ['a round with a leading zero', { '07': valid }],
    ])('drops %s', (_name, stored) => {
      expect(keptByRead(JSON.stringify({ ...stored, 7: valid }))).toEqual({ 7: valid, 50: { label: 'Live' } })
    })

    it('keeps the first and the hundredth round', () => {
      expect(keptByRead(JSON.stringify({ 1: valid, 100: valid }))).toEqual({ 1: valid, 100: valid, 50: { label: 'Live' } })
    })

    it.each([
      ['text', '"text"'],
      ['a number', '7'],
      ['null', 'null'],
      ['an array', JSON.stringify(['skipped', valid])],
      ['invalid JSON', '{not json'],
    ])('drops a stored history that is %s', (_name, stored) => {
      expect(keptByRead(stored)).toEqual({ 50: { label: 'Live' } })
    })

    it.each([
      ['text', 'Not a result'],
      ['a number', 7],
      ['an array', [valid]],
      ['null', null],
    ])('drops a round entry that is %s', (_name, entry) => {
      expect(keptByRead(JSON.stringify({ 3: entry, 7: valid }))).toEqual({ 7: valid, 50: { label: 'Live' } })
    })

    it.each([
      ['no opponent', { score: '2 × 0' }],
      ['no score', { opponent: 'Kept' }],
      ['an opponent that is not text', { opponent: 5, score: '2 × 0' }],
      ['a score that is not text', { opponent: 'Kept', score: 5 }],
      ['a label that is not text', { label: 5 }],
      ['a label that is null', { label: null }],
      ['an empty entry', {}],
    ])('drops a round entry with %s', (_name, entry) => {
      expect(keptByRead(JSON.stringify({ 3: entry, 7: valid }))).toEqual({ 7: valid, 50: { label: 'Live' } })
    })

    it('keeps an entry with only a label and one with only an opponent and a score', () => {
      const stored = { 3: { label: 'Semi-final' }, 4: valid }
      expect(keptByRead(JSON.stringify(stored))).toEqual({ ...stored, 50: { label: 'Live' } })
    })
  })
})
