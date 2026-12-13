import { Decimal } from './decimal.js';
import { FinanceError } from './errors.js';
import { validateLoanInput, validatePaidPeriods } from './validation.js';

const ONE = Decimal.from(1);
const MONTHS_PER_YEAR = 12;

/** Add whole months in UTC, clamping the day to the target month's length. */
function addMonthsUtc(date, months) {
  const year = date.getUTCFullYear();
  const monthIndex = date.getUTCMonth() + months;
  const targetYear = year + Math.floor(monthIndex / 12);
  const targetMonth = ((monthIndex % 12) + 12) % 12;
  const daysInTargetMonth = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const day = Math.min(date.getUTCDate(), daysInTargetMonth);
  return new Date(Date.UTC(targetYear, targetMonth, day));
}

function isoDate(date) {
  return date.toISOString().slice(0, 10);
}

/** Equal-installment (annuity) payment, rounded to cents. */
function monthlyPayment(principal, monthlyRate, termMonths) {
  if (monthlyRate.isZero()) {
    return principal.div(termMonths).round(2);
  }
  const growth = ONE.add(monthlyRate).pow(termMonths); // (1+i)^n
  const annuityFactor = ONE.sub(ONE.div(growth)); // 1 - (1+i)^-n
  return principal.mul(monthlyRate).div(annuityFactor).round(2);
}

/**
 * Build the amortization schedule with exact decimals.
 *
 * Rounding practice: the installment is fixed at 2 decimals; interest each
 * period is rounded to 2 decimals; the principal part is `payment - interest`
 * exactly, and the final installment pays whatever balance remains, so the
 * schedule always ends at zero.
 */
export function buildSchedule(loan) {
  const { principal, annualRate, termMonths, startDate } = loan;
  const monthlyRate = annualRate.div(MONTHS_PER_YEAR);
  const payment = monthlyPayment(principal, monthlyRate, termMonths);

  const firstInterest = principal.mul(monthlyRate).round(2);
  if (payment.lte(firstInterest)) {
    throw new FinanceError(
      'E_NON_AMORTIZING',
      `payment ${payment.format(2)} does not cover first-period interest ${firstInterest.format(2)}`,
    );
  }

  let balance = principal;
  const rows = [];
  let totalPayment = Decimal.from(0);
  let totalInterest = Decimal.from(0);
  let totalPrincipal = Decimal.from(0);

  for (let period = 1; period <= termMonths; period += 1) {
    const interest = balance.mul(monthlyRate).round(2);
    let principalPart;
    let paymentRow;

    if (period === termMonths) {
      principalPart = balance;
      paymentRow = principalPart.add(interest);
    } else {
      principalPart = payment.sub(interest);
      if (!principalPart.gt(0)) {
        throw new FinanceError(
          'E_NON_AMORTIZING',
          `installment ${payment.format(2)} does not reduce principal in period ${period}`,
        );
      }
      if (principalPart.gt(balance)) {
        // Rounding can make the regular installment overshoot on the last few
        // periods; cap the principal part at the remaining balance.
        principalPart = balance;
        paymentRow = principalPart.add(interest);
      } else {
        paymentRow = payment;
      }
    }

    balance = balance.sub(principalPart);
    totalPayment = totalPayment.add(paymentRow);
    totalInterest = totalInterest.add(interest);
    totalPrincipal = totalPrincipal.add(principalPart);

    rows.push({
      period,
      date: isoDate(addMonthsUtc(startDate, period)),
      payment: paymentRow,
      interest,
      principal: principalPart,
      balance,
    });
  }

  return {
    monthlyRate,
    payment,
    rows,
    totals: {
      payments: totalPayment,
      interest: totalInterest,
      principal: totalPrincipal,
    },
  };
}

function npv(monthlyRate, netAmount, payments) {
  let net = netAmount;
  const discount = ONE.add(monthlyRate);
  let factor = discount;
  for (const payment of payments) {
    net = net.sub(payment.div(factor));
    factor = factor.mul(discount);
  }
  return net;
}

