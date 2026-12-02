type Odds = { w: number; d: number; l: number }

/**
 * Tolerance, in percentage points, below which two exact shares or remainders
 * count as equal. Far above double rounding noise on 0–100 values (~1e-14) and
 * far below anything visible on a whole-percent display.
 */
export const ODDS_TIE_EPSILON = 1e-9

/** -1 / 0 / 1 comparison of a and b, treating |a - b| < ODDS_TIE_EPSILON as equal. */
const cmp = (a: number, b: number) => (Math.abs(a - b) < ODDS_TIE_EPSILON ? 0 : a < b ? -1 : 1)

/**
 * Rounds win/draw/loss probabilities to whole percentages for display.
 *
 * Guarantees (when at least one input is a positive finite number):
 * - the three values are integers that add up to exactly 100;
 * - a probability above 0 is never shown as 0% (it gets at least 1%);
 * - a probability of 0 (or a non-finite / negative input) is shown as 0%.
 * If every input is 0 or invalid there is nothing to show and it returns 0/0/0.
 *
 * The Poisson grid is truncated, so the raw probabilities are normalised first.
 *
 * Rounding is a largest-remainder method with a neutral, deterministic
 * tie-break (no outcome is favoured just because of its position):
 * 1. start from floor(exact), lifting any positive value that floors to 0 up to 1;
 * 2. while the total is below 100, add 1 to the outcome furthest below its
 *    exact share (largest `exact - shown`); on a tie, the outcome with the
 *    larger original probability gets it;
 * 3. while the total is above 100 (only possible after the 1% lift), take 1
 *    from the outcome furthest above its exact share among those still above
 *    1%; on a tie, the larger original probability gives it up.
 *
 * Every comparison (remainders and probabilities) uses a tolerance of
 * `ODDS_TIE_EPSILON` percentage points: two values closer than that are a tie.
 * Without it, floating-point noise (differences around 1e-13 pp, e.g. from
 * inputs that differ by ~1e-15) would decide who gets the rounding point, and
 * the answer would depend on which slot happened to carry the noise.
 * When both the remainder and the probability tie, the fixed order
 * win → draw → loss decides (win first). This only happens when the outcomes
 * are equal for display purposes, so either choice is equally faithful, and
 * the result no longer depends on which near-equal input is a hair larger.
 */
export function oddsPercents(odds: Odds): Odds {
  const raw = [odds.w, odds.d, odds.l].map((p) => (Number.isFinite(p) && p > 0 ? p : 0))
  const max = Math.max(raw[0], raw[1], raw[2])
  if (!(max > 0)) return { w: 0, d: 0, l: 0 }

  // Scale by the max first so three huge inputs cannot overflow the sum to Infinity.
  const scaled = raw.map((p) => p / max)
  const total = scaled[0] + scaled[1] + scaled[2]
  const exact = scaled.map((p) => (p / total) * 100)
  const shown = exact.map((x) => (x > 0 ? Math.max(1, Math.floor(x)) : 0))
  const gap = (i: number) => exact[i] - shown[i]
  const sum = () => shown[0] + shown[1] + shown[2]
  const idx = [0, 1, 2]

  // Candidates are folded in fixed w → d → l order and a later one only replaces the
  // current pick when it is better beyond the tolerance, so full ties go to the earlier one.
  const pick = (cands: number[], better: (b: number, a: number) => boolean) =>
    cands.reduce((a, b) => (better(b, a) ? b : a))

  // Each step moves one value by 1 and the start is within 3 of 100, so both loops end quickly.
  while (sum() < 100) {
    const i = pick(
      idx.filter((k) => exact[k] > 0),
      (b, a) => { const g = cmp(gap(b), gap(a)); return g > 0 || (g === 0 && cmp(exact[b], exact[a]) > 0) },
    )
    shown[i] += 1
  }
  while (sum() > 100) {
    const i = pick(
      idx.filter((k) => shown[k] > 1),
      (b, a) => { const g = cmp(gap(b), gap(a)); return g < 0 || (g === 0 && cmp(exact[b], exact[a]) > 0) },
    )
    shown[i] -= 1
  }
  return { w: shown[0], d: shown[1], l: shown[2] }
}
