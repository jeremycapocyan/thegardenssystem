import test from "node:test";
import assert from "node:assert/strict";
import { payrollReportFixture } from "../../scripts/report-fixture";
import { EMPTY_DATA } from "./types";
import { cashSummary, type CashData } from "./balances";
import {
  paymentCorrectionPreview,
  correctPaymentDemo,
} from "./staff-payment-correction";
import {
  demoTeam,
  shiftHours,
  shiftOn,
  payrollShiftLabel,
  previewPayroll,
  employeePeriod,
  payrollEnd,
  fromManilaInput,
  manilaInput,
} from "./team";
test("semi-monthly boundaries include February and calendar month ends", () => {
  assert.equal(employeePeriod("2028-02-15"), "2028-02-01");
  assert.equal(employeePeriod("2028-02-16"), "2028-02-16");
  assert.equal(payrollEnd("2028-02-16"), "2028-02-29");
  assert.equal(payrollEnd("2026-12-16"), "2026-12-31");
});

test("sample payment corrections reclassify accounts, preserve IDs and reverse only the linked payment", () => {
  const { data } = payrollReportFixture(),
    payment = data.cash.find((c) => c.kind === "salary")!;
  payment.funding_account = "bank";
  const balances: CashData = {
    finance: {
      ...structuredClone(EMPTY_DATA),
      expenses: [
        {
          id: "expense",
          paid_on: payment.paid_on,
          category_id: "wages",
          amount_cents: payment.amount_cents,
          payment_kind: "operating",
          reference: payment.reference,
          notes: "Wages",
          staff_payment_id: payment.id,
          fixed_bill_id: null,
          installment_id: null,
          due_month: null,
        },
      ],
    },
    settings: {
      start_date: "2026-11-01",
      cash: 1000000,
      bank: 1000000,
      booking: 0,
    },
    movements: [],
    allocations: [
      {
        id: payment.id,
        account: "bank",
        expense_id: "expense",
        income_id: null,
        payout_id: null,
        amount_cents: payment.amount_cents,
        posted_on: payment.paid_on,
        staff_cash_id: payment.id,
      },
    ],
  };
  const p = paymentCorrectionPreview(payment, data, balances),
    payload = {
      amount_cents: 100000,
      paid_on: "2026-11-12",
      account: "cash" as const,
      reference: "Correct receipt",
      reason: "Incorrect payment account",
    };
  const edited = correctPaymentDemo(
    data,
    balances,
    payment.id,
    "edit",
    payload,
    p.fingerprint,
    "2026-11-30",
  );
  assert.deepEqual(cashSummary(edited.balances, "2026-11-30").balances, {
    cash: 900000,
    bank: 1000000,
    booking: 0,
  });
  assert.equal(edited.balances.finance.expenses[0].id, "expense");
  assert.equal(edited.balances.finance.expenses.length, 1);
  assert.equal(edited.balances.allocations[0].posted_on, "2026-11-12");
  const retry = correctPaymentDemo(
    edited.team,
    edited.balances,
    payment.id,
    "edit",
    payload,
    p.fingerprint,
    "2026-11-30",
  );
  assert.equal(retry.team.payment_corrections?.length, 1);
  assert.throws(
    () =>
      correctPaymentDemo(
        edited.team,
        edited.balances,
        payment.id,
        "edit",
        { ...payload, amount_cents: 90000 },
        p.fingerprint,
        "2026-11-30",
      ),
    /changed/,
  );
  const latest = paymentCorrectionPreview(
    edited.team.cash.find((c) => c.id === payment.id)!,
    edited.team,
    edited.balances,
  );
  const removed = correctPaymentDemo(
    edited.team,
    edited.balances,
    payment.id,
    "void",
    payload,
    latest.fingerprint,
    "2026-11-30",
  );
  assert.equal(removed.balances.finance.expenses.length, 0);
  assert.equal(removed.balances.allocations.length, 0);
  assert.equal(
    removed.team.cash.some((c) => c.id === payment.id),
    false,
  );
  assert.equal(removed.team.voided_cash?.length, 1);
  assert.deepEqual(cashSummary(removed.balances, "2026-11-30").balances, {
    cash: 1000000,
    bank: 1000000,
    booking: 0,
  });
  assert.deepEqual(removed.team.payroll, data.payroll);
});

