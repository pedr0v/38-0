import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'
import { REMOTE_FLAG_KEYS } from './src/flags/registry.ts'
import { flagMetadata } from './src/flags/metadata.ts'
import { flagMetadataErrors, metadataImportRule } from './scripts/flag-lint.mjs'
import localPlugin from './eslint-rules/local-plugin.mjs'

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

// Each folder ships to its own runtime. local/import-boundary keeps one from importing another.
export const RUNTIME_ZONES = {
  src: 'the browser app (Vite)',
  'supabase/functions': 'Deno (Supabase Edge Functions)',
  functions: 'Cloudflare Pages Functions',
  workers: 'Cloudflare Workers',
}
const ZONE_FILES = Object.keys(RUNTIME_ZONES).map(zone => `${zone}/**/*.{ts,tsx,js,jsx,mjs,cjs}`)
const SHARED = 'supabase/functions/_shared'

// The imports across runtime folders that exist by design. Every other one is a finding.
// A new entry names the modules one by one and says why, in a PR of its own.
export const RUNTIME_BRIDGES = [
  {
    from: [`${SHARED}/engineBundle.entry.ts`],
    to: ['src/**'],
    because: 'The entry of the generated engine bundle: the server replays the engine of src/ (AGENTS.md rule 3).',
  },
  {
    from: ['workers/**'],
    to: [`${SHARED}/engineBundle.mjs`, `${SHARED}/engineBundle.d.ts`],
    because: 'The generated engine bundle that the Durable Object rooms run (AGENTS.md rule 3).',
  },
  {
    from: ['supabase/functions/**', 'workers/**'],
    to: ['src/clientBuild.ts', 'src/engine/engineVersion.ts', 'src/engine/engineFingerprint.generated.ts', 'src/engine/engineCompatibility.ts'],
    because: 'The version gate: the server checks a client against the build and engine constants that the client ships.',
  },
  {
    from: ['supabase/functions/**'],
    to: ['src/multiplayerLiveDraft.ts', 'src/multiplayerLiveDraftStars.ts', 'src/weekendRotation.ts'],
    because: 'Import-free modules that the Edge Functions read straight from src/, so the room and the lobby draw the same draft and rotation.',
  },
  {
    from: ['functions/**'],
    to: ['src/shareLinks.ts', 'src/shareMeta.ts', 'src/roomShareMeta.ts'],
    because: 'Share links and their previews: the app and the Pages Functions read a link the same way (src/shareLinks.ts).',
  },
  {
    from: ['src/**', 'workers/**'],
    to: [`${SHARED}/mpCore/**`],
    because: 'The room protocol and reducer run unchanged in Deno, Workers, Node and the browser bundle (mpCore/protocol.ts).',
  },
  {
    from: ['src/**', 'workers/**'],
    to: [`${SHARED}/errorLabel.ts`],
    because: 'One label for a thrown value that is not an Error, so the logs of every runtime read the same (errorLabel.ts).',
  },
  {
    from: ['workers/**'],
    to: [
      `${SHARED}/multiplayerAutoDrafts.ts`, `${SHARED}/multiplayerConfirmDraft.ts`, `${SHARED}/multiplayerLiveRound.ts`,
      `${SHARED}/multiplayerRoomCreate.ts`, `${SHARED}/multiplayerRoomLimits.ts`,
    ],
    because: 'Room rules shared by the two room runtimes, the Edge Function and the Durable Object rooms (issue #1).',
  },
  {
    from: ['src/**'],
    to: [
      `${SHARED}/competitionLaunch.ts`, `${SHARED}/multiplayerAmericasLeagues.ts`, `${SHARED}/multiplayerEuropeanLeagues.ts`,
      `${SHARED}/multiplayerPassportBonus.ts`, `${SHARED}/multiplayerQuickPlay.ts`, `${SHARED}/multiplayerDraftDeadline.ts`,
      `${SHARED}/multiplayerCreateLock.ts`, `${SHARED}/multiplayerPassMiles.ts`,
    ],
    because: 'Dependency-free rule tables that the client and the Edge Functions both read, so the lobby shows what the server enforces.',
  },
]

// Server code where a catch that does nothing hides why a call failed (AGENTS.md rule 5).
const SERVER_FILES = ['supabase/functions', 'functions', 'workers'].map(zone => `${zone}/**/*.{ts,tsx,js,jsx,mjs,cjs}`)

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
      // Suspense: the squad text resolver throws the pending chunk load for React to wait on.
      files: ['src/data/squads.ts'],
      rules: {
        '@typescript-eslint/only-throw-error': ['error', { allow: [{ from: 'lib', name: 'Promise' }] }],
      },
    },
    {
      files: ['src/**/*.{ts,tsx,js,jsx}'],
      plugins: { flags: flagsPlugin },
      rules: {
        'no-restricted-syntax': ['error', ...flagReads],
        'flags/no-metadata-import': 'error',
      },
    },
    {
      files: ZONE_FILES,
      plugins: { local: localPlugin },
      rules: {
        'local/import-boundary': ['error', { zones: RUNTIME_ZONES, allow: RUNTIME_BRIDGES }],
      },
    },
    {
      files: SERVER_FILES,
      // The engine bundle is built from src/engine, client code that this rule does not cover.
      ignores: [`${SHARED}/engineBundle.mjs`],
      plugins: { local: localPlugin },
      rules: {
        'local/no-silent-catch': 'error',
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