/**
 * Solve the monthly IRR by bisection.
 *
 * For a loan the NPV function is increasing in the rate: at 0% every payment
 * is counted in full (NPV < 0 because total repayments exceed the principal),
 * and as the rate grows those payments are discounted away (NPV -> net amount).
 */
function solveMonthlyIrr(netAmount, payments) {
  if (npv(Decimal.from(0), netAmount, payments).gte(0)) {
    // Repayments do not exceed the amount received; the IRR is <= 0.
    return Decimal.from(0);
  }

  let low = Decimal.from(0);
  let high = Decimal.from('0.01');
  let highNpv = npv(high, netAmount, payments);
  while (highNpv.lt(0)) {
    high = high.mul(2);
    if (high.gt(Decimal.from(100))) {
      throw new FinanceError('E_IRR_UNSOLVABLE', 'could not bracket the effective rate');
    }
    highNpv = npv(high, netAmount, payments);
  }

  const epsilon = Decimal.from('1e-15');
  for (let iteration = 0; iteration < 200; iteration += 1) {
    const mid = low.add(high).div(2);
    if (npv(mid, netAmount, payments).lt(0)) {
      low = mid;
    } else {
      high = mid;
    }
    if (high.sub(low).lt(epsilon)) break;
  }
  return low.add(high).div(2);
}

/**
 * Effective rate from actual cash flows, including fees:
 * t=0 receives principal - origination fee; each installment includes the
 * monthly fee.
 */
function effectiveRate(loan, built) {
  const netAmount = loan.principal.sub(loan.fees.origination);
  const payments = built.rows.map((row) => row.payment.add(loan.fees.monthly));
  const monthly = solveMonthlyIrr(netAmount, payments);
  return {
    monthly,
    nominalAnnual: monthly.mul(MONTHS_PER_YEAR),
    effectiveAnnual: ONE.add(monthly).pow(MONTHS_PER_YEAR).sub(ONE),
  };
}

function money(value) {
  return value.format(2);
}

function rateString(value) {
  return value.toString();
}

/**
 * Calculate the full amortization schedule plus totals and effective rate.
 *
 * All money fields are strings with 2 decimals; rates are decimal strings.
 */
export function calculate(input) {
  const loan = validateLoanInput(input);
  const built = buildSchedule(loan);
  const effective = effectiveRate(loan, built);

  return {
    principal: money(loan.principal),
    annualRate: rateString(loan.annualRate),
    termMonths: loan.termMonths,
    startDate: isoDate(loan.startDate),
    payment: money(built.payment),
    monthlyRate: rateString(built.monthlyRate),
    schedule: built.rows.map((row) => ({
      period: row.period,
      date: row.date,
      payment: money(row.payment),
      interest: money(row.interest),
      principal: money(row.principal),
      balance: money(row.balance),
    })),
    totals: {
      payments: money(built.totals.payments),
      interest: money(built.totals.interest),
      principal: money(built.totals.principal),
    },
    effectiveRate: {
      monthly: rateString(effective.monthly),
      nominalAnnual: rateString(effective.nominalAnnual),
      effectiveAnnual: rateString(effective.effectiveAnnual),
    },
  };
}

/**
 * Payoff amount if the loan is settled right after `paidPeriods` installments.
 * Penalty = remaining * penaltyRate + remaining * monthlyRate * penaltyMonthsOfInterest.
 */
export function earlyPayoff(input, paidPeriods) {
  const loan = validateLoanInput(input);
  const paid = validatePaidPeriods(paidPeriods, loan.termMonths);
  const built = buildSchedule(loan);

  const remaining = paid === 0 ? loan.principal : built.rows[paid - 1].balance;
  const penalty = remaining
    .mul(loan.fees.penaltyRate)
    .add(remaining.mul(built.monthlyRate).mul(loan.fees.penaltyMonthsOfInterest))
    .round(2);

  let interestSaved = Decimal.from(0);
  for (const row of built.rows) {
    if (row.period > paid) interestSaved = interestSaved.add(row.interest);
  }

  return {
    paidPeriods: paid,
    remainingPrincipal: money(remaining),
    penalty: money(penalty),
    payoffAmount: money(remaining.add(penalty)),
    futureInterestSaved: money(interestSaved),
  };
}
