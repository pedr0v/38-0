// How MP_ROOM_RUNTIME reads (flags.ts). Apart from it and without imports, so the Deno database suites
// can check the volume alert (roomWriterVolume.ts) without the Workers types that env.ts brings.
export type RoomRuntime =
  | { mode: 'edge' }
  | { mode: 'do-staff' }
  | { mode: 'do-percent'; percent: number }
  | { mode: 'do-all' }

export function clean(raw: string | null | undefined): string {
  return typeof raw === 'string' ? raw.trim().toLowerCase() : ''
}

export function roomRuntime(raw: string | null | undefined): RoomRuntime {
  const value = clean(raw)
  if (value === 'do-staff' || value === 'do-all') return { mode: value }
  const percent = /^do-percent:(\d{1,3})$/.exec(value)
  if (percent) {
    const n = Number(percent[1])
    // 0% is the legacy runtime; above 100 is a typo, and a typo never moves rooms.
    if (n >= 1 && n <= 100) return { mode: 'do-percent', percent: n }
  }
  return { mode: 'edge' }
}
