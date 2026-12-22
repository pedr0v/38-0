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

// Two Tab handlers on one page fight over the focus when dialogs and sheets stack, so the key is
// read in one place: the shared trap. A screen that needs another behaviour adds an option there.
export const FOCUS_TRAP_FILE = 'src/components/useDialogFocusTrap.ts'
const TAB = '"Tab"'
const keyComparison = 'BinaryExpression[operator=/^[!=]==?$/]'
const keyCode = '/^(keyCode|which)$/'
// e.key, e['key'], e.code or a parameter named key: a list holding 'Tab' that is checked against
// anything else ('Tab' as the name of a panel) is not a key read.
const keyRead = '/^(key|code)$/'
const tabOutsideFocusTrap = {
  selector: [
    `${keyComparison}:matches([left.value=${TAB}], [right.value=${TAB}])`,
    // Only a template that is the whole word: `Tab${n}` names something else.
    `${keyComparison}:matches([left.quasis.0.value.cooked=${TAB}][left.expressions.length=0], [right.quasis.0.value.cooked=${TAB}][right.expressions.length=0])`,
    `${keyComparison}:matches([left.property.name=${keyCode}][right.value=9], [left.property.value=${keyCode}][right.value=9], [right.property.name=${keyCode}][left.value=9], [right.property.value=${keyCode}][left.value=9])`,
    `SwitchCase[test.value=${TAB}]`,
    `CallExpression[callee.property.name="includes"]:matches([arguments.0.property.name=${keyRead}], [arguments.0.property.value=${keyRead}], [arguments.0.name=${keyRead}]) > MemberExpression.callee > ArrayExpression.object > Literal[value=${TAB}]`,
    `NewExpression[callee.name="Set"] > ArrayExpression > Literal[value=${TAB}]`,
    `ObjectExpression > Property:matches([key.name="Tab"], [key.value=${TAB}])`,
  ].join(', '),
  message: `Tab in a dialog, sheet or popover belongs to useDialogFocusTrap (${FOCUS_TRAP_FILE}). Call useDialogFocusTrap(panelRef, { open, onEscape, initialFocus, returnFocus, stepBack, afterTab }) with the options this panel needs instead of reading the Tab key here; if no option fits, add one to the hook.`,
}
const srcSyntax = [...flagReads, tabOutsideFocusTrap]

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
const MP_API = 'workers/mp-api/src'
const MP_ROOMS = 'workers/mp-rooms/src'

