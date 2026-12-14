// Reproducible timing of the Multiplayer 3D penalty shootout: for every kick, the delay between
// the first frame that shows it and the first rendered sample of its crowd reaction.
//
//   node scripts/measure-multiplayer-shootout-timing.mjs
//
// Same fixture, seed and kicks on every run: a ten-kick shootout on the real MultiplayerBroadcast
// with the 3D pitch selected. Each run covers two surfaces (a 1440 px desktop window and a 390 px
// standalone web app on a 3x phone viewport) and three Element Timing paths (native, delayed past
// the overlay grace, and hidden as on Safari and the iOS home-screen web app), each on a normal
// renderer and on one that spends 40 ms before every WebGL frame.
// SHOOTOUT_ROUNDS (default 3) repeats the matrix and SHOOTOUT_FIRST_ROUND numbers a resumed run.
// SHOOTOUT_ET_DELAY_MS (default 150) sets the delay. SHOOTOUT_SURFACES, SHOOTOUT_PATHS and
// SHOOTOUT_RENDERERS filter the matrix (comma lists). SHOOTOUT_NATIVE_GPU=1 draws on the machine's
// GPU instead of SwiftShader, SHOOTOUT_HEADED=1 opens a visible window, SHOOTOUT_JSON=<file> keeps
// every sample and CHROME_BIN overrides Chrome.
// Presentation times come from Element Timing. On a busy host, SwiftShader's CPU rasterizer delays
// presentation by hundreds of milliseconds, so compare paths with SHOOTOUT_NATIVE_GPU=1
// SHOOTOUT_HEADED=1 (a visible window on the machine's GPU), as the #773 measurements did.
// The PCM probe and the window match scripts/test-multiplayer-audio-composition.mjs: a sample is
// within range when the sound starts between 45 ms before and 125 ms after the reveal.
import { existsSync, writeFileSync } from 'node:fs'
import react from '@vitejs/plugin-react'
import { chromium } from 'playwright'
import { createServer } from 'vite'

