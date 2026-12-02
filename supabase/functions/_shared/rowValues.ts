// Tolerant readers for untyped JSON rows (room rows, live state, request bodies).
// Shared by multiplayer-room and the settlement code, so both read a room the same way.

export type Row = Record<string, unknown>

export function text(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null
}

export function int(v: unknown): number | null {
  return typeof v === 'number' && Number.isInteger(v) ? v : null
}

export function record(v: unknown): Row {
  return v && typeof v === 'object' ? v as Row : {}
}

export function textArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length > 0) : []
}

export function stat(v: unknown, max = 500): number {
  const n = int(v)
  return n == null ? 0 : Math.max(0, Math.min(max, n))
}
