// @vitest-environment jsdom
//
// The career boot script reads the entry graphs that the build writes into the page and refuses a
// manifest it cannot read before it requests any module.
import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => {
  document.getElementById('career-entry-graphs')?.remove()
  vi.resetModules()
})

function writeManifest(text: string) {
  const manifest = document.createElement('script')
  manifest.id = 'career-entry-graphs'
  manifest.type = 'application/json'
  manifest.textContent = text
  document.body.append(manifest)
}

const graph = { entry: '/assets/play-test.js', preloads: [], styles: [] }

describe('career entry graphs', () => {
  it.each([
    ['a graph without its entry', { baseline: { preloads: [], styles: [] }, career: graph }],
    ['a graph whose styles are not a list of text', { baseline: graph, career: { ...graph, styles: [1] } }],
    ['a missing career graph', { baseline: graph }],
    ['a list', [graph, graph]],
    ['null', null],
  ])('refuses %s', async (_case, manifest) => {
    writeManifest(JSON.stringify(manifest))
    await expect(import('../src/careerBootstrap')).rejects.toThrow(TypeError)
    expect(document.querySelector('script[src$="-test.js"]')).toBeNull()
  })
})
