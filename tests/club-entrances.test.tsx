// @vitest-environment jsdom
import './dom-setup'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ClubEntrances } from '../src/components/ClubEntrances'
import { DEFAULT_CLUB_IDENTITY } from '../src/clubIdentity'
import type { MultiplayerPlayer } from '../src/multiplayer'
import { noteServerTime, resetServerClock } from '../src/serverClock'

const now = Date.parse('2026-10-05T16:00:00Z')
function player(id: string, overrides: Partial<MultiplayerPlayer> = {}): MultiplayerPlayer {
 return {id,display_name:id,joined_at:new Date(now-1000).toISOString(),draft_status:'pending',is_patron:true,club_identity:{...DEFAULT_CLUB_IDENTITY,entrance:'fireworks'},...overrides} as MultiplayerPlayer
}
beforeEach(()=>{vi.useFakeTimers();vi.setSystemTime(now);localStorage.clear();resetServerClock()})
afterEach(()=>{vi.useRealTimers();resetServerClock();vi.restoreAllMocks()})
describe('room entrance playback',()=>{
 it('shows every simultaneous arrival instead of discarding all but the first',()=>{
  render(<ClubEntrances roomId="one" players={[player('first'),player('Harry')]}/> )
  expect(screen.getByRole('status').textContent).toContain('first')
  act(()=>vi.advanceTimersByTime(2800))
  expect(screen.getByRole('status').textContent).toContain('Harry')
  act(()=>vi.advanceTimersByTime(2800))
  expect(screen.queryByRole('status')).toBeNull()
 })
 it('prioritizes the viewer own arrival and never repeats it on snapshots',()=>{
  const players=[player('other'),player('Harry')]
  const view=render(<ClubEntrances roomId="one" players={players} viewerId="Harry"/> )
  expect(screen.getByRole('status').textContent).toContain('Harry')
  view.rerender(<ClubEntrances roomId="one" players={[...players]} viewerId="Harry"/> )
  act(()=>vi.advanceTimersByTime(2800))
  expect(screen.getByRole('status').textContent).toContain('other')
  act(()=>vi.advanceTimersByTime(2800))
  view.rerender(<ClubEntrances roomId="one" players={[...players]} viewerId="Harry"/> )
  expect(screen.queryByRole('status')).toBeNull()
 })
 it('does not consume an entrance before membership and cosmetics arrive',()=>{
  const view=render(<ClubEntrances roomId="one" players={[player('Harry',{is_patron:undefined,club_identity:undefined})]}/> )
  expect(screen.queryByRole('status')).toBeNull()
  view.rerender(<ClubEntrances roomId="one" players={[player('Harry')]}/> )
  expect(screen.getByRole('status').textContent).toContain('Harry')
 })
 it('uses server time when the device clock is behind',()=>{
  noteServerTime(new Date(now+20_000).toISOString(),now,now,'response')
  render(<ClubEntrances roomId="one" players={[player('Harry',{joined_at:new Date(now+19_000).toISOString()})]}/> )
  expect(screen.getByRole('status').textContent).toContain('Harry')
 })
 it('ignores old arrivals, non-Patrons and players who left',()=>{
  render(<ClubEntrances roomId="one" players={[player('old',{joined_at:new Date(now-60_000).toISOString()}),player('member',{is_patron:false}),player('left',{draft_status:'left'})]}/> )
  expect(screen.queryByRole('status')).toBeNull()
 })
 it('clears the queue when animations are disabled or the room changes',()=>{
  const view=render(<ClubEntrances roomId="one" players={[player('first'),player('Harry')]}/> )
  fireEvent.click(screen.getByRole('checkbox'))
  act(()=>vi.advanceTimersByTime(2800))
  expect(screen.queryByRole('status')).toBeNull()
  fireEvent.click(screen.getByRole('checkbox'))
  expect(screen.queryByRole('status')).toBeNull()
  view.rerender(<ClubEntrances roomId="two" players={[player('new')]}/> )
  expect(screen.getByRole('status').textContent).toContain('new')
 })
})
