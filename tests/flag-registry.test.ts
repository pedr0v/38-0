import { ESLint } from 'eslint'
import { describe, expect, it } from 'vitest'
import { flagMetadataErrors } from '../scripts/flag-lint.mjs'
import { flagRegistry, REMOTE_FLAG_KEYS } from '../src/flags/registry'

const eslint = new ESLint()

async function lint(source: string) {
  const [result] = await eslint.lintText(source, { filePath: 'src/flag-consumer.ts' })
  return result.messages.map(({ message }) => message)
}

describe('remote flag registry', () => {
  it('requires owners and valid, unexpired removal dates', () => {
    expect(flagMetadataErrors(flagRegistry)).toEqual([])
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
  ])('rejects direct SDK reads in %s', async source => {
    expect(await lint(source)).toContainEqual(expect.stringContaining('Read flags through remoteFlag'))
  })

  it('keeps named imports visible to the key check', async () => {
    const result = await lint("import { remoteFlag as enabled } from './remoteFlags'; enabled('missing')")
    expect(result).toContainEqual(expect.stringContaining('without an alias'))
  })

  it.each([
    "remoteFlag('unregistered')", "flags.remoteFlagUnexposed('unknown')",
    "remoteFlagVariant('missing' as never)", 'remoteFlag(key)',
  ])('rejects unchecked keys in %s', async source => {
    expect(await lint(source)).toContainEqual(expect.stringContaining('src/flags/registry.ts'))
  })
})
