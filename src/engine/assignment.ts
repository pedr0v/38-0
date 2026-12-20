// Maximum-weight one-to-one assignment for the small lineups used by the engine.
//
// The Hungarian algorithm keeps this O(slots² × candidates), which matters because squad ratings
// are calculated for every team in a pool. A private dummy candidate per slot lets callers leave a
// slot empty when no real candidate is legal; the large real-candidate bonus makes cardinality the
// first objective and the caller-provided weight the second.
const REAL_ASSIGNMENT_BONUS = 1_000_000
const INVALID_COST = 1_000_000_000

export function maximumWeightAssignment(
  slotCount: number,
  candidateCount: number,
  weight: (slot: number, candidate: number) => number | null,
): (number | null)[] {
  if (slotCount <= 0) return []

  const columnCount = candidateCount + slotCount
  const costs = Array.from({ length: slotCount }, (_, slot) =>
    Array.from({ length: columnCount }, (_, candidate) => {
      if (candidate >= candidateCount) return 0
      const value = weight(slot, candidate)
      return value === null || !Number.isFinite(value)
        ? INVALID_COST
        : -(REAL_ASSIGNMENT_BONUS + value)
    }),
  )

  // Hungarian algorithm for a rectangular matrix with rows <= columns (1-indexed internally).
  const rowPotential = new Array<number>(slotCount + 1).fill(0)
  const columnPotential = new Array<number>(columnCount + 1).fill(0)
  const matchedRow = new Array<number>(columnCount + 1).fill(0)
  const previousColumn = new Array<number>(columnCount + 1).fill(0)

  for (let row = 1; row <= slotCount; row++) {
    matchedRow[0] = row
    let column = 0
    const minimum = new Array<number>(columnCount + 1).fill(Infinity)
    const used = new Array<boolean>(columnCount + 1).fill(false)

    do {
      used[column] = true
      const activeRow = matchedRow[column]
      let delta = Infinity
      let nextColumn = 0
      for (let candidate = 1; candidate <= columnCount; candidate++) {
        if (used[candidate]) continue
        const reduced = costs[activeRow - 1][candidate - 1] - rowPotential[activeRow] - columnPotential[candidate]
        if (reduced < minimum[candidate]) {
          minimum[candidate] = reduced
          previousColumn[candidate] = column
        }
        if (minimum[candidate] < delta) {
          delta = minimum[candidate]
          nextColumn = candidate
        }
      }
      for (let candidate = 0; candidate <= columnCount; candidate++) {
        if (used[candidate]) {
          rowPotential[matchedRow[candidate]] += delta
          columnPotential[candidate] -= delta
        } else {
          minimum[candidate] -= delta
        }
      }
      column = nextColumn
    } while (matchedRow[column] !== 0)

    do {
      const nextColumn = previousColumn[column]
      matchedRow[column] = matchedRow[nextColumn]
      column = nextColumn
    } while (column !== 0)
  }

  const result: (number | null)[] = new Array<number | null>(slotCount).fill(null)
  for (let column = 1; column <= columnCount; column++) {
    const row = matchedRow[column]
    const candidate = column - 1
    if (row === 0 || candidate >= candidateCount) continue
    if (weight(row - 1, candidate) !== null) result[row - 1] = candidate
  }
  return result
}
