// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { matchesFocusVisible } from '../src/focusVisible'

describe('matchesFocusVisible', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('answers what the browser says about :focus-visible, whatever the fallback', () => {
    const button = document.createElement('button')
    const matches = vi.spyOn(button, 'matches').mockReturnValue(true)
    expect(matchesFocusVisible(button, false)).toBe(true)
    expect(matches).toHaveBeenCalledWith(':focus-visible')

    matches.mockReturnValue(false)
    expect(matchesFocusVisible(button, true)).toBe(false)
  })

  it('answers the fallback when the browser does not know the selector', () => {
    const button = document.createElement('button')
    vi.spyOn(button, 'matches').mockImplementation(() => {
      throw new DOMException("':focus-visible' is not a valid selector", 'SyntaxError')
    })
    expect(matchesFocusVisible(button, true)).toBe(true)
    expect(matchesFocusVisible(button, false)).toBe(false)
  })
})
