// @vitest-environment jsdom
import './dom-setup'
import { fireEvent, render } from '@testing-library/react'
import { expect, it } from 'vitest'
import { BroadcastCommentary } from '../src/components/Broadcast'

it('follows new plays only while the reader is at the end of the feed', () => {
  const events = [{ key: 1, minute: 1, content: 'Kick-off' }]
  const view = render(<BroadcastCommentary events={events} emptyText="Live" />)
  const feed = view.container.querySelector('.commentary') as HTMLDivElement
  let height = 1000
  Object.defineProperties(feed, {
    scrollHeight: { get: () => height }, clientHeight: { value: 200 },
  })
  feed.scrollTop = 800
  fireEvent.scroll(feed)
  height = 1100
  view.rerender(<BroadcastCommentary events={[...events, { key: 2, content: 'Goal' }]} emptyText="Live" />)
  expect(feed.scrollTop).toBe(1100)
  feed.scrollTop = 120
  fireEvent.scroll(feed)
  height = 1200
  view.rerender(<BroadcastCommentary events={[...events, { key: 3, content: 'Another play' }]} emptyText="Live" />)
  expect(feed.scrollTop).toBe(120)
  feed.scrollTop = 1000
  fireEvent.scroll(feed)
  height = 1300
  view.rerender(<BroadcastCommentary events={[...events, { key: 4, content: 'Final whistle' }]} emptyText="Live" />)
  expect(feed.scrollTop).toBe(1300)
  expect(document.documentElement.scrollTop).toBe(0)
})
