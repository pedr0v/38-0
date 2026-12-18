export function flagMetadataErrors(registry, today = new Date().toISOString().slice(0, 10)) {
  const errors = []
  for (const [key, { owner, removeBy }] of Object.entries(registry)) {
    if (!/^@[\w-]+$/.test(owner)) errors.push(`${key}: set the responsible @handle in the flag registry.`)
    const date = new Date(`${removeBy}T00:00:00Z`)
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== removeBy) {
      errors.push(`${key}: set a valid removal date (YYYY-MM-DD) in the flag registry.`)
    } else if (removeBy < today) {
      errors.push(`${key} expired on ${removeBy}. Remove the flag and its dead code path (${owner}).`)
    }
  }
  return errors
}
