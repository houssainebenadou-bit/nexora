/**
 * Moroccan monthly payroll calculation (LF2025-style), pure functions.
 *
 * All money is integer cents (MAD × 100). Every output field is rounded
 * once, half-up, to whole cents; the breakdown components therefore add
 * up exactly (net = gross − cnss − amo − ir, taxable = gross − cnss −
 * amo − professionalExpenses).
 *
 * Formula (documented approximation of the Moroccan rules — this is a
 * management tool, not a substitute for a certified paie declaration):
 *
 *   gross        = baseSalary × max(0, 26 − absentDays) / 26
 *                  26 = conventional working days per month. absentDays
 *                  counts unpaid absence only (attendance ABSENT +
 *                  approved UNPAID leave; see hr.service.ts). Paid leave
 *                  and sick days are NOT deducted.
 *   cnss         = 4.48% × min(gross, 6 000 MAD)     (employee share,
 *                  base capped at 6 000 MAD/month)
 *   amo          = 2.26% × gross                     (employee share,
 *                  uncapped)
 *   frais pro    = professional-expenses allowance deducted only for
 *                  the IR base (never from net pay):
 *                    35% of gross when gross ≤ 6 500 MAD/month
 *                    (78 000 MAD/year), otherwise 25% of gross,
 *                  capped at 2 916.67 MAD/month (35 000 MAD/year).
 *   taxable      = gross − cnss − amo − frais pro    (≥ 0)
 *   ir (annual)  = progressive brackets on taxable × 12:
 *                    0%  ≤ 40 000        10%  40 000 – 60 000
 *                    20% 60 000 – 80 000 30%  80 000 – 100 000
 *                    34% 100 000 – 180 000
 *                    37% > 180 000
 *   ir (monthly) = annual IR / 12 − 50 MAD × min(dependents, 6)
 *                  (charges de famille), floored at 0.
 *   net          = gross − cnss − amo − ir
 *
 * Hand check (salary 8 500 MAD, 0 absent, 0 dependents):
 *   cnss = 4.48% × 6 000 = 268.80; amo = 2.26% × 8 500 = 192.10;
 *   frais pro = 25% × 8 500 = 2 125.00 (gross > 6 500);
 *   taxable = 5 914.10 → annual 70 969.20;
 *   annual IR = 10% × 20 000 + 20% × 10 969.20 = 4 193.84;
 *   monthly IR = 349.49; net = 7 689.61.
 * (An IR of 249.49 for this case would correspond to 2 dependents:
 * 349.49 − 2 × 50.00.)
 */

export const WORKING_DAYS_PER_MONTH = 26;
export const CNSS_RATE_PERCENT = 4.48;
export const CNSS_BASE_CAP_CENTS = 600_000; // 6 000.00 MAD
export const AMO_RATE_PERCENT = 2.26;
export const FRAIS_PRO_LOW_RATE_PERCENT = 35;
export const FRAIS_PRO_HIGH_RATE_PERCENT = 25;
export const FRAIS_PRO_THRESHOLD_CENTS = 650_000; // 6 500.00 MAD/month
export const FRAIS_PRO_CAP_CENTS = 291_667; // 2 916.67 MAD/month
export const DEPENDENT_ALLOWANCE_CENTS = 5_000; // 50.00 MAD/month
export const MAX_DEPENDENTS_FOR_IR = 6;

/** Annual IR brackets: [upper bound in cents (Infinity for last), rate %]. */
const IR_BRACKETS: ReadonlyArray<readonly [number, number]> = [
  [4_000_000, 0], //    ≤ 40 000 MAD
  [6_000_000, 10], //   40 000 – 60 000
  [8_000_000, 20], //   60 000 – 80 000
  [10_000_000, 30], //  80 000 – 100 000
  [18_000_000, 34], //  100 000 – 180 000
  [Number.POSITIVE_INFINITY, 37], // > 180 000
];

export interface PayrollInput {
  /** Monthly gross base salary, integer cents, ≥ 0. */
  baseSalaryCents: number;
  /** Unpaid absent days in the month (ABSENT + approved UNPAID leave). */
  absentDays: number;
  /** Dependents (charges de famille); allowance capped at 6. */
  dependents: number;
}

export interface PayrollBreakdown {
  baseSalaryCents: number;
  workingDays: number;
  absentDays: number;
  workedDays: number;
  dependents: number;
  dependentsApplied: number;
  grossCents: number;
  cnssBaseCents: number;
  cnssCents: number;
  amoCents: number;
  professionalExpensesCents: number;
  taxableCents: number;
  /** Monthly IR before the dependents allowance. */
  irBeforeDependentsCents: number;
  dependentAllowanceCents: number;
  irCents: number;
  netCents: number;
  /** Rates actually applied, for display/audit snapshots. */
  rates: {
    cnssPercent: number;
    amoPercent: number;
    professionalExpensesPercent: number;
  };
}

