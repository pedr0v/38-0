// Exact port of the PostgreSQL 17 `numeric` operations that the multiplayer scoring SQL uses.
//
// The scoring functions in Postgres use `numeric`, which is not exact: division rounds to a scale
// chosen by `select_div_scale`, and `power()` with an integer exponent rounds intermediate
// products (`power_var_int` + `mul_var`). A rational port would differ from Postgres in the last
// digits, and that difference can move a `floor()` across an integer boundary or flip a tie. So
// this module copies the algorithms of `src/backend/utils/adt/numeric.c` (REL_17_STABLE):
//
// - addition and subtraction: exact, result scale = max of the input scales (`add_var`);
// - multiplication: `mul_var` with base-10000 digits, MUL_GUARD_DIGITS truncation and `round_var`;
//   the `*` operator asks for scale d1 + d2, which is exact;
// - division: `select_div_scale` + `div_var` (exact digits, then round half away from zero);
// - `power(numeric, numeric)` with an integer exponent: `power_var_int`;
// - `floor`, comparisons, `greatest`/`least` (the chosen operand keeps its display scale).
//
// Values are immutable. `digits` holds base-10000 digits without leading or trailing zeros, as
// PostgreSQL stores them (`strip_var`), because `mul_var` truncation and `select_div_scale` depend
// on that exact representation.

const NBASE = 10000
const HALF_NBASE = 5000
const DEC_DIGITS = 4
const MUL_GUARD_DIGITS = 2
const NUMERIC_MIN_SIG_DIGITS = 16
const NUMERIC_MIN_DISPLAY_SCALE = 0
const NUMERIC_MAX_DISPLAY_SCALE = 1000
const NUMERIC_WEIGHT_MAX = 0x7fff
const ROUND_POWERS = [0, 1000, 100, 10]

function pow10(exponent: number): bigint {
  return 10n ** BigInt(exponent)
}

interface NumericVar {
  sign: 1 | -1
  digits: number[]
  weight: number
  dscale: number
}

function stripVar(v: NumericVar): NumericVar {
  let start = 0
  let end = v.digits.length
  while (start < end && v.digits[start] === 0) start++
  while (end > start && v.digits[end - 1] === 0) end--
  if (start === end) return { sign: 1, digits: [], weight: 0, dscale: v.dscale }
  return { sign: v.sign, digits: v.digits.slice(start, end), weight: v.weight - start, dscale: v.dscale }
}

// Port of round_var(). Works on a copy; `digits` may hold digits beyond the wanted scale.
function roundVar(input: NumericVar, rscale: number): NumericVar {
  const digits = input.digits.slice()
  let weight = input.weight
  let sign = input.sign
  let ndigitsTotal = digits.length
  let di = (weight + 1) * DEC_DIGITS + rscale
  if (di < 0) {
    return { sign: 1, digits: [], weight: 0, dscale: rscale }
  }
  let ndigits = Math.floor((di + DEC_DIGITS - 1) / DEC_DIGITS)
  di %= DEC_DIGITS
  // A leading spare digit absorbs a carry out of the highest digit.
  const work = [0, ...digits]
  let offset = 1
  if (ndigits < ndigitsTotal || (ndigits === ndigitsTotal && di > 0)) {
    ndigitsTotal = ndigits
    let carry: number
    if (di === 0) {
      carry = work[offset + ndigits] >= HALF_NBASE ? 1 : 0
    } else {
      let p10 = ROUND_POWERS[di]
      ndigits -= 1
      const extra = work[offset + ndigits] % p10
      work[offset + ndigits] -= extra
      carry = 0
      if (extra >= p10 / 2) {
        p10 += work[offset + ndigits]
        if (p10 >= NBASE) {
          p10 -= NBASE
          carry = 1
        }
        work[offset + ndigits] = p10
      }
    }
    while (carry) {
      ndigits -= 1
      carry += work[offset + ndigits]
      if (carry >= NBASE) {
        work[offset + ndigits] = carry - NBASE
        carry = 1
      } else {
        work[offset + ndigits] = carry
        carry = 0
      }
    }
    if (ndigits < 0) {
      offset -= 1
      ndigitsTotal += 1
      weight += 1
    }
    const kept = work.slice(offset, offset + ndigitsTotal)
    return stripVar({ sign, digits: kept, weight, dscale: rscale })
  }
  if (digits.length === 0) sign = 1
  return stripVar({ sign, digits, weight, dscale: rscale })
}

