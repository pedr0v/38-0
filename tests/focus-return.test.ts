// @vitest-environment jsdom
//
// `restoreFocusReturn` (src/focusReturn.ts): it leaves a focus something else already holds, and when
// the control is a new node it finds it again only among what the visitor can reach.
import './dom-setup'
import { afterEach, expect, it } from 'vitest'
import { rememberFocusReturn, restoreFocusReturn } from '../src/focusReturn'

const button = (name: string, parent: HTMLElement = document.body) => {
  const node = document.createElement('button')
  node.type = 'button'
  node.textContent = name
  parent.append(node)
  return node
}

afterEach(() => {
  document.body.replaceChildren()
})

it('leaves the focus where something else already took it', () => {
  const opener = button('Assinar')
  opener.focus()
  const target = rememberFocusReturn()!
  const other = button('Jogar')
  other.focus()
  restoreFocusReturn(target)
  expect(document.activeElement).toBe(other)
})

it('finds the control again outside hidden or inert parts of the page', () => {
  const opener = button('Assinar')
  opener.focus()
  const target = rememberFocusReturn()!
  opener.remove()
  for (const attribute of ['hidden', 'inert', 'aria-hidden']) {
    const part = document.createElement('div')
    part.setAttribute(attribute, attribute === 'aria-hidden' ? 'true' : '')
    document.body.append(part)
    button('Assinar', part)
  }
  const again = button('Assinar')
  restoreFocusReturn(target)
  expect(document.activeElement).toBe(again)
})
