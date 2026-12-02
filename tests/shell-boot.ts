// The boot script of index.html decides the shell of the site before the first paint: the tab bar
// of a phone (`html.app-shell`) or the side rail of a desktop (`html.app-shell-rail`). The two
// first-paint tests run that part of the script against a fake <html> and the window of the test
// (its localStorage, its matchMedia), and compare the answer with what the app decides.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

export const indexHtml = readFileSync(resolve(__dirname, '..', 'index.html'), 'utf8')

const bootDecision = /\/\/ The app shell of the site \(src\/appShell\.ts\)[\s\S]*?(try \{\s*var root = document\.documentElement[\s\S]*?\} catch \(e\) \{\})\s*window\.__38ZERO_BOOT/.exec(indexHtml)?.[1]

/** The classes the boot script leaves on <html>. `native`: the build of the store apps marked it. */
export function bootShellClasses({ native = false }: { native?: boolean } = {}): string[] {
  if (!bootDecision) throw new Error('index.html: the app shell block of the boot script was not found')
  const classes = new Set<string>(native ? ['native-shell'] : [])
  const fakeDocument = { documentElement: { classList: { contains: (name: string) => classes.has(name), add: (name: string) => { classes.add(name) } } } }
  new Function('document', 'localStorage', 'matchMedia', bootDecision)(fakeDocument, window.localStorage, window.matchMedia)
  classes.delete('native-shell')
  return [...classes].sort()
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
