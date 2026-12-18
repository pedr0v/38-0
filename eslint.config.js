import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'
import { REMOTE_FLAG_KEYS, flagRegistry } from './src/flags/registry.ts'
import { flagMetadataErrors } from './scripts/flag-lint.mjs'

const sdkRead = '/^(isFeatureEnabled|getFeatureFlag|getFeatureFlagResult|getFeatureFlagPayload)$/'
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
  ...['remoteFlag', 'remoteFlagUnexposed', 'remoteFlagVariant'].map(name => ({
    selector: `ImportSpecifier[imported.name="${name}"][local.name!="${name}"]`,
    message: `Import ${name} without an alias so lint can check the registered key.`,
  })),
]
const metadataErrors = flagMetadataErrors(flagRegistry)

export default defineConfig([
  globalIgnores([
    'dist',
    'android/.gradle',
    'android/**/build',
    'android/app/src/main/assets/public',
    'ios/App/App/public',
  ]),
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
    },
  },
  {
    files: ['src/**/*.{ts,tsx,js,jsx}'],
    rules: { 'no-restricted-syntax': ['error', ...flagReads] },
  },
  ...(metadataErrors.length ? [{
    files: ['src/flags/registry.ts'],
    rules: {
      'no-restricted-syntax': ['error', ...flagReads, { selector: 'Program', message: metadataErrors.join('\n') }],
    },
  }] : []),
])
