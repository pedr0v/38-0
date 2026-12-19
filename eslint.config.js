import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'
import { REMOTE_FLAG_KEYS } from './src/flags/registry.ts'
import { flagMetadata } from './src/flags/metadata.ts'
import { flagMetadataErrors, metadataImportRule } from './scripts/flag-lint.mjs'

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

const flagsPlugin = { rules: { 'no-metadata-import': metadataImportRule } }

// Every file here is in a project of tsconfig.json, so the project service gives it types.
const TYPED_FILES = [
  'src/**/*.{ts,tsx}',
  'workers/*/src/**/*.ts',
  'vite.config.ts',
  'scripts/mp-refactor/engine-cpu-bench.ts',
  'scripts/mp-refactor/room-load/*.ts',
  'supabase/functions/_shared/mpCore/*.ts',
]

// Type-aware rules that catch real bugs: dropped or misused promises, awaits on
// non-promises, values that print as [object Object], throws of non-errors,
// switches that miss a case and any that leaks into typed code.
// The existing hits live in eslint-suppressions.json.
const TYPED_RULES = {
  '@typescript-eslint/await-thenable': 'error',
  '@typescript-eslint/no-array-delete': 'error',
  '@typescript-eslint/no-base-to-string': 'error',
  '@typescript-eslint/no-floating-promises': 'error',
  '@typescript-eslint/no-for-in-array': 'error',
  '@typescript-eslint/no-implied-eval': 'error',
  '@typescript-eslint/no-misused-promises': ['error', { checksVoidReturn: { attributes: false } }],
  '@typescript-eslint/no-unsafe-argument': 'error',
  '@typescript-eslint/no-unsafe-assignment': 'error',
  '@typescript-eslint/no-unsafe-call': 'error',
  '@typescript-eslint/no-unsafe-member-access': 'error',
  '@typescript-eslint/no-unsafe-return': 'error',
  '@typescript-eslint/only-throw-error': 'error',
  '@typescript-eslint/prefer-promise-reject-errors': 'error',
  '@typescript-eslint/restrict-plus-operands': ['error', { allowNumberAndString: true }],
  '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true, allowBoolean: true }],
  '@typescript-eslint/switch-exhaustiveness-check': ['error', {
    considerDefaultExhaustiveForUnions: true, requireDefaultForNonUnion: false,
  }],
  '@typescript-eslint/unbound-method': 'error',
}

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
      // Rules that read types. They run on the files that a tsconfig of tsc -b covers.
      // Tests, Supabase functions (Deno) and Pages functions have no such tsconfig.
      files: TYPED_FILES,
      languageOptions: {
        parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
      },
      rules: TYPED_RULES,
    },
    {
      files: ['src/**/*.{ts,tsx,js,jsx}'],
      plugins: { flags: flagsPlugin },
      rules: {
        'no-restricted-syntax': ['error', ...flagReads],
        'flags/no-metadata-import': 'error',
      },
    },
    ...(metadataErrors.length ? [{
      files: ['src/flags/metadata.ts'],
      rules: {
        'no-restricted-syntax': [
          'error', ...flagReads, { selector: 'Program', message: metadataErrors.join('\n') },
        ],
      },
    }] : []),
  ])
}

export default createConfig()