// Port of mul_var(), including the truncation of input digits that only contribute beyond
// rscale + MUL_GUARD_DIGITS.
function mulVar(a: NumericVar, b: NumericVar, rscale: number): NumericVar {
  let var1 = a
  let var2 = b
  if (var1.digits.length > var2.digits.length) {
    var1 = b
    var2 = a
  }
  const var1ndigits = var1.digits.length
  const var2ndigits = var2.digits.length
  if (var1ndigits === 0 || var2ndigits === 0) return { sign: 1, digits: [], weight: 0, dscale: rscale }
  const resSign: 1 | -1 = var1.sign === var2.sign ? 1 : -1
  const resWeight = var1.weight + var2.weight + 2
  let resNdigits = var1ndigits + var2ndigits + 1
  const maxdigits = resWeight + 1 + Math.trunc((rscale + DEC_DIGITS - 1) / DEC_DIGITS) + MUL_GUARD_DIGITS
  resNdigits = Math.min(resNdigits, maxdigits)
  if (resNdigits < 3) return { sign: 1, digits: [], weight: 0, dscale: rscale }
  const dig = new Array<number>(resNdigits).fill(0)
  for (let i1 = Math.min(var1ndigits - 1, resNdigits - 3); i1 >= 0; i1--) {
    const var1digit = var1.digits[i1]
    if (var1digit === 0) continue
    const i2limit = Math.min(var2ndigits, resNdigits - i1 - 2)
    for (let i2 = 0; i2 < i2limit; i2++) dig[i1 + i2 + 2] += var1digit * var2.digits[i2]
    // Normalize often enough that the accumulator stays a safe integer.
    if (i1 % 64 === 0) normalizeCarries(dig)
  }
  normalizeCarries(dig)
  return roundVar({ sign: resSign, digits: dig, weight: resWeight, dscale: rscale }, rscale)
}

function normalizeCarries(dig: number[]): void {
  let carry = 0
  for (let i = dig.length - 1; i >= 0; i--) {
    const value = dig[i] + carry
    carry = Math.floor(value / NBASE)
    dig[i] = value - carry * NBASE
  }
  if (carry !== 0) throw new Error('pg-numeric-carry-overflow')
}

function firstDigitAndWeight(v: NumericVar): { weight: number; first: number } {
  for (let i = 0; i < v.digits.length; i++) {
    if (v.digits[i] !== 0) return { weight: v.weight - i, first: v.digits[i] }
  }
  return { weight: 0, first: 0 }
}

// Port of select_div_scale().
function selectDivScale(var1: NumericVar, var2: NumericVar): number {
  const left = firstDigitAndWeight(var1)
  const right = firstDigitAndWeight(var2)
  let qweight = left.weight - right.weight
  if (left.first <= right.first) qweight--
  let rscale = NUMERIC_MIN_SIG_DIGITS - qweight * DEC_DIGITS
  rscale = Math.max(rscale, var1.dscale)
  rscale = Math.max(rscale, var2.dscale)
  rscale = Math.max(rscale, NUMERIC_MIN_DISPLAY_SCALE)
  rscale = Math.min(rscale, NUMERIC_MAX_DISPLAY_SCALE)
  return rscale
}

// Exact value as numerator / 10^scale, where scale covers every stored digit.
function toScaled(v: NumericVar): { mantissa: bigint; scale: number } {
  if (v.digits.length === 0) return { mantissa: 0n, scale: 0 }
  let mantissa = 0n
  for (const digit of v.digits) mantissa = mantissa * 10000n + BigInt(digit)
  // The last digit sits at base-10000 position weight - (n - 1).
  const lastPosition = v.weight - (v.digits.length - 1)
  let scale = 0
  if (lastPosition >= 0) mantissa *= 10000n ** BigInt(lastPosition)
  else scale = -lastPosition * DEC_DIGITS
  return { mantissa: v.sign < 0 ? -mantissa : mantissa, scale }
}

