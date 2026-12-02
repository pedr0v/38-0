// @vitest-environment jsdom
//
// The immersive screens beside the side rail of a desktop (desktop rework, D2): what a phone fixes
// to the bottom of the screen is a card in the flow of the page, because the strip at the bottom of
// the window is the anchor ad's. jsdom has no layout: the tests read the markup and the declared
// values of the stylesheets.
import './dom-setup'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { AppShellProvider } from '../src/appShell'
import { AppBottomBar } from '../src/components/appShell/AppBottomBar'
import { createCssResolver } from './css-computed'

const stylesheets = ['src/index.css', 'src/components/appShell/AppShell.css'].map((file) => readFileSync(resolve(__dirname, '..', file), 'utf8'))

function mount(mode: 'bar' | 'rail') {
  const rail = mode === 'rail'
  const view = render(
    <AppShellProvider value rail={rail}>
      <div className={`app app-shell-on${rail ? ' app-shell-rail' : ''}`}>
        <AppBottomBar className="room-bottombar" ariaLabel="Next action">
          <button type="button" className="btn green">Ready</button>
        </AppBottomBar>
      </div>
    </AppShellProvider>,
  )
  return view.container.querySelector('.app-bottombar') as HTMLElement
}

afterEach(() => {
  cleanup()
  document.documentElement.style.removeProperty('--shell-bottombar-h')
})

describe('AppBottomBar beside the side rail', () => {
  it('is a card in the flow of the page, and the page keeps no room for it', () => {
    const bar = mount('rail')
    expect(bar.className).toBe('app-bottombar is-docked room-bottombar')
    expect(bar.getAttribute('role')).toBe('group')
    expect(bar.getAttribute('aria-label')).toBe('Next action')
    expect(document.documentElement.style.getPropertyValue('--shell-bottombar-h')).toBe('')
    for (const width of [1024, 1280, 1440]) {
      const declared = createCssResolver(stylesheets, { width }).winners(bar)
      expect(declared.get('position')?.value, `position at ${width}px`).toBe('static')
      expect(declared.get('view-transition-name')?.value, `transition name at ${width}px`).toBe('none')
    }
  })

  it('stays the fixed bar of a phone, which tells the page its height', () => {
    const bar = mount('bar')
    expect(bar.className).toBe('app-bottombar room-bottombar')
    expect(document.documentElement.style.getPropertyValue('--shell-bottombar-h')).toMatch(/^\d+px$/)
    const declared = createCssResolver(stylesheets, { width: 390 }).winners(bar)
    expect(declared.get('position')?.value).toBe('fixed')
    expect(declared.get('view-transition-name')?.value).toBe('app-shell-bottombar')
  })
})
