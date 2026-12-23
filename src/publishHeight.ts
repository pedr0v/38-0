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

/** The `ref` of the connection bars: what sticks under them reads `--connection-bar-h`, whatever lines the text takes. */
export const connectionBarRef = (node: HTMLElement | null) => (node ? publishHeight(node, '--connection-bar-h') : undefined)