function fromScaled(mantissa: bigint, scale: number, dscale: number): NumericVar {
  const sign: 1 | -1 = mantissa < 0n ? -1 : 1
  let magnitude = mantissa < 0n ? -mantissa : mantissa
  if (magnitude === 0n) return { sign: 1, digits: [], weight: 0, dscale }
  let fractionDigits = scale
  if (fractionDigits < 0) {
    magnitude *= pow10(-fractionDigits)
    fractionDigits = 0
  }
  const padded = Math.ceil(fractionDigits / DEC_DIGITS) * DEC_DIGITS
  magnitude *= pow10(padded - fractionDigits)
  const digits: number[] = []
  while (magnitude > 0n) {
    digits.unshift(Number(magnitude % 10000n))
    magnitude /= 10000n
  }
  const weight = digits.length - 1 - padded / DEC_DIGITS
  return stripVar({ sign, digits, weight, dscale })
}

function roundHalfAwayDiv(numerator: bigint, denominator: bigint): bigint {
  const negative = (numerator < 0n) !== (denominator < 0n)
  const n = numerator < 0n ? -numerator : numerator
  const d = denominator < 0n ? -denominator : denominator
  let quotient = n / d
  if ((n % d) * 2n >= d) quotient += 1n
  return negative ? -quotient : quotient
}

export class PgNumeric {
  private readonly v: NumericVar

  private constructor(v: NumericVar) {
    this.v = v
  }

  /** Parse a numeric literal; the display scale is the number of written fraction digits. */
  static of(input: string | number | bigint): PgNumeric {
    if (typeof input === 'bigint') return new PgNumeric(fromScaled(input, 0, 0))
    if (typeof input === 'number') {
      if (!Number.isSafeInteger(input)) throw new Error(`pg-numeric-non-integer-number: ${input}`)
      return new PgNumeric(fromScaled(BigInt(input), 0, 0))
    }
    const match = /^\s*([+-]?)(\d*)(?:\.(\d*))?\s*$/.exec(input)
    if (!match || (match[2] === '' && (match[3] ?? '') === '')) throw new Error(`pg-numeric-invalid: ${input}`)
    const fraction = match[3] ?? ''
    let mantissa = BigInt(`${match[2] || '0'}${fraction}` || '0')
    if (match[1] === '-') mantissa = -mantissa
    return new PgNumeric(fromScaled(mantissa, fraction.length, fraction.length))
  }

  static readonly ZERO = PgNumeric.of(0)
  static readonly ONE = PgNumeric.of(1)

  get dscale(): number {
    return this.v.dscale
  }

  isZero(): boolean {
    return this.v.digits.length === 0
  }

  sign(): -1 | 0 | 1 {
    return this.v.digits.length === 0 ? 0 : this.v.sign
  }

  add(other: PgNumeric): PgNumeric {
    const left = toScaled(this.v)
    const right = toScaled(other.v)
    const scale = Math.max(left.scale, right.scale)
    const mantissa = left.mantissa * pow10(scale - left.scale) + right.mantissa * pow10(scale - right.scale)
    return new PgNumeric(fromScaled(mantissa, scale, Math.max(this.v.dscale, other.v.dscale)))
  }

  sub(other: PgNumeric): PgNumeric {
    return this.add(other.neg())
  }

  neg(): PgNumeric {
    if (this.isZero()) return this
    return new PgNumeric({ ...this.v, sign: this.v.sign === 1 ? -1 : 1 })
  }

  /** The `*` operator: mul_var with rscale = d1 + d2. */
  mul(other: PgNumeric): PgNumeric {
    return new PgNumeric(mulVar(this.v, other.v, this.v.dscale + other.v.dscale))
  }