/** Round half-up for non-negative values (all payroll amounts are ≥ 0). */
function roundHalfUp(value: number): number {
  return Math.floor(value + 0.5);
}

function clampNonNegativeInt(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}

/**
 * Monthly IR (cents, before dependents allowance) for a monthly taxable
 * amount in cents: annualise, apply progressive brackets, divide by 12.
 * Integer arithmetic throughout: the bracket sum is kept as
 * Σ portionCents × ratePercent, so monthly IR = that / (100 × 12),
 * rounded half-up once.
 */
export function monthlyIrCents(taxableCents: number): number {
  const annualTaxableCents = Math.max(0, Math.floor(taxableCents)) * 12;
  let numerator = 0; // Σ portion × rate%  (= annual IR cents × 100)
  let lower = 0;
  for (const [upper, rate] of IR_BRACKETS) {
    if (annualTaxableCents <= lower) break;
    const portion = Math.min(annualTaxableCents, upper) - lower;
    numerator += portion * rate;
    lower = upper;
  }
  // monthly = numerator / 1200, rounded half-up with integers only.
  return Math.floor((numerator + 600) / 1200);
}

/** Professional-expenses allowance (cents) deducted from the IR base. */
export function professionalExpensesCents(grossCents: number): {
  amountCents: number;
  ratePercent: number;
} {
  const ratePercent =
    grossCents <= FRAIS_PRO_THRESHOLD_CENTS
      ? FRAIS_PRO_LOW_RATE_PERCENT
      : FRAIS_PRO_HIGH_RATE_PERCENT;
  const amountCents = Math.min(
    FRAIS_PRO_CAP_CENTS,
    roundHalfUp((grossCents * ratePercent) / 100),
  );
  return { amountCents, ratePercent };
}

export function computePayroll(input: PayrollInput): PayrollBreakdown {
  const baseSalaryCents = clampNonNegativeInt(input.baseSalaryCents);
  const absentDays = clampNonNegativeInt(input.absentDays);
  const dependents = clampNonNegativeInt(input.dependents);
  const dependentsApplied = Math.min(dependents, MAX_DEPENDENTS_FOR_IR);
  const workedDays = Math.max(0, WORKING_DAYS_PER_MONTH - absentDays);

  const grossCents = roundHalfUp(
    (baseSalaryCents * workedDays) / WORKING_DAYS_PER_MONTH,
  );
  const cnssBaseCents = Math.min(grossCents, CNSS_BASE_CAP_CENTS);
  // 4.48% = 448/10000, 2.26% = 226/10000 — integer arithmetic.
  const cnssCents = Math.floor((cnssBaseCents * 448 + 5_000) / 10_000);
  const amoCents = Math.floor((grossCents * 226 + 5_000) / 10_000);

  const frais = professionalExpensesCents(grossCents);
  const taxableCents = Math.max(
    0,
    grossCents - cnssCents - amoCents - frais.amountCents,
  );
  const irBeforeDependentsCents = monthlyIrCents(taxableCents);
  const dependentAllowanceCents = Math.min(
    irBeforeDependentsCents,
    dependentsApplied * DEPENDENT_ALLOWANCE_CENTS,
  );
  const irCents = irBeforeDependentsCents - dependentAllowanceCents;
  const netCents = grossCents - cnssCents - amoCents - irCents;

  return {
    baseSalaryCents,
    workingDays: WORKING_DAYS_PER_MONTH,
    absentDays,
    workedDays,
    dependents,
    dependentsApplied,
    grossCents,
    cnssBaseCents,
    cnssCents,
    amoCents,
    professionalExpensesCents: frais.amountCents,
    taxableCents,
    irBeforeDependentsCents,
    dependentAllowanceCents,
    irCents,
    netCents,
    rates: {
      cnssPercent: CNSS_RATE_PERCENT,
      amoPercent: AMO_RATE_PERCENT,
      professionalExpensesPercent: frais.ratePercent,
    },
  };
}

/**
 * Calendar dates (YYYY-MM-DD, UTC) of an unpaid-leave range that fall in
 * the given month, excluding Sundays (weekly rest day — leave does not
 * consume/deduct them). Used to dedupe against ABSENT attendance days.
 */
export function unpaidLeaveDatesInMonth(
  startDate: Date,
  endDate: Date,
  periodYear: number,
  periodMonth: number, // 1-12
): string[] {
  const monthStart = Date.UTC(periodYear, periodMonth - 1, 1);
  const monthEnd = Date.UTC(periodYear, periodMonth, 0); // last day
  const start = Math.max(
    Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth(), startDate.getUTCDate()),
    monthStart,
  );
  const end = Math.min(
    Date.UTC(endDate.getUTCFullYear(), endDate.getUTCMonth(), endDate.getUTCDate()),
    monthEnd,
  );
  const dates: string[] = [];
  for (let t = start; t <= end; t += 86_400_000) {
    const day = new Date(t);
    if (day.getUTCDay() === 0) continue; // Sunday
    dates.push(day.toISOString().slice(0, 10));
  }
  return dates;
}
