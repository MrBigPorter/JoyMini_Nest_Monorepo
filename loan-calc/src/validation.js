import { Decimal } from './decimal.js';
import { FinanceError } from './errors.js';

const MAX_TERM_MONTHS = 600;
const MAX_ANNUAL_RATE = 5; // 500% per year, a sanity bound

/** Parse a date given as Date or YYYY-MM-DD (UTC midnight). */
export function toUtcDate(value) {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      throw new FinanceError('E_INVALID_DATE', 'startDate must be a valid Date');
    }
    return new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()));
  }
  if (typeof value === 'string') {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
    if (!match) {
      throw new FinanceError('E_INVALID_DATE', `startDate must be YYYY-MM-DD, got "${value}"`);
    }
    const [, y, m, d] = match.map(Number);
    const date = new Date(Date.UTC(y, m - 1, d));
    if (
      date.getUTCFullYear() !== y ||
      date.getUTCMonth() !== m - 1 ||
      date.getUTCDate() !== d
    ) {
      throw new FinanceError('E_INVALID_DATE', `startDate is not a real calendar date: "${value}"`);
    }
    return date;
  }
  throw new FinanceError('E_INVALID_DATE', 'startDate must be a Date or YYYY-MM-DD string');
}

function decimalOr(value, field) {
  try {
    return Decimal.from(value);
  } catch (err) {
    throw new FinanceError('E_INVALID_INPUT', `${field} is not a valid decimal: ${err.message}`);
  }
}

function nonNegative(value, field) {
  const dec = decimalOr(value, field);
  if (dec.isNegative()) {
    throw new FinanceError('E_INVALID_INPUT', `${field} must be >= 0`);
  }
  return dec;
}

/**
 * Validate a loan description and return normalized Decimal/Date values.
 *
 * Accepted shape:
 * {
 *   principal: number|string,
 *   annualRate: number|string,   // 0.045 means 4.5% per year
 *   termMonths: integer,
 *   startDate?: Date|'YYYY-MM-DD', // disbursement date; defaults to today (UTC)
 *   fees?: {
 *     origination?: number|string,          // deducted from disbursement
 *     monthly?: number|string,              // added to every installment
 *     penaltyRate?: number|string,          // fraction of remaining principal on early payoff
 *     penaltyMonthsOfInterest?: integer,    // months of interest charged on early payoff
 *   }
 * }
 */
export function validateLoanInput(input) {
  if (input === null || typeof input !== 'object') {
    throw new FinanceError('E_INVALID_INPUT', 'loan input must be an object');
  }

  const principal = decimalOr(input.principal, 'principal');
  if (!principal.gt(0)) {
    throw new FinanceError('E_INVALID_INPUT', 'principal must be > 0');
  }

  const annualRate = decimalOr(input.annualRate, 'annualRate');
  if (annualRate.isNegative() || annualRate.gt(MAX_ANNUAL_RATE)) {
    throw new FinanceError('E_INVALID_INPUT', `annualRate must be between 0 and ${MAX_ANNUAL_RATE}`);
  }

  const { termMonths } = input;
  if (!Number.isInteger(termMonths) || termMonths < 1 || termMonths > MAX_TERM_MONTHS) {
    throw new FinanceError(
      'E_INVALID_TERM',
      `termMonths must be an integer between 1 and ${MAX_TERM_MONTHS}`,
    );
  }

  const startDate = input.startDate === undefined ? new Date() : toUtcDate(input.startDate);
  startDate.setUTCHours(0, 0, 0, 0);

  const rawFees = input.fees ?? {};
  const origination = rawFees.origination === undefined
    ? Decimal.from(0)
    : nonNegative(rawFees.origination, 'fees.origination');
  if (origination.gte(principal)) {
    throw new FinanceError('E_INVALID_FEES', 'fees.origination must be less than principal');
  }

  const monthlyFee = rawFees.monthly === undefined
    ? Decimal.from(0)
    : nonNegative(rawFees.monthly, 'fees.monthly');

  const penaltyRate = rawFees.penaltyRate === undefined
    ? Decimal.from(0)
    : nonNegative(rawFees.penaltyRate, 'fees.penaltyRate');
  if (penaltyRate.gt(1)) {
    throw new FinanceError('E_INVALID_FEES', 'fees.penaltyRate must be <= 1');
  }

  const penaltyMonthsOfInterest = rawFees.penaltyMonthsOfInterest ?? 0;
  if (
    !Number.isInteger(penaltyMonthsOfInterest) ||
    penaltyMonthsOfInterest < 0 ||
    penaltyMonthsOfInterest > 36
  ) {
    throw new FinanceError(
      'E_INVALID_FEES',
      'fees.penaltyMonthsOfInterest must be an integer between 0 and 36',
    );
  }

  return {
    principal,
    annualRate,
    termMonths,
    startDate,
    fees: { origination, monthly: monthlyFee, penaltyRate, penaltyMonthsOfInterest },
  };
}

export function validatePaidPeriods(paidPeriods, termMonths) {
  if (!Number.isInteger(paidPeriods) || paidPeriods < 0 || paidPeriods >= termMonths) {
    throw new FinanceError(
      'E_INVALID_PERIOD',
      `paidPeriods must be an integer between 0 and ${termMonths - 1}`,
    );
  }
  return paidPeriods;
}