  /** The `/` operator: select_div_scale + div_var(round = true). */
  div(other: PgNumeric): PgNumeric {
    if (other.isZero()) throw new Error('division by zero')
    const rscale = selectDivScale(this.v, other.v)
    return new PgNumeric(divRounded(this.v, other.v, rscale))
  }

  /** `power(this, exponent)` where the exponent numeric holds an integer value. */
  powInt(exponent: PgNumeric): PgNumeric {
    const value = exponent.toBigInt()
    if (value < -2147483648n || value > 2147483647n) throw new Error('pg-numeric-power-exponent-range')
    return new PgNumeric(powerVarInt(this.v, Number(value), exponent.v.dscale))
  }

  floor(): PgNumeric {
    const { mantissa, scale } = toScaled(this.v)
    const unit = pow10(scale)
    let quotient = mantissa / unit
    if (mantissa < 0n && quotient * unit !== mantissa) quotient -= 1n
    return new PgNumeric(fromScaled(quotient, 0, 0))
  }

  ceil(): PgNumeric {
    return this.neg().floor().neg()
  }

  cmp(other: PgNumeric): -1 | 0 | 1 {
    const left = toScaled(this.v)
    const right = toScaled(other.v)
    const scale = Math.max(left.scale, right.scale)
    const a = left.mantissa * pow10(scale - left.scale)
    const b = right.mantissa * pow10(scale - right.scale)
    return a < b ? -1 : a > b ? 1 : 0
  }

  eq(other: PgNumeric): boolean {
    return this.cmp(other) === 0
  }

  gt(other: PgNumeric): boolean {
    return this.cmp(other) > 0
  }

  lt(other: PgNumeric): boolean {
    return this.cmp(other) < 0
  }

  /** Integer value; throws unless the value is integral. */
  toBigInt(): bigint {
    const { mantissa, scale } = toScaled(this.v)
    const unit = pow10(scale)
    if (mantissa % unit !== 0n) throw new Error('pg-numeric-not-integral')
    return mantissa / unit
  }

  /** `floor(x)::bigint` as a JS number (the totals fit in a safe integer). */
  floorToNumber(): number {
    const value = this.floor().toBigInt()
    const asNumber = Number(value)
    if (!Number.isSafeInteger(asNumber)) throw new Error('pg-numeric-unsafe-integer')
    return asNumber
  }

  /** Text output, like numeric_out: exactly `dscale` fraction digits. */
  toString(): string {
    const { mantissa, scale } = toScaled(this.v)
    const dscale = this.v.dscale
    // Digits beyond dscale are zero for every value that this module produces.
    let scaled: bigint
    if (scale >= dscale) {
      const unit = pow10(scale - dscale)
      scaled = mantissa / unit
    } else {
      scaled = mantissa * pow10(dscale - scale)
    }
    const negative = scaled < 0n
    const digits = (negative ? -scaled : scaled).toString().padStart(dscale + 1, '0')
    const integerPart = digits.slice(0, digits.length - dscale)
    const fractionPart = digits.slice(digits.length - dscale)
    return `${negative ? '-' : ''}${integerPart}${dscale > 0 ? `.${fractionPart}` : ''}`
  }

  toJSON(): string {
    return this.toString()
  }
}

/** SQL greatest(): ignores nulls, keeps the earlier argument on ties. */
export function greatest(...values: Array<PgNumeric | null | undefined>): PgNumeric | null {
  let result: PgNumeric | null = null
  for (const value of values) {
    if (value == null) continue
    if (result == null || value.cmp(result) > 0) result = value
  }
  return result
}

/** SQL least(): ignores nulls, keeps the earlier argument on ties. */
export function least(...values: Array<PgNumeric | null | undefined>): PgNumeric | null {
  let result: PgNumeric | null = null
  for (const value of values) {
    if (value == null) continue
    if (result == null || value.cmp(result) < 0) result = value
  }
  return result
}

/** sum() over numeric values: exact, result scale = max scale. Null when empty, like SQL. */
export function sum(values: PgNumeric[]): PgNumeric | null {
  if (values.length === 0) return null
  return values.reduce((total, value) => total.add(value))
}

