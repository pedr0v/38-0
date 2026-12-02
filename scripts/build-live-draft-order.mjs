// Writes src/multiplayerLiveDraftOrder.ts: the priority tables of the live draft.
//
// LIVE_DRAFT_PRIORITY_TABLES (rules 1) does not change. Drafts that started with rules 1 keep it.
// The script reads it from the current file and writes it again.
//
// LIVE_DRAFT_PRIORITY_TABLES_V2 (rules 2), for n humans and 11 rounds:
// - With up to 11 humans, the first n rounds are a full rotation: every human gets every rank 1..n
//   once. So in the first n rounds every human is first once, second once, and so on.
// - The other rounds have no fixed rule. With more than 11 humans no round has a fixed rule.
// A seeded search fills the tables inside this rule. It balances the rank sum, the count of first
// ranks (no human is first twice before every human is first once more) and the head-to-head
// counts (how often a human ranks above another human).
//
// Usage: node scripts/build-live-draft-order.mjs
// tests/liveDraftOrder.test.ts checks the block rules and the balance of the committed tables.
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const ROUNDS = 11
const MAX_HUMANS = 16
const root = resolve(import.meta.dirname, '..')
const target = resolve(root, 'src/multiplayerLiveDraftOrder.ts')

function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function shuffled(values, rng) {
  const out = [...values]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

const range = (n) => Array.from({ length: n }, (_, i) => i)

// Layout for n humans. The rotation is an n x n Latin square: cell(row i, seat s) =
// sigma[(rho[i] + gamma[s]) % n] + 1. Free rows are any permutations.
function layout(n) {
  if (n > ROUNDS) return { latin: [], free: range(ROUNDS) }
  return { latin: [{ start: 0, rows: n }], free: range(ROUNDS - n).map((i) => n + i) }
}

function randomState(n, rng) {
  const { latin, free } = layout(n)
  return {
    latin: latin.map((block) => ({ ...block, rho: shuffled(range(n), rng), gamma: shuffled(range(n), rng), sigma: shuffled(range(n), rng) })),
    free: free.map((row) => ({ row, ranks: shuffled(range(n).map((r) => r + 1), rng) })),
  }
}

function cloneState(state) {
  return {
    latin: state.latin.map((block) => ({ ...block, rho: [...block.rho], gamma: [...block.gamma], sigma: [...block.sigma] })),
    free: state.free.map((entry) => ({ row: entry.row, ranks: [...entry.ranks] })),
  }
}

function table(n, state) {
  const rows = range(ROUNDS).map(() => new Array(n))
  for (const block of state.latin) {
    for (let i = 0; i < block.rows; i++) {
      for (let s = 0; s < n; s++) rows[block.start + i][s] = block.sigma[(block.rho[i] + block.gamma[s]) % n] + 1
    }
  }
  for (const entry of state.free) rows[entry.row] = [...entry.ranks]
  return rows
}

function spread(values) {
  return Math.max(...values) - Math.min(...values)
}

// Head-to-head: above[a][b] = rounds in which seat a ranks above seat b.
function headToHead(rows, n, from, to) {
  const above = range(n).map(() => new Array(n).fill(0))
  for (let r = from; r < to; r++) {
    const row = rows[r]
    for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) if (row[a] < row[b]) above[a][b]++
  }
  return above
}

function balance(rows, n) {
  const sums = range(n).map((s) => rows.reduce((sum, row) => sum + row[s], 0))
  const firsts = range(n).map((s) => rows.filter((row) => row[s] === 1).length)
  const late = range(n).map((s) => rows.slice(6).reduce((sum, row) => sum + row[s], 0))
  const above = headToHead(rows, n, 0, ROUNDS)
  const firstBlock = Math.min(n, ROUNDS)
  const aboveFirst = headToHead(rows, n, 0, firstBlock)
  let pairAll = 0
  let pairFirst = 0
  let pairMax = 0
  for (let a = 0; a < n; a++) {
    for (let b = a + 1; b < n; b++) {
      pairAll += (above[a][b] - ROUNDS / 2) ** 2
      pairFirst += (aboveFirst[a][b] - firstBlock / 2) ** 2
      pairMax = Math.max(pairMax, Math.abs(above[a][b] - ROUNDS / 2))
    }
  }
  // The first rank keeps rotating: after any number of rounds, first counts differ by at most 1.
  let firstRun = 0
  const runningFirsts = new Array(n).fill(0)
  for (const row of rows) {
    runningFirsts[row.indexOf(1)]++
    firstRun += Math.max(0, spread(runningFirsts) - 1)
  }
  const mean = (ROUNDS * (n + 1)) / 2
  const sumVariance = sums.reduce((sum, value) => sum + (value - mean) ** 2, 0) / n
  const lateMean = late.reduce((sum, value) => sum + value, 0) / n
  const lateVariance = late.reduce((sum, value) => sum + (value - lateMean) ** 2, 0) / n
  return { sums, firsts, sumSpread: spread(sums), firstSpread: spread(firsts), firstRun, sumVariance, lateVariance, pairAll, pairFirst, pairMax }
}

