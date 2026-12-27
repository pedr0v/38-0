// Vite adds a modulepreload of the lazy file itself next to the import() that asks for it. When that
// preload fails, WebKit answers every later import() of the file with the same failure, without asking
// the server again until the page reloads: "try again" could never work in Safari. The preload only
// gains time when the import() first waits for a stylesheet, so without one the file is left out.
export function lazyFilePreloads(file: string, dependencies: string[]): string[] {
  if (dependencies.some((path) => path.endsWith('.css'))) return dependencies
  return dependencies.filter((path) => path !== file)
}
