// @vitest-environment jsdom
// The text of the green and the red buttons reads at WCAG 4.5:1 or more in both themes, with the
// stylesheets of the app and with the critical CSS that index.html paints first.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { contrastRatio, createCssResolver, hex } from './css-computed'

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8')
const app = [read('src/index.css'), read('src/components/ConfirmSheet.css'), read('src/screens/GameEditorial.css')]
const critical = [/<style id="critical-shell-css">([\s\S]*?)<\/style>/.exec(read('index.html'))![1]]

const BUTTONS = {
  green: '<button class="btn green">Jogar</button>',
  'small green': '<button class="btn mini green">Aceitar</button>',
  red: '<button class="btn red">Sortear</button>',
  'small red': '<button class="btn mini red">Jogar com 10</button>',
  'red of a confirmation': '<div class="confirm-sheet"><div class="confirm-sheet-actions"><button class="btn red">Apagar</button></div></div>',
  'green of a live room': '<div class="room-ready-submit"><button class="btn green">Pronto</button></div>',
}

function colours(styles: string[], theme: string, width: number, markup: string) {
  document.documentElement.dataset.theme = theme
  document.body.innerHTML = markup
  const css = createCssResolver(styles, { width, height: 900 })
  const button = document.querySelector('button')!
  return { text: css.textColor(button), fill: css.background(button).color }
}

afterEach(() => {
  document.body.innerHTML = ''
  delete document.documentElement.dataset.theme
})

describe.each([390, 1440])('coloured buttons at %i px', (width) => {
  describe.each(['light', 'dark'])('%s theme', (theme) => {
    it.each(Object.entries(BUTTONS))('%s', (_name, markup) => {
      const { text, fill } = colours(app, theme, width, markup)
      expect(fill.a).toBe(1)
      expect(contrastRatio(text, fill), `${hex(text)} on ${hex(fill)}`).toBeGreaterThanOrEqual(4.5)
    })

    it('green in the first paint, with the colours of the app', () => {
      const first = colours(critical, theme, width, BUTTONS.green)
      const mounted = colours(app, theme, width, BUTTONS.green)
      expect(contrastRatio(first.text, first.fill)).toBeGreaterThanOrEqual(4.5)
      expect([hex(first.text), hex(first.fill)]).toEqual([hex(mounted.text), hex(mounted.fill)])
    })
  })

  it('keeps the colours of the light theme', () => {
    const light = (markup: string) => Object.values(colours(app, 'light', width, markup)).map(hex)
    expect(light(BUTTONS.green)).toEqual(['#faf3e3', '#19713a'])
    expect(light(BUTTONS.red)).toEqual(['#faf3e3', '#bd3327'])
  })
})
