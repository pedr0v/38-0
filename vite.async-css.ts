import type { PluginOption } from 'vite'

const linkTagPattern = /<link\b([^>]*?)>/gi

function readAttribute(attributes: string, name: string): string | null {
  const match = attributes.match(new RegExp(`\\b${name}\\s*=\\s*(["'])(.*?)\\1`, 'i'))
  return match?.[2] ?? null
}

function hasAttribute(attributes: string, name: string): boolean {
  return new RegExp(`\\b${name}(?:\\s*=|\\s|$)`, 'i').test(attributes)
}

function isBuildStylesheet(href: string | null): href is string {
  return !!href && /(?:^|\/)assets\/[^"']+\.css(?:\?|$)/.test(href)
}

function renderAsyncStylesheetLink(href: string, attributes: string): string {
  const crossorigin = hasAttribute(attributes, 'crossorigin') ? ' crossorigin' : ''
  return [
    `<link rel="preload" as="style" href="${href}"${crossorigin} onload="this.onload=null;this.rel='stylesheet'">`,
    `<noscript><link rel="stylesheet" href="${href}"${crossorigin}></noscript>`,
  ].join('')
}

export function asyncStylesheetLinks(): PluginOption {
  return {
    name: 'async-stylesheet-links',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        return html.replace(linkTagPattern, (tag, attributes: string) => {
          const rel = readAttribute(attributes, 'rel')
          const href = readAttribute(attributes, 'href')
          if (rel !== 'stylesheet' || !isBuildStylesheet(href)) return tag
          return renderAsyncStylesheetLink(href, attributes)
        })
      },
    },
  }
}
