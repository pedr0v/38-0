import { ESLint } from 'eslint'
import tseslint from 'typescript-eslint'
import { describe, expect, it } from 'vitest'
import { flagMetadataErrors } from '../scripts/flag-lint.mjs'
import { flagMetadata } from '../src/flags/metadata'
import { flagRegistry, REMOTE_FLAG_KEYS } from '../src/flags/registry'
import { createConfig } from '../eslint.config.js'

// The sources below are not files on disk, so no tsconfig project can give them types.
const eslint = new ESLint({ overrideConfig: tseslint.configs.disableTypeChecked })

async function lint(source: string, filePath = 'src/flag-consumer.ts') {
  const [result] = await eslint.lintText(source, { filePath })
  return result.messages.map(({ message }) => message)
}

describe('remote flag registry', () => {
  it('requires owners and valid, unexpired removal dates', () => {
    expect(flagMetadataErrors(flagMetadata)).toEqual([])
    expect(Object.keys(flagMetadata)).toEqual(REMOTE_FLAG_KEYS)
  })

  it('fails lint on the metadata file through the real config once a flag expires', async () => {
    const lintMetadata = async (today: string) => {
      const config = new ESLint({ overrideConfigFile: true, overrideConfig: createConfig(today) })
      const [result] = await config.lintFiles(['src/flags/metadata.ts'])
      return result.messages.map(({ message }) => message)
    }
    expect(await lintMetadata('2026-12-18')).toEqual([])
    expect(await lintMetadata('2027-02-28')).toEqual([])
    expect((await lintMetadata('2027-03-01')).join('\n')).toContain(
      'daily_retry_offer_v2 expired on 2027-02-28. Remove the flag and its dead code path (@lider-38nil).',
    )
  })

  it.each([
    ['src/flag-consumer.ts', "import { flagMetadata } from './flags/metadata'; console.log(flagMetadata)"],
    ['src/flag-consumer.ts', "export * from './flags/metadata.ts'"],
    ['src/flag-consumer.ts', "export { flagMetadata } from './flags/metadata.js'"],
    ['src/flag-consumer.ts', "await import('./flags/metadata')"],
    ['src/data/consumer.ts', 'await import(`../flags/metadata.ts`)'],
    ['src/flags/consumer.ts', "import { flagMetadata } from './metadata'; console.log(flagMetadata)"],
    ['src/flags/consumer.ts', "await import('./metadata.ts')"],
    ['src/flag-consumer.ts', "import raw from './flags/metadata.ts?raw'; console.log(raw)"],
    ['src/flag-consumer.ts', "await import('./flags/metadata?url')"],
    ['src/flags/consumer.ts', "export * from './metadata.ts?inline'"],
    ['src/flag-consumer.ts', 'const n = "metadata"; await import(`./flags/${n}.ts`)'],
    ['src/data/consumer.ts', 'const n = "flags/metadata"; await import(`../${n}`)'],
    ['src/flag-consumer.ts', 'const n = "metadata"; await import(`./flags/${n}.ts?raw`)'],
    ['src/flag-consumer.ts', "const n = './flags/metadata'; await import(n)"],
    ['src/flag-consumer.ts', 'const n = "./flags/metadata"; await import(`${n}`)'],
    ['src/flag-consumer.ts', "require('./flags/metadata')"],
    ['src/flags/consumer.ts', "require('./metadata.js?raw')"],
    ['src/flag-consumer.ts', 'const n = "metadata"; require(`./flags/${n}`)'],
    ['src/flag-consumer.ts', "const n = './flags/metadata'; require(n)"],
    ['src/flag-consumer.ts', "import metadata = require('./flags/metadata'); console.log(metadata)"],
    ['src/flag-consumer.ts', "console.log(new URL('./flags/metadata.ts', import.meta.url))"],
    ['src/flag-consumer.ts', "import.meta.glob('./flags/*.ts', { eager: true })"],
    ['src/data/consumer.ts', "import.meta.glob('../**/*.ts')"],
    ['src/flag-consumer.ts', "import.meta.glob(['./data/*.json', './flags/meta*'])"],
    ['src/flag-consumer.ts', "import.meta.glob('/src/flags/metadata.ts', { query: '?raw' })"],
    ['src/flag-consumer.ts', "import.meta.glob('./*.ts', { base: './flags' })"],
    ['src/flag-consumer.ts', "import.meta.glob(['./flags/*.ts', '!./flags/registry.ts'])"],
    ['src/flag-consumer.ts', "const pattern = './flags/*.ts'; import.meta.glob(pattern)"],
    ['src/flag-consumer.ts', "const base = './flags'; import.meta.glob('./*.ts', { base })"],
    ['src/flag-consumer.ts', "import raw from './flags/metadata.ts#raw'; console.log(raw)"],
    ['src/flag-consumer.ts', "await import('./flags/metadata#x')"],
    ['src/flags/consumer.ts', "export * from './metadata.ts?raw#x'"],
    ['src/flag-consumer.ts', "import { flagMetadata } from './flags/Metadata'; console.log(flagMetadata)"],
    ['src/flags/consumer.ts', "await import('./METADATA.TS')"],
    ['src/data/consumer.ts', "import.meta.glob('../Flags/*.ts')"],
    ['src/flag-consumer.ts', "const options = { base: './flags' }; import.meta.glob('./*.ts', options)"],
    ['src/flag-consumer.ts', "const extra = { base: './flags' }; import.meta.glob('./*.ts', { eager: true, ...extra })"],
    ['src/flag-consumer.ts', "const key = 'base'; import.meta.glob('./*.ts', { [key]: './flags' })"],
  ])('keeps flag metadata out of the client bundle in %s: %s', async (filePath, source) => {
    expect(await lint(source, filePath)).toContainEqual(expect.stringContaining('out of the client bundle'))
  })

  it('lets src import the registry and other metadata modules', async () => {
    expect(await lint("import { flagRegistry } from './flags/registry'; console.log(flagRegistry)")).toEqual([])
    expect(await lint("import { flagRegistry } from './registry'; console.log(flagRegistry)", 'src/flags/consumer.ts'))
      .toEqual([])
    expect(await lint("import { tags } from './metadata'; console.log(tags)", 'src/match3d/consumer.ts')).toEqual([])
    expect(await lint("import { tags } from './flags/metadataTags'; console.log(tags)")).toEqual([])
    expect(await lint("import raw from './flags/registry.ts?raw'; console.log(raw)")).toEqual([])
    expect(await lint("import { createRoot } from 'react-dom/client'; console.log(createRoot)")).toEqual([])
    expect(await lint('const n = "en"; await import(`./i18n/${n}.json`)')).toEqual([])
    expect(await lint("console.log(new URL('./flags/registry.ts', import.meta.url))")).toEqual([])
  })

  it('lets src glob outside src/flags, including the squad globs', async () => {
    expect(await lint([
      "import.meta.glob('./squads/cup/*.json', { eager: true })",
      "import.meta.glob('./v7/squads/englishcup/*.json', { eager: true })",
      "import.meta.glob('./squadsData.*.ts', { query: '?squad-lang=pt' })",
      "import.meta.glob(['./v8-legacy/*.json', '!./v8-legacy/homonyms.json'])",
    ].join('\n'), 'src/data/consumer.ts')).toEqual([])
    expect(await lint("import.meta.glob(['./flags/*.ts', '!./flags/metadata.ts'])")).toEqual([])
    expect(await lint("import.meta.glob('./*.json', { base: './data' })")).toEqual([])
    expect(await lint("import raw from './flags/registry.ts#raw'; console.log(raw)")).toEqual([])
  })

  it('allows the removal day in UTC and rejects impossible and past dates', () => {
    const entry = { owner: '@example', removeBy: '2028-02-29' }
    expect(flagMetadataErrors({ example: entry }, '2028-02-29')).toEqual([])
    expect(flagMetadataErrors({ example: entry }, '2028-03-01')).toEqual([
      'example expired on 2028-02-29. Remove the flag and its dead code path (@example).',
    ])
    expect(flagMetadataErrors({ bad: { owner: '', removeBy: '2027-02-29' } })).toEqual([
      expect.stringContaining('responsible @handle'), expect.stringContaining('valid removal date'),
    ])
  })

  it('keeps only the three existing shells on by default', () => {
    expect(REMOTE_FLAG_KEYS.filter(key => flagRegistry[key].defaultOn)).toEqual([
      'app_shell', 'mobile_web_shell', 'desktop_shell',
    ])
  })

  it('accepts every registered key through the public readers', async () => {
    const source = REMOTE_FLAG_KEYS.flatMap(key => [
      `remoteFlag('${key}')`, `remoteFlagUnexposed('${key}')`, `remoteFlagVariant('${key}')`,
    ]).join('\n')
    expect(await lint(source)).toEqual([])
  })

  it('accepts the readers declared, imported, exported, destructured and typed under their own name', async () => {
    expect(await lint([
      "import { remoteFlag } from './remoteFlags'",
      "export { remoteFlagVariant } from './remoteFlags'",
      "export function remoteFlagUnexposed(key: 'app_shell') { return key }",
      "const { remoteFlagVariant } = await import('./remoteFlags')",
      'export type Reader = typeof remoteFlag',
      "remoteFlag('app_shell'); flags.remoteFlag('app_shell'); flags['remoteFlag']('app_shell')",
      "remoteFlagVariant?.('career_mode')",
    ].join('\n'))).toEqual([])
  })

  it.each([
    "posthog.isFeatureEnabled('app_shell')",
    "posthog?.getFeatureFlag('career_mode')",
    "client['getFeatureFlag']('match_3d')",
    'const { isFeatureEnabled: enabled } = posthog; enabled("app_shell")',
    'posthog.getFeatureFlagPayloads()',
    'posthog.onFeatureFlags(() => {})',
    'posthog.featureFlags.getFlags()',
  ])('rejects direct SDK reads in %s', async source => {
    expect(await lint(source)).toContainEqual(expect.stringContaining('Read flags through remoteFlag'))
  })

  it.each([
    "import { remoteFlag as enabled } from './remoteFlags'; enabled('missing')",
    "export { remoteFlag as enabled } from './remoteFlags'",
    "const { remoteFlagVariant: variant } = await import('./remoteFlags'); variant('missing')",
  ])('keeps the reader name visible to the key check in %s', async source => {
    expect(await lint(source)).toContainEqual(expect.stringContaining('under its own name'))
  })

  it.each([
    "const f = remoteFlag; f('missing')",
    "let f; f = remoteFlagUnexposed; f('missing')",
    "const f = flags.remoteFlagVariant; f('missing')",
    "remoteFlag.call(null, 'missing')",
    "flags.remoteFlag.apply(null, ['missing'])",
    "const f = remoteFlag.bind(null); f('missing')",
    "const f = flags['remoteFlag']; f('missing')",
    "(0, remoteFlag)('missing')",
    "(0, flags.remoteFlagVariant)('missing')",
    "[remoteFlag][0]('missing')",
    "Reflect.apply(remoteFlagUnexposed, null, ['missing'])",
    "const readers = { f: remoteFlag }; readers.f('missing')",
    "(remoteFlag as (key: string) => boolean)('missing')",
  ])('rejects readers called through another name in %s', async source => {
    expect(await lint(source)).toContainEqual(expect.stringContaining('not through another name'))
  })

  it.each([
    "remoteFlag('unregistered')", "flags.remoteFlagUnexposed('unknown')",
    "remoteFlagVariant('missing' as never)", 'remoteFlag(key)',
  ])('rejects unchecked keys in %s', async source => {
    expect(await lint(source)).toContainEqual(expect.stringContaining('src/flags/registry.ts'))
  })
})
