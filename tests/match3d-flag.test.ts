// @vitest-environment jsdom
//
// The 3D Manager broadcast follows the remote flag `match_3d` (src/match3d/flag.ts): off with no
// answer, on when the device's answer (or the QA override) says so, and pinned for the page load.
import './dom-setup'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { REMOTE_FLAGS_CACHE_KEY, REMOTE_FLAGS_OVERRIDE_KEY, resetRemoteFlagsForTests } from '../src/remoteFlags'
import { match3dEnabled } from '../src/match3d/flag'
import { ANALYTICS_OPT_OUT_KEY } from '../src/posthogCommon'

beforeEach(() => {
  vi.stubEnv('VITE_MATCH_3D', '')
  localStorage.clear()
  resetRemoteFlagsForTests()
})

afterEach(() => {
  vi.unstubAllEnvs()
  localStorage.clear()
  resetRemoteFlagsForTests()
})

it('is off when PostHog has not answered about match_3d', () => {
  expect(match3dEnabled()).toBe(false)
})

it('is off when the answer says false', () => {
  localStorage.setItem(REMOTE_FLAGS_CACHE_KEY, JSON.stringify({ v: 1, at: Date.now(), asked: Date.now(), flags: { match_3d: false } }))
  expect(match3dEnabled()).toBe(false)
})

it('is on when the kept answer turns match_3d on', () => {
  localStorage.setItem(REMOTE_FLAGS_CACHE_KEY, JSON.stringify({ v: 1, at: Date.now(), asked: Date.now(), flags: { match_3d: true } }))
  expect(match3dEnabled()).toBe(true)
})

it('is on with the QA override, and keeps the first value for the page load', () => {
  localStorage.setItem(REMOTE_FLAGS_OVERRIDE_KEY, JSON.stringify({ match_3d: true }))
  expect(match3dEnabled()).toBe(true)
  localStorage.setItem(REMOTE_FLAGS_OVERRIDE_KEY, JSON.stringify({ match_3d: false }))
  expect(match3dEnabled()).toBe(true)
})

it('pins 3D off on the first production read with opt-out and a positive QA override', () => {
  vi.stubEnv('DEV', false)
  const override = JSON.stringify({ match_3d: true })
  localStorage.setItem(ANALYTICS_OPT_OUT_KEY, '1')
  localStorage.setItem(REMOTE_FLAGS_CACHE_KEY, JSON.stringify({ v: 1, at: Date.now(), flags: { match_3d: true } }))
  localStorage.setItem(REMOTE_FLAGS_OVERRIDE_KEY, override)

  expect(match3dEnabled()).toBe(false)
  expect(localStorage.getItem(REMOTE_FLAGS_CACHE_KEY)).toBeNull()
  expect(localStorage.getItem(REMOTE_FLAGS_OVERRIDE_KEY)).toBe(override)

  localStorage.removeItem(ANALYTICS_OPT_OUT_KEY)
  expect(match3dEnabled()).toBe(false)
  resetRemoteFlagsForTests()
  expect(match3dEnabled()).toBe(true)
})

it('keeps the development switch even with analytics opted out', () => {
  localStorage.setItem(ANALYTICS_OPT_OUT_KEY, '1')
  vi.stubEnv('VITE_MATCH_3D', '1')
  expect(match3dEnabled()).toBe(true)
})
