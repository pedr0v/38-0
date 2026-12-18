import { ESLint } from 'eslint'
import { describe, expect, it } from 'vitest'
import { flagMetadataErrors } from '../scripts/flag-lint.mjs'
import { flagMetadata } from '../src/flags/metadata'
import { flagRegistry, REMOTE_FLAG_KEYS } from '../src/flags/registry'
import { createConfig } from '../eslint.config.js'

const eslint = new ESLint()

async function lint(source: string) {
  const [result] = await eslint.lintText(source, { filePath: 'src/flag-consumer.ts' })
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
    expect(await lintMetadata('2027-01-16')).toEqual([
      'daily_retry_offer_v2 expired on 2027-01-15. Remove the flag and its dead code path (@lider-38nil).',
    ])
  })

  it('keeps flag metadata out of the client bundle', async () => {
    expect(await lint("import { flagMetadata } from './flags/metadata'; console.log(flagMetadata)"))
      .toContainEqual(expect.stringContaining('out of the client bundle'))
    expect(await lint("import { flagRegistry } from './flags/registry'; console.log(flagRegistry)")).toEqual([])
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
