// Retro broadcast sounds, 100% synthesized via WebAudio — no assets.
let ctx: AudioContext | null = null
let muted = readMuted()

function readMuted(): boolean {
  try {
    return localStorage.getItem('38-0:muted') === '1'
  } catch {
    return false
  }
}

function ac(): AudioContext {
  if (!ctx) ctx = new AudioContext()
  resumeBroadcastAudio()
  return ctx
}

export function resumeBroadcastAudio(): void {
  if (ctx && !muted && ctx.state !== 'running' && ctx.state !== 'closed') void ctx.resume().catch(() => {})
}

export function isSoundOn(): boolean {
  return !muted
}

export function toggleSound(): boolean {
  muted = !muted
  try {
    localStorage.setItem('38-0:muted', muted ? '1' : '0')
  } catch {
    // storage refused: the choice lasts until the page closes
  }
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
function whistle(c: AudioContext, at: number, dur: number, output: AudioNode = c.destination): void {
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
  g.connect(output)
  osc.start(at)
  trill.start(at)
  osc.stop(at + dur)
  trill.stop(at + dur)
}

// Crowd: filtered white noise with an envelope.
const CROWD_ONSET = 0.012
function crowd(c: AudioContext, at: number, dur: number, peak: number, freq: number, rise: number, output: AudioNode = c.destination): void {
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
  g.connect(output)
  src.start(at)
}

// The full envelope lengths, including later pulses or layered sounds.
export const BROADCAST_SOUND_DURATION_MS = {
  roar: 1600,
  groan: 1100,
  'penalty whistle': 1050,
  'full time': 1250,
} as const

// A suspended context can stall indefinitely. Give a reaction time to resume, then disconnect
// its output so a late resume cannot play a whistle belonging to a round that has already left.
const BROADCAST_AUDIO_STALL_MS = 5000

export interface BroadcastSoundPlayback {
  // null means playback was canceled because the audio clock failed to complete the cue.
  remainingMs: (foregroundTime?: number) => number | null
  cancel: () => void
}

function playReaction(
  durationMs: number,
  track: boolean,
  schedule: (context: AudioContext, at: number, duration: number, output: AudioNode) => void,
): BroadcastSoundPlayback | undefined {
  return play(c => {
    if (c.state === 'closed') return
    const bus = track ? c.createGain() : undefined
    const start = c.currentTime
    const duration = durationMs / 1000
    const end = start + duration
    try {
      schedule(c, start, duration, bus ?? c.destination)
      bus?.connect(c.destination)
    } catch {
      bus?.disconnect()
      return
    }
    if (!bus) return

    let active = true
    const deadline = performance.now() + durationMs + BROADCAST_AUDIO_STALL_MS
    let foregroundDeadline: number | undefined
    const cancel = () => {
      if (!active) return
      active = false
      bus.disconnect()
    }
    return {
      cancel,
      remainingMs(foregroundTime) {
        if (!active) return 0
        // The output cursor can trail rendering by the device buffer. When the browser
        // reports it, wait until that cursor has also reached the end of the cue.
        const renderedAt = c.currentTime
        const heardAt = c.getOutputTimestamp?.().contextTime
        const remaining = (end - (heardAt ? Math.min(renderedAt, heardAt) : renderedAt)) * 1000
        if (remaining <= 0) {
          cancel()
          return 0
        }
        // Radio recovery spends its budget only while the tab is visible.
        let budget = deadline - performance.now()
        if (foregroundTime !== undefined) {
          foregroundDeadline ??= foregroundTime + remaining + BROADCAST_AUDIO_STALL_MS
          budget = foregroundDeadline - foregroundTime
        }
        if (c.state === 'closed' || budget <= 0) {
          cancel()
          return null
        }
        return Math.min(remaining, budget, c.state === 'running' ? Infinity : 100)
      },
    }
  })
}

export function playKickoffWhistle(): void {
  play((c) => whistle(c, c.currentTime, 0.35))
}

export function playFullTimeWhistle(track = false) {
  return playReaction(BROADCAST_SOUND_DURATION_MS['full time'], track, (c, t, duration, output) => {
    whistle(c, t, 0.22, output)
    whistle(c, t + 0.3, 0.22, output)
    whistle(c, t + 0.6, duration - 0.6, output)
  })
}

// GOOOL: crowd roar + horn.
export function playGoalRoar(track = false) {
  return playReaction(BROADCAST_SOUND_DURATION_MS.roar, track, (c, t, duration, output) => {
    crowd(c, t, duration, 0.4, 900, 0.08, output)
    const horn = c.createOscillator()
    const g = c.createGain()
    horn.type = 'sawtooth'
    horn.frequency.setValueAtTime(392, t + 0.1)
    horn.frequency.setValueAtTime(523, t + 0.45)
    g.gain.setValueAtTime(0.0001, t + 0.1)
    g.gain.linearRampToValueAtTime(0.07, t + 0.15)
    g.gain.exponentialRampToValueAtTime(0.0001, t + 1.1)
    horn.connect(g)
    g.connect(output)
    horn.start(t + 0.1)
    horn.stop(t + 1.1)
  })
}

// Their goal: low groan from the stands.
export function playConcededGroan(track = false) {
  return playReaction(BROADCAST_SOUND_DURATION_MS.groan, track, (c, t, duration, output) => {
    crowd(c, t, duration, 0.22, 320, 0.25, output)
  })
}

export function playPenaltyWhistle(track = false) {
  return playReaction(BROADCAST_SOUND_DURATION_MS['penalty whistle'], track, (c, t, duration, output) => {
    whistle(c, t, 0.5, output)
    crowd(c, t + 0.15, duration - 0.15, 0.15, 700, 0.3, output)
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
