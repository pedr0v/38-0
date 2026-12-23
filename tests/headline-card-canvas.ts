import { vi } from 'vitest'

// jsdom has no 2D canvas context and no document.fonts, so buildHeadlineCard (src/share.ts) rejects
// in the screen tests. This stub records every string each card draws, which is the text of the PNG
// a player saves or shares.
//
// toBlob calls back only when the test says so (exportAfterMs or exportCard). Until then the card's
// promise stays pending and the screen keeps no PNG, so "Save image" draws the card again: that is
// how a test reads the text of the image a player saves.
// One call a card made on its canvas context: the method, its arguments, and the styles it drew with.
export type HeadlineCardDraw = [method: string, args: unknown[], styles: string]

export interface HeadlineCardCanvas {
  // The strings of each card drawn so far, in draw order: one array per buildHeadlineCard call.
  cards: string[][]
  // The pixel size of the canvas of each card, by draw index.
  sizes: { width: number; height: number }[]
  // Every drawing call of each card, by draw index. Empty unless the test asks for it (`draws`):
  // a card is some 15,000 calls.
  draws: HeadlineCardDraw[][]
  // The PNG handed to each card's toBlob callback, by draw index.
  blobs: Blob[]
  // Calls back the toBlob of the card at this draw index with its PNG.
  exportCard: (index: number) => void
  // While on, every toBlob calls back at once with null, as a phone short of memory does: the card
  // gets no PNG and buildHeadlineCard rejects.
  failExports: (on: boolean) => void
  restore: () => void
}

const DRAW_METHODS = ['fillText', 'fillRect', 'strokeRect', 'beginPath', 'arc', 'fill', 'save', 'restore', 'translate', 'rotate', 'scale'] as const
const DRAW_STYLES = ['fillStyle', 'strokeStyle', 'lineWidth', 'font', 'textAlign', 'textBaseline'] as const

// The mean width of a character of each font of the card, as a share of the font size, measured in Chrome.
const CHARACTER_WIDTH: [font: string, share: number][] = [['Anton', 0.44], ['Archivo Narrow', 0.39], ['Courier Prime', 0.6]]

export function headlineCardTextWidth(text: string, font: string): number {
  const size = Number(/([\d.]+)px/.exec(font)?.[1])
  const share = CHARACTER_WIDTH.find(([name]) => font.includes(name))?.[1]
  if (!size || !share) throw new Error(`no width for the font ${font}`)
  // Half an emoji counts as half a character, so a cut that stops there shows.
  const halves = text.match(/\p{Surrogate}/gu)?.length ?? 0
  return ([...text].length - halves / 2) * size * share
}

// exportAfterMs: every card gets its PNG that long after toBlob, like a browser encoding it.
// draws: also keep every drawing call of each card (see HeadlineCardCanvas.draws).
// fontWidths: a text is as wide as its font size makes it, for a test of what fits or touches.
// antonWidths: the width of each Anton letter, as a share of the font size, for a test of where a letter
// falls. A text with any other letter keeps the mean width.
export function recordHeadlineCardCanvas(options: { exportAfterMs?: number; draws?: boolean; fontWidths?: boolean; antonWidths?: Record<string, number> } = {}): HeadlineCardCanvas {
  const textWidth = (text: string, font: string): number => {
    const shares = font.includes('Anton') ? [...text].map((letter) => options.antonWidths?.[letter]) : [undefined]
    if (shares.some((share) => share === undefined)) return headlineCardTextWidth(text, font)
    return shares.reduce<number>((sum, share) => sum + share!, 0) * Number(/([\d.]+)px/.exec(font)![1])
  }
  const cards: string[][] = []
  const sizes: { width: number; height: number }[] = []
  const draws: HeadlineCardDraw[][] = []
  const blobs: Blob[] = []
  const drawIndex = new WeakMap<HTMLCanvasElement, number>()
  const pending = new Map<number, BlobCallback>()
  const timers: ReturnType<typeof setTimeout>[] = []
  let failing = false
  const exportCard = (index: number) => {
    const callback = pending.get(index)
    if (!callback) throw new Error(`card ${index} has no pending toBlob`)
    pending.delete(index)
    const blob = new Blob([`headline card ${index}`], { type: 'image/png' })
    blobs[index] = blob
    callback(blob)
  }
  const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    const drawn: string[] = []
    const calls: HeadlineCardDraw[] = []
    drawIndex.set(this, cards.push(drawn) - 1)
    sizes.push({ width: this.width, height: this.height })
    draws.push(calls)
    // The card sets its styles as plain properties of this object; each call is kept with them.
    const context: Record<string, unknown> = {
      // A rough width per character is enough for the card's fit and wrap loops.
      measureText: (text: string) => ({ width: options.fontWidths ? textWidth(text, String(context.font)) : [...text].length * 12 }),
    }
    for (const method of DRAW_METHODS) {
      context[method] = (...args: unknown[]) => {
        if (method === 'fillText') drawn.push(args[0] as string)
        if (options.draws) calls.push([method, args, DRAW_STYLES.map((style) => String(context[style])).join('|')])
      }
    }
    return context
  } as unknown as typeof HTMLCanvasElement.prototype.getContext)
  const toBlob = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, callback: BlobCallback) {
    const index = drawIndex.get(this)
    if (index === undefined) return
    if (failing) {
      callback(null)
      return
    }
    pending.set(index, callback)
    if (options.exportAfterMs !== undefined) timers.push(setTimeout(() => exportCard(index), options.exportAfterMs))
  })
  const fonts = Object.getOwnPropertyDescriptor(document, 'fonts')
  Object.defineProperty(document, 'fonts', { configurable: true, value: { load: () => Promise.resolve([]) } })
  return {
    cards,
    sizes,
    draws,
    blobs,
    exportCard,
    failExports: (on) => { failing = on },
    restore: () => {
      timers.forEach((timer) => clearTimeout(timer))
      getContext.mockRestore()
      toBlob.mockRestore()
      if (fonts) Object.defineProperty(document, 'fonts', fonts)
      else delete (document as { fonts?: unknown }).fonts
    },
  }
}

// The verdict and standout lines under the scorecard: what the card draws between the label of the
// result cell (the 4th cell) and the lineup header.
export function headlineCardFootLines(drawn: string[], resultLabel: string, lineupHeader: string): string[] {
  const start = drawn.indexOf(resultLabel.toUpperCase())
  const end = drawn.indexOf(lineupHeader)
  if (start < 0 || end < start) throw new Error(`card without ${resultLabel} / ${lineupHeader}: ${JSON.stringify(drawn)}`)
  return drawn.slice(start + 1, end)
}
