import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

const rootDir = resolve(import.meta.dirname, '..')
process.env.FONTCONFIG_FILE = join(rootDir, 'scripts/native-fontconfig.xml')
const { default: sharp } = await import('sharp')

const faviconReferencePath = join(rootDir, 'public/favicon-192.png')
const iosIconPath = join(rootDir, 'ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png')
const iosSplashDir = join(rootDir, 'ios/App/App/Assets.xcassets/Splash.imageset')
const androidResDir = join(rootDir, 'android/app/src/main/res')

const colors = {
  green: '#19713a',
  iconYellow: '#f0b313',
}

const splashThemes = {
  light: {
    background: '#f4efe2',
  },
  dark: {
    background: '#16130d',
  },
}

const maxDigitMaskDifference = 0.04
const androidForegroundScale = 0.8

// Frozen glyph contours make icon rendering independent of fontconfig. These
// are the canonical heavy 3/8 shapes rasterized in public/favicon-192.png.
const faviconDigitPaths = {
  3: 'M484 -20Q251 -20 145 103Q39 226 39 474V658H400V473Q400 403 417.5 354.5Q435 306 496 306Q558 306 575 358.5Q592 411 592 530V574Q592 665 561.5 733Q531 801 442 801Q431 801 422.5 800.5Q414 800 408 799V1115Q499 1115 547 1155.5Q595 1196 595 1291Q595 1440 509 1440Q453 1440 433.5 1396.5Q414 1353 414 1286V1233H50Q49 1245 48.5 1262Q48 1279 48 1295Q48 1537 161 1650Q274 1763 507 1763Q957 1763 957 1295Q957 1165 922 1080.5Q887 996 792 962Q867 926 903 870Q939 814 950 731Q961 648 961 530Q961 266 850.5 123Q740 -20 484 -20Z',
  8: 'M506 -19Q258 -19 152 123Q46 265 46 525V642Q46 776 78 859Q110 942 196 986Q115 1019 81 1096.5Q47 1174 47 1289V1335Q47 1569 164.5 1675.5Q282 1782 506 1782Q736 1782 850 1672.5Q964 1563 964 1321Q964 1194 934 1108Q904 1022 815 984Q910 935 938 855.5Q966 776 966 642V525Q966 265 860 123Q754 -19 506 -19ZM506 1134Q599 1134 599 1302Q599 1358 579.5 1408Q560 1458 506 1458Q452 1458 432.5 1408Q413 1358 413 1302Q413 1134 506 1134ZM506 329Q602 329 602 484V645Q602 725 580.5 770Q559 815 506 815Q451 815 431 770Q411 725 411 645V484Q411 329 506 329Z',
}

const faviconGeometry = {
  viewBoxSize: 64,
  unitsPerEm: 2048,
  fontSize: 40,
  advanceWidth: 1012,
  baselineY: 45.5,
  minX: 12.99609375,
  maxX: 50.8671875,
  minY: 10.6953125,
  maxY: 45.890625,
}

const androidIconSizes = [
  ['mipmap-mdpi', 48, 108],
  ['mipmap-hdpi', 72, 162],
  ['mipmap-xhdpi', 96, 216],
  ['mipmap-xxhdpi', 144, 324],
  ['mipmap-xxxhdpi', 192, 432],
]

const androidSplashSizes = [
  ['drawable/splash.png', 480, 320],
  ['drawable-land-mdpi/splash.png', 480, 320],
  ['drawable-land-hdpi/splash.png', 800, 480],
  ['drawable-land-xhdpi/splash.png', 1280, 720],
  ['drawable-land-xxhdpi/splash.png', 1600, 960],
  ['drawable-land-xxxhdpi/splash.png', 1920, 1280],
  ['drawable-port-mdpi/splash.png', 320, 480],
  ['drawable-port-hdpi/splash.png', 480, 800],
  ['drawable-port-xhdpi/splash.png', 720, 1280],
  ['drawable-port-xxhdpi/splash.png', 960, 1600],
  ['drawable-port-xxxhdpi/splash.png', 1280, 1920],
]

const iosSplashVariants = [
  ['splash-2732x2732-2.png', 'light'],
  ['splash-2732x2732-1.png', 'light'],
  ['splash-2732x2732.png', 'light'],
  ['splash-2732x2732-2-dark.png', 'dark'],
  ['splash-2732x2732-1-dark.png', 'dark'],
  ['splash-2732x2732-dark.png', 'dark'],
]

