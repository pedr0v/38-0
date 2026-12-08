// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { CareerTableScroll } from '../src/components/career/CareerTableScroll'

afterEach(cleanup)

it.each([
  { left: 305, right: 360.25, expected: 296 },
  { left: 19.75, right: 75, expected: 274 },
  { left: 35, right: 95, expected: 280 },
  { left: 305, right: 360.25, pointer: true, expected: 280 },
])('reveals clipped actions with space for the focus outline ($left–$right, expected scroll $expected)', ({ left, right, pointer, expected }) => {
  render(
    <CareerTableScroll label="Squad">
      <table><tbody><tr><td><button type="button">Sell</button></td></tr></tbody></table>
    </CareerTableScroll>,
  )
  const region = screen.getByRole('region', { name: 'Squad' })
  const action = screen.getByRole('button', { name: 'Sell' })
  Object.defineProperties(region, {
    clientLeft: { value: 1 },
    clientWidth: { value: 328 },
    scrollWidth: { value: 680 },
  })
  vi.spyOn(region, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 0, 330, 100))
  vi.spyOn(action, 'getBoundingClientRect').mockReturnValue(new DOMRect(left, 0, right - left, 44))

  region.scrollLeft = 280
  fireEvent.focus(region)
  expect(region.scrollLeft).toBe(280)

  if (pointer) vi.spyOn(action, 'matches').withImplementation(() => false, () => action.focus())
  else action.focus()
  expect(region.scrollLeft).toBe(expected)
  expect(region.scrollTop).toBe(0)
})