const path = '/shootout-timing-fixture.html'
const workletPath = '/shootout-timing-pcm.js'
const worklet = `
  class Onset extends AudioWorkletProcessor {
    armed = false
    constructor() {
      super()
      this.port.onmessage = () => { this.armed = true }
    }
    process(inputs) {
      if (!this.armed) return true
      const samples = inputs[0]?.[0]
      const first = samples?.findIndex(sample => Math.abs(sample) >= 0.002) ?? -1
      if (first !== -1) {
        this.armed = false
        this.port.postMessage((currentFrame + first) / sampleRate)
      }
      return true
    }
  }
  registerProcessor('onset', Onset)
`
const window_ = { min: -45, max: 125 }
const rounds = Number(process.env.SHOOTOUT_ROUNDS ?? 3)
const firstRound = Number(process.env.SHOOTOUT_FIRST_ROUND ?? 1)
const delayMs = Number(process.env.SHOOTOUT_ET_DELAY_MS ?? 150)
const pick = (value, all) => value ? all.filter(item => value.split(',').includes(item.id)) : all
const surfaces = pick(process.env.SHOOTOUT_SURFACES, [
  { id: 'desktop', viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
  { id: 'pwa', viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, standalone: true },
])
const elementTimingPaths = ['native', 'delayed', 'disabled']
const paths = pick(process.env.SHOOTOUT_PATHS, elementTimingPaths.map(id => ({ id })))
const renderers = pick(process.env.SHOOTOUT_RENDERERS, [{ id: 'normal' }, { id: 'slow' }])

const server = await createServer({
  configFile: false,
  envDir: false,
  envPrefix: [],
  define: { 'import.meta.env.VITE_MATCH_3D': JSON.stringify('1'), __BUILD_SHA__: JSON.stringify('test') },
  plugins: [react(), {
    name: 'multiplayer-shootout-timing-fixture',
    configureServer({ middlewares, transformIndexHtml }) {
      middlewares.use(async (req, res, next) => {
        const url = new URL(req.url, 'http://localhost')
        if (url.pathname === workletPath) {
          res.setHeader('Content-Type', 'text/javascript')
          res.end(worklet)
        } else if (url.pathname === path) {
          // Only the known paths reach the page; anything else falls back to native.
          const et = url.searchParams.get('et')
          const elementTiming = elementTimingPaths.includes(et) ? et : 'native'
          res.setHeader('Content-Type', 'text/html')
          res.end(await transformIndexHtml(path, `<!doctype html><html lang="en"><head><meta charset="utf-8">
            <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
            <title>Multiplayer shootout timing</title></head><body><div id="app" style="max-width:640px;margin:auto"></div>
            <div id="frame-marker" style="position:fixed;top:0;left:0;width:24px;height:24px;background:#000;z-index:10000"></div>
            <script type="application/json" id="probe-options">${JSON.stringify({
              elementTiming, delayMs, slow: url.searchParams.has('slow'),
            })}</script>
            <script type="module" src="/tests/fixtures/multiplayer-3d/shootout-timing.tsx"></script></body></html>`))
        } else next()
      })
    },
  }],
  server: { host: '127.0.0.1', port: 0, watch: null },
})

const samples = []
let browser
try {
  await server.listen()
  const origin = server.resolvedUrls.local[0]
  const macChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN ?? (existsSync(macChrome) ? macChrome : undefined),
    headless: process.env.SHOOTOUT_HEADED !== '1',
    args: [...(process.env.SHOOTOUT_NATIVE_GPU === '1'
      ? ['--enable-gpu', ...(process.platform === 'darwin' ? ['--use-gl=angle', '--use-angle=metal'] : [])]
      : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']), '--autoplay-policy=no-user-gesture-required'],
  })
  console.log(`Chrome ${browser.version()}; ${process.env.SHOOTOUT_NATIVE_GPU === '1' ? 'native GPU' : 'SwiftShader'}; ${rounds} round(s); Element Timing delay ${delayMs} ms`)

  for (let round = firstRound; round < firstRound + rounds; round++) for (const surface of surfaces) for (const renderer of renderers) for (const etPath of paths) {
    const { id: surfaceId, standalone, ...contextOptions } = surface
    const context = await browser.newContext(contextOptions)
    const page = await context.newPage()
    await page.route('**/*', route => route.request().url().startsWith(origin) ? route.continue() : route.abort())
    page.on('pageerror', error => console.error(error.message))
    if (standalone) {
      const cdp = await context.newCDPSession(page)
      await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'display-mode', value: 'standalone' }] })
        .catch(error => console.warn(`display-mode emulation unavailable: ${error.message}`))
    }
    await page.goto(new URL(`${path}?et=${etPath.id}${renderer.id === 'slow' ? '&slow' : ''}`, origin).href)
    await page.evaluate(async workletPath => {
      const context = new AudioContext({ latencyHint: 'interactive' })
      await context.audioWorklet.addModule(workletPath)
      const mixer = context.createGain()
      const probe = new AudioWorkletNode(context, 'onset')
      mixer.connect(context.destination)
      mixer.connect(probe)
      probe.connect(context.destination)
      const connect = AudioNode.prototype.connect
      const connects = []
      AudioNode.prototype.connect = function (destination, ...args) {
        if (destination === context.destination) connects.push(performance.now())
        return connect.call(this, destination === context.destination ? mixer : destination, ...args)
      }
      window.AudioContext = class { constructor() { return context } }
      const onsets = []
      probe.port.onmessage = ({ data }) => {
        const { contextTime, performanceTime } = context.getOutputTimestamp()
        onsets.push({ onset: performanceTime + (data - contextTime) * 1000, outputLatency: context.outputLatency * 1000 })
      }
      window.shootoutAudio = { onsets, connects, arm: () => probe.port.postMessage('arm') }
      await context.resume()
    }, workletPath)
    await page.getByRole('button', { name: '3D' }).click()
    await page.locator('.match-pitch-3d-canvas canvas').waitFor()
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    // The kicks appear under the pitch; keep the shootout box in view as a player watching it would.
    await page.locator('.shootout-title, .so-call, .pens-banner').first().scrollIntoViewIfNeeded()

    const kicks = await page.evaluate(() => window.shootoutTiming.kicks)
    const values = []
    for (let kick = 1; kick <= kicks; kick++) {
      await page.evaluate(kick => {
        window.shootoutAudio.arm()
        window.shootoutTiming.update(kick)
      }, kick)
      await page.waitForFunction(kick => window.shootoutAudio.onsets.length >= kick &&
        Number.isFinite(window.shootoutTiming.presented[kick]), kick, { timeout: 15_000 })
      const { onset, outputLatency, presented, committed, connected } = await page.evaluate(kick => ({
        ...window.shootoutAudio.onsets[kick - 1], presented: window.shootoutTiming.presented[kick],
        committed: window.shootoutTiming.flagged[kick], connected: window.shootoutAudio.connects.at(-1),
      }), kick)
      const skew = onset - presented - outputLatency
      values.push(skew)
      samples.push({ round, surface: surfaceId, renderer: renderer.id, path: etPath.id, kick, skewMs: +skew.toFixed(2),
        // How long the app waited between the DOM commit of the kick and starting its sound.
        commitToSoundMs: +(connected - committed).toFixed(2), commitToPresentMs: +(presented - committed).toFixed(2), outputLatencyMs: outputLatency })
      // Let the reaction finish so every kick is measured on its own.
      await page.waitForTimeout(1800)
    }
    if (process.env.SHOOTOUT_JSON) writeFileSync(process.env.SHOOTOUT_JSON, JSON.stringify(samples, null, 2))
    console.log(`round ${round} ${surfaceId.padEnd(7)} ${renderer.id.padEnd(6)} ${etPath.id.padEnd(8)} ${values.map(value => value.toFixed(0).padStart(4)).join(' ')} ms`)
    await context.close()
  }

  console.log(`\nPCM onset minus reveal, ms (allowed ${window_.min} to +${window_.max}):`)
  console.log('surface  render path      kicks   mean    min    max  outside')
  for (const surface of surfaces) for (const renderer of renderers) for (const etPath of paths) {
    const values = samples.filter(sample => sample.surface === surface.id && sample.renderer === renderer.id &&
      sample.path === etPath.id).map(sample => sample.skewMs)
    if (!values.length) continue
    const mean = values.reduce((sum, value) => sum + value, 0) / values.length
    const outside = values.filter(value => value < window_.min || value > window_.max).length
    console.log(`${surface.id.padEnd(8)} ${renderer.id.padEnd(6)} ${etPath.id.padEnd(8)} ${String(values.length).padStart(6)} ${mean.toFixed(1).padStart(6)} ${Math.min(...values).toFixed(1).padStart(6)} ${Math.max(...values).toFixed(1).padStart(6)} ${String(outside).padStart(8)}`)
  }
  const failures = samples.filter(sample => sample.skewMs < window_.min || sample.skewMs > window_.max)
  if (failures.length) {
    console.error(`\n${failures.length} kick(s) outside the window:`)
    for (const failure of failures) console.error(`  round ${failure.round} ${failure.surface} ${failure.renderer} ${failure.path} kick ${failure.kick}: ${failure.skewMs} ms`)
    process.exitCode = 1
  }
} finally {
  await browser?.close()
  await server.close()
}