function androidNightSplashPath(file) {
  const separator = file.indexOf('/')
  const resourceDir = file.slice(0, separator)
  const filename = file.slice(separator + 1)
  const nightDir = resourceDir === 'drawable'
    ? 'drawable-night'
    : resourceDir.replace(/^(drawable-(?:land|port))-(.+)$/, '$1-night-$2')
  return `${nightDir}/${filename}`
}

const androidDarkSplashSizes = androidSplashSizes.map(([file, width, height]) => [
  androidNightSplashPath(file), width, height,
])

function pngInfo(path) {
  const data = readFileSync(path)
  if (data.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error(`${path} is not a PNG`)
  return {
    width: data.readUInt32BE(16),
    height: data.readUInt32BE(20),
    colorType: data.readUInt8(25),
  }
}

function resetGeneratedFiles() {
  const paths = [
    iosIconPath,
    ...iosSplashVariants.map(([filename]) => join(iosSplashDir, filename)),
    ...androidIconSizes.flatMap(([density]) => [
      join(androidResDir, density, 'ic_launcher.png'),
      join(androidResDir, density, 'ic_launcher_round.png'),
      join(androidResDir, density, 'ic_launcher_foreground.png'),
    ]),
    ...androidSplashSizes.map(([file]) => join(androidResDir, file)),
    ...androidDarkSplashSizes.map(([file]) => join(androidResDir, file)),
  ]

  for (const path of paths) {
    mkdirSync(dirname(path), { recursive: true })
    rmSync(path, { force: true })
  }
}

function faviconIconSvg(width, height, { foreground = false, round = false } = {}) {
  const glyphScale = faviconGeometry.fontSize / faviconGeometry.unitsPerEm
  const firstOriginX = (faviconGeometry.viewBoxSize - 2 * faviconGeometry.advanceWidth * glyphScale) / 2
  const secondOriginX = firstOriginX + faviconGeometry.advanceWidth * glyphScale
  const safeZoneTransform = foreground
    ? ` transform="translate(32 32) scale(${androidForegroundScale}) translate(-32 -32)"`
    : ''
  const background = foreground
    ? ''
    : round
      ? `<circle cx="32" cy="32" r="32" fill="${colors.green}"/>`
      : `<rect width="64" height="64" fill="${colors.green}"/>`

  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 64 64">` +
      background +
      `<g fill="${colors.iconYellow}"${safeZoneTransform}>` +
        `<path d="${faviconDigitPaths[3]}" transform="translate(${firstOriginX} ${faviconGeometry.baselineY}) scale(${glyphScale} ${-glyphScale})"/>` +
        `<path d="${faviconDigitPaths[8]}" transform="translate(${secondOriginX} ${faviconGeometry.baselineY}) scale(${glyphScale} ${-glyphScale})"/>` +
      '</g>' +
    '</svg>',
  )
}

async function renderIcon(file, width, height, { foreground = false, round = false } = {}) {
  const transparent = foreground || round
  const image = sharp(faviconIconSvg(width, height, { foreground, round }))
  await (transparent ? image : image.removeAlpha()).png().toFile(file)
}

async function renderSplash(file, width, height, themeName) {
  const theme = splashThemes[themeName]
  const [r, g, b] = rgb(theme.background)
  await sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r, g, b },
    },
  }).png().toFile(file)
}

function digitMaskCoverage(data, offset) {
  const green = [0x19, 0x71, 0x3a]
  const yellow = [0xf0, 0xb3, 0x13]
  let projection = 0
  let magnitude = 0

  for (let channel = 0; channel < 3; channel++) {
    const colorAxis = yellow[channel] - green[channel]
    projection += (data[offset + channel] - green[channel]) * colorAxis
    magnitude += colorAxis * colorAxis
  }

  return Math.max(0, Math.min(1, projection / magnitude))
}

function digitPixelBounds(data, info) {
  let minX = info.width
  let maxX = -1
  let minY = info.height
  let maxY = -1
  let digitPixels = 0

  for (let y = 0; y < info.height; y++) {
    for (let x = 0; x < info.width; x++) {
      const offset = (y * info.width + x) * info.channels
      if (digitMaskCoverage(data, offset) < 0.5) continue
      digitPixels += 1
      minX = Math.min(minX, x)
      maxX = Math.max(maxX, x)
      minY = Math.min(minY, y)
      maxY = Math.max(maxY, y)
    }
  }

  return { minX, maxX, minY, maxY, digitPixels }
}

