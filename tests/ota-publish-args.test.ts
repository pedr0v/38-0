import { describe, expect, it } from 'vitest'
import {
  ACCEPT_BUNDLE_MAJOR,
  ACCEPT_NATIVE_CHANGE,
  CAPGO_CLI_SPEC,
  buildCapgoUploadArgs,
  checkBundleMajor,
  defaultBundleVersion,
  isSemVer,
  normalizeNativeVersion,
  parseChannelBundleVersion,
  parseNativeChangeAllowance,
  parseRolloutPercentage,
  resolveBundleVersion,
} from '../scripts/otaPublishArgs.mjs'

const stamp = {
  builtAt: '2026-09-04T12:34:56.789Z',
  gitSha: '0abc1234567890abcdef1234567890abcdef1234',
  nativeVersion: '1.0',
}

function valueAfter(args: string[], option: string) {
  return args[args.indexOf(option) + 1]
}

describe('Capgo upload arguments', () => {
  it('creates a unique SemVer bundle version from the OTA stamp', () => {
    const version = defaultBundleVersion(stamp)

    expect(version).toBe('1.20260904.123456789-ota.g0abc12345678')
    expect(isSemVer(version)).toBe(true)
    expect(version.split('.')[0]).toBe('1')
  })

  it('normalizes the store version and rejects a missing native baseline', () => {
    expect(normalizeNativeVersion('1.0')).toBe('1.0.0')
    expect(normalizeNativeVersion('2.3.4')).toBe('2.3.4')
    expect(() => normalizeNativeVersion('')).toThrow(/nativeVersion/)
  })

  it('rejects an invalid explicit bundle version before upload', () => {
    expect(() => resolveBundleVersion(stamp, '0abc12345678')).toThrow(/valid SemVer/)
    expect(() => resolveBundleVersion(stamp, '1.02.3')).toThrow(/valid SemVer/)
    expect(() => resolveBundleVersion(stamp, '0.0.0')).toThrow(/above 0\.0\.0/)
    expect(() => resolveBundleVersion(stamp, '2.0.0')).toThrow(/native major 1/)
    expect(resolveBundleVersion(stamp, '1.2.3-rc.1')).toBe('1.2.3-rc.1')
  })

  it('passes staged rollout as a percentage', () => {
    const upload = buildCapgoUploadArgs({ stamp, rolloutRaw: '10' })

    expect(valueAfter(upload.args, '--rollout')).toBe('10')
    expect(upload.args).not.toContain('0.1')
  })

  it('omits the rollout option for a full release', () => {
    for (const rolloutRaw of ['100', '100.0']) {
      const upload = buildCapgoUploadArgs({ stamp, rolloutRaw })
      expect(upload.rollout).toBe(100)
      expect(upload.args).not.toContain('--rollout')
    }
  })

  it('rejects missing, invalid, and out-of-range rollout values', () => {
    for (const raw of [null, '', 'abc', '-1', '101', '1e2']) {
      expect(() => parseRolloutPercentage(raw)).toThrow(/rollout/)
    }
  })

  it('pins the CLI and fails on native incompatibility', () => {
    const upload = buildCapgoUploadArgs({ stamp, rolloutRaw: '25' })

    expect(CAPGO_CLI_SPEC).toMatch(/^@capgo\/cli@\d+\.\d+\.\d+$/)
    expect(upload.args.slice(0, 2)).toEqual(['--yes', CAPGO_CLI_SPEC])
    expect(upload.args).toContain('--auto-min-update-version')
    expect(upload.args).toContain('--fail-on-incompatible')
    expect(upload.args).not.toContain('--ignore-metadata-check')
    expect(upload.acceptedNativeChange).toEqual([])
  })
})

