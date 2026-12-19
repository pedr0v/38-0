export const CAPGO_CLI_SPEC = '@capgo/cli@8.47.0'

// Capgo accepts only SemVer bundle versions. Keep this check local so a bad value fails
// before the command contacts Capgo.
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:(?:0|[1-9]\d*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|[0-9]*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/

export function isSemVer(value) {
  return SEMVER.test(value)
}

export function parseRolloutPercentage(raw) {
  const value = raw === null || raw === undefined ? '' : String(raw).trim()
  if (!value) {
    throw new Error('--rollout=<0-100> is required. Use 100 for engine or protocol changes.')
  }
  if (!/^(?:\d{1,2}(?:\.\d+)?|100(?:\.0+)?)$/.test(value)) {
    throw new Error('--rollout must be a number from 0 through 100.')
  }

  const percentage = Number(value)
  if (!Number.isFinite(percentage) || percentage < 0 || percentage > 100) {
    throw new Error('--rollout must be a number from 0 through 100.')
  }
  return percentage
}

export function normalizeNativeVersion(raw) {
  const value = String(raw ?? '').trim()
  const match = value.match(/^(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\.(0|[1-9]\d*))?$/)
  if (!match) {
    throw new Error('The OTA build stamp has an invalid nativeVersion. Run npm run ota:build again.')
  }
  return `${match[1]}.${match[2]}.${match[3] ?? '0'}`
}

export function defaultBundleVersion(stamp) {
  const builtAt = new Date(stamp?.builtAt)
  if (!Number.isFinite(builtAt.getTime())) {
    throw new Error('The OTA build stamp has an invalid builtAt value. Run npm run ota:build again.')
  }

  const gitSha = String(stamp?.gitSha ?? '').trim().toLowerCase()
  if (!/^[0-9a-f]{7,64}$/.test(gitSha)) {
    throw new Error('The OTA build stamp has an invalid gitSha value. Run npm run ota:build again.')
  }

  const nativeVersion = normalizeNativeVersion(stamp?.nativeVersion)
  const nativeMajor = nativeVersion.split('.')[0]
  const calendarMinor = [
    builtAt.getUTCFullYear(),
    String(builtAt.getUTCMonth() + 1).padStart(2, '0'),
    String(builtAt.getUTCDate()).padStart(2, '0'),
  ].join('')
  const timePatch = Number([
    builtAt.getUTCHours(),
    builtAt.getUTCMinutes(),
    builtAt.getUTCSeconds(),
  ].map((part) => String(part).padStart(2, '0')).join('')
    + String(builtAt.getUTCMilliseconds()).padStart(3, '0'))
  return `${nativeMajor}.${calendarMinor}.${timePatch}-ota.g${gitSha.slice(0, 12)}`
}

export function resolveBundleVersion(stamp, explicitVersion) {
  const version = explicitVersion === null || explicitVersion === undefined
    ? defaultBundleVersion(stamp)
    : String(explicitVersion).trim()
  const coreIsPositive = version.split(/[+-]/, 1)[0]?.split('.').some((part) => Number(part) > 0)
  if (!isSemVer(version) || !coreIsPositive) {
    throw new Error(`--bundle-version must be valid SemVer above 0.0.0. Received: ${version || '(empty)'}`)
  }
  const nativeMajor = normalizeNativeVersion(stamp?.nativeVersion).split('.')[0]
  if (version.split('.')[0] !== nativeMajor) {
    throw new Error(`--bundle-version must keep native major ${nativeMajor} so the production channel can deliver it.`)
  }
  return version
}

export const ACCEPT_NATIVE_CHANGE = '--accept-native-change'

// The first bundle after a store binary that adds or updates native plugins (1.0.2: push
// notifications and the store review prompt). Capgo compares a bundle's native packages with the
// channel's CURRENT bundle, so every bundle built with the new plugins stays incompatible with the
// pre-plugin bundle on the channel and --fail-on-incompatible aborts it, even after the binary is
// live. That first bundle goes out once, from the same commit as the binary, naming each changed
// native package: the upload skips Capgo's metadata check (--ignore-metadata-check, which Capgo
// refuses together with --fail-on-incompatible). The next upload records the native packages again
// and the check is back for every bundle after it. Each name must be a dependency in package.json.
export function parseNativeChangeAllowance(args, dependencies = {}) {
  if (args.includes(ACCEPT_NATIVE_CHANGE)) {
    throw new Error(`${ACCEPT_NATIVE_CHANGE} needs the native packages it accepts: ${ACCEPT_NATIVE_CHANGE}=<package>[,<package>...]`)
  }
  const prefix = `${ACCEPT_NATIVE_CHANGE}=`
  const named = args
    .filter((arg) => arg.startsWith(prefix))
    .flatMap((arg) => arg.slice(prefix.length).split(','))
    .map((name) => name.trim())
    .filter(Boolean)
  if (args.some((arg) => arg.startsWith(prefix)) && !named.length) {
    throw new Error(`${ACCEPT_NATIVE_CHANGE} needs the native packages it accepts: ${ACCEPT_NATIVE_CHANGE}=<package>[,<package>...]`)
  }
  for (const name of named) {
    if (!Object.hasOwn(dependencies, name)) throw new Error(`${ACCEPT_NATIVE_CHANGE} names ${name}, which is not a dependency in package.json.`)
  }
  return [...new Set(named)]
}

export const ACCEPT_BUNDLE_MAJOR = '--accept-bundle-major'

// The bundle version in what `capgo channel currentBundle <channel> --quiet` prints (the CLI draws
// its own marks around it). Null when the output has no bundle version.
export function parseChannelBundleVersion(output) {
  for (const word of String(output ?? '').split(/\s+/)) {
    if (isSemVer(word)) return word
  }
  return null
}

// A new store major (2.0) changes the major of the generated bundles, and one channel serves one
// bundle to every installed app. The production channel blocks a bundle of a higher major than the
// app's (strategy "major") and never serves one under the app's native version, so a 2.x bundle
// reaches no installed 1.x app and a 1.x bundle reaches no 2.0 binary. Publishing the first bundle
// of a new major while the channel is set like that stops the updates of every app in the players'
// hands, and the upload itself says nothing. So a bundle whose major is not the major the channel
// serves now is refused until someone names the new major, after deciding how the channel serves
// both lines (OTA_RELEASE.md, "A new store major").
//
// Returns the accepted major change ({ from, to }) or null when the major is the channel's own.
// `channelBundle` is the bundle the channel serves now; null when it could not be read.
/** @param {{ version: string, channelBundle: string | null, args?: string[] }} options */
export function checkBundleMajor({ version, channelBundle, args = [] }) {
  const prefix = `${ACCEPT_BUNDLE_MAJOR}=`
  const named = args.filter((arg) => arg === ACCEPT_BUNDLE_MAJOR || arg.startsWith(prefix)).map((arg) => arg.slice(prefix.length).trim())
  if (named.some((value) => !/^(0|[1-9]\d*)$/.test(value)) || new Set(named).size > 1) {
    throw new Error(`${ACCEPT_BUNDLE_MAJOR} needs the major it accepts: ${ACCEPT_BUNDLE_MAJOR}=<major>`)
  }
  const accepted = named[0] ?? null
  const major = String(version).split('.')[0]
  if (accepted !== null && accepted !== major) {
    throw new Error(`${ACCEPT_BUNDLE_MAJOR}=${accepted} does not name the major of bundle ${version} (${major}).`)
  }

  const channelMajor = channelBundle && isSemVer(channelBundle) ? channelBundle.split('.')[0] : null
  if (channelMajor === major) {
    if (accepted !== null) {
      throw new Error(`${ACCEPT_BUNDLE_MAJOR}=${accepted} has no change to accept: the channel already serves major ${major} (${channelBundle}). Drop it.`)
    }
    return null
  }
  if (accepted !== null) return { from: channelMajor, to: major }

  throw new Error([
    channelMajor === null
      ? `Could not read the bundle the channel serves now, so the major of bundle ${version} (${major}) cannot be compared with it.`
      : `Bundle ${version} has major ${major}; the channel serves ${channelBundle} (major ${channelMajor}).`,
    '',
    'One channel serves one bundle. While the channel blocks a higher major and serves nothing under',
    `the native version, a bundle of major ${major} reaches no installed app of another major, and the`,
    'upload does not say so: every installed app of the old major would stop receiving updates.',
    '',
    'Decide first how the channel serves both lines (OTA_RELEASE.md, "A new store major"). Then',
    `re-run with ${ACCEPT_BUNDLE_MAJOR}=${major}.`,
  ].join('\n'))
}

/**
 * @param {{ stamp: *, channel?: string, rolloutRaw: *, explicitVersion?: string | null, acceptedNativeChange?: string[] }} options
 */
export function buildCapgoUploadArgs({ stamp, channel = 'production', rolloutRaw, explicitVersion, acceptedNativeChange = [] }) {
  const normalizedChannel = String(channel).trim()
  if (!normalizedChannel) throw new Error('--channel must not be empty.')

  const rollout = parseRolloutPercentage(rolloutRaw)
  const version = resolveBundleVersion(stamp, explicitVersion)
  const args = [
    '--yes',
    CAPGO_CLI_SPEC,
    'bundle',
    'upload',
    '--path',
    'dist',
    '--channel',
    normalizedChannel,
    '--bundle',
    version,
    '--auto-min-update-version',
    acceptedNativeChange.length ? '--ignore-metadata-check' : '--fail-on-incompatible',
  ]

  // Capgo expects a percentage from 0 through 100. Omitting 100 makes the bundle stable.
  if (rollout < 100) args.push('--rollout', String(rollout))

  return { args, channel: normalizedChannel, rollout, version, acceptedNativeChange }
}
