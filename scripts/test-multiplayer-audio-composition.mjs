// Local Chrome regression for real WebGL, DOM composition and Web Audio PCM. Run with
// node scripts/test-multiplayer-audio-composition.mjs (CHROME_BIN can override Chrome).
// Set AUDIO_COMPOSITION_NATIVE_GPU=1 to use the browser's native renderer instead of SwiftShader.
// Set AUDIO_COMPOSITION_HEADED=1 to measure presentation in a visible Chrome window.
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
  envDir: false,
  envPrefix: [],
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
            <script type="application/json" id="probe-options">${JSON.stringify({
              slow: url.searchParams.has('slow'), shootout: url.searchParams.has('shootout'),
              fallback: url.searchParams.has('fallback'), radio: url.searchParams.has('radio'),
            })}</script>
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
  const nativeGpu = process.env.AUDIO_COMPOSITION_NATIVE_GPU === '1'
  const graphicsArgs = nativeGpu
    ? ['--enable-gpu', ...(process.platform === 'darwin' ? ['--use-gl=angle', '--use-angle=metal'] : [])]
    : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']
  browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN ?? (existsSync(macChrome) ? macChrome : undefined),
    headless: process.env.AUDIO_COMPOSITION_HEADED !== '1',
    args: [...graphicsArgs, '--autoplay-policy=no-user-gesture-required'],
  })
  console.log(`Chrome ${browser.version()}`)
  // ITU-R BT.1359-1, Appendix 1, gives approximate detectability thresholds.
  // Here negative values mean that sound starts before the first captured frame.
  const audioDetectabilityWindowMs = { min: -45, max: 125 }
  // Every cue is measured in several independent page loads; any sample outside the window fails.
  const samples = Number(process.env.AUDIO_SAMPLES ?? 5)
  const timingFailures = []
  const timings = new Map()
  let sample = 0
  function reportTiming(name, onset, presented, outputLatency) {
    const deviceSkew = onset - presented
    const pcmSkew = deviceSkew - outputLatency
    console.log(`${name} [sample ${sample}/${samples}]: PCM ${pcmSkew.toFixed(1)} ms, device output ${deviceSkew.toFixed(1)} ms (device latency ${outputLatency} ms)`)
    if (!timings.has(name)) timings.set(name, [])
    timings.get(name).push(pcmSkew)
    const { min, max } = audioDetectabilityWindowMs
    if (!(pcmSkew >= min && pcmSkew <= max)) {
      timingFailures.push(`${name} [sample ${sample}/${samples}]: PCM skew ${pcmSkew.toFixed(1)} ms (allowed ${min} to +${max} ms)`)
    }
  }

  const scenarios = ['Element Timing and WebGL fence', 'WebGL fence'].flatMap(path =>
    [false, true].flatMap(slow => [false, true].map(shootout => ({
      name: [slow ? 'Slow renderer' : 'Normal renderer', shootout ? 'shootout' : 'match', path].join(', '),
      search: '?' + [slow && 'slow', path === 'WebGL fence' && 'fallback',
        shootout && 'shootout'].filter(Boolean).join('&'),
      moments: shootout ? [124, 128] : [34, 35, 90],
    }))),
  )
  for (const fallback of [false, true]) {
    scenarios.push({ name: `Radio timeout (${fallback ? 'Element Timing disabled' : 'Element Timing available'})`,
      search: fallback ? '?radio&fallback' : '?radio', moments: [] })
  }
  for (sample = 1; sample <= samples; sample++) for (const { name, search, moments } of scenarios) {
    const radio = search.includes('radio')
    const shootout = search.includes('shootout')
    const page = await browser.newPage({ viewport: { width: 720, height: shootout ? 1500 : 690 } })
    await page.route('**/*', route => route.request().url().startsWith(origin) ? route.continue() : route.abort())
    page.on('pageerror', error => console.error(error.message))
    await page.goto(new URL(path + search, origin).href)
    await page.evaluate(async ({ workletPath, radio }) => {
      // Observe the *rendered samples* of the game's real sounds, preserving the live output.
      const context = new AudioContext({ latencyHint: 'interactive' })
      await context.audioWorklet.addModule(workletPath)
      const mixer = context.createGain()
      const probe = new AudioWorkletNode(context, 'onset')
      mixer.connect(context.destination)
      mixer.connect(probe)
      probe.connect(context.destination)
      const probeTimes = []
      window.compositionAudioSchedules = probeTimes
      const radioCueTimes = []
      const connect = AudioNode.prototype.connect
      AudioNode.prototype.connect = function (destination, ...args) {
        if (destination === context.destination) probeTimes.push(performance.now())
        if (radio && destination === context.destination) {
          radioCueTimes.push(context.currentTime)
          probe.port.postMessage('arm')
        }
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
      if (radio) {
        // Keep playback suspended until the test resumes the real AudioContext.
        const resume = context.resume.bind(context)
        let suspended = false
        context.resume = () => suspended ? new Promise(() => {}) : resume()
        window.compositionRadioAudio = {
          cueTimes: radioCueTimes,
          async suspend() { suspended = true; await context.suspend() },
          async resume() { suspended = false; await resume() },
        }
      }
      await context.resume()
    }, { workletPath, radio })
    await page.getByRole('button', { name: '3D' }).click()
    const pitchCanvas = page.locator('.match-pitch-3d-canvas canvas')
    await pitchCanvas.waitFor()
    if (sample === 1 && name === scenarios[0].name) {
      const renderer = await pitchCanvas.evaluate(canvas => {
        const gl = canvas.getContext('webgl2')
        const debug = gl?.getExtension('WEBGL_debug_renderer_info')
        return debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl?.getParameter(gl.RENDERER)
      })
      console.log(`WebGL renderer: ${renderer ?? 'unknown'}`)
    }
    if (shootout) {
      // The camera can draw at full time without an action HUD. Let the first draw report ready.
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    } else {
      await page.locator('.match-pitch-3d-hud').waitFor({ timeout: 15_000 })
    }

    if (radio) {
      await page.evaluate(() => window.advanceCompositionFixture(90))
      await page.getByText('3D unavailable. Continuing on radio.').waitFor({ timeout: 35_000 })
      assert.equal(await page.locator('.scoreline .score').textContent(), '1 × 1')
      const radioState = () => page.evaluate(() => ({
        cueTimes: window.compositionRadioAudio.cueTimes,
        presentation: window.compositionRadioPresentation,
      }))
      await page.waitForFunction(() => window.compositionOnsets.length === 1)
      await page.evaluate(() => window.compositionRadioAudio.suspend())
      await page.waitForTimeout(1800)
      const suspended = await radioState()
      assert.equal(suspended.cueTimes.length, 1, 'radio must not queue another sound during suspension')
      assert.equal(suspended.presentation, 'held')
      await page.evaluate(() => window.compositionRadioAudio.resume())
      await page.waitForFunction(() => window.compositionOnsets.length === 3, {}, { timeout: 7000 })
      await page.evaluate(() => window.compositionRadioAudio.suspend())
      await page.waitForTimeout(1800)
      assert.equal((await radioState()).presentation, 'held', 'the final whistle must hold the round while suspended')
      await page.evaluate(() => window.compositionRadioAudio.resume())
      await page.waitForFunction(() => window.compositionRadioPresentation === 'ended', {}, { timeout: 5000 })
      const { cueTimes } = await radioState()
      assert.equal(cueTimes.length, 3, 'radio must play both goal cues and the final whistle')
      const gapsMs = cueTimes.slice(1).map((time, index) => (time - cueTimes[index]) * 1000)
      assert.ok(gapsMs[0] >= 1600 && gapsMs[1] >= 1100, 'radio audio envelopes must not overlap')
      console.log(`${name}, cue gaps: ${gapsMs.map(gap => gap.toFixed(1)).join(', ')} ms`)
      const measurements = await page.evaluate(() => window.compositionOnsets.map((audio, index) => ({
        ...audio, presented: window.compositionRenderTimes[`radio-${index}`],
      })))
      for (const [index, cue] of ['24′ goal', '25′ goal', '90′ final whistle'].entries()) {
        const { onset, outputLatency, presented } = measurements[index]
        assert.ok(Number.isFinite(presented), `${name}: missing first paint for ${cue}`)
        reportTiming(`${name}, ${cue}`, onset, presented, outputLatency)
      }
      await page.close()
      continue
    }
    for (const [index, minute] of moments.entries()) {
      await page.evaluate(minute => {
        window.armCompositionAudio()
        window.advanceCompositionFixture(minute)
      }, minute)
      await page.waitForFunction(({ index, minute }) => window.compositionOnsets.length > index &&
        Number.isFinite(window.compositionRenderTimes[minute]), { index, minute }, { timeout: 32_000 })
      const { onset, outputLatency, presented, markerPresented, marker, probe, schedules } = await page.evaluate(({ index, minute }) => {
        const id = document.querySelector('.so-call[elementtiming], .pens-banner[elementtiming], .match-pitch-3d-score [elementtiming]')?.getAttribute('elementtiming')
        const marker = id ? window.compositionPaints[id] : undefined
        return {
          ...window.compositionOnsets[index], presented: window.compositionRenderTimes[minute],
          marker, probe: window.compositionPaints['probe-' + minute], schedules: window.compositionAudioSchedules.slice(-2),
          markerPresented: marker && (marker.presented || marker.render),
        }
      }, { index, minute })
      console.log({ marker, probe, schedules, onset, presented })
      if (shootout) assert.equal(markerPresented, presented, 'the kick and the independent probe must be in the same frame')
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
      reportTiming(`${name}, ${minute}′`, onset, presented, outputLatency)
      // Measure each cue on its own after the previous envelope has finished.
      if (index < moments.length - 1) await page.waitForTimeout(1800)
    }
    if (search.includes('slow')) {
      const slowDraws = await page.evaluate(() => window.compositionRendererStats.slowDraws)
      assert.ok(slowDraws > 0, 'the slow renderer must draw real WebGL frames with the injected delay')
      console.log(`Slow renderer: ${slowDraws} WebGL frames with a 40 ms delay`)
    }
    await page.close()
  }
  console.log(`\nPCM skew per cue, ${samples} samples each (allowed ${audioDetectabilityWindowMs.min} to +${audioDetectabilityWindowMs.max} ms):`)
  for (const [name, values] of timings) console.log(`${name}: ${values.map(value => value.toFixed(1)).join(', ')} ms`)
  assert.equal(timingFailures.length, 0, timingFailures.join('\n'))
} finally {
  await browser?.close()
  await server.close()
}
