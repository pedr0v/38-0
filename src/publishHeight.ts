/** Keeps the height of `node` in the CSS variable `property` of the root. Returns what stops it and removes the variable. */
export function publishHeight(node: HTMLElement, property: string): () => void {
  const root = document.documentElement
  const publish = () => root.style.setProperty(property, `${Math.ceil(node.getBoundingClientRect().height)}px`)
  publish()
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(publish)
  observer?.observe(node)
  return () => {
    observer?.disconnect()
    root.style.removeProperty(property)
  }
}

const heightRef = (property: string) => (node: HTMLElement | null) => (node ? publishHeight(node, property) : undefined)

/** The `ref` of the connection bars: what sticks under them reads `--connection-bar-h`, whatever lines the text takes. */
export const connectionBarRef = heightRef('--connection-bar-h')

/** The `ref` of the notice of a download: the page keeps `--update-notice-h` clear for the focused control. */
export const updateNoticeRef = heightRef('--update-notice-h')
