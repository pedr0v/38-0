/**
 * Local ESLint plugin `local`. These rules guard project rules that a generic
 * lint rule cannot express. The reader of each message is often an agent, so
 * every message says what to do instead.
 *
 * - import-boundary: src/ (browser), supabase/functions/ (Deno), functions/
 *   (Cloudflare Pages Functions) and workers/ (Cloudflare Workers) ship to
 *   different runtimes. A file does not import from another of these folders,
 *   unless an allow entry in eslint.config.js names the pair and says why.
 * - no-silent-catch: a catch on the server does not drop a failure without a
 *   trace (AGENTS.md rule 5). It logs a reason, rethrows or returns a value
 *   that tells the caller the call failed.
 *
 * eslint.config.js decides which files each rule checks and holds the options.
 * tests/eslint-local-plugin.test.ts holds the RuleTester cases for every rule.
 */
import path from 'node:path'

const CODE_EXTENSION = /\.(?:d\.)?(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/

const toPosix = file => file.split(path.sep).join('/')
// Vite loads the same file behind ?raw, ?url, any other query and a #fragment.
const withoutQuery = spec => spec.split(/[?#]/)[0]
const isPath = spec => spec.startsWith('.') || spec.startsWith('/')

/**
 * The path an import names. A template with values names a folder: the text before its first
 * value, up to the last slash (`./i18n/${lang}.json` loads from ./i18n/).
 */
function staticSpecifier(node) {
  if (node?.type === 'Literal' && typeof node.value === 'string') return { spec: node.value }
  if (node?.type !== 'TemplateLiteral') return null
  const head = node.quasis[0].value.cooked
  if (node.quasis.length === 1) return { spec: head }
  const folder = head.slice(0, head.lastIndexOf('/') + 1)
  return folder ? { spec: folder, folder: true } : null
}

/** The folder of `zones` that holds `file` (a path relative to the root), or null. */
function zoneOf(file, zones) {
  return zones.find(zone => file === zone || file.startsWith(`${zone}/`)) ?? null
}

/** True when `file` matches a pattern. An import without an extension matches the pattern of its file. */
function matchesAny(file, patterns) {
  return patterns.some(pattern => path.posix.matchesGlob(file, pattern)
    || (!CODE_EXTENSION.test(file) && path.posix.matchesGlob(file, pattern.replace(CODE_EXTENSION, ''))))
}

const importBoundary = {
  meta: {
    type: 'problem',
    docs: { description: 'Keep each runtime folder from importing code of another runtime folder.' },
    schema: [{
      type: 'object',
      additionalProperties: false,
      required: ['zones'],
      properties: {
        zones: {
          description: 'Runtime folders, relative to the lint root, with the runtime each one ships to.',
          type: 'object',
          minProperties: 1,
          additionalProperties: { type: 'string', minLength: 1 },
        },
        allow: {
          description: 'Imports across folders that exist by design. Each one says why.',
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['from', 'to', 'because'],
            properties: {
              from: { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 } },
              to: { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 } },
              because: { type: 'string', minLength: 20 },
            },
          },
        },
      },
    }],
    messages: {
      crossing: '{{from}}/ ships to {{fromRuntime}} and {{to}}/ ships to {{toRuntime}}, so this file does not import {{target}}. '
        + 'Move the shared code into a module that every runtime already imports (an allow entry of local/import-boundary in eslint.config.js lists them), '
        + 'or keep a copy on each side. A new shared module gets its own allow entry, with its reason, in a PR of its own.',
      unknown: 'Use a literal path here, so lint can check which runtime folder this import loads.',
    },
  },
  create(context) {
    const [{ zones: runtimes, allow = [] }] = context.options
    // The longest folder first, so supabase/functions wins over functions.
    const zones = Object.keys(runtimes).sort((a, b) => b.length - a.length)
    const root = context.cwd
    const importer = toPosix(path.relative(root, context.physicalFilename))
    const from = zoneOf(importer, zones)
    if (!from) return {}
    const rules = allow.filter(entry => matchesAny(importer, entry.from))

    const check = (node, source) => {
      const found = staticSpecifier(source)
      if (!found) return context.report({ node, messageId: 'unknown' })
      const clean = withoutQuery(found.spec)
      if (!isPath(clean)) return
      const absolute = clean.startsWith('/') ? path.join(root, clean) : path.resolve(path.dirname(context.physicalFilename), clean)
      const target = toPosix(path.relative(root, absolute))
      const to = zoneOf(target, zones)
      // A folder above every runtime folder may hold any of them.
      if (found.folder && !to) return context.report({ node, messageId: 'unknown' })
      if (!to || to === from) return
      if (rules.some(entry => matchesAny(target, entry.to))) return
      context.report({
        node,
        messageId: 'crossing',
        data: { from, to, fromRuntime: runtimes[from], toRuntime: runtimes[to], target },
      })
    }

    const isImportMetaUrl = node => node?.type === 'MemberExpression'
      && node.object.type === 'MetaProperty' && node.object.meta.name === 'import' && node.property.name === 'url'

    return {
      'ImportDeclaration, ExportAllDeclaration, ExportNamedDeclaration[source], ImportExpression'(node) {
        check(node, node.source)
      },
      TSExternalModuleReference(node) {
        check(node, node.expression)
      },
      // A type import loads no code at run time, but it ties the folders together all the same:
      // a move or a rename on one side breaks the build of the other.
      TSImportType(node) {
        check(node, node.source ?? node.argument?.literal)
      },
      CallExpression(node) {
        if (node.callee.type === 'Identifier' && node.callee.name === 'require') check(node, node.arguments[0])
      },
      NewExpression(node) {
        if (node.callee.name === 'URL' && isImportMetaUrl(node.arguments[1])) check(node, node.arguments[0])
      },
    }
  },
}

