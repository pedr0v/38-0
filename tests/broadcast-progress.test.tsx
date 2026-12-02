// @vitest-environment jsdom
import './dom-setup'
import { render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import { BroadcastFrame } from '../src/components/Broadcast'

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