test("sample corrections protect recovered advances and do not repost before opening balances", () => {
  const { data } = payrollReportFixture(),
    payment = data.cash.find((c) => c.kind === "advance")!;
  data.requests.push({
    id: "request",
    employee_id: payment.employee_id,
    kind: "advance",
    amount_cents: 200000,
    start_date: null,
    end_date: null,
    reason: "Fixture",
    status: "approved",
    paid_leave: null,
    decision_note: "",
    created_at: payment.created_at,
  });
  payment.request_id = "request";
  data.recoveries = [
    {
      id: "recovery",
      employee_id: payment.employee_id,
      cash_id: payment.id,
      payroll_id: data.payroll[0].id,
      amount_cents: 100000,
    },
  ];
  const balances: CashData = {
    finance: {
      ...structuredClone(EMPTY_DATA),
      expenses: [
        {
          id: "expense",
          paid_on: payment.paid_on,
          category_id: "wages",
          amount_cents: payment.amount_cents,
          payment_kind: "operating",
          reference: payment.reference,
          notes: "Advance",
          staff_payment_id: payment.id,
          fixed_bill_id: null,
          installment_id: null,
          due_month: null,
        },
      ],
    },
    settings: {
      start_date: "2026-11-14",
      cash: 1000000,
      bank: 1000000,
      booking: 0,
    },
    movements: [],
    allocations: [],
  };
  const p = paymentCorrectionPreview(payment, data, balances),
    payload = {
      amount_cents: payment.amount_cents,
      paid_on: payment.paid_on,
      account: "bank" as const,
      reference: payment.reference,
      reason: "Correct funding account",
    };
  assert.throws(
    () =>
      correctPaymentDemo(
        data,
        balances,
        payment.id,
        "void",
        payload,
        p.fingerprint,
      ),
    /recovered/,
  );
  assert.throws(
    () =>
      correctPaymentDemo(
        data,
        balances,
        payment.id,
        "edit",
        { ...payload, amount_cents: 90000 },
        p.fingerprint,
      ),
    /Only its account/,
  );
  const result = correctPaymentDemo(
    data,
    balances,
    payment.id,
    "edit",
    payload,
    p.fingerprint,
  );
  assert.equal(result.balances.allocations.length, 0);
  assert.deepEqual(result.team.recoveries, data.recoveries);
  assert.equal(
    result.team.cash.find((c) => c.id === payment.id)?.funding_account,
    "bank",
  );
});
test("Manila correction inputs convert to UTC and back without device timezone assumptions", () => {
  const value = fromManilaInput("2026-11-10T15:30");
  assert.equal(value, "2026-11-10T07:30:00.000Z");
  assert.equal(manilaInput(value), "2026-11-10T15:30");
});
test("demo payroll preserves server salary, overtime, and centavo rules", () => {
  const data = demoTeam(),
    e = data.employees[0];
  e.started_on = "2020-01-01";
  data.schedules = [
    {
      id: "s",
      employee_id: e.id,
      effective_from: e.started_on,
      weekdays: [0, 1, 2, 3, 4, 5, 6],
    },
  ];
  data.requests = [];
  data.attendance = [
    {
      id: "a",
      employee_id: e.id,
      work_date: "2020-01-01",
      clock_in: "2020-01-01T08:00:00Z",
      clock_out: "2020-01-01T15:30:00Z",
      ot_reviewed: false,
      approved_ot_seconds: null,
      correction_reason: "",
    },
    {
      id: "b",
      employee_id: e.id,
      work_date: "2020-01-02",
      clock_in: "2020-01-02T07:30:00Z",
      clock_out: "2020-01-02T16:30:00Z",
      ot_reviewed: true,
      approved_ot_seconds: 3600,
      correction_reason: "",
    },
  ];
  const p = previewPayroll(data, e.id, "2020-01-01", new Date("2020-02-01"));
  assert.equal(p.days[0].regular_cents, 60937);
  assert.equal(p.days[1].total_cents, 73125);
  assert.equal(p.gross_cents, 134062);
  assert.equal(p.blockers.length, 0);
});

