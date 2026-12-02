// Seeded RNG (mulberry32) — a real draw, yet reproducible per match. State is optional so tests and
// callers can still supply any `() => number`, while real mulberry32 instances can be checkpointed.
export type Rng = (() => number) & { state?: () => number }

export function mulberry32(seed: number): Rng {
  let a = seed >>> 0
  const rng: Rng = () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  rng.state = () => a >>> 0
  return rng
}

export function rngState(rng?: Rng | null): number | null {
  const state = rng?.state?.()
  return typeof state === 'number' && Number.isInteger(state) && state >= 0 && state <= 0xffffffff ? state : null
}

export function randomSeed(): number {
  return crypto.getRandomValues(new Uint32Array(1))[0]
}

export function shuffle<T>(arr: T[], rng: Rng): T[] {
  const a = [...arr]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

export function pick<T>(arr: T[], rng: Rng): T {
  return arr[Math.floor(rng() * arr.length)]
}

// Poisson sample by simple inversion.
export function poisson(lambda: number, rng: Rng): number {
  const L = Math.exp(-lambda)
  let k = 0
  let p = 1
  do {
    k++
    p *= rng()
  } while (p > L)
  return k - 1
}
