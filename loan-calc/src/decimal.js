/**
 * Arbitrary-precision decimal arithmetic for money-like values.
 *
 * Values are stored as BigInt scaled by 10^18. All operations round to
 * 18 decimal places; money is only rounded to 2 decimals at the edges
 * (schedule rows, totals, payoff amounts).
 *
 * Rounding convention: round half away from zero (2.5 -> 3, -2.5 -> -3).
 */

const SCALE_DIGITS = 18;
const SCALE = 10n ** BigInt(SCALE_DIGITS);

function divRound(a, b) {
  if (b === 0n) throw new RangeError('Division by zero');
  const negative = a < 0n !== b < 0n;
  const absA = a < 0n ? -a : a;
  const absB = b < 0n ? -b : b;
  let quotient = absA / absB;
  const remainder = absA % absB;
  if (remainder * 2n >= absB) quotient += 1n;
  return negative ? -quotient : quotient;
}

function parseToScaled(input) {
  if (input instanceof Decimal) return input.v;
  if (typeof input === 'bigint') return input * SCALE;

  let raw;
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) {
      throw new TypeError(`Invalid decimal value: ${input}`);
    }
    raw = String(input);
  } else if (typeof input === 'string') {
    raw = input.trim();
  } else {
    throw new TypeError(`Invalid decimal value: ${String(input)}`);
  }

  const match = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(raw);
  if (!match) throw new TypeError(`Invalid decimal value: ${raw}`);
  const [, signPart, intPart = '', fracPart = '', expPart = '0'] = match;
  if (intPart === '' && fracPart === '') {
    throw new TypeError(`Invalid decimal value: ${raw}`);
  }

  const digits = BigInt((intPart || '0') + fracPart);
  const exponent = Number(expPart) - fracPart.length;
  const shift = exponent + SCALE_DIGITS;

  let scaled;
  if (shift >= 0) {
    scaled = digits * 10n ** BigInt(shift);
  } else {
    scaled = divRound(digits, 10n ** BigInt(-shift));
  }
  return (signPart === '-' ? -scaled : scaled);
}

function assertDecimals(decimals) {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > SCALE_DIGITS) {
    throw new RangeError(`decimals must be an integer between 0 and ${SCALE_DIGITS}`);
  }
}

export class Decimal {
  constructor(scaled) {
    if (typeof scaled !== 'bigint') {
      throw new TypeError('Decimal constructor expects a BigInt scaled value; use Decimal.from()');
    }
    this.v = scaled;
  }

  static from(value) {
    if (value instanceof Decimal) return value;
    return new Decimal(parseToScaled(value));
  }

  add(other) {
    return new Decimal(this.v + Decimal.from(other).v);
  }

  sub(other) {
    return new Decimal(this.v - Decimal.from(other).v);
  }

  mul(other) {
    const o = Decimal.from(other);
    return new Decimal(divRound(this.v * o.v, SCALE));
  }

  div(other) {
    const o = Decimal.from(other);
    if (o.v === 0n) throw new RangeError('Division by zero');
    return new Decimal(divRound(this.v * SCALE, o.v));
  }

  neg() {
    return new Decimal(-this.v);
  }

  abs() {
    return new Decimal(this.v < 0n ? -this.v : this.v);
  }

  pow(exponent) {
    if (!Number.isInteger(exponent)) {
      throw new TypeError('Decimal.pow only supports integer exponents');
    }
    const result = this._powInt(Math.abs(exponent));
    return exponent < 0 ? Decimal.from(1).div(result) : result;
  }

  _powInt(exponent) {
    let base = this;
    let acc = Decimal.from(1);
    let e = exponent;
    while (e > 0) {
      if (e % 2 === 1) acc = acc.mul(base);
      base = base.mul(base);
      e = Math.floor(e / 2);
    }
    return acc;
  }

  cmp(other) {
    const diff = this.v - Decimal.from(other).v;
    return diff < 0n ? -1 : diff > 0n ? 1 : 0;
  }

  eq(other) { return this.cmp(other) === 0; }
  lt(other) { return this.cmp(other) < 0; }
  lte(other) { return this.cmp(other) <= 0; }
  gt(other) { return this.cmp(other) > 0; }
  gte(other) { return this.cmp(other) >= 0; }

  isZero() { return this.v === 0n; }
  isNegative() { return this.v < 0n; }
  sign() { return this.v < 0n ? -1 : this.v > 0n ? 1 : 0; }

  /** Round to the given number of decimal places (half away from zero). */
  round(decimals = 2) {
    assertDecimals(decimals);
    const factor = 10n ** BigInt(SCALE_DIGITS - decimals);
    return new Decimal(divRound(this.v, factor) * factor);
  }

  /** Format with exactly `decimals` places, half away from zero. */
  format(decimals = 2) {
    assertDecimals(decimals);
    const factor = 10n ** BigInt(SCALE_DIGITS - decimals);
    const rounded = divRound(this.v, factor);
    const negative = rounded < 0n;
    const digits = (negative ? -rounded : rounded).toString().padStart(decimals + 1, '0');
    const intPart = digits.slice(0, digits.length - decimals) || '0';
    const fracPart = decimals > 0 ? `.${digits.slice(digits.length - decimals)}` : '';
    return `${negative && rounded !== 0n ? '-' : ''}${intPart}${fracPart}`;
  }

  toString() {
    return this.format(SCALE_DIGITS)
      .replace(/(\.\d*?)0+$/, '$1')
      .replace(/\.$/, '')
      .replace(/^-0$/, '0');
  }

  toNumber() {
    return Number(this.toString());
  }
}