test("one-day shift replacement changes attendance and pay without changing the usual morning shift", () => {
  const data = demoTeam(),
    e = data.employees[0];
  data.cutoff_rules = [];
  data.requests = [];
  data.overrides = [];
  data.attendance = [];
  e.started_on = "2020-01-01";
  data.schedules = [
    {
      id: "usual",
      employee_id: e.id,
      effective_from: "2020-01-01",
      weekdays: [0, 1, 2, 3, 4, 5, 6],
      start_time: "05:30",
      end_time: "11:30",
    },
  ];
  data.overrides.push({
    id: "replacement",
    employee_id: e.id,
    work_date: "2020-01-01",
    working: true,
    start_time: "15:30",
    end_time: "23:30",
    reason: "Cover evening",
  });
  data.attendance.push({
    id: "a",
    employee_id: e.id,
    work_date: "2020-01-01",
    clock_in: "2020-01-01T15:30:00+08:00",
    clock_out: "2020-01-01T23:30:00+08:00",
    approved_ot_seconds: null,
    ot_reviewed: false,
    correction_reason: "",
  });
  const p = previewPayroll(
    data,
    e.id,
    "2020-01-01",
    new Date("2020-02-01T00:00:00Z"),
  );
  assert.equal(p.days[0].regular_cents, 65000);
  assert.equal(p.days[0].deduction_cents, 0);
  assert.equal(p.days[0].overtime_seconds, 0);
  assert.equal(payrollShiftLabel(p.days[0]), "15:30 - 23:30");
  assert.equal(p.days[1].scheduled_cents, 48750);
  assert.deepEqual(shiftOn(data, e.id, "2020-01-02"), {
    start_time: "05:30",
    end_time: "11:30",
  });
  data.overrides[0].start_time = null;
  data.overrides[0].end_time = null;
  assert.deepEqual(shiftOn(data, e.id, "2020-01-01"), {
    start_time: "05:30",
    end_time: "11:30",
  });
  data.overrides[0].working = false;
  assert.equal(
    previewPayroll(data, e.id, "2020-01-01").days[0].status,
    "Unscheduled work",
  );
});

test("custom hours pay four-hour shifts, follow effective dates and preserve frozen report labels", () => {
  const data = demoTeam(),
    e = data.employees[0];
  data.cutoff_rules = [];
  e.started_on = "2020-01-01";
  data.schedules = [
    {
      id: "s",
      employee_id: e.id,
      effective_from: "2020-01-01",
      weekdays: [0, 1, 2, 3, 4, 5, 6],
      start_time: "05:30:00",
      end_time: "09:30:00",
    },
    {
      id: "s2",
      employee_id: e.id,
      effective_from: "2020-01-08",
      weekdays: [0, 1, 2, 3, 4, 5, 6],
      start_time: "15:30",
      end_time: "23:30",
    },
  ];
  data.requests = [];
  data.attendance = [
    {
      id: "a",
      employee_id: e.id,
      work_date: "2020-01-01",
      clock_in: "2020-01-01T05:30:00+08:00",
      clock_out: "2020-01-01T10:30:00+08:00",
      approved_ot_seconds: 3600,
      ot_reviewed: true,
      correction_reason: "",
    },
  ];
  const preview = previewPayroll(
    data,
    e.id,
    "2020-01-01",
    new Date("2020-01-03T00:00:00Z"),
  );
  assert.equal(preview.days[0].regular_cents, 32500);
  assert.equal(preview.days[0].ot_cents, 8125);
  assert.equal(preview.days[0].total_cents, 40625);
  assert.equal(preview.days[1].deduction_cents, 32500);
  assert.equal(preview.days[3].status, "Upcoming");
  assert.equal(preview.days[7].scheduled_cents, 65000);
  assert.equal(payrollShiftLabel(preview.days[0]), "05:30 - 09:30");
  const frozen = structuredClone(preview.days[0]);
  data.schedules[0].start_time = "07:30";
  assert.equal(payrollShiftLabel(frozen), "05:30 - 09:30");
  assert.equal(
    payrollShiftLabel({
      ...frozen,
      scheduled_start: undefined,
      scheduled_end: undefined,
    }),
    "15:30 - 23:30",
  );
  assert.deepEqual(shiftHours("05:30", "09:30"), {
    seconds: 14400,
    cents: 32500,
  });
  for (const [start, end] of [
    ["09:30", "05:30"],
    ["05:30", "05:30"],
    ["25:00", "09:30"],
    ["05:30:01", "09:30"],
  ])
    assert.throws(() => shiftHours(start, end));
});