async function verifyCenteredDigits(path) {
  const { data, info } = await sharp(path).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  const bounds = digitPixelBounds(data, info)
  if (!bounds.digitPixels) throw new Error('Native icon must contain the yellow 38 digits')
  const markWidth = bounds.maxX - bounds.minX + 1
  const markHeight = bounds.maxY - bounds.minY + 1
  const centerDeltaX = Math.abs((bounds.minX + bounds.maxX) / 2 - (info.width - 1) / 2)
  const expectedCenterY = info.height * ((faviconGeometry.minY + faviconGeometry.maxY) / 2 / faviconGeometry.viewBoxSize)
  const centerDeltaY = Math.abs((bounds.minY + bounds.maxY) / 2 - expectedCenterY)
  if (markWidth < info.width * 0.57 || markWidth > info.width * 0.62) throw new Error(`Native icon digit width ${markWidth}px is outside the favicon range`)
  if (markHeight < info.height * 0.53 || markHeight > info.height * 0.57) throw new Error(`Native icon digit height ${markHeight}px is outside the favicon range`)
  if (centerDeltaX > info.width * 0.02 || centerDeltaY > info.height * 0.02) {
    throw new Error(`Native icon digits are off the favicon center by ${centerDeltaX.toFixed(1)}px x ${centerDeltaY.toFixed(1)}px`)
  }
  for (const offset of [0, (info.width - 1) * info.channels, (info.height - 1) * info.width * info.channels, (info.width * info.height - 1) * info.channels]) {
    if (data[offset] !== 0x19 || data[offset + 1] !== 0x71 || data[offset + 2] !== 0x3a) {
      throw new Error('iOS icon must have a full-bleed square green background')
    }
  }
  return { ...bounds, markWidth, markHeight, centerDeltaX, centerDeltaY }
}

async function normalizedDigitMaskDifference(generatedPath) {
  const generated = await sharp(generatedPath).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  const reference = await sharp(faviconReferencePath)
    .resize(generated.info.width, generated.info.height, { fit: 'fill', kernel: sharp.kernel.lanczos3 })
    .flatten({ background: colors.green })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
  let absoluteDifference = 0
  let maskUnion = 0

  for (let y = 0; y < generated.info.height; y++) {
    for (let x = 0; x < generated.info.width; x++) {
      const generatedOffset = (y * generated.info.width + x) * generated.info.channels
      const referenceOffset = (y * reference.info.width + x) * reference.info.channels
      const generatedCoverage = digitMaskCoverage(generated.data, generatedOffset)
      const referenceCoverage = digitMaskCoverage(reference.data, referenceOffset)
      absoluteDifference += Math.abs(generatedCoverage - referenceCoverage)
      maskUnion += Math.max(generatedCoverage, referenceCoverage)
    }
  }

  if (!maskUnion) throw new Error('Favicon comparison found no digit mask')
  const normalizedDifference = absoluteDifference / maskUnion
  if (normalizedDifference > maxDigitMaskDifference) {
    throw new Error(
      `Native icon digit-mask difference ${normalizedDifference.toFixed(6)} exceeds ${maxDigitMaskDifference.toFixed(6)}`,
    )
  }
  return normalizedDifference
}

function rgb(hex) {
  return [1, 3, 5].map((start) => Number.parseInt(hex.slice(start, start + 2), 16))
}

async function verifySolidSplash(path, expectedWidth, expectedHeight, themeName) {
  const png = pngInfo(path)
  if (png.width !== expectedWidth || png.height !== expectedHeight || png.colorType !== 2) {
    throw new Error(
      `${path} must be an ${expectedWidth}x${expectedHeight} RGB splash; ` +
      `got ${png.width}x${png.height} colorType=${png.colorType}`,
    )
  }

  const expected = rgb(splashThemes[themeName].background)
  const { data, info } = await sharp(path).raw().toBuffer({ resolveWithObject: true })
  for (let offset = 0; offset < data.length; offset += info.channels) {
    if (data[offset] === expected[0] && data[offset + 1] === expected[1] && data[offset + 2] === expected[2]) continue
    const pixel = offset / info.channels
    const x = pixel % info.width
    const y = Math.floor(pixel / info.width)
    throw new Error(
      `${path} is not uniformly rgb(${expected.join(',')}): ` +
      `pixel ${x},${y} is rgb(${data[offset]},${data[offset + 1]},${data[offset + 2]})`,
    )
  }

  return { width: info.width, height: info.height, rgb: expected }
}

