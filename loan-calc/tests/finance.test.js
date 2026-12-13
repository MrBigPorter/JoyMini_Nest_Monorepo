import test from 'node:test';
import assert from 'node:assert/strict';
import { Decimal } from '../src/decimal.js';
import { calculate, buildSchedule, earlyPayoff } from '../src/finance.js';
import { validateLoanInput, validatePaidPeriods } from '../src/validation.js';

const BASE_LOAN = {
  principal: 100000,
  annualRate: 0.045,
  termMonths: 360,
  startDate: '2026-01-31',
};

function sumBy(rows, key) {
  return rows.reduce((acc, row) => acc.add(row[key]), Decimal.from(0));
}

test('known 30-year mortgage payment', () => {
  const result = calculate(BASE_LOAN);
  // 100000 at 4.5% over 360 months -> 506.6886... -> 506.69
  assert.equal(result.payment, '506.69');
  assert.equal(result.schedule.length, 360);
});

test('schedule repays exactly the principal and ends at zero', () => {
  const result = calculate(BASE_LOAN);
  assert.equal(result.totals.principal, '100000.00');
  assert.equal(result.schedule.at(-1).balance, '0.00');
  assert.equal(result.totals.interest, '82404.57');
  assert.equal(result.totals.payments, '182404.57');

  const principalSum = sumBy(result.schedule.map((r) => ({ principal: r.principal })), 'principal');
  assert.equal(principalSum.toString(), '100000');
});

test('installments are equal except the final adjustment', () => {
  const result = calculate(BASE_LOAN);
  const regular = result.schedule.slice(0, -1);
  assert.ok(regular.every((row) => row.payment === '506.69'));
  const last = result.schedule.at(-1);
  assert.notEqual(last.payment, '506.69');
  assert.equal(
    Decimal.from(last.payment).toString(),
    Decimal.from(last.principal).add(last.interest).toString(),
  );
});

test('zero-interest loan splits evenly and the last row absorbs rounding', () => {
  const result = calculate({
    principal: 100,
    annualRate: 0,
    termMonths: 3,
    startDate: '2026-01-01',
  });
  assert.equal(result.payment, '33.33');
  assert.deepEqual(
    result.schedule.map((row) => [row.payment, row.interest, row.balance]),
    [
      ['33.33', '0.00', '66.67'],
      ['33.33', '0.00', '33.34'],
      ['33.34', '0.00', '0.00'],
    ],
  );
});

test('payment dates clamp to month end and recover', () => {
  const result = calculate({ ...BASE_LOAN, termMonths: 13 });
  assert.equal(result.schedule[0].date, '2026-02-28');
  assert.equal(result.schedule[1].date, '2026-03-31');
  assert.equal(result.schedule[12].date, '2027-02-28');
});

test('effective rate equals the nominal rate when there are no fees', () => {
  const result = calculate(BASE_LOAN);
  const nominal = Number(result.effectiveRate.nominalAnnual);
  assert.ok(Math.abs(nominal - 0.045) < 1e-6, `nominal ${nominal}`);
  // (1 + 0.00375)^12 - 1
  const expectedAnnual = Math.pow(1 + 0.045 / 12, 12) - 1;
  assert.ok(Math.abs(Number(result.effectiveRate.effectiveAnnual) - expectedAnnual) < 1e-6);
});

test('fees raise the effective rate above the nominal rate', () => {
  const withFees = calculate({
    ...BASE_LOAN,
    fees: { origination: 2000, monthly: 5 },
  });
  const effective = Number(withFees.effectiveRate.nominalAnnual);
  assert.ok(effective > 0.045, `effective ${effective} should exceed nominal`);
  assert.ok(effective < 0.1, `effective ${effective} should stay plausible`);
});

