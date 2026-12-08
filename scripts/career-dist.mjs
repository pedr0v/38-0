import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, statSync, copyFileSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'

const entryTag = /<script type="module"[^>]* src="(\/assets\/[^"]+)"[^>]*><\/script>/g
const assetLink = /(?:<noscript><link[^>]* href="\/assets\/[^"]+"[^>]*><\/noscript>)|<link[^>]* href="(\/assets\/[^"]+)"[^>]*>/g
const safePath = /^\/assets\/[\w.$-]+$/
const manifestTag = /<script type="application\/json" id="career-entry-graphs">([^<]+)<\/script>/
const hash = bytes => createHash('sha256').update(bytes).digest('hex')

function extractEntry(html) {
  const entries = [...html.matchAll(entryTag)]
  if (entries.length !== 1) throw new Error('Expected exactly one built SPA entry')
  const graph = { entry: entries[0][1], preloads: [], styles: [] }
  const shell = html.replace(entryTag, '').replace(assetLink, (tag, path) => {
    if (!path) return ''
    if (tag.includes('rel="modulepreload"')) graph.preloads.push(path)
    else if (path.endsWith('.css')) graph.styles.push(path)
    else return tag
    return ''
  })
  return { shell, graph }
}

function assetInventory(dist) {
  return Object.fromEntries(readdirSync(join(dist, 'assets')).sort().map(name => {
    const path = '/assets/' + name
    if (!safePath.test(path)) throw new Error('Unexpected asset path: ' + path)
    return [path, hash(readFileSync(join(dist, '.' + path)))]
  }))
}

function sameAsset(path, digest, hashes) {
  if (path in hashes && hashes[path] !== digest) throw new Error('Career graph asset collision: ' + path)
}

export function readCareerGraphs(html) {
  const manifest = manifestTag.exec(html)
  if (!manifest) return null
  const value = JSON.parse(manifest[1])
  if (!/^[0-9a-f]{40}$/.test(value.baselineSha)) throw new Error('Missing Career baseline SHA')
  for (const name of ['baseline', 'career', 'bootstrap']) {
    const graph = value[name]
    if (!graph || !Object.hasOwn(graph.assets, graph.entry)) throw new Error('Missing Career graph: ' + name)
    for (const path of [graph.entry, ...graph.preloads, ...graph.styles]) {
      if (!Object.hasOwn(graph.assets, path)) throw new Error('Undeclared Career entry asset: ' + path)
    }
    for (const [path, digest] of Object.entries(graph.assets)) {
      if (!safePath.test(path) || !/^[a-f0-9]{64}$/.test(digest)) throw new Error('Invalid Career asset: ' + path)
    }
  }
  if (value.baseline.entry === value.career.entry) throw new Error('Career graphs must have different entries')
  return value
}

export function verifyCareerDist(dist) {
  const html = readFileSync(join(dist, 'index.html'), 'utf8')
  const graphs = readCareerGraphs(html)
  if (!graphs) throw new Error('Missing Career graph manifest in dist/index.html')
  const { graph } = extractEntry(html)
  if (graph.entry !== graphs.bootstrap.entry || graph.styles.length || graph.preloads.length) {
    throw new Error('The initial document must only declare the Career bootstrap')
  }
  const actual = assetInventory(dist)
  const inventory = {}
  for (const graph of [graphs.baseline, graphs.career, graphs.bootstrap]) {
    for (const [path, digest] of Object.entries(graph.assets)) {
      sameAsset(path, digest, inventory)
      inventory[path] = digest
      if (actual[path] !== digest) throw new Error('Missing or modified Career asset: ' + path)
    }
  }
  if (Object.keys(actual).length !== Object.keys(inventory).length) throw new Error('Unlisted assets in Career dist')
  return graphs
}

export function composeCareerDist(dist, baselineDist, baselineSha) {
  const baselineHtml = readFileSync(join(baselineDist, 'index.html'), 'utf8')
  const candidateHtml = readFileSync(join(dist, 'index.html'), 'utf8')
  if (readCareerGraphs(baselineHtml)) throw new Error('The Career baseline must supply an independent Play entry')
  const baseline = extractEntry(baselineHtml).graph
  const { shell, graph: career } = extractEntry(candidateHtml)
  const baselineAssets = assetInventory(baselineDist)
  const baselineEntry = readFileSync(join(baselineDist, '.' + baseline.entry))
  const baselineStats = {
    sha256: hash(baselineEntry),
    rawBytes: baselineEntry.length,
    gzipBytes: gzipSync(baselineEntry).length,
  }
  const candidateAssets = assetInventory(dist)
  const viteManifest = JSON.parse(readFileSync(join(dist, '.vite/manifest.json'), 'utf8'))
  const bootstrapEntry = 'src/careerBootstrap.ts'
  const bootstrapAssets = {}
  const visit = key => {
    const chunk = viteManifest[key]
    const path = '/' + chunk.file
    if (Object.hasOwn(bootstrapAssets, path)) return
    bootstrapAssets[path] = candidateAssets[path]
    for (const dependency of chunk.imports ?? []) visit(dependency)
  }
  visit(bootstrapEntry)
  const bootstrap = {
    entry: '/' + viteManifest[bootstrapEntry].file,
    preloads: [], styles: [], assets: bootstrapAssets,
  }
  baseline.assets = baselineAssets
  career.assets = { ...candidateAssets }
  delete career.assets[bootstrap.entry]
  for (const [path, digest] of Object.entries(baselineAssets)) sameAsset(path, digest, candidateAssets)
  for (const path of Object.keys(baselineAssets)) {
    if (!Object.hasOwn(candidateAssets, path)) {
      copyFileSync(join(baselineDist, '.' + path), join(dist, '.' + path))
    }
  }
  const graphs = { baselineSha, baseline, career, bootstrap }
  const markup = [
    '<script type="application/json" id="career-entry-graphs">' + JSON.stringify(graphs) + '</script>',
    '<script type="module" crossorigin src="' + bootstrap.entry + '"></script>',
  ].join('\n    ')
  writeFileSync(join(dist, 'index.html'), shell.replace(/<html\b/, '<html data-career-composed').replace('</body>', '  ' + markup + '\n  </body>'))
  rmSync(join(dist, '.vite'), { recursive: true })
  verifyCareerDist(dist)
  const additionalBytes = Object.keys(baselineAssets).filter(path => !(path in candidateAssets))
    .reduce((bytes, path) => bytes + statSync(join(dist, '.' + path)).size, 0)
  return { baselineSha, baselineEntry: baseline.entry, careerEntry: career.entry, baselineStats, additionalBytes }
}