// A handler that only names nothing to do: .catch(noop), .catch(ignore).
const NOOP = /^(?:noop|ignore|ignoreErrors?|swallow)$/i

// Type syntax that changes nothing at run time: `error as unknown`, `error!`, `error satisfies Error`, `<unknown>error`.
const TYPE_ONLY = new Set(['TSAsExpression', 'TSNonNullExpression', 'TSSatisfiesExpression', 'TSTypeAssertion'])

/** The expression under any type syntax around it: `(error as unknown)!` is `error` at run time. */
const unwrap = node => (TYPE_ONLY.has(node.type) ? unwrap(node.expression) : node)

/** True when an expression only yields undefined: `undefined`, `void 0`, `void error` or `void (error, 0)`. */
// Its callers unwrap the node first.
const isUndefined = node => (node.type === 'Identifier' && node.name === 'undefined')
  || (node.type === 'UnaryExpression' && node.operator === 'void' && isInert(node.argument))

/** True when an expression has no effect: `error`, `0`, `void error`. It only quiets an unused variable. */
const isInert = (expression) => {
  const node = unwrap(expression)
  return node.type === 'Identifier' || node.type === 'Literal' || isUndefined(node)
    || (node.type === 'SequenceExpression' && node.expressions.every(isInert))
}

/** True when an expression yields undefined and has no effect: `undefined`, `void 0`, `(error, undefined)`. */
const yieldsNothing = (expression) => {
  const node = unwrap(expression)
  return isUndefined(node)
    || (node.type === 'SequenceExpression' && node.expressions.every(isInert) && yieldsNothing(node.expressions.at(-1)))
}

/**
 * True when a statement does nothing: `;`, `void error;`, `return`, `return undefined`, or a block,
 * a label or an `if` on an inert test around those. A `continue` or a `break` in a catch skips the
 * failed item or ends the loop as quietly as a `return` without a value ends the function.
 */
const isNothing = statement => statement.type === 'EmptyStatement'
  || statement.type === 'ContinueStatement' || statement.type === 'BreakStatement'
  || (statement.type === 'BlockStatement' && statement.body.every(isNothing))
  || (statement.type === 'LabeledStatement' && isNothing(statement.body))
  || (statement.type === 'IfStatement' && isInert(statement.test)
    && isNothing(statement.consequent) && (!statement.alternate || isNothing(statement.alternate)))
  || (statement.type === 'ExpressionStatement' && isInert(statement.expression))
  || (statement.type === 'ReturnStatement' && (!statement.argument || yieldsNothing(statement.argument)))

/**
 * True when a catch body or handler does nothing with the failure. A body that only holds a
 * comment counts as nothing: the comment says why, but the logs never do. A body that returns a
 * fallback, sets a flag or calls something decides what the failure means, so it passes.
 * `return undefined` in a catch and `() => undefined` in a handler both count as nothing: the
 * caller gets the same undefined as from a call that found no value, so it cannot tell that the
 * call failed. Log why first, as the env read in supabase/functions/_shared/membershipRails.ts does.
 */
function doesNothing(body) {
  if (body.type === 'BlockStatement') return body.body.every(isNothing)
  return yieldsNothing(body)
}

/** True when a rejection handler does nothing: `noop`, `() => {}`, `function () {}`, `() => undefined`, `e => (e, undefined)`. */
function isSilentHandler(handler) {
  if (handler?.type === 'Identifier') return NOOP.test(handler.name)
  return (handler?.type === 'ArrowFunctionExpression' || handler?.type === 'FunctionExpression') && doesNothing(handler.body)
}

const noSilentCatch = {
  meta: {
    type: 'problem',
    docs: { description: 'Keep a caught failure from vanishing without a trace.' },
    schema: [],
    messages: {
      silent: 'This catch does nothing with the failure, so nobody can tell later why the call failed '
        + '(AGENTS.md rule 5: a path that refuses something logs why). '
        + 'Log a fixed reason with console.warn or console.error (no personal data), rethrow, '
        + 'or return a value that tells the caller it failed. A comment alone does not reach the logs.',
    },
  },
  create(context) {
    return {
      CatchClause(node) {
        if (doesNothing(node.body)) context.report({ node, messageId: 'silent' })
      },
      // .catch(handler) and .then(onFulfilled, handler) take the rejection handler at different places.
      'CallExpression[callee.type="MemberExpression"][callee.property.name=/^(?:catch|then)$/]'(node) {
        const handler = node.arguments[node.callee.property.name === 'catch' ? 0 : 1]
        if (isSilentHandler(handler)) context.report({ node: handler, messageId: 'silent' })
      },
    }
  },
}

export default {
  meta: { name: 'local' },
  rules: {
    'import-boundary': importBoundary,
    'no-silent-catch': noSilentCatch,
  },
}
