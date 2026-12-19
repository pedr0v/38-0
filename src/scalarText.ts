// Null for a value that is not a scalar, so a server field of the wrong shape falls back to the
// caller's default instead of becoming "[object Object]".
export function scalarText(value: unknown): string | null {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value)
  return null
}
