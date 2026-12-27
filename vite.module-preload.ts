import type { Plugin, Rolldown } from 'vite'

// Vite adds a modulepreload of the lazy file itself next to the import() that asks for it. When that
// preload fails, WebKit answers every later import() of the file with the same failure, without asking
// the server again until the page reloads: "try again" could never work in Safari. The import() asks for
// the file right away unless it first waits for a stylesheet, so only then does the preload gain time.
export function lazyFilePreloads(): Plugin {
  let bundle: Rolldown.OutputBundle = {}
  // Vite leaves the stylesheets out of `dependencies`, so they are read from the chunks that import them.
  const hasStylesheet = (path: string) => {
    const output = bundle[path]
    return output?.type === 'chunk' && !!output.viteMetadata?.importedCss.size
  }
  return {
    name: 'lazy-file-preloads',
    apply: 'build',
    config: () => ({
      build: {
        modulePreload: {
          resolveDependencies: (file, dependencies) =>
            dependencies.some(hasStylesheet) ? dependencies : dependencies.filter((path) => path !== file),
        },
      },
    }),
    generateBundle: {
      order: 'pre',
      handler(_options, output) {
        bundle = output
      },
    },
  }
}
