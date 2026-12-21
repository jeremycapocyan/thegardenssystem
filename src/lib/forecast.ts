import {
  addDays,
  billTerm,
  csv,
  displayMonth,
  dueOn,
  inRange,
  monthEnd,
  monthStart,
  toDate,
} from "./finance";
import { holidayMultiplier } from "./holiday-pay";
import { shiftHours, shiftOn, workingOn, type TeamData } from "./team";
import type { Dataset } from "./types";

export interface ForecastBudget {
  month: string;
  payroll_cents: number;
  other_costs_cents: number;
  variable_bps: number;
  partner_repayments_cents: number | null;
  extra_cash_cents: number;
  open_weekdays: number[];
  notes: string;
  version: number;
  updated_at?: string;
}
export interface ForecastLine {
  id: string;
  name: string;
  amount_cents: number;
  due_on?: string;
}
export interface MonthlyForecast {
  month: string;
  end: string;
  as_of: string;
  budget: ForecastBudget | null;
  bills: ForecastLine[];
  installments: ForecastLine[];
  partner_repayments: ForecastLine[];
  fixed_cents: number;
  installment_cents: number;
  partner_cents: number;
  operating_base_cents: number;
  operating_target_cents: number | null;
  payment_target_cents: number | null;
  actual_income_cents: number;
  actual_expenses_cents: number;
  gap_cents: number | null;
  open_days: number;
  remaining_open_days: number;
  daily_target_cents: number | null;
  remaining_daily_cents: number | null;
}
const sum = (rows: ForecastLine[]) =>
  rows.reduce((s, r) => s + r.amount_cents, 0);