// The imports across runtime folders that exist by design. Every other one is a finding.
// A new entry names the modules one by one and says why, in a PR of its own.
export const RUNTIME_BRIDGES = [
  {
    from: [`${SHARED}/engineBundle.entry.ts`],
    to: ['src/**'],
    because: 'The entry of the generated engine bundle: the server replays the engine of src/ (AGENTS.md rule 3).',
  },
  {
    from: [`${MP_ROOMS}/roomDeps.ts`],
    to: [`${SHARED}/engineBundle.mjs`, `${SHARED}/engineBundle.d.ts`],
    because: 'The generated engine bundle that the Durable Object rooms run (AGENTS.md rule 3).',
  },
  {
    from: ['supabase/functions/**'],
    to: ['src/clientBuild.ts', 'src/engine/engineVersion.ts', 'src/engine/engineFingerprint.generated.ts', 'src/engine/engineCompatibility.ts'],
    because: 'The version gate: the server checks a client against the build and engine constants that the client ships.',
  },
  {
    from: [`${MP_API}/probe.ts`],
    to: ['src/clientBuild.ts', 'src/engine/engineCompatibility.ts', 'src/engine/engineFingerprint.generated.ts', `${SHARED}/engineSchedule.ts`],
    because: 'The version probe of the Workers API answers with the build, the engine fingerprint and the live engine version that the Edge Functions check.',
  },
  {
    from: [`${MP_API}/roomCreate.ts`, `${MP_API}/roomSettlement.ts`],
    to: ['src/engine/engineVersion.ts'],
    because: 'The Workers API creates and settles a room with the engine version of the build, as multiplayer-room does.',
  },
  {
    from: ['supabase/functions/**'],
    to: ['src/multiplayerLiveDraft.ts', 'src/multiplayerLiveDraftStars.ts', 'src/weekendRotation.ts'],
    because: 'Import-free modules that the Edge Functions read straight from src/, so the room and the lobby draw the same draft and rotation.',
  },
  {
    from: ['functions/_share-document.ts'],
    to: ['src/shareLinks.ts', 'src/shareMeta.ts', 'src/roomShareMeta.ts'],
    because: 'Share links and their previews: the app and the Pages Functions read a link the same way (src/shareLinks.ts).',
  },
  {
    from: ['src/**', 'workers/**'],
    to: [`${SHARED}/mpCore/**`],
    because: 'The room protocol and reducer run unchanged in Deno, Workers, Node and the browser bundle (mpCore/protocol.ts).',
  },
  {
    from: ['src/**', 'workers/**', 'functions/_sentry.ts'],
    to: [`${SHARED}/errorLabel.ts`],
    because: 'One label for a thrown value that is not an Error, so the logs of every runtime read the same (errorLabel.ts).',
  },
  {
    from: [`${MP_ROOMS}/roomDeps.ts`],
    to: [`${SHARED}/multiplayerAutoDrafts.ts`, `${SHARED}/multiplayerConfirmDraft.ts`, `${SHARED}/multiplayerLiveRound.ts`],
    because: 'The draft and round rules that the Durable Object rooms run, the same code as the Edge Function rooms (issue #1).',
  },
  {
    from: [`${MP_ROOMS}/roomPools.ts`],
    to: [`${SHARED}/multiplayerAutoDrafts.ts`, `${SHARED}/replayPoolHash.ts`],
    because: 'The replay pools of the Durable Object rooms: the auto draft and the identity of a pool are decided with the code of the Edge Functions.',
  },
  {
    from: [`${MP_API}/rooms.ts`, `${MP_API}/roomTicketClaims.ts`],
    to: [`${SHARED}/multiplayerRoomLimits.ts`],
    because: 'The seat and room limits: the Workers API counts them as multiplayer-room does (issue #1).',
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
  {
    from: ['src/**'],
    to: [`${SHARED}/catalogRevision.ts`, `${SHARED}/catalogAllocation.ts`],
    because: 'The catalog revisions and their allocation rule: the app reads and pins the same revision of a campaign or a room that multiplayer-room allocates and replays.',
  },
  {
    from: ['supabase/functions/multiplayer-room/index.ts'],
    to: ['src/data/catalogAdmission.ts'],
    because: 'The release gates of the catalog revisions: one table decides the revision of a new solo campaign (App.tsx) and of a new private room (createRoom).',
  },
  ...['profanity', 'nameFilter', 'clubIdentity'].map(name => ({
    from: [`src/${name}.ts`],
    to: [`${SHARED}/${name}.ts`],
    because: 'Re-exports for the app of the name filters and the club identity rules that profile-name and multiplayer-room enforce, so a form refuses what the server refuses.',
  })),
  {
    from: ['src/components/WooviPixCheckout.tsx'],
    to: [`${SHARED}/payerName.ts`],
    because: 'The PIX Automatico payer name rule: the checkout form and woovi-checkout ask the same functions, so the two never disagree (payerName.ts).',
  },
  {
    from: ['src/**'],
    to: [
      `${SHARED}/multiplayerDaily.ts`, `${SHARED}/multiplayerResultStats.ts`, `${SHARED}/multiplayerResultRows.ts`,
      `${SHARED}/rowValues.ts`, `${SHARED}/multiplayerRoomVisibility.ts`, `${SHARED}/multiplayerPrivateRooms.ts`,
    ],
    because: 'Room rules that the lobby and the results screen read from the module multiplayer-room runs: the Daily room schedule, the rank and record of a finished room, and who hosts or lists private rooms.',
  },
  {
    from: ['functions/_document-head.ts'],
    to: ['src/i18n.ts'],
    because: 'The share previews: src/shareMeta.ts already loads src/i18n.ts in the Pages Functions, and the document head reads the same language type.',
  },
  {
    from: ['functions/_share-document.ts'],
    to: ['src/profanity.ts'],
    because: 'The share previews: src/roomShareMeta.ts already loads src/profanity.ts in the Pages Functions, and the document masks a name the same way.',
  },
  {
    from: [`${MP_API}/roomCreate.ts`],
    to: [
      `${SHARED}/multiplayerRoomCreate.ts`, `${SHARED}/competitionLaunch.ts`, `${SHARED}/multiplayerCreateLock.ts`,
      `${SHARED}/multiplayerPrivateRooms.ts`,
    ],
    because: 'Who creates which room and when: the Workers API applies the create rules, the launch lock and the private room rule of multiplayer-room createRoom (issue #1).',
  },
  {
    from: [`${MP_API}/roomSettlement.ts`],
    to: [`${SHARED}/mpSettlement/compute.ts`, `${SHARED}/multiplayerHeadToHead.ts`],
    because: 'The settlement of a finished room: one code path computes its results and head to head, whichever runtime finishes the room (mpSettlement/compute.ts).',
  },
  {
    from: [`${MP_API}/roomSettlement.ts`, `${MP_API}/roomChat.ts`, `${MP_API}/roomCreate.ts`, `${MP_API}/roomLists.ts`],
    to: [`${SHARED}/multiplayerResultRows.ts`],
    because: 'The result rows of a room: the Workers API reads and lists them as multiplayer-room does.',
  },
  {
    from: [`${MP_API}/roomSettlement.ts`, `${MP_API}/roomTicketClaims.ts`],
    to: [`${SHARED}/rowValues.ts`],
    because: 'The readers of a database row value, shared with multiplayer-room so a room row reads the same in both runtimes.',
  },
  {
    from: [`${MP_API}/seasonRanking.ts`],
    to: [`${SHARED}/mpScoring/index.ts`],
    because: 'The season ranking: the Workers API scores a room with the scoring code of the Edge Functions (mpScoring).',
  },
  {
    from: ['roomSettlement', 'roomChat', 'roomEffects', 'roomGifts', 'roomNameReset'].map(name => `${MP_API}/${name}.ts`),
    to: [`${SHARED}/mpSettlement/writer.ts`],
    because: 'The writes of a finished room: these five files of the Workers API settle, chat, gift and reset names through the writer that multiplayer-room uses (mpSettlement/writer.ts).',
  },
  {
    from: ['functions/_sentry.ts'],
    to: ['workers/shared/src/sentryScrub.ts'],
    because: 'One scrub for every Cloudflare error report: the Pages Functions send what the Workers send, with the same ids taken out (sentryScrub.ts imports nothing).',
  },
  {
    from: [`${MP_API}/roomTicketClaims.ts`, `${MP_ROOMS}/roomDeps.ts`],
    to: [`${SHARED}/profanity.ts`],
    because: 'The display name filter: a room shows and masks a name the same way in the Edge Function and in the Workers (isProfaneDisplayName).',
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
        'no-restricted-syntax': ['error', ...srcSyntax],
        'flags/no-metadata-import': 'error',
      },
    },
    {
      files: [FOCUS_TRAP_FILE],
      rules: {
        'no-restricted-syntax': ['error', ...flagReads],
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
          'error', ...srcSyntax, { selector: 'Program', message: metadataErrors.join('\n') },
        ],
      },
    }] : []),
  ])
}

export default createConfig()