function cost(rows, n) {
  const b = balance(rows, n)
  return 1000 * b.sumSpread + 50 * b.sumVariance + 1000 * b.firstSpread + 1000 * b.firstRun + 10 * b.pairAll + 5 * b.pairFirst + 100 * b.pairMax + 2 * b.lateVariance
}

function swap(values, i, j) {
  ;[values[i], values[j]] = [values[j], values[i]]
}

// One random move that keeps the block rules.
function move(n, state, rng) {
  const next = cloneState(state)
  const useFree = next.free.length > 0 && (next.latin.length === 0 || rng() < 0.4)
  if (useFree) {
    const entry = next.free[Math.floor(rng() * next.free.length)]
    swap(entry.ranks, Math.floor(rng() * n), Math.floor(rng() * n))
    return next
  }
  const block = next.latin[Math.floor(rng() * next.latin.length)]
  const kind = rng()
  if (kind < 0.4) swap(block.gamma, Math.floor(rng() * n), Math.floor(rng() * n))
  else if (kind < 0.8) swap(block.sigma, Math.floor(rng() * n), Math.floor(rng() * n))
  else swap(block.rho, Math.floor(rng() * block.rows), Math.floor(rng() * n))
  return next
}

function search(n) {
  if (n === 1) return range(ROUNDS).map(() => [1])
  let best = null
  let bestCost = Number.POSITIVE_INFINITY
  const restarts = 6
  const steps = n <= 6 ? 20_000 : 40_000
  for (let restart = 0; restart < restarts; restart++) {
    const rng = mulberry32(0x38_0000 + n * 1000 + restart)
    let state = randomState(n, rng)
    let current = cost(table(n, state), n)
    for (let step = 0; step < steps; step++) {
      const temperature = 200 * (0.002 / 200) ** (step / steps)
      const candidate = move(n, state, rng)
      const value = cost(table(n, candidate), n)
      if (value <= current || rng() < Math.exp((current - value) / temperature)) {
        state = candidate
        current = value
        if (value < bestCost) {
          bestCost = value
          best = table(n, candidate)
        }
      }
    }
  }
  return best
}

function checkBlocks(rows, n) {
  for (const row of rows) {
    if ([...row].sort((a, b) => a - b).join() !== range(n).map((r) => r + 1).join()) throw new Error(`row is not a permutation (n=${n})`)
  }
  for (const block of layout(n).latin) {
    for (let s = 0; s < n; s++) {
      const ranks = rows.slice(block.start, block.start + block.rows).map((row) => row[s])
      if (new Set(ranks).size !== ranks.length) throw new Error(`seat ${s} repeats a rank in the rotation (n=${n})`)
    }
  }
}

function format(name, tables, comment) {
  const lines = [...comment, `export const ${name}: Readonly<Record<number, readonly (readonly number[])[]>> = {`]
  for (let n = 1; n <= MAX_HUMANS; n++) {
    lines.push(`  ${n}: [`)
    for (const row of tables[n]) lines.push(`    [${row.join(', ')}],`)
    lines.push('  ],')
  }
  lines.push('}')
  return lines
}

const current = await import(pathToFileURL(target).href)
const v1 = current.LIVE_DRAFT_PRIORITY_TABLES
const v2 = {}
for (let n = 1; n <= MAX_HUMANS; n++) {
  v2[n] = search(n)
  checkBlocks(v2[n], n)
  const b = balance(v2[n], n)
  console.log(`n=${String(n).padStart(2)} sums ${Math.min(...b.sums)}-${Math.max(...b.sums)} firsts ${Math.min(...b.firsts)}-${Math.max(...b.firsts)} first-run excess ${b.firstRun} head-to-head max off ${b.pairMax}`)
}

const lines = [
  '// Priority tables of the live draft. TABLE[n][round - 1][seat] = rank (1 = best) for n humans.',
  '// Every row is a permutation of 1..n. Generated by scripts/build-live-draft-order.mjs. Do not edit',
  '// by hand. Keep this file import-free: the edge function imports it.',
  '',
  ...format('LIVE_DRAFT_PRIORITY_TABLES', v1, [
    '// Rules 1. Drafts that started with rules 1 keep these tables. A seeded search balanced the rank',
    '// sum, the late-round ranks and the count of first ranks across the seats.',
  ]),
  '',
  ...format('LIVE_DRAFT_PRIORITY_TABLES_V2', v2, [
    '// Rules 2. With up to 11 humans, the first n rounds are a full rotation: every human gets every',
    '// rank 1..n once, so every human is first once before anybody is first twice. After that the',
    '// first rank keeps rotating. A seeded search balances the rank sum and the head-to-head counts.',
  ]),
  '',
]
writeFileSync(target, lines.join('\n'))
console.log(`live draft order -> ${target}`)
