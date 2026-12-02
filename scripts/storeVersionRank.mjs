// The order of two store versions (MARKETING_VERSION, versionName), for the gate that refuses a
// submission that goes backwards (scripts/store-submission.mjs).

// Numeric compare, so 1.10 correctly outranks 1.9 (a string compare would say otherwise) and 2.0
// outranks every 1.x.y.
export function versionRank(version) {
  const parts = String(version).split('.').map(Number)
  return (parts[0] ?? 0) * 1_000_000 + (parts[1] ?? 0) * 1_000 + (parts[2] ?? 0)
}
