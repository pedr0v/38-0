// The boot script of index.html decides the shell of the site before the first paint: the tab bar
// of a phone (`html.app-shell`) or the side rail of a desktop (`html.app-shell-rail`). The two
// first-paint tests run that part of the script against a fake <html> and the window of the test
// (its localStorage, its matchMedia), and compare the answer with what the app decides.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

export const indexHtml = readFileSync(resolve(__dirname, '..', 'index.html'), 'utf8')

const bootDecision = /(var root = document\.documentElement[\s\S]*?)window\.__38ZERO_BOOT/.exec(indexHtml)?.[1]

/** The classes and Career decision the boot script leaves on <html>. */
export function bootShell({ native = false, composed = false, storedAuth = false }: { native?: boolean; composed?: boolean; storedAuth?: boolean } = {}) {
  if (!bootDecision) throw new Error('index.html: the app shell block of the boot script was not found')
  const root = document.createElement('html')
  if (native) root.classList.add('native-shell')
  if (composed) root.setAttribute('data-career-composed', '')
  new Function('document', 'localStorage', 'matchMedia', 'location', 'params', 'storedAuth', bootDecision)(
    { documentElement: root }, window.localStorage, window.matchMedia, window.location, new URLSearchParams(window.location.search), storedAuth,
  )
  root.classList.remove('native-shell')
  return root
}

export function bootShellClasses(options?: { native?: boolean }): string[] {
  return [...bootShell(options).classList].sort()
}

/** A `matchMedia` that answers the width queries of the app for a window `width()` px wide. */
export function widthMedia(width: () => number): (query: string) => MediaQueryList {
  return (query) => {
    const max = /^\(max-width:\s*(\d+)px\)$/.exec(query)
    const min = /^\(min-width:\s*(\d+)px\)$/.exec(query)
    return {
      matches: max ? width() <= Number(max[1]) : min ? width() >= Number(min[1]) : false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }
  }
}