// Round up so a whole-cent income target always covers the planned costs.
export function breakEvenCents(costs: number, variableBps: number) {
  if (
    !Number.isSafeInteger(costs) ||
    costs < 0 ||
    !Number.isInteger(variableBps) ||
    variableBps < 0 ||
    variableBps > 9500
  )
    throw Error(
      "Enter valid costs and a variable-cost percentage from 0% to 95%.",
    );
  const denominator = BigInt(10000 - variableBps);
  const n = Number((BigInt(costs) * 10000n + denominator - 1n) / denominator);
  if (!Number.isSafeInteger(n))
    throw Error("The projection exceeds the supported amount.");
  return n;
}
export function validateForecastBudget(v: ForecastBudget) {
  toDate(v.month);
  if (
    v.month !== monthStart(v.month) ||
    v.month < "2000-01-01" ||
    v.month > "2100-12-01"
  )
    throw Error("Choose a valid calendar month.");
  for (const key of [
    "payroll_cents",
    "other_costs_cents",
    "extra_cash_cents",
  ] as const)
    if (!Number.isSafeInteger(v[key]) || v[key] < 0 || v[key] > 999999999999)
      throw Error(
        "Enter non-negative peso budgets, including zero when none is planned.",
      );
  if (
    v.partner_repayments_cents !== null &&
    (!Number.isSafeInteger(v.partner_repayments_cents) ||
      v.partner_repayments_cents < 0 ||
      v.partner_repayments_cents > 999999999999)
  )
    throw Error("Enter a valid partner repayment budget.");
  breakEvenCents(0, v.variable_bps);
  if (
    !v.open_weekdays.length ||
    v.open_weekdays.length > 7 ||
    new Set(v.open_weekdays).size !== v.open_weekdays.length ||
    v.open_weekdays.some((d) => !Number.isInteger(d) || d < 0 || d > 6)
  )
    throw Error("Select at least one operating day.");
  if (typeof v.notes !== "string" || v.notes.trim().length > 1000)
    throw Error("Keep planning notes within 1,000 characters.");
  return v;
}
function scheduledPayment(
  total: number,
  monthly: number,
  first: string,
  month: string,
  paidBefore: number,
) {
  const offset =
    (toDate(month).getUTCFullYear() - toDate(first).getUTCFullYear()) * 12 +
    toDate(month).getUTCMonth() -
    toDate(first).getUTCMonth();
  if (
    offset < 0 ||
    total <= 0 ||
    monthly <= 0 ||
    offset >= Math.ceil(total / monthly)
  )
    return 0;
  const end = Math.min(total, (offset + 1) * monthly),
    start = Math.min(total, offset * monthly);
  return Math.max(0, Math.min(end - start, end - paidBefore));
}
export function monthlyForecast(
  data: Dataset,
  month: string,
  asOf: string,
  budget: ForecastBudget | null,
): MonthlyForecast {
  toDate(month);
  toDate(asOf);
  month = monthStart(month);
  if (budget) {
    validateForecastBudget(budget);
    if (budget.month !== month) throw Error("Load the budget for this month.");
  }
  const end = monthEnd(month);
  const bills = data.bills.flatMap((b) => {
    const t = billTerm(data, b.id, month);
    return t
      ? [
          {
            id: b.id,
            name: b.name,
            amount_cents: t.amount_cents,
            due_on: dueOn(month, t.due_day),
          },
        ]
      : [];
  });
  const installments = data.installments
    .map((a) => ({
      id: a.id,
      name: a.name,
      due_on: dueOn(month, toDate(a.first_due).getUTCDate()),
      amount_cents: scheduledPayment(
        a.total_cents,
        a.monthly_cents,
        a.first_due,
        month,
        data.expenses
          .filter(
            (e) =>
              e.installment_id === a.id &&
              e.paid_on < month &&
              e.paid_on <= asOf,
          )
          .reduce((s, e) => s + e.amount_cents, 0),
      ),
    }))
    .filter((r) => r.amount_cents > 0);
  const pc = data.partner_cash;
  const partners = (pc?.advances || [])
    .filter(
      (a) => !a.voided_at && a.received_on <= asOf && a.received_on <= end,
    )
    .map((a) => ({
      id: a.id,
      name: `${a.owner} · ${a.purpose}`,
      due_on: dueOn(month, toDate(a.first_due).getUTCDate()),
      amount_cents: scheduledPayment(
        a.amount_cents,
        a.monthly_cents,
        a.first_due,
        month,
        (pc?.repayments || [])
          .filter(
            (r) =>
              !r.voided_at &&
              r.advance_id === a.id &&
              r.paid_on < month &&
              r.paid_on <= asOf,
          )
          .reduce((s, r) => s + r.amount_cents, 0),
      ),
    }))
    .filter((r) => r.amount_cents > 0);
  const fixed = sum(bills),
    installment = sum(installments),
    partner = budget?.partner_repayments_cents ?? sum(partners);
  const base =
    fixed + (budget?.payroll_cents || 0) + (budget?.other_costs_cents || 0);
  const operating = budget ? breakEvenCents(base, budget.variable_bps) : null;
  const payments = budget
    ? breakEvenCents(
        base + installment + partner + budget.extra_cash_cents,
        budget.variable_bps,
      )
    : null;
  const actual = data.income
    .filter(
      (r) =>
        !r.onda_hidden &&
        inRange(r.business_date, month, end) &&
        r.business_date <= asOf,
    )
    .reduce((s, r) => s + r.amount_cents, 0);
  const expenses = data.expenses
    .filter((r) => inRange(r.paid_on, month, end) && r.paid_on <= asOf)
    .reduce((s, r) => s + r.amount_cents, 0);
  let days = 0,
    remaining = 0;
  for (let d = month; d <= end; d = addDays(d, 1))
    if (
      (budget?.open_weekdays || [0, 1, 2, 3, 4, 5, 6]).includes(
        toDate(d).getUTCDay(),
      )
    ) {
      days++;
      if (d > asOf) remaining++;
    }
  const gap = payments === null ? null : Math.max(0, payments - actual);
  return {
    month,
    end,
    as_of: asOf,
    budget,
    bills,
    installments,
    partner_repayments: partners,
    fixed_cents: fixed,
    installment_cents: installment,
    partner_cents: partner,
    operating_base_cents: base,
    operating_target_cents: operating,
    payment_target_cents: payments,
    actual_income_cents: actual,
    actual_expenses_cents: expenses,
    gap_cents: gap,
    open_days: days,
    remaining_open_days: remaining,
    daily_target_cents:
      payments === null || !days ? null : Math.ceil(payments / days),
    remaining_daily_cents:
      gap === null || !remaining ? null : Math.ceil(gap / remaining),
  };
}
// A planning allowance, never a payroll statement or an employee's earned pay.
export function scheduledPayrollBudget(data: TeamData, month: string) {
  toDate(month);
  month = monthStart(month);
  const end = monthEnd(month);
  let total = 0,
    shifts = 0,
    holiday = 0,
    employees = 0;
  const warnings = new Set<string>();
  for (const e of data.employees.filter(
    (e) => e.started_on <= end && (!e.ended_on || e.ended_on >= month),
  )) {
    if (!e.active && !e.ended_on) {
      warnings.add(
        "An inactive employee has no employment end date. Review employment dates or enter a manual payroll budget.",
      );
      continue;
    }
    employees++;
    for (let d = month; d <= end; d = addDays(d, 1)) {
      if (d < e.started_on || (e.ended_on && d > e.ended_on)) continue;
      const s = data.schedules
        .filter((s) => s.employee_id === e.id && s.effective_from <= d)
        .sort((a, b) => b.effective_from.localeCompare(a.effective_from))[0];
      if (!s) {
        warnings.add(
          "Some employment dates have no effective schedule. Complete schedules or enter a manual payroll budget.",
        );
        continue;
      }
      const scheduled = workingOn(data, e, d),
        time = shiftOn(data, e.id, d),
        hours = shiftHours(time.start_time, time.end_time),
        base = hours.cents;
      const active =
        !!data.holiday_policy && d >= data.holiday_policy.effective_from;
      const h = active
        ? data.holidays?.find((h) => h.active && h.date === d)
        : undefined;
      const regular =
        h && (h.kind === "regular" || h.kind === "double_regular");
      const leave = data.requests.find(
        (r) =>
          r.employee_id === e.id &&
          r.kind !== "advance" &&
          r.status === "approved" &&
          r.start_date! <= d &&
          r.end_date! >= d,
      );
      const override = data.overrides.find(
        (o) => o.employee_id === e.id && o.work_date === d,
      );
      const rest =
        override?.rest_day_for_premium ??
        !s.weekdays.includes(toDate(d).getUTCDay());
      let amount = 0;
      if (regular && (!scheduled || leave))
        amount = base * (h.kind === "double_regular" ? 2 : 1);
      else if (scheduled && leave) amount = leave.paid_leave ? base : 0;
      else if (scheduled) {
        const mult = holidayMultiplier(h?.kind, rest),
          seconds = hours.seconds;
        const over = Math.max(0, seconds - 28800);
        amount =
          mult > 1
            ? base -
              Math.round((8125 * over) / 3600) +
              Math.round(
                ((8125 * Math.min(seconds, 28800)) / 3600) * (mult - 1),
              ) +
              Math.round(((8125 * over) / 3600) * mult * 1.3)
            : base;
        shifts++;
      }
      total += amount;
      holiday += Math.max(
        0,
        amount -
          (scheduled && !leave
            ? base
            : scheduled && leave?.paid_leave
              ? base
              : 0),
      );
      if (
        active &&
        !data.holiday_years?.some((y) => y.year === Number(d.slice(0, 4)))
      )
        warnings.add(
          "Holiday calendar coverage is missing for part of this month.",
        );
    }
  }
  if (
    data.requests.some(
      (r) =>
        r.status === "pending" &&
        r.kind !== "advance" &&
        r.start_date! <= end &&
        r.end_date! >= month,
    )
  )
    warnings.add("Pending leave is assumed to be worked until approved.");
  return {
    total_cents: total,
    employee_count: employees,
    scheduled_shifts: shifts,
    holiday_additions_cents: holiday,
    warnings: [...warnings],
    assumption:
      "Full scheduled attendance and eligible regular-holiday benefits; approved full-day leave included. Excludes unscheduled overtime, future hires, employer contributions and other unbudgeted payroll costs. Actual attendance and finalized payroll are unchanged.",
  };
}
export function forecastCsv(f: MonthlyForecast, unsaved = false) {
  return csv([
    ["The Gardens monthly break-even plan", displayMonth(f.month)],
    [
      "Status",
      f.budget
        ? unsaved
          ? "Unsaved scenario"
          : "Saved budget estimate"
        : "Incomplete budget",
    ],
    ["Saved budget version", f.budget?.version || 0],
    [
      "Income basis",
      "PHP income recorded after Onda fees; no fee deduction repeated",
    ],
    ["As of", f.as_of],
    ["Item", "PHP"],
    ...f.bills.map((r) => [r.name, (r.amount_cents / 100).toFixed(2)]),
    [
      "Scheduled payroll",
      f.budget ? (f.budget.payroll_cents / 100).toFixed(2) : "Not entered",
    ],
    [
      "Other monthly operating budget",
      f.budget ? (f.budget.other_costs_cents / 100).toFixed(2) : "Not entered",
    ],
    [
      "Additional variable costs %",
      f.budget ? (f.budget.variable_bps / 100).toFixed(2) : "Not entered",
    ],
    [
      "Operating break-even",
      f.operating_target_cents === null
        ? "Incomplete"
        : (f.operating_target_cents / 100).toFixed(2),
    ],
    ["Scheduled installments", (f.installment_cents / 100).toFixed(2)],
    ["Partner repayments budget", (f.partner_cents / 100).toFixed(2)],
    [
      "Other financing / cash commitments",
      ((f.budget?.extra_cash_cents || 0) / 100).toFixed(2),
    ],
    [
      "Income target including payments",
      f.payment_target_cents === null
        ? "Incomplete"
        : (f.payment_target_cents / 100).toFixed(2),
    ],
    ["Income to date", (f.actual_income_cents / 100).toFixed(2)],
    [
      "Income still needed",
      f.gap_cents === null ? "Incomplete" : (f.gap_cents / 100).toFixed(2),
    ],
    ["Remaining operating days", String(f.remaining_open_days)],
    [
      "Daily income needed after as-of date",
      f.remaining_daily_cents === null
        ? "No remaining operating days or incomplete budget"
        : (f.remaining_daily_cents / 100).toFixed(2),
    ],
    ["Notes", f.budget?.notes || ""],
    [
      "Planning only",
      "Does not create expenses, payroll, debt repayments or owner payouts. Installments and partner repayments are financing commitments; principal/interest accounting is not separated. Recorded income may not yet be available cash.",
    ],
  ]);
}
