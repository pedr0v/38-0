import path from 'node:path'
import { fileURLToPath } from 'node:url'

export function flagMetadataErrors(registry, today = new Date().toISOString().slice(0, 10)) {
  const errors = []
  for (const [key, { owner, removeBy }] of Object.entries(registry)) {
    if (!/^@[\w-]+$/.test(owner)) errors.push(`${key}: set the responsible @handle in the flag registry.`)
    const date = new Date(`${removeBy}T00:00:00Z`)
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== removeBy) {
      errors.push(`${key}: set a valid removal date (YYYY-MM-DD) in the flag registry.`)
    } else if (removeBy < today) {
      errors.push(`${key} expired on ${removeBy}. Remove the flag and its dead code path (${owner}).`)
    }
  }
  return errors
}

const root = fileURLToPath(new URL('..', import.meta.url))
const metadataFile = path.join(root, 'src/flags/metadata.ts')
// Every spelling TypeScript or Vite resolves to the metadata module.
const metadataSpellings = ['', '.ts', '.js', '.mts', '.mjs', '.tsx', '.jsx']
  .map(ext => metadataFile.replace(/\.ts$/, ext))

const resolveFrom = (dir, spec) => spec.startsWith('/') ? path.join(root, spec) : path.resolve(dir, spec)
const isPath = spec => spec.startsWith('.') || spec.startsWith('/')
// Vite loads the same file behind ?raw, ?url, any other query and a #fragment.
const withoutQuery = spec => spec.split(/[?#]/)[0]
// macOS and Windows resolve ./flags/Metadata to the same file.
const samePath = (a, b) => a.toLowerCase() === b.toLowerCase()
const globMatches = (file, pattern) => path.matchesGlob(file.toLowerCase(), pattern.toLowerCase())

function staticSpecifier(node) {
  if (node?.type === 'Literal' && typeof node.value === 'string') return { spec: node.value }
  if (node?.type !== 'TemplateLiteral') return null
  const parts = node.quasis.map(quasi => quasi.value.cooked)
  // An interpolated path reaches whatever its variable holds, so it is a glob over every directory.
  return parts.length > 1 ? { glob: parts.join('**') } : { spec: parts[0] }
}

export const metadataImportRule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      bundle: 'Flag metadata stays out of the client bundle. Read defaultOn and surface from src/flags/registry.ts.',
      unknown: 'Use a literal path here so lint can prove it does not load src/flags/metadata.ts, which stays out of the client bundle.',
    },
  },
  create(context) {
    const dir = path.dirname(context.physicalFilename)

    const checkSource = (node, source) => {
      const found = staticSpecifier(source)
      if (!found || (found.glob && !isPath(found.glob))) return context.report({ node, messageId: 'unknown' })
      const target = withoutQuery(found.spec ?? found.glob)
      if (!isPath(target)) return
      const resolved = resolveFrom(dir, target)
      const reaches = found.glob
        ? metadataSpellings.some(file => globMatches(file, resolved))
        : metadataSpellings.some(file => samePath(file, resolved))
      if (reaches) context.report({ node, messageId: 'bundle' })
    }

    const checkGlob = (node, [patterns, options]) => {
      const list = patterns?.type === 'ArrayExpression' ? patterns.elements : [patterns]
      const specs = list.map(staticSpecifier)
      // Options lint cannot read (a variable, a call, a spread) may set base to src/flags.
      const opaqueOptions = options && (options.type !== 'ObjectExpression'
        || options.properties.some(property => property.type !== 'Property' || property.computed))
      const baseProperty = options?.type === 'ObjectExpression'
        ? options.properties.find(property => property.key?.name === 'base' || property.key?.value === 'base')
        : undefined
      const base = baseProperty ? staticSpecifier(baseProperty.value) : { spec: '.' }
      if (opaqueOptions || specs.some(found => !found?.spec) || !base?.spec) {
        return context.report({ node, messageId: 'unknown' })
      }
      const baseDir = resolveFrom(dir, base.spec)
      const matches = pattern => globMatches(metadataFile, resolveFrom(baseDir, pattern))
      const positive = specs.map(found => found.spec).filter(spec => !spec.startsWith('!'))
      const negative = specs.map(found => found.spec.slice(1)).filter((_, i) => specs[i].spec.startsWith('!'))
      if (positive.some(matches) && !negative.some(matches)) context.report({ node, messageId: 'bundle' })
    }

    const isImportMetaGlob = callee => callee.type === 'MemberExpression'
      && callee.object.type === 'MetaProperty' && callee.object.meta.name === 'import'
      && /^glob/.test(callee.property.name)
    const isImportMetaUrl = node => node?.type === 'MemberExpression'
      && node.object.type === 'MetaProperty' && node.object.meta.name === 'import' && node.property.name === 'url'

    return {
      'ImportDeclaration, ExportAllDeclaration, ExportNamedDeclaration[source], ImportExpression'(node) {
        checkSource(node, node.source)
      },
      TSExternalModuleReference(node) {
        checkSource(node, node.expression)
      },
      CallExpression(node) {
        if (node.callee.type === 'Identifier' && node.callee.name === 'require') checkSource(node, node.arguments[0])
        else if (isImportMetaGlob(node.callee)) checkGlob(node, node.arguments)
      },
      NewExpression(node) {
        if (node.callee.name === 'URL' && isImportMetaUrl(node.arguments[1])) checkSource(node, node.arguments[0])
      },
    }
  },
}