describe('first bundle after a binary with new native plugins', () => {
  const dependencies = {
    '@capacitor/push-notifications': '8.1.3',
    '@capacitor-community/in-app-review': '8.0.0',
    react: '19.0.0',
  }

  it('accepts only the named packages that package.json depends on', () => {
    expect(parseNativeChangeAllowance(['publish', '--rollout=100'], dependencies)).toEqual([])
    expect(parseNativeChangeAllowance([
      `${ACCEPT_NATIVE_CHANGE}=@capacitor/push-notifications, @capacitor-community/in-app-review`,
      `${ACCEPT_NATIVE_CHANGE}=@capacitor/push-notifications`,
    ], dependencies)).toEqual(['@capacitor/push-notifications', '@capacitor-community/in-app-review'])
    expect(() => parseNativeChangeAllowance([`${ACCEPT_NATIVE_CHANGE}=@capacitor/camera`], dependencies)).toThrow(/@capacitor\/camera, which is not a dependency/)
    expect(() => parseNativeChangeAllowance([ACCEPT_NATIVE_CHANGE], dependencies)).toThrow(/needs the native packages/)
    expect(() => parseNativeChangeAllowance([`${ACCEPT_NATIVE_CHANGE}=`], dependencies)).toThrow(/needs the native packages/)
  })

  it('skips the metadata check for that upload only, never together with --fail-on-incompatible', () => {
    const accepted = ['@capacitor/push-notifications']
    const upload = buildCapgoUploadArgs({ stamp, rolloutRaw: '100', acceptedNativeChange: accepted })

    expect(upload.args).toContain('--ignore-metadata-check')
    // Capgo refuses the two flags together.
    expect(upload.args).not.toContain('--fail-on-incompatible')
    expect(upload.args).toContain('--auto-min-update-version')
    expect(upload.acceptedNativeChange).toEqual(accepted)
    expect(buildCapgoUploadArgs({ stamp, rolloutRaw: '100' }).args).toContain('--fail-on-incompatible')
  })
})

describe('first bundle of a new store major', () => {
  const live = '1.20261125.142925674-ota.gd95c44408ed1'
  const next = defaultBundleVersion({ ...stamp, nativeVersion: '2.0' })

  it('reads the bundle of the channel out of what the Capgo CLI prints', () => {
    expect(parseChannelBundleVersion(`│\n●  ${live}\n`)).toBe(live)
    expect(parseChannelBundleVersion(live)).toBe(live)
    for (const output of [null, undefined, '', '│\n●  Error: channel not found', 'production']) expect(parseChannelBundleVersion(output)).toBeNull()
  })

  it('lets a bundle of the major the channel serves through, with nothing to accept', () => {
    expect(checkBundleMajor({ version: defaultBundleVersion(stamp), channelBundle: live, args: ['publish', '--rollout=100'] })).toBeNull()
    expect(checkBundleMajor({ version: next, channelBundle: next })).toBeNull()
    expect(() => checkBundleMajor({ version: defaultBundleVersion(stamp), channelBundle: live, args: [`${ACCEPT_BUNDLE_MAJOR}=1`] })).toThrow(/no change to accept/)
  })

  it('refuses the first bundle of 2.x while the channel serves 1.x, until the major is named', () => {
    expect(next.split('.')[0]).toBe('2')
    expect(() => checkBundleMajor({ version: next, channelBundle: live, args: ['publish', '--rollout=100', '--reviewed-build-is-live'] }))
      .toThrow(/has major 2; the channel serves 1\.20261125\.142925674-ota\.gd95c44408ed1 \(major 1\)[\s\S]*stop receiving updates[\s\S]*--accept-bundle-major=2/)
    expect(checkBundleMajor({ version: next, channelBundle: live, args: [`${ACCEPT_BUNDLE_MAJOR}=2`] })).toEqual({ from: '1', to: '2' })
    // The way back is refused the same way.
    expect(() => checkBundleMajor({ version: defaultBundleVersion(stamp), channelBundle: next })).toThrow(/has major 1; the channel serves 2\./)
  })

  it('refuses when the bundle of the channel could not be read, and takes only the major of this bundle', () => {
    expect(() => checkBundleMajor({ version: next, channelBundle: null })).toThrow(/Could not read the bundle the channel serves/)
    expect(() => checkBundleMajor({ version: defaultBundleVersion(stamp), channelBundle: 'not a version' })).toThrow(/Could not read/)
    expect(checkBundleMajor({ version: next, channelBundle: null, args: [`${ACCEPT_BUNDLE_MAJOR}=2`] })).toEqual({ from: null, to: '2' })
    expect(() => checkBundleMajor({ version: next, channelBundle: live, args: [`${ACCEPT_BUNDLE_MAJOR}=3`] })).toThrow(/does not name the major of bundle/)
    for (const flag of [ACCEPT_BUNDLE_MAJOR, `${ACCEPT_BUNDLE_MAJOR}=`, `${ACCEPT_BUNDLE_MAJOR}=two`, `${ACCEPT_BUNDLE_MAJOR}=2.0`]) {
      expect(() => checkBundleMajor({ version: next, channelBundle: live, args: [flag] }), flag).toThrow(/needs the major it accepts/)
    }
    expect(() => checkBundleMajor({ version: next, channelBundle: live, args: [`${ACCEPT_BUNDLE_MAJOR}=2`, `${ACCEPT_BUNDLE_MAJOR}=1`] })).toThrow(/needs the major it accepts/)
  })
})
