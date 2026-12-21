import test from "node:test";
import assert from "node:assert/strict";
import {
  breakEvenCents,
  monthlyForecast,
  scheduledPayrollBudget,
  validateForecastBudget,
  forecastCsv,
  type ForecastBudget,
} from "./forecast";
import { EMPTY_DATA, type Dataset, type Expense } from "./types";
import { demoTeam } from "./team";
function budget(month = "2026-12-01"): ForecastBudget {
  return {
    month,
    payroll_cents: 500000,
    other_costs_cents: 100000,
    variable_bps: 1000,
    partner_repayments_cents: null,
    extra_cash_cents: 20000,
    open_weekdays: [0, 1, 2, 3, 4, 5, 6],
    notes: "Fictional plan",
    version: 1,
  };
}
function fixture(): Dataset {
  const d = structuredClone(EMPTY_DATA);
  d.bills = [
    {
      id: "rent",
      code: "RENT",
      name: "Fictional rent",
      category_id: "rent-category",
      notes: "",
    },
  ];
  d.terms = [
    {
      id: "term",
      bill_id: "rent",
      start_month: "2026-01-01",
      end_month: null,
      amount_cents: 1000000,
      due_day: 31,
    },
  ];
  d.installments = [
    {
      id: "agreement",
      name: "Fictional equipment",
      code: "EQ",
      category_id: "equip",
      first_due: "2026-11-30",
      total_cents: 250000,
      monthly_cents: 100000,
      notes: "",
    },
  ];
  d.partner_cash = {
    advances: [
      {
        id: "advance",
        owner: "Genesis",
        purpose: "Fictional supplier funds",
        received_on: "2026-11-01",
        amount_cents: 150000,
        monthly_cents: 50000,
        first_due: "2026-12-31",
        voided_at: null,
      } as any,
    ],
    repayments: [],
    spends: [],
  };
  return d;
}
function expense(amount: number, date: string): Expense {
  return {
    id: "paid",
    paid_on: date,
    category_id: "equip",
    payment_kind: "installment",
    installment_id: "agreement",
    fixed_bill_id: null,
    due_month: null,
    amount_cents: amount,
    reference: "FICTIONAL",
    notes: "",
  };
}
test("break-even uses contribution margin with exact centavo ceiling", () => {
  assert.equal(breakEvenCents(10000, 0), 10000);
  assert.equal(breakEvenCents(10000, 1000), 11112);
  assert.equal(breakEvenCents(1600000, 1000), 1777778);
  assert.equal(breakEvenCents(0, 9500), 0);
  assert.equal(breakEvenCents(1, 1), 2);
  for (const [cost, rate] of [
    [-1, 0],
    [1, 10000],
    [1, 9501],
    [1, 0.5],
    [NaN, 0],
    [Number.MAX_SAFE_INTEGER + 1, 0],
  ])
    assert.throws(() => breakEvenCents(cost, rate));
});
test("monthly operating and financing targets reconcile without counting expenses or debt twice", () => {
  const d = fixture(),
    original = structuredClone(d),
    f = monthlyForecast(d, "2026-12-01", "2026-12-21", budget());
  assert.equal(f.operating_target_cents, 1777778);
  assert.equal(f.installment_cents, 100000);
  assert.equal(f.partner_cents, 50000);
  assert.equal(f.payment_target_cents, 1966667);
  assert.equal(f.fixed_cents, 1000000);
  assert.equal(f.open_days, 31);
  assert.equal(f.remaining_open_days, 10);
  assert.equal(f.remaining_daily_cents, 196667);
  assert.deepEqual(d, original);
  const override = monthlyForecast(d, "2026-12-01", "2026-12-21", {
    ...budget(),
    partner_repayments_cents: 0,
  });
  assert.equal(override.partner_cents, 0);
  assert.equal(override.payment_target_cents, 1911112);
});
test("incomplete budgets never display zero as a complete break-even target", () => {
  const f = monthlyForecast(fixture(), "2026-12-01", "2026-12-21", null);
  assert.equal(f.payment_target_cents, null);
  assert.equal(f.operating_target_cents, null);
  assert.equal(f.gap_cents, null);
  assert.equal(f.daily_target_cents, null);
  assert(f.fixed_cents > 0);
  assert.throws(() =>
    validateForecastBudget({ ...budget(), open_weekdays: [] }),
  );
  assert.throws(() =>
    validateForecastBudget({ ...budget(), open_weekdays: [1, 1] }),
  );
  assert.throws(() =>
    validateForecastBudget({ ...budget(), payroll_cents: -1 }),
  );
  assert.throws(() =>
    monthlyForecast(fixture(), "2027-01-01", "2026-12-21", budget()),
  );
});
test("effective bill terms, final installments and early repayments adjust future commitments", () => {
  const d = fixture();
  d.terms[0].end_month = "2026-12-01";
  d.terms.push({
    ...d.terms[0],
    id: "new",
    start_month: "2027-01-01",
    end_month: null,
    amount_cents: 1200000,
  });
  let f = monthlyForecast(d, "2027-01-01", "2026-12-21", budget("2027-01-01"));
  assert.equal(f.fixed_cents, 1200000);
  assert.equal(f.installment_cents, 50000);
  assert.equal(f.bills[0].due_on, "2027-01-31");
  d.expenses = [expense(220000, "2026-11-30")];
  f = monthlyForecast(d, "2026-12-01", "2026-12-21", budget());
  assert.equal(f.installment_cents, 0);
  f = monthlyForecast(d, "2027-01-01", "2026-12-21", budget("2027-01-01"));
  assert.equal(f.installment_cents, 30000);
  d.expenses = [expense(250000, "2026-11-30")];
  assert.equal(
    monthlyForecast(d, "2027-01-01", "2026-12-21", budget("2027-01-01"))
      .installment_cents,
    0,
  );
  assert.equal(
    monthlyForecast(d, "2027-02-01", "2026-12-21", budget("2027-02-01"))
      .installment_cents,
    0,
  );
});
test("partner repayments exclude voids and paid-before-month amounts; current-month payments stay in full-month targets", () => {
  const d = fixture();
  d.partner_cash!.repayments = [
    {
      id: "paid",
      advance_id: "advance",
      paid_on: "2026-11-30",
      amount_cents: 75000,
      voided_at: null,
    } as any,
  ];
  assert.equal(
    monthlyForecast(d, "2026-12-01", "2026-12-21", budget()).partner_cents,
    0,
  );
  d.partner_cash!.repayments[0].paid_on = "2026-12-01";
  assert.equal(
    monthlyForecast(d, "2026-12-01", "2026-12-21", budget()).partner_cents,
    50000,
  );
  d.partner_cash!.advances[0].voided_at = "2026-12-01T00:00:00Z";
  assert.equal(
    monthlyForecast(d, "2026-12-01", "2026-12-21", budget()).partner_cents,
    0,
  );
});
test("net income dates, hidden import rows, negative corrections and closed days affect remaining targets correctly", () => {
  const d = fixture();
  d.income = [
    {
      id: "sale",
      business_date: "2026-12-10",
      category_id: "sales",
      amount_cents: 100000,
      notes: "",
    },
    {
      id: "negative",
      business_date: "2026-12-11",
      category_id: "sales",
      amount_cents: -20000,
      notes: "",
    },
    {
      id: "hidden",
      business_date: "2026-12-10",
      category_id: "sales",
      amount_cents: 900000,
      onda_hidden: true,
      notes: "",
    },
    {
      id: "later",
      business_date: "2026-12-22",
      category_id: "sales",
      amount_cents: 900000,
      notes: "",
    },
  ];
  const b = { ...budget(), open_weekdays: [1, 2, 3, 4, 5] };
  const f = monthlyForecast(d, "2026-12-01", "2026-12-21", b);
  assert.equal(f.actual_income_cents, 80000);
  assert.equal(f.open_days, 23);
  assert.equal(f.remaining_open_days, 8);
  assert.equal(f.gap_cents, f.payment_target_cents! - 80000);
  const ended = monthlyForecast(d, "2026-12-01", "2026-12-31", b);
  assert.equal(ended.remaining_open_days, 0);
  assert.equal(ended.remaining_daily_cents, null);
  const future = monthlyForecast(
    d,
    "2027-01-01",
    "2026-12-21",
    budget("2027-01-01"),
  );
  assert.equal(future.actual_income_cents, 0);
  assert.equal(future.remaining_open_days, 31);
  const leap = monthlyForecast(
    d,
    "2028-02-01",
    "2028-01-31",
    budget("2028-02-01"),
  );
  assert.equal(leap.open_days, 29);
});
test("CSV clearly identifies unsaved scenarios and escapes spreadsheet formulas", () => {
  const b = { ...budget(), notes: "=Fictional formula" };
  const f = monthlyForecast(fixture(), "2026-12-01", "2026-12-21", b);
  const out = forecastCsv(f, true);
  assert(out.includes("Unsaved scenario"));
  assert(out.includes("'=Fictional formula"));
  assert(out.includes("Operating break-even"));
  assert(out.includes("17777.78"));
  assert(out.includes("19666.67"));
  assert(forecastCsv({ ...f, budget: null }).includes("Incomplete budget"));
});
function payrollFixture() {
  const d = demoTeam(),
    e = d.employees[0];
  d.employees = [
    { ...e, started_on: "2026-12-24", ended_on: "2026-12-25", active: true },
  ];
  d.requests = [];
  d.overrides = [];
  d.schedules = [
    {
      id: "s",
      employee_id: e.id,
      effective_from: "2026-01-01",
      weekdays: [0, 1, 2, 3, 4, 5, 6],
      start_time: "14:30",
      end_time: "22:30",
    },
  ];
  return d;
}
test("scheduled payroll estimates full future shifts, holidays and four-hour shifts without altering earned payroll", () => {
  const d = payrollFixture(),
    original = structuredClone(d);
  let f = scheduledPayrollBudget(d, "2026-12-01");
  assert.equal(f.total_cents, 214500);
  assert.equal(f.holiday_additions_cents, 84500);
  assert.equal(f.employee_count, 1);
  assert.equal(f.scheduled_shifts, 2);
  assert.deepEqual(d, original);
  d.schedules[0].start_time = "05:30";
  d.schedules[0].end_time = "09:30";
  f = scheduledPayrollBudget(d, "2026-12-01");
  assert.equal(f.total_cents, 107250);
  d.overrides = [
    {
      id: "o",
      employee_id: d.employees[0].id,
      work_date: "2026-12-25",
      working: true,
      start_time: null,
      end_time: null,
      reason: "Fictional rest day",
      rest_day_for_premium: true,
    },
  ];
  assert.equal(scheduledPayrollBudget(d, "2026-12-01").total_cents, 126750);
});
test("payroll planning handles employment bounds, approved leave, missing schedules and inactive undated employment", () => {
  const d = payrollFixture();
  d.requests = [
    {
      id: "leave",
      employee_id: d.employees[0].id,
      kind: "leave",
      start_date: "2026-12-24",
      end_date: "2026-12-25",
      status: "approved",
      paid_leave: true,
    } as any,
  ];
  assert.equal(scheduledPayrollBudget(d, "2026-12-01").total_cents, 130000);
  d.schedules = [];
  assert(
    scheduledPayrollBudget(d, "2026-12-01").warnings.some((w) =>
      w.includes("no effective schedule"),
    ),
  );
  d.employees[0].active = false;
  d.employees[0].ended_on = null;
  assert(
    scheduledPayrollBudget(d, "2026-12-01").warnings.some((w) =>
      w.includes("end date"),
    ),
  );
  assert.equal(
    scheduledPayrollBudget(payrollFixture(), "2027-01-01").employee_count,
    0,
  );
});