function divRounded(var1: NumericVar, var2: NumericVar, rscale: number): NumericVar {
  // div_var() computes exact quotient digits at least one NBASE digit beyond rscale and then
  // rounds half away from zero, which equals rounding the exact quotient.
  const left = toScaled(var1)
  const right = toScaled(var2)
  // var1 / var2 = (l / 10^ls) / (r / 10^rs); scaled to rscale fraction digits.
  const numerator = left.mantissa * pow10(rscale + right.scale)
  const denominator = right.mantissa * pow10(left.scale)
  const quotient = roundHalfAwayDiv(numerator, denominator)
  return fromScaled(quotient, rscale, rscale)
}

// Port of power_var_int().
function powerVarInt(base: NumericVar, exp: number, expDscale: number): NumericVar {
  let f: number
  if (base.digits.length !== 0) {
    f = base.digits[0]
    let p = base.weight * DEC_DIGITS
    for (let i = 1; i < base.digits.length && i * DEC_DIGITS < 16; i++) {
      f = f * NBASE + base.digits[i]
      p -= DEC_DIGITS
    }
    f = exp * (Math.log10(f) + p)
  } else {
    f = 0
  }
  if (f > (NUMERIC_WEIGHT_MAX + 1) * DEC_DIGITS) throw new Error('value overflows numeric format')
  if (f + 1 < -NUMERIC_MAX_DISPLAY_SCALE) return { sign: 1, digits: [], weight: 0, dscale: NUMERIC_MAX_DISPLAY_SCALE }

  let rscale = NUMERIC_MIN_SIG_DIGITS - Math.trunc(f)
  rscale = Math.max(rscale, base.dscale)
  rscale = Math.max(rscale, expDscale)
  rscale = Math.max(rscale, NUMERIC_MIN_DISPLAY_SCALE)
  rscale = Math.min(rscale, NUMERIC_MAX_DISPLAY_SCALE)

  switch (exp) {
    case 0:
      return { sign: 1, digits: [1], weight: 0, dscale: rscale }
    case 1:
      return roundVar(base, rscale)
    case -1:
      return divRounded({ sign: 1, digits: [1], weight: 0, dscale: 0 }, base, rscale)
    case 2:
      return mulVar(base, base, rscale)
    default:
      break
  }
  if (base.digits.length === 0) {
    if (exp < 0) throw new Error('division by zero')
    return { sign: 1, digits: [], weight: 0, dscale: rscale }
  }

  let sigDigits = 1 + rscale + Math.trunc(f)
  sigDigits += Math.trunc(Math.log(Math.abs(exp))) + 8

  let neg = exp < 0
  let mask = Math.abs(exp)
  let baseProd: NumericVar = base
  let result: NumericVar = mask & 1 ? base : { sign: 1, digits: [1], weight: 0, dscale: 0 }

  while ((mask >>>= 1) > 0) {
    let localRscale = sigDigits - 2 * baseProd.weight * DEC_DIGITS
    localRscale = Math.min(localRscale, 2 * baseProd.dscale)
    localRscale = Math.max(localRscale, NUMERIC_MIN_DISPLAY_SCALE)
    baseProd = mulVar(baseProd, baseProd, localRscale)
    if (mask & 1) {
      localRscale = sigDigits - (baseProd.weight + result.weight) * DEC_DIGITS
      localRscale = Math.min(localRscale, baseProd.dscale + result.dscale)
      localRscale = Math.max(localRscale, NUMERIC_MIN_DISPLAY_SCALE)
      result = mulVar(baseProd, result, localRscale)
    }
    if (baseProd.weight > NUMERIC_WEIGHT_MAX || result.weight > NUMERIC_WEIGHT_MAX) {
      if (!neg) throw new Error('value overflows numeric format')
      result = { sign: 1, digits: [], weight: 0, dscale: 0 }
      neg = false
      break
    }
  }

  if (neg) {
    // power_var_int uses div_var_fast here in PG17. Negative exponents never occur in the
    // scoring SQL, so refuse them instead of approximating div_var_fast.
    throw new Error('pg-numeric-negative-power-unsupported')
  }
  return roundVar(result, rscale)
}