test('early payoff matches the scheduled balance and adds the penalty', () => {
  const withPenalty = { ...BASE_LOAN, fees: { penaltyRate: 0.01 } };
  const schedule = calculate(BASE_LOAN);
  const payoff = earlyPayoff(withPenalty, 60);

  assert.equal(payoff.remainingPrincipal, schedule.schedule[59].balance);
  assert.equal(payoff.penalty, '911.58');
  assert.equal(payoff.payoffAmount, '92069.15');
  assert.equal(payoff.futureInterestSaved, '60845.60');
});

test('payoff before any payment is the principal', () => {
  const payoff = earlyPayoff(BASE_LOAN, 0);
  assert.equal(payoff.remainingPrincipal, '100000.00');
  assert.equal(payoff.penalty, '0.00');
  assert.equal(payoff.payoffAmount, '100000.00');
});

test('payoff with months-of-interest penalty', () => {
  const payoff = earlyPayoff({ ...BASE_LOAN, fees: { penaltyMonthsOfInterest: 3 } }, 12);
  const schedule = calculate(BASE_LOAN);
  const remaining = Number(schedule.schedule[11].balance);
  const expected = remaining + remaining * (0.045 / 12) * 3;
  assert.ok(Math.abs(Number(payoff.payoffAmount) - expected) < 0.01);
});

test('non-amortizing input is rejected instead of looping forever', () => {
  assert.throws(
    () => calculate({ principal: 10, annualRate: 1.2, termMonths: 360, startDate: '2026-01-01' }),
    (err) => err.code === 'E_NON_AMORTIZING',
  );
});

test('validation rejects bad loans with typed errors', () => {
  const cases = [
    [{ ...BASE_LOAN, principal: 0 }, 'E_INVALID_INPUT'],
    [{ ...BASE_LOAN, principal: -5 }, 'E_INVALID_INPUT'],
    [{ ...BASE_LOAN, annualRate: -0.01 }, 'E_INVALID_INPUT'],
    [{ ...BASE_LOAN, annualRate: 6 }, 'E_INVALID_INPUT'],
    [{ ...BASE_LOAN, termMonths: 0 }, 'E_INVALID_TERM'],
    [{ ...BASE_LOAN, termMonths: 12.5 }, 'E_INVALID_TERM'],
    [{ ...BASE_LOAN, termMonths: 601 }, 'E_INVALID_TERM'],
    [{ ...BASE_LOAN, startDate: '2026-02-30' }, 'E_INVALID_DATE'],
    [{ ...BASE_LOAN, startDate: '31/01/2026' }, 'E_INVALID_DATE'],
    [{ ...BASE_LOAN, fees: { origination: 100000 } }, 'E_INVALID_FEES'],
    [{ ...BASE_LOAN, fees: { penaltyRate: 1.5 } }, 'E_INVALID_FEES'],
    [{ ...BASE_LOAN, fees: { penaltyMonthsOfInterest: 40 } }, 'E_INVALID_FEES'],
  ];
  for (const [loan, code] of cases) {
    assert.throws(() => validateLoanInput(loan), (err) => err.code === code);
  }
});

test('paid periods are validated', () => {
  assert.throws(() => validatePaidPeriods(-1, 12), (err) => err.code === 'E_INVALID_PERIOD');
  assert.throws(() => validatePaidPeriods(12, 12), (err) => err.code === 'E_INVALID_PERIOD');
  assert.equal(validatePaidPeriods(11, 12), 11);
});

test('results are plain JSON-safe objects', () => {
  const result = calculate(BASE_LOAN);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
  assert.equal(typeof result.schedule[0].payment, 'string');
  assert.equal(typeof result.effectiveRate.monthly, 'string');
});

test('buildSchedule exposes Decimal values for programmatic use', () => {
  const built = buildSchedule(validateLoanInput(BASE_LOAN));
  assert.ok(built.payment instanceof Decimal);
  assert.ok(built.rows[0].balance instanceof Decimal);
  assert.equal(built.monthlyRate.toString(), '0.00375');
});
