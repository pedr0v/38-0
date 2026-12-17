import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'

export default defineConfig([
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
])