async function main() {
  resetGeneratedFiles()

  await renderIcon(iosIconPath, 1024, 1024)
  const splashChecks = []
  for (const [filename, themeName] of iosSplashVariants) {
    const path = join(iosSplashDir, filename)
    await renderSplash(path, 2732, 2732, themeName)
    splashChecks.push({ path, width: 2732, height: 2732, themeName })
  }

  for (const [density, iconSize, foregroundSize] of androidIconSizes) {
    await renderIcon(join(androidResDir, density, 'ic_launcher.png'), iconSize, iconSize)
    await renderIcon(join(androidResDir, density, 'ic_launcher_round.png'), iconSize, iconSize, { round: true })
    await renderIcon(join(androidResDir, density, 'ic_launcher_foreground.png'), foregroundSize, foregroundSize, { foreground: true })
  }

  for (const [file, width, height] of androidSplashSizes) {
    const path = join(androidResDir, file)
    await renderSplash(path, width, height, 'light')
    splashChecks.push({ path, width, height, themeName: 'light' })
  }
  for (const [file, width, height] of androidDarkSplashSizes) {
    const path = join(androidResDir, file)
    await renderSplash(path, width, height, 'dark')
    splashChecks.push({ path, width, height, themeName: 'dark' })
  }

  const iosInfo = pngInfo(iosIconPath)
  if (iosInfo.width !== 1024 || iosInfo.height !== 1024 || iosInfo.colorType !== 2) {
    throw new Error(`Expected 1024x1024 RGB iOS icon, got ${iosInfo.width}x${iosInfo.height} colorType=${iosInfo.colorType}`)
  }
  const bounds = await verifyCenteredDigits(iosIconPath)
  const digitMaskDifference = await normalizedDigitMaskDifference(iosIconPath)
  const verifiedSplashes = []
  for (const check of splashChecks) {
    verifiedSplashes.push({
      ...check,
      result: await verifySolidSplash(check.path, check.width, check.height, check.themeName),
    })
  }
  const splashResult = (suffix, themeName) => verifiedSplashes.find(
    (entry) => entry.path.endsWith(suffix) && entry.themeName === themeName,
  ).result
  const iosSplash = splashResult('/splash-2732x2732.png', 'light')
  const iosDarkSplash = splashResult('/splash-2732x2732-dark.png', 'dark')
  const androidLandscape = splashResult('/drawable-land-xxxhdpi/splash.png', 'light')
  const androidDarkLandscape = splashResult('/drawable-land-night-xxxhdpi/splash.png', 'dark')
  const androidPortrait = splashResult('/drawable-port-xxxhdpi/splash.png', 'light')
  const androidDarkPortrait = splashResult('/drawable-port-night-xxxhdpi/splash.png', 'dark')

  console.log('Wrote native app assets:')
  console.log(`- ${iosIconPath}`)
  console.log(`- ${join(iosSplashDir, 'splash-2732x2732.png')}`)
  console.log(`- ${join(iosSplashDir, 'splash-2732x2732-dark.png')}`)
  console.log(`- ${join(androidResDir, 'mipmap-xxxhdpi/ic_launcher.png')}`)
  console.log(`- ${join(androidResDir, 'drawable-port-xxxhdpi/splash.png')}`)
  console.log(`- ${join(androidResDir, 'drawable-port-night-xxxhdpi/splash.png')}`)
  console.log(
    `Verified iOS favicon digits bounds ${bounds.markWidth}x${bounds.markHeight}px; ` +
    `center delta ${bounds.centerDeltaX.toFixed(1)}px x ${bounds.centerDeltaY.toFixed(1)}px; ` +
    `digit pixels ${bounds.digitPixels}`,
  )
  console.log(
    `Digit-mask normalized pixel difference ${digitMaskDifference.toFixed(6)} ` +
    `(similarity ${((1 - digitMaskDifference) * 100).toFixed(3)}%; max ${maxDigitMaskDifference.toFixed(6)})`,
  )
  for (const [label, themeName, result] of [
    ['iOS', 'light', iosSplash],
    ['iOS', 'dark', iosDarkSplash],
    ['Android landscape', 'light', androidLandscape],
    ['Android landscape', 'dark', androidDarkLandscape],
    ['Android portrait', 'light', androidPortrait],
    ['Android portrait', 'dark', androidDarkPortrait],
  ]) {
    console.log(
      `Verified ${label} ${themeName} splash ${result.width}x${result.height}px ` +
      `uniformly rgb(${result.rgb.join(',')})`,
    )
  }
  console.log(
    `Verified all ${verifiedSplashes.length} light/dark splash variants are solid expected-color RGB PNGs`,
  )
}

main().catch((error) => {
  console.error(error.message)
  process.exit(1)
})
