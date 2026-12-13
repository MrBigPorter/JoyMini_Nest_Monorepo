import test from 'node:test';
import assert from 'node:assert/strict';
import { Decimal } from '../src/decimal.js';

test('binary floating point artifacts are gone: 0.1 + 0.2 === 0.3', () => {
  assert.equal(Decimal.from('0.1').add('0.2').toString(), '0.3');
  assert.equal(Decimal.from(0.1).add(0.2).toString(), '0.3');
});

test('1.005 rounds to 1.01 with half-away-from-zero (floats give 1.00)', () => {
  assert.equal(Decimal.from('1.005').format(2), '1.01');
  assert.equal(Decimal.from(1.005).format(2), '1.01');
});

test('negative values round half away from zero', () => {
  assert.equal(Decimal.from('-2.5').format(0), '-3');
  assert.equal(Decimal.from('-2.4').format(0), '-2');
  assert.equal(Decimal.from('-0.001').format(2), '0.00');
});

test('format pads integer and fractional parts', () => {
  assert.equal(Decimal.from('7').format(2), '7.00');
  assert.equal(Decimal.from('0.5').format(3), '0.500');
  assert.equal(Decimal.from('123.456').format(0), '123');
  assert.equal(Decimal.from('0').format(2), '0.00');
});

test('accepts scientific notation from numbers and strings', () => {
  assert.equal(Decimal.from('1e-7').toString(), '0.0000001');
  assert.equal(Decimal.from('1.5E+3').toString(), '1500');
  assert.equal(Decimal.from(1e-7).toString(), '0.0000001');
  assert.equal(Decimal.from('-2.5e2').toString(), '-250');
});

test('multiplication and division keep 18 decimal places', () => {
  assert.equal(Decimal.from('1234.5678').mul('0.0001').toString(), '0.12345678');
  assert.equal(Decimal.from(1).div(3).format(18), '0.333333333333333333');
  assert.equal(Decimal.from('10').div('4').toString(), '2.5');
});

test('integer powers match Math.pow within floating point tolerance', () => {
  const monthly = Decimal.from('0.00375');
  const growth = Decimal.from(1).add(monthly).pow(360);
  assert.ok(Math.abs(growth.toNumber() - Math.pow(1.00375, 360)) < 1e-9);

  assert.equal(Decimal.from(2).pow(0).toString(), '1');
  assert.equal(Decimal.from(2).pow(-2).toString(), '0.25');
  assert.equal(Decimal.from(2).pow(10).toString(), '1024');
});

test('comparison helpers', () => {
  const a = Decimal.from('1.10');
  const b = Decimal.from('1.1');
  assert.equal(a.cmp(b), 0);
  assert.ok(a.eq(b));
  assert.ok(Decimal.from(3).gt(2));
  assert.ok(Decimal.from(-1).lt(0));
  assert.ok(Decimal.from(0).lte(0));
});

test('division by zero throws', () => {
  assert.throws(() => Decimal.from(1).div(0), RangeError);
  assert.throws(() => Decimal.from(1).div('0.000'), RangeError);
});

test('invalid inputs throw TypeError', () => {
  assert.throws(() => Decimal.from('abc'), TypeError);
  assert.throws(() => Decimal.from(''), TypeError);
  assert.throws(() => Decimal.from('.e3'), TypeError);
  assert.throws(() => Decimal.from(NaN), TypeError);
  assert.throws(() => Decimal.from(Infinity), TypeError);
  assert.throws(() => Decimal.from({}), TypeError);
});

test('large integers stay exact', () => {
  const big = '123456789012345678901234567890.123456789012345678';
  assert.equal(Decimal.from(big).toString(), big);
  assert.equal(Decimal.from('999999999999999999').add(1).toString(), '1000000000000000000');
});

test('negative zero is normalized to zero', () => {
  assert.equal(Decimal.from('-0.000').toString(), '0');
  assert.equal(Decimal.from('-0.001').round(2).toString(), '0');
});
