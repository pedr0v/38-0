/**
 * Whether the browser draws a focus indicator on `element` (`:focus-visible`): a keyboard or switch
 * focus, and a text field focused whatever way. A browser that does not know the selector throws on
 * it; the caller says what counts then with `fallback`.
 */
export function matchesFocusVisible(element: Element, fallback: boolean): boolean {
  try {
    return element.matches(':focus-visible')
  } catch {
    return fallback
  }
}
