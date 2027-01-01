import { expect, it } from 'vitest'
import { paperInsertDestination, paperInsertUrl } from '../src/paperInsertLink'

const device = (userAgent: string, maxTouchPoints = 0) => paperInsertDestination({ userAgent, maxTouchPoints })

it('sends each device to its own store, and a computer to the site', () => {
  expect(device('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', 5)).toBe('app_store')
  expect(device('Mozilla/5.0 (iPad; CPU OS 12_5 like Mac OS X)', 5)).toBe('app_store')
  // An iPad since iPadOS 13 says it is a Mac.
  expect(device('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5)).toBe('app_store')
  expect(device('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')).toBe('site')
  expect(device('Mozilla/5.0 (Linux; Android 15; Pixel 9)', 5)).toBe('google_play')
  expect(device('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 10)).toBe('site')
})

it('carries the campaign and the slot each store and the site can read', () => {
  expect(paperInsertUrl('app_store', 'footer')).toBe('https://apps.apple.com/app/id6818821786?ct=38zero-paper_insert')
  expect(paperInsertUrl('app_store', 'footer', '123')).toBe('https://apps.apple.com/app/id6818821786?pt=123&ct=38zero-paper_insert')
  expect(paperInsertUrl('site', 'homeBand'))
    .toBe('https://estalo.xyz/?utm_source=38zero&utm_medium=referral&utm_campaign=paper_insert&utm_content=homeBand')
  const play = new URL(paperInsertUrl('google_play', 'draft'))
  expect(play.origin + play.pathname).toBe('https://play.google.com/store/apps/details')
  expect(play.searchParams.get('id')).toBe('com.estalo.estalo')
  expect(play.searchParams.get('referrer'))
    .toBe('utm_source=38zero&utm_medium=referral&utm_campaign=paper_insert&utm_content=draft')
})
