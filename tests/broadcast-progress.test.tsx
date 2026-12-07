// @vitest-environment jsdom
import './dom-setup'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { BroadcastFrame, MatchBroadcastTicker } from '../src/components/Broadcast'

it('advances the broadcast meter with the match clock and clamps its range', () => {
  const props = { label: 'Rodada 1', clock: '45′', left: { name: 'A', goals: 0 }, right: { name: 'B', goals: 0 } }
  const { rerender } = render(<BroadcastFrame {...props} progress={0} />)
  expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('0')
  rerender(<BroadcastFrame {...props} progress={0.5} />)
  expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('50')
  expect((screen.getByRole('progressbar').firstChild as HTMLElement).style.transform).toBe('scaleX(0.5)')
  rerender(<BroadcastFrame {...props} progress={1.1} ended />)
  expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('100')
})

it('shows each goal at the renderer callback and waits through the final goal before ending', () => {
  vi.useFakeTimers()
  try {
    const onPresentation = vi.fn()
    const onMinute = vi.fn()
    const onFinish = vi.fn()
    render(
      <MatchBroadcastTicker
        resetKey="match"
        initialClock={89}
        paused={false}
        speed="fast"
        matchEnd={90}
        holdMsAtMinute={() => 120}
        presentationCountAtMinute={() => 2}
        onPresentation={onPresentation}
        onMinute={onMinute}
        finishWithoutShootout
        onFinish={onFinish}
      >
        {(progress, presentation) => <>
          <output>{progress.clock}′, goals shown: {presentation?.shown ?? 0}</output>
          {presentation && <button onClick={() => presentation.showNext(presentation.shown)}>Cross line</button>}
        </>}
      </MatchBroadcastTicker>,
    )
    act(() => vi.advanceTimersByTime(300))
    expect(screen.getByRole('status').textContent).toBe('89′, goals shown: 0')
    expect(onPresentation).not.toHaveBeenCalled()
    expect(onFinish).not.toHaveBeenCalled()

    const cross = () => fireEvent.click(screen.getByRole('button', { name: 'Cross line' }))
    cross()
    act(() => vi.advanceTimersByTime(300))
    expect(screen.getByRole('status').textContent).toBe('89′, goals shown: 1')
    expect(onPresentation.mock.calls).toEqual([[90, 0]])
    expect(onMinute).not.toHaveBeenCalled()

    cross()
    expect(onPresentation.mock.calls).toEqual([[90, 0], [90, 1]])
    act(() => vi.advanceTimersByTime(60))
    expect(onMinute).not.toHaveBeenCalled()
    expect(onFinish).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(120))
    expect(onMinute.mock.calls).toEqual([[90, 2]])
    expect(onFinish).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(60))
    expect(onFinish).toHaveBeenCalledOnce()
  } finally {
    vi.useRealTimers()
  }
})

it('continues on the radio clock when the 3D view becomes unavailable during a goal', () => {
  vi.useFakeTimers()
  try {
    const onMinute = vi.fn()
    const ticker = (withPitch: boolean) => (
      <MatchBroadcastTicker
        resetKey="match"
        initialClock={12}
        paused={false}
        speed="normal"
        matchEnd={90}
        holdMsAtMinute={() => 1000}
        presentationCountAtMinute={() => withPitch ? 1 : 0}
        onMinute={onMinute}
      >
        {(progress) => <output>{progress.clock}</output>}
      </MatchBroadcastTicker>
    )
    const { rerender } = render(ticker(true))
    act(() => vi.advanceTimersByTime(720))
    expect(onMinute).not.toHaveBeenCalled()
    rerender(ticker(false))
    act(() => vi.advanceTimersByTime(240))
    expect(onMinute.mock.calls).toEqual([[13, 0]])
  } finally {
    vi.useRealTimers()
  }
})

it('waits for the final play and whistle after the goals and cards at 45 minutes', () => {
  vi.useFakeTimers()
  try {
    const onMinute = vi.fn()
    const onPresentation = vi.fn()
    render(
      <MatchBroadcastTicker
        resetKey="half-time"
        initialClock={44}
        paused={false}
        speed="fast"
        matchEnd={90}
        holdMsAtMinute={() => 0}
        presentationCountAtMinute={(minute) => minute === 45 ? 3 : 0}
        onMinute={onMinute}
        onPresentation={onPresentation}
      >
        {(progress, presentation) => <>
          <output>{progress.clock}</output>
          {presentation && <button onClick={() => presentation.showNext(presentation.shown)}>
            {['Goal', 'Booking', 'Final whistle'][presentation.shown]}
          </button>}
        </>}
      </MatchBroadcastTicker>,
    )
    act(() => vi.advanceTimersByTime(60))
    fireEvent.click(screen.getByRole('button', { name: 'Goal' }))
    fireEvent.click(screen.getByRole('button', { name: 'Booking' }))
    act(() => vi.advanceTimersByTime(1500))
    expect(onMinute).not.toHaveBeenCalled()
    expect(screen.getByRole('status').textContent).toBe('44')
    fireEvent.click(screen.getByRole('button', { name: 'Final whistle' }))
    act(() => vi.advanceTimersByTime(60))
    expect(onPresentation.mock.calls).toEqual([[45, 0], [45, 1], [45, 2]])
    expect(onMinute.mock.calls).toEqual([[45, 3]])
  } finally {
    vi.useRealTimers()
  }
})


it('falls back to the radio clock when a renderer stops acknowledging a goal', () => {
  vi.useFakeTimers()
  const timeout = vi.fn()
  const minute = vi.fn()
  const view = render(<MatchBroadcastTicker resetKey="stalled-viewer" initialClock={9} paused={false} speed="normal" matchEnd={90}
    holdMsAtMinute={() => 0} presentationCountAtMinute={(clock) => clock === 10 ? 1 : 0}
    presentationTimeoutMs={1000} onPresentationTimeout={timeout} onMinute={minute}>
    {(progress) => <span>{progress.clock}</span>}
  </MatchBroadcastTicker>)
  for (let tick = 0; tick < 9; tick++) act(() => { vi.advanceTimersByTime(240) })
  expect(timeout).toHaveBeenCalled()
  expect(minute).toHaveBeenCalledWith(10, 0)
  view.unmount()
  vi.useRealTimers()
})
