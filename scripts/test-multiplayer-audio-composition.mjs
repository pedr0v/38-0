// Local Chrome regression for real WebGL, DOM composition and Web Audio PCM. Run with
// node scripts/test-multiplayer-audio-composition.mjs (CHROME_BIN can override Chrome).
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import react from '@vitejs/plugin-react'
import { chromium } from 'playwright'
import { createServer } from 'vite'

const path = '/comp-audio-fixture.html'
const workletPath = '/comp-audio-pcm.js'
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

const server = await createServer({
  configFile: false,
  define: { 'import.meta.env.VITE_MATCH_3D': JSON.stringify('1'), __BUILD_SHA__: JSON.stringify('test') },
  plugins: [react(), {
    name: 'multiplayer-audio-composition-fixture',
    configureServer({ middlewares, transformIndexHtml }) {
      middlewares.use(async (req, res, next) => {
        const url = new URL(req.url, 'http://localhost')
        if (url.pathname === workletPath) {
          res.setHeader('Content-Type', 'text/javascript')
          res.end(worklet)
        } else if (url.pathname === path) {
          res.setHeader('Content-Type', 'text/html')
          res.end(await transformIndexHtml(path, `<!doctype html><html lang="en"><head><meta charset="utf-8">
            <title>Multiplayer audio composition</title></head><body><div id="app" style="max-width:640px;margin:auto"></div>
            <div id="frame-marker" style="position:fixed;top:0;left:0;width:80px;height:80px;background:#000;z-index:10000"></div>
            <script type="application/json" id="probe-options">${JSON.stringify({ slow: url.searchParams.has('slow') })}</script>
            <script type="module" src="/tests/fixtures/multiplayer-3d/composition.tsx"></script></body></html>`))
        } else next()
      })
    },
  }],
  server: { host: '127.0.0.1', port: 0, watch: null },
})

let browser
try {
  await server.listen()
  const origin = server.resolvedUrls.local[0]
  const macChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN ?? (existsSync(macChrome) ? macChrome : undefined),
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'],
  })
  console.log(`Chrome ${browser.version()}`)
  // Element Timing and output timestamps are sampled on different browser threads. Allow up to
  // two 60 Hz refresh intervals plus 4 ms for timer quantization, apart from device buffering.
  const maxPcmLag = 2 * 1000 / 60 + 4
  for (const slow of [false, true]) {
    const page = await browser.newPage({ viewport: { width: 720, height: 690 } })
    await page.route('**/*', route => route.request().url().startsWith(origin) ? route.continue() : route.abort())
    page.on('pageerror', error => console.error(error.message))
    await page.goto(new URL(path + (slow ? '?slow' : ''), origin).href)
    await page.evaluate(async workletPath => {
      // Observe the *rendered samples* of the game's real sounds, preserving the live output.
      const context = new AudioContext({ latencyHint: 'interactive' })
      await context.audioWorklet.addModule(workletPath)
      const mixer = context.createGain()
      const probe = new AudioWorkletNode(context, 'onset')
      mixer.connect(context.destination)
      mixer.connect(probe)
      probe.connect(context.destination)
      const connect = AudioNode.prototype.connect
      AudioNode.prototype.connect = function (destination, ...args) {
        return connect.call(this, destination === context.destination ? mixer : destination, ...args)
      }
      window.AudioContext = class { constructor() { return context } }
      const onsets = []
      window.compositionOnsets = onsets
      probe.port.onmessage = ({ data }) => {
        const { contextTime, performanceTime } = context.getOutputTimestamp()
        onsets.push({ onset: performanceTime + (data - contextTime) * 1000, outputLatency: context.outputLatency * 1000 })
      }
      window.armCompositionAudio = () => probe.port.postMessage('arm')
      await context.resume()
    }, workletPath)
    await page.getByRole('button', { name: '3D' }).click()
    await page.locator('.match-pitch-3d-canvas canvas').waitFor()
    await page.locator('.match-pitch-3d-hud').waitFor({ timeout: 15_000 })

    for (const [index, minute] of [34, 35, 90].entries()) {
      await page.evaluate(minute => {
        window.armCompositionAudio()
        window.advanceCompositionFixture(minute)
      }, minute)
      await page.waitForFunction(({ index, minute }) => window.compositionOnsets.length > index &&
        Number.isFinite(window.compositionRenderTimes[minute]), { index, minute }, { timeout: 32_000 })
      const { onset, outputLatency, presented } = await page.evaluate(({ index, minute }) => ({
        ...window.compositionOnsets[index], presented: window.compositionRenderTimes[minute],
      }), { index, minute })
      const screenshot = await page.screenshot({ clip: { x: 0, y: 0, width: 20, height: 20 } })
      const channels = await page.evaluate(async snapshot => {
        const canvas = new OffscreenCanvas(1, 1)
        const context = canvas.getContext('2d')
        const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${snapshot}`)).blob())
        context.drawImage(image, 5, 5, 1, 1, 0, 0, 1, 1)
        image.close()
        return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3)
      }, screenshot.toString('base64'))
      assert.deepEqual(channels, [0, 1, 2].map(channel => channel === index ? 255 : 0), `the ${minute}′ reveal must be composited`)
      // getOutputTimestamp maps a sample's audio-clock time to estimated device output on the
      // performance timeline. Remove the device's reported output latency to estimate PCM onset
      // before hardware buffering. Keep the device-output estimate in the report as well.
      const deviceSkew = onset - presented
      const pcmSkew = deviceSkew - outputLatency
      console.log(`${slow ? 'Slow' : 'Normal'} renderer, ${minute}′: PCM ${pcmSkew.toFixed(1)} ms, device output ${deviceSkew.toFixed(1)} ms (device latency ${outputLatency} ms)`)
      assert.ok(pcmSkew >= -8 && pcmSkew <= maxPcmLag && deviceSkew >= -8,
        `${minute}′ PCM skew was ${pcmSkew.toFixed(1)} ms (allowed −8 to +${maxPcmLag.toFixed(1)} ms)`)
      // Measure each cue on its own after the previous envelope has finished.
      if (minute !== 90) await page.waitForTimeout(1800)
    }
    if (slow) {
      const slowDraws = await page.evaluate(() => window.compositionRendererStats.slowDraws)
      assert.ok(slowDraws > 0, 'the slow renderer must draw real WebGL frames with the injected delay')
      console.log(`Slow renderer: ${slowDraws} WebGL frames with a 40 ms delay`)
    }
    await page.close()
  }
} finally {
  await browser?.close()
  await server.close()
}
