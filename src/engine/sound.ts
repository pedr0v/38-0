// Retro broadcast sounds, 100% synthesized via WebAudio — no assets.
let ctx: AudioContext | null = null
let muted = typeof localStorage !== 'undefined' && localStorage.getItem('38-0:muted') === '1'

function ac(): AudioContext {
  if (!ctx) ctx = new AudioContext()
  if (ctx.state === 'suspended') void ctx.resume()
  return ctx
}

export function isSoundOn(): boolean {
  return !muted
}

export function toggleSound(): boolean {
  muted = !muted
  localStorage.setItem('38-0:muted', muted ? '1' : '0')
  return !muted
}

function play<T>(fn: (c: AudioContext) => T): T | undefined {
  if (muted) return
  try {
    return fn(ac())
  } catch {
    // audio blocked by the browser: the game goes on in silence
  }
}

// Referee whistle: high-pitched square wave with a trill.
function whistle(c: AudioContext, at: number, dur: number): void {
  const osc = c.createOscillator()
  const trill = c.createOscillator()
  const trillGain = c.createGain()
  const g = c.createGain()
  osc.type = 'square'
  osc.frequency.value = 2350
  trill.frequency.value = 38
  trillGain.gain.value = 180
  trill.connect(trillGain)
  trillGain.connect(osc.frequency)
  g.gain.setValueAtTime(0.0001, at)
  g.gain.linearRampToValueAtTime(0.12, at + 0.01)
  g.gain.setValueAtTime(0.12, at + dur - 0.03)
  g.gain.exponentialRampToValueAtTime(0.0001, at + dur)
  osc.connect(g)
  g.connect(c.destination)
  osc.start(at)
  trill.start(at)
  osc.stop(at + dur)
  trill.stop(at + dur)
}

// Crowd: filtered white noise with an envelope.
const CROWD_ONSET = 0.012
function crowd(c: AudioContext, at: number, dur: number, peak: number, freq: number, rise: number): void {
  const n = Math.floor(c.sampleRate * dur)
  const buf = c.createBuffer(1, n, c.sampleRate)
  const data = buf.getChannelData(0)
  for (let i = 0; i < n; i++) data[i] = Math.random() * 2 - 1
  const src = c.createBufferSource()
  src.buffer = buf
  const filter = c.createBiquadFilter()
  filter.type = 'bandpass'
  filter.frequency.value = freq
  filter.Q.value = 0.6
  const g = c.createGain()
  // Audible from its first milliseconds, then swelling to its peak: an exponential ramp from
  // silence alone stays inaudible for most of the rise and leaves the crowd behind the play.
  g.gain.setValueAtTime(0.0001, at)
  g.gain.linearRampToValueAtTime(peak * 0.3, at + CROWD_ONSET)
  g.gain.exponentialRampToValueAtTime(peak, at + Math.max(rise, CROWD_ONSET * 2))
  g.gain.exponentialRampToValueAtTime(0.0001, at + dur)
  src.connect(filter)
  filter.connect(g)
  g.connect(c.destination)
  src.start(at)
}

// The full envelope lengths, including later pulses or layered sounds.
export const BROADCAST_SOUND_DURATION_MS = {
  roar: 1600,
  groan: 1100,
  'penalty whistle': 1050,
  'full time': 1250,
} as const

// A catch-up cue can start only after the previous envelope has cleared the audio clock.
export function broadcastSoundRemainingMs(endAt: number): number {
  return ctx?.state === 'running' ? Math.max(0, (endAt - ctx.currentTime) * 1000) : 0
}

export function playKickoffWhistle(): void {
  play((c) => whistle(c, c.currentTime, 0.35))
}

export function playFullTimeWhistle() {
  return play((c) => {
    const t = c.currentTime
    const duration = BROADCAST_SOUND_DURATION_MS['full time'] / 1000
    whistle(c, t, 0.22)
    whistle(c, t + 0.3, 0.22)
    whistle(c, t + 0.6, duration - 0.6)
    return t + duration
  })
}

// GOOOL: crowd roar + horn.
export function playGoalRoar() {
  return play((c) => {
    const t = c.currentTime
    const duration = BROADCAST_SOUND_DURATION_MS.roar / 1000
    crowd(c, t, duration, 0.4, 900, 0.08)
    const horn = c.createOscillator()
    const g = c.createGain()
    horn.type = 'sawtooth'
    horn.frequency.setValueAtTime(392, t + 0.1)
    horn.frequency.setValueAtTime(523, t + 0.45)
    g.gain.setValueAtTime(0.0001, t + 0.1)
    g.gain.linearRampToValueAtTime(0.07, t + 0.15)
    g.gain.exponentialRampToValueAtTime(0.0001, t + 1.1)
    horn.connect(g)
    g.connect(c.destination)
    horn.start(t + 0.1)
    horn.stop(t + 1.1)
    return t + duration
  })
}

// Their goal: low groan from the stands.
export function playConcededGroan() {
  return play((c) => {
    const t = c.currentTime
    const duration = BROADCAST_SOUND_DURATION_MS.groan / 1000
    crowd(c, t, duration, 0.22, 320, 0.25)
    return t + duration
  })
}

export function playPenaltyWhistle() {
  return play((c) => {
    const t = c.currentTime
    const duration = BROADCAST_SOUND_DURATION_MS['penalty whistle'] / 1000
    whistle(c, t, 0.5)
    crowd(c, t + 0.15, duration - 0.15, 0.15, 700, 0.3)
    return t + duration
  })
}

export function playCardWhistle(): void {
  play((c) => {
    whistle(c, c.currentTime, 0.16)
    whistle(c, c.currentTime + 0.22, 0.16)
  })
}

export function playInjuryMurmur(): void {
  play((c) => crowd(c, c.currentTime, 0.9, 0.16, 450, 0.35))
}

// Police siren: two alternating tones. For very specific occasions.
export function playSiren(): void {
  play((c) => {
    const t = c.currentTime
    const osc = c.createOscillator()
    const g = c.createGain()
    osc.type = 'square'
    for (let i = 0; i < 4; i++) {
      osc.frequency.setValueAtTime(i % 2 === 0 ? 960 : 630, t + i * 0.28)
    }
    g.gain.setValueAtTime(0.0001, t)
    g.gain.linearRampToValueAtTime(0.06, t + 0.03)
    g.gain.setValueAtTime(0.06, t + 1.05)
    g.gain.exponentialRampToValueAtTime(0.0001, t + 1.2)
    osc.connect(g)
    g.connect(c.destination)
    osc.start(t)
    osc.stop(t + 1.2)
  })
}
