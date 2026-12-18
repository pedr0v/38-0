import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'
import { REMOTE_FLAG_KEYS } from './src/flags/registry.ts'
import { flagMetadata } from './src/flags/metadata.ts'
import { flagMetadataErrors } from './scripts/flag-lint.mjs'

const readers = ['remoteFlag', 'remoteFlagUnexposed', 'remoteFlagVariant']
const sdkRead = '/^(isFeatureEnabled|getFeatureFlag|getFeatureFlagResult|getFeatureFlagPayloads?|onFeatureFlags|featureFlags)$/'
const reader = '/^remoteFlag(Unexposed|Variant)?$/'
const registered = REMOTE_FLAG_KEYS.map(key => `[arguments.0.value=${JSON.stringify(key)}]`).join(', ')
const flagReads = [
  {
    selector: [
      `MemberExpression[computed=false][property.name=${sdkRead}]`,
      `MemberExpression[computed=true][property.value=${sdkRead}]`,
      `ObjectPattern > Property[key.name=${sdkRead}]`,
      `ObjectPattern > Property[key.value=${sdkRead}]`,
      `ImportSpecifier[imported.name=${sdkRead}]`,
      `CallExpression[callee.name=${sdkRead}]`,
    ].join(', '),
    message: 'Read flags through remoteFlag, remoteFlagUnexposed or remoteFlagVariant in src/remoteFlags.ts using a registered key.',
  },
  {
    selector: `CallExpression:matches([callee.name=${reader}], [callee.property.name=${reader}], [callee.property.value=${reader}]):not(:matches(${registered}))`,
    message: 'Use a literal flag key registered in src/flags/registry.ts. Register new flags there with defaultOn: false.',
  },
  ...readers.map(name => ({
    selector: [
      `ImportSpecifier[imported.name="${name}"][local.name!="${name}"]`,
      `ExportSpecifier[local.name="${name}"][exported.name!="${name}"]`,
      `ObjectPattern > Property[key.name="${name}"][value.name!="${name}"]`,
    ].join(', '),
    message: `Use ${name} under its own name so lint can check the registered key.`,
  })),
  {
    // An allowlist, not a list of bypasses: a reader may only be called, declared, imported,
    // exported or destructured under its own name, so (0, f)(), [f][0](), Reflect.apply(f)
    // and any shape nobody thought of yet fail too.
    selector: [
      `Identifier[name=${reader}]:not(${[
        'CallExpression > .callee',
        'CallExpression > MemberExpression.callee > .property',
        'ImportSpecifier > Identifier',
        'ExportSpecifier > Identifier',
        'FunctionDeclaration > .id',
        'ObjectPattern > Property > Identifier',
        'TSTypeQuery > .exprName',
      ].join(', ')})`,
      `MemberExpression[property.value=${reader}]:not(CallExpression > .callee)`,
    ].join(', '),
    message: 'Call remoteFlag, remoteFlagUnexposed or remoteFlagVariant directly with a literal registered key, not through another name, call, apply or bind.',
  },
]

const metadataPath = '(^|\\/)flags\\/metadata(\\.[jt]s)?$'
const siblingMetadataPath = '^\\.\\/metadata(\\.[jt]s)?$'
const metadataImports = path => [
  'ImportDeclaration', 'ImportExpression', 'ExportNamedDeclaration', 'ExportAllDeclaration',
].flatMap(node => [
  `${node}[source.value=/${path}/]`,
  `${node} > TemplateLiteral.source > TemplateElement[value.cooked=/${path}/]`,
])
const metadataImport = path => ({
  selector: metadataImports(path).join(', '),
  message: 'Flag metadata stays out of the client bundle. Read defaultOn and surface from src/flags/registry.ts.',
})

export function createConfig(today = new Date().toISOString().slice(0, 10)) {
  const metadataErrors = flagMetadataErrors(flagMetadata, today)
  return defineConfig([
    globalIgnores([
      'dist',
      'android/.gradle',
      'android/**/build',
      'android/app/src/main/assets/public',
      'ios/App/App/public',
    ]),
    {
      // A disable comment that no longer suppresses anything fails the lint.
      linterOptions: { reportUnusedDisableDirectives: 'error' },
    },
    {
      files: ['**/*.{ts,tsx}'],
      extends: [
        js.configs.recommended,
        tseslint.configs.recommended,
        reactHooks.configs.flat.recommended,
        reactRefresh.configs.vite,
      ],
      languageOptions: {
        globals: globals.browser,
      },
      rules: {
        // This codebase intentionally resets request/loading state when an external scope changes.
        // The React Compiler advisory treats every synchronous reset in an effect as an error even
        // though these effects are coordinating Supabase, timers, observers and persisted state.
        // Keep the correctness-focused Hooks rules enabled, but do not make those advisory compiler
        // heuristics block the repository-wide lint gate.
        'react-hooks/set-state-in-effect': 'off',
        'react-hooks/preserve-manual-memoization': 'off',
        // The lint runs with --max-warnings 0: a rule is an error or off. The existing
        // hits live in eslint-suppressions.json.
        'react-hooks/exhaustive-deps': 'error',
      },
    },
    {
      files: ['src/**/*.{ts,tsx,js,jsx}'],
      rules: {
        'no-restricted-syntax': ['error', ...flagReads, metadataImport(metadataPath)],
      },
    },
    {
      files: ['src/flags/**/*.{ts,tsx,js,jsx}'],
      rules: {
        'no-restricted-syntax': ['error', ...flagReads, metadataImport(metadataPath), metadataImport(siblingMetadataPath)],
      },
    },
    ...(metadataErrors.length ? [{
      files: ['src/flags/metadata.ts'],
      rules: {
        'no-restricted-syntax': [
          'error', ...flagReads, metadataImport(metadataPath), metadataImport(siblingMetadataPath),
          { selector: 'Program', message: metadataErrors.join('\n') },
        ],
      },
    }] : []),
  ])
}

export default createConfig()
