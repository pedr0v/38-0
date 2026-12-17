/**
 * Leaves the focus on the page itself, where a browser leaves it when the focused button is
 * disabled. jsdom keeps it on the disabled button and ignores its blur(), so another control takes
 * the focus and leaves the page.
 */
export function loseFocus(): void {
  const probe = document.body.appendChild(document.createElement('input'))
  probe.focus()
  probe.remove()
  if (document.activeElement !== document.body) throw new Error('the focus is still on a control')
}
