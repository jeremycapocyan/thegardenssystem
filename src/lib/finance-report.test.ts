import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PageSizes } from "pdf-lib";
import { demoData } from "./demo";
import { demoRoi } from "./roi";
import {
  buildFinanceReport,
  validateFinanceReportRange,
} from "./finance-report";
import { createFinanceReportPdf } from "./finance-report-pdf";
import { loadTimesheetPdfAssets } from "./timesheet-pdf-assets";
import { EMPTY_DATA } from "./types";
import {
  executiveAnalysis,
  executiveReportFileName,
} from "./finance-executive";
import { createExecutiveFinancePdf } from "./finance-executive-pdf";
const options = {
  start: "2026-11-01",
  end: "2026-11-30",
  asOf: "2026-12-01",
  period: "monthly" as const,
};
const source = () => ({
  finance: demoData(),
  roi: demoRoi(),
  generated_at: "2026-12-01T02:00:00Z",
  prepared_by: "Fictional sample administrator",
});
test("CEO brief keeps payout costs, raw operating result and partner debt distinct", () => {
  const r = buildFinanceReport(source(), options, true);
  r.cash.income = 27150000;
  r.cash.expense = 33028004;
  r.cash.net = -5878004;
  r.distribution.funded_purchases_cents = 15104000;
  r.distribution.reimbursed_cost_cents = 0;
  r.distribution.payout_basis_cents = 9225996;
  r.payoutExpenses = 17924004;
  const a = executiveAnalysis(r);
  assert.match(a.assessment, /92,259.96/);
  assert.match(a.adjustment, /151,040.00/);
  assert.match(a.adjustment, /58,780.04/);
  assert.equal(a.fullMonth, true);
  assert.equal(a.complete, true);
  assert.equal(a.priorities.length, 3);
  assert.equal(
    a.partnerDebt,
    r.partnerCashAdvances.reduce((n, p) => n + p.remaining, 0),
  );
  assert.match(executiveReportFileName(r), /CEO-Finance.*SAMPLE\.pdf$/);
});
test("new refund expenses keep sales unchanged and reduce profit and available funds only once", () => {
  const finance = structuredClone(EMPTY_DATA);
  finance.income = [
    {
      id: "sale",
      category_id: "income",
      business_date: "2026-11-01",
      amount_cents: 1000000,
      notes: "",
    },
  ];
  finance.expenses = [
    {
      id: "refund-expense",
      paid_on: "2026-11-05",
      category_id: "refund",
      payment_kind: "operating",
      fixed_bill_id: null,
      installment_id: null,
      due_month: null,
      amount_cents: 100000,
      reference: "BANK-REFUND",
      notes: "Customer refund",
      refund_payment_id: "payment",
    },
  ];
  const r = buildFinanceReport(
    {
      ...source(),
      finance,
      roi: { capital: [], exclusions: [] },
      balances: {
        settings: {
          start_date: "2026-11-01",
          cash: 0,
          bank: 1000000,
          booking: 0,
        },
        movements: [],
        allocations: [
          {
            id: "alloc",
            income_id: null,
            expense_id: "refund-expense",
            payout_id: null,
            account: "bank",
            amount_cents: 100000,
            posted_on: "2026-11-05",
          },
        ],
      },
      refund_finance: {
        payments: [
          {
            id: "payment",
            request_id: "r",
            paid_on: "2026-11-05",
            amount_cents: 100000,
            account: "bank",
            reference: "BANK-REFUND",
            voided_at: null,
          },
        ],
        credits: [],
        redemptions: [],
        obligations: [],
      },
    },
    options,
    true,
  );
  assert.equal(r.cash.income, 1000000);
  assert.equal(r.cash.expense, 100000);
  assert.equal(r.cash.net, 900000);
  assert.equal(r.distribution.payout_basis_cents, 900000);
  assert.equal(r.balances!.balances.bank, 900000);
  assert.equal(r.refunds.paid_cents, 100000);
});

test("historical customer refunds remain one income deduction while unpaid refunds and vouchers remain separate obligations", () => {
  const s = {
    ...source(),
    finance: structuredClone(EMPTY_DATA),
    roi: { capital: [], exclusions: [] },
    refund_finance: {
      payments: [
        {
          id: "p",
          request_id: "request",
          paid_on: "2026-11-05",
          amount_cents: 100000,
          account: "bank",
          reference: "BANK-RETURN",
          voided_at: null,
        },
      ],
      credits: [
        {
          id: "v",
          amount_cents: 50000,
          issued_at: "2026-11-05T00:00:00Z",
          voided_at: null,
        },
      ],
      redemptions: [],
      obligations: [
        {
          id: "request",
          amount_cents: 100000,
          approved_at: "2026-11-04T00:00:00Z",
          state: "completed",
        },
      ],
    },
  };
  s.finance.income = [
    {
      id: "sale",
      business_date: "2026-11-01",
      category_id: "income",
      amount_cents: 1000000,
      notes: "",
    },
    {
      id: "return",
      business_date: "2026-11-05",
      category_id: "income",
      amount_cents: -100000,
      notes: "Customer refund",
      refund_payment_id: "p",
    },
  ];
  const r = buildFinanceReport(s, options);
  assert.equal(r.cash.income, 900000);
  assert.equal(r.distribution.payout_basis_cents, 900000);
  assert.equal(r.cash.expense, 0);
  assert.equal(r.refunds.paid_cents, 100000);
  assert.equal(r.refunds.outstanding_refunds_cents, 0);
  assert.equal(r.refunds.voucher_credit_cents, 50000);
});
test("CEO analysis handles no records, negative receipts and partial periods without invented growth", () => {
  const s = {
    ...source(),
    finance: structuredClone(EMPTY_DATA),
    roi: { capital: [], exclusions: [] },
  };
  const empty = buildFinanceReport(s, options);
  assert.match(
    executiveAnalysis(empty).assessment,
    /No income or business payments/,
  );
  assert.equal(executiveAnalysis(empty).margin, null);
  s.finance.income.push({
    id: "return",
    business_date: "2026-11-03",
    category_id: "refund",
    amount_cents: -10001,
    notes: "Refund correction",
  });
  const r = buildFinanceReport(s, {
    ...options,
    start: "2026-11-03",
    end: "2026-11-03",
    period: "daily",
  });
  const a = executiveAnalysis(r);
  assert.equal(a.margin, null);
  assert.equal(a.fullMonth, false);
  assert.match(a.assessment, /100.01/);
  assert.match(a.assessment, /shares.*zero/);
  assert.equal(
    executiveAnalysis(
      buildFinanceReport(s, {
        ...options,
        end: "2026-12-05",
        period: "custom",
      }),
    ).complete,
    false,
  );
});
test("CEO priorities surface frozen settlement changes and exclude unassigned money from funds", () => {
  const r = buildFinanceReport(source(), options);
  r.ownerMonths[0].owners[0].needsReview = true;
  r.balances = {
    available: true,
    balances: { cash: 500, bank: 0, booking: 0 },
    total: 500,
    entries: [],
    unassignedIn: 1000,
    unassignedOut: 2000,
    unassignedRefunds: 3000,
    asOf: options.asOf,
  } as NonNullable<typeof r.balances>;
  const a = executiveAnalysis(r);
  assert.equal(a.priorities[0].title, "Review changed owner settlements");
  assert.equal(a.priorities[1].title, "Reconcile account assignments");
  assert.equal(a.allocationGap, 6000);
  assert.equal(a.balances?.total, 500);
});
test("CEO payment concentration retains all categories without confusing payout adjustments", () => {
  const r = buildFinanceReport(source(), options);
  r.expenseCategories = Array.from({ length: 7 }, (_, i) => ({
    name: "Category " + i,
    amount: 700 - i * 100,
    count: 1,
  }));
  const a = executiveAnalysis(r);
  assert.equal(a.categories.length, 5);
  assert.equal(a.categories.at(-1)?.name, "Other categories");
  assert.equal(
    a.categories.reduce((n, c) => n + c.amount, 0),
    2800,
  );
});
test("CEO historical cash dates distinguish tracking not yet started from missing setup", () => {
  const r = buildFinanceReport(
    {
      ...source(),
      balances: {
        settings: { start_date: "2026-12-01", cash: 100, bank: 0, booking: 0 },
        allocations: [],
        movements: [],
      },
    },
    { ...options, asOf: "2026-11-30" },
  );
  const a = executiveAnalysis(r);
  assert.equal(a.balances, null);
  assert.match(a.balanceExplanation, /starts on 2026-12-01/);
  assert.doesNotMatch(a.balanceExplanation, /not configured/);
  assert.equal(r.balances?.available, false);
});
test("CEO PDF always has two portrait A4 pages for empty, signed and long-text reports", async () => {
  const assets = await loadTimesheetPdfAssets();
  const s = source();
  s.prepared_by = "Long administrator name ".repeat(30);
  s.finance.categories.forEach(
    (c) =>
      (c.name = "Long payment category with accented names María José ".repeat(
        12,
      )),
  );
  const reports = [
    buildFinanceReport(s, options, true),
    buildFinanceReport(
      {
        ...s,
        finance: structuredClone(EMPTY_DATA),
        roi: { capital: [], exclusions: [] },
      },
      options,
      true,
    ),
  ];
  reports[0].cash.income = -100;
  reports[0].distribution.payout_basis_cents = -100;
  for (const r of reports) {
    const pdf = await PDFDocument.load(
      await createExecutiveFinancePdf(r, assets),
    );
    assert.equal(pdf.getPageCount(), 2);
    for (const page of pdf.getPages()) {
      assert.equal(page.getWidth(), PageSizes.A4[0]);
      assert.equal(page.getHeight(), PageSizes.A4[1]);
    }
    assert.match(pdf.getTitle()!, /CEO Finance Brief/);
  }
});
test("finance PDF totals reconcile to all detailed records and expense categories without counting payouts as expenses", () => {
  const r = buildFinanceReport(source(), options);
  assert.equal(
    r.cash.income,
    r.income.reduce((n, e) => n + e.amount_cents, 0),
  );
  assert.equal(
    r.cash.expense,
    r.expenses.reduce((n, e) => n + e.amount_cents, 0),
  );
  assert.equal(
    r.cash.expense,
    r.cash.operating + r.cash.fixed + r.cash.installment,
  );
  assert.equal(r.cash.net, r.cash.income - r.cash.expense);
  assert.equal(
    r.payoutExpenses,
    r.cash.expense -
      r.distribution.funded_purchases_cents +
      r.distribution.reimbursed_cost_cents,
  );
  assert.equal(
    r.cash.income - r.payoutExpenses,
    r.distribution.payout_basis_cents,
  );
  assert.equal(r.retained, r.cash.net - r.paidToOwners);
  assert.equal(
    r.expenseCategories.reduce((n, c) => n + c.amount, 0),
    r.cash.expense,
  );
  assert.equal(
    r.daily.reduce((n, d) => n + d.net, 0),
    r.cash.net,
  );
  assert.equal(
    Object.values(r.shares).reduce((a, b) => a + b, 0),
    r.cash.distributable,
  );
});
test("partial report uses actual payment dates once, full calendar-month owner entitlement and later settlement payouts", () => {
  const s = source();
  s.finance = {
    ...structuredClone(EMPTY_DATA),
    categories: s.finance.categories,
  };
  s.roi = { capital: [], exclusions: [] };
  s.finance.income = [
    {
      id: "i1",
      business_date: "2026-11-01",
      category_id: "income-0",
      amount_cents: 1000000,
      notes: "",
    },
    {
      id: "i2",
      business_date: "2026-11-30",
      category_id: "income-0",
      amount_cents: 500000,
      notes: "",
    },
  ];
  s.finance.expenses = [
    {
      id: "e1",
      paid_on: "2026-11-01",
      category_id: "expense-0",
      payment_kind: "operating",
      fixed_bill_id: null,
      installment_id: null,
      due_month: null,
      amount_cents: 100000,
      reference: "WAGE-1",
      notes: "Linked wage expense",
      staff_payment_id: "wage-1",
    },
  ];
  s.finance.payouts = [
    {
      id: "p",
      paid_on: "2026-12-01",
      owner: "Genesis",
      settlement_month: "2026-11-01",
      amount_cents: 10000,
      reference: "PAY-1",
      notes: "",
    },
  ];
  const r = buildFinanceReport(s, {
    ...options,
    end: "2026-11-01",
    period: "daily",
  });
  assert.equal(r.cash.net, 900000);
  assert.equal(r.cash.expense, 100000);
  assert.equal(r.paidToOwners, 0);
  assert.equal(r.shares.Genesis, 360000);
  assert.equal(r.ownerMonths[0].net, 1400000);
  assert.equal(r.ownerMonths[0].owners[0].entitlement, 560000);
  assert.equal(r.ownerMonths[0].owners[0].paid, 10000);
  s.finance.payouts[0].amount_cents = 9999999;
  assert.equal(
    r.ownerMonths[0].owners[0].paid,
    10000,
    "report payload is frozen",
  );
});
test("ranges include year-crossing weeks and leap days; invalid and excessive ranges fail", () => {
  assert.equal(
    validateFinanceReportRange({
      ...options,
      start: "2026-12-28",
      end: "2027-01-03",
      period: "weekly",
    }),
    7,
  );
  assert.equal(
    validateFinanceReportRange({
      ...options,
      start: "2024-01-01",
      end: "2024-12-31",
      period: "custom",
    }),
    366,
  );
  assert.throws(
    () =>
      validateFinanceReportRange({
        ...options,
        start: "2026-11-30",
        end: "2026-11-01",
      }),
    /1 to 366/,
  );
  assert.throws(
    () =>
      validateFinanceReportRange({
        ...options,
        start: "2023-01-01",
        end: "2024-12-31",
      }),
    /1 to 366/,
  );
  assert.throws(
    () => validateFinanceReportRange({ ...options, asOf: "2026-02-30" }),
    /valid date/,
  );
});
test("installment schedule clamps month ends, adjusts final payment and separates period payments from cumulative progress", () => {
  const s = source();
  s.finance = {
    ...structuredClone(EMPTY_DATA),
    categories: s.finance.categories,
  };
  s.finance.installments = [
    {
      id: "a",
      code: "TEST-01",
      name: "Fictional agreement",
      category_id: "expense-9",
      total_cents: 100000,
      monthly_cents: 60000,
      first_due: "2026-01-31",
      notes: "",
    },
  ];
  s.finance.expenses = [
    {
      id: "e",
      paid_on: "2026-03-02",
      category_id: "expense-9",
      payment_kind: "installment",
      fixed_bill_id: null,
      installment_id: "a",
      due_month: "2026-02-01",
      amount_cents: 100000,
      reference: "LATE",
      notes: "",
    },
  ];
  const feb = buildFinanceReport(s, {
    ...options,
    start: "2026-02-01",
    end: "2026-02-28",
    asOf: "2026-03-02",
  });
  assert.equal(feb.cash.installment, 0);
  assert.equal(feb.installments[0].scheduled, 40000);
  assert.equal(feb.installments[0].finalPayment, 40000);
  assert.equal(feb.installments[0].paid, 100000);
  assert.equal(feb.installments[0].remaining, 0);
  assert.equal(feb.installments[0].next, null);
  const march = buildFinanceReport(s, {
    ...options,
    start: "2026-03-01",
    end: "2026-03-31",
    asOf: "2026-03-02",
  });
  assert.equal(march.cash.installment, 100000);
  assert.equal(march.installments[0].scheduled, 0);
});
test("fixed bill balances use historical effective terms and late partial payments without changing report-period cash", () => {
  const s = source();
  s.finance = {
    ...structuredClone(EMPTY_DATA),
    categories: s.finance.categories,
  };
  s.finance.bills = [
    {
      id: "b",
      code: "RENT-1",
      name: "Court rent",
      category_id: "expense-6",
      notes: "",
    },
  ];
  s.finance.terms = [
    {
      id: "old",
      bill_id: "b",
      start_month: "2026-01-01",
      end_month: "2026-02-01",
      amount_cents: 100000,
      due_day: 31,
    },
    {
      id: "new",
      bill_id: "b",
      start_month: "2026-03-01",
      end_month: null,
      amount_cents: 200000,
      due_day: 31,
    },
  ];
  s.finance.expenses = [
    {
      id: "e",
      paid_on: "2026-03-02",
      category_id: "expense-6",
      payment_kind: "fixed",
      fixed_bill_id: "b",
      installment_id: null,
      due_month: "2026-02-01",
      amount_cents: 25000,
      reference: "PART",
      notes: "",
    },
  ];
  const r = buildFinanceReport(s, {
    ...options,
    start: "2026-02-01",
    end: "2026-02-28",
    asOf: "2026-03-02",
  });
  assert.equal(r.bills[0].expected, 100000);
  assert.equal(r.bills[0].due, "2026-02-28");
  assert.equal(r.bills[0].paid, 25000);
  assert.equal(r.bills[0].overdue, 75000);
  assert.equal(r.cash.expense, 0);
});
test("losses distribute zero, centavo shares reconcile, and duplicate/unknown records are flagged without exclusion", () => {
  const s = source();
  s.finance.income = [];
  const base = s.finance.expenses[0];
  s.finance.expenses = [
    { ...base, id: "e1", paid_on: "2026-11-01", category_id: "missing" },
    { ...base, id: "e2", paid_on: "2026-11-01", category_id: "missing" },
  ];
  const loss = buildFinanceReport(s, options);
  assert.equal(loss.cash.distributable, 0);
  assert.deepEqual(loss.shares, { Genesis: 0, Ken: 0, Jeremy: 0 });
  assert.equal(loss.cash.expense, base.amount_cents * 2);
  assert(loss.warnings.some((w) => /missing category/.test(w)));
  assert(loss.warnings.some((w) => /duplicates/.test(w)));
  s.finance.expenses = [];
  s.finance.income = [
    {
      id: "cent",
      business_date: "2026-11-01",
      category_id: "income-0",
      amount_cents: 1,
      notes: "",
    },
  ];
  const cent = buildFinanceReport(s, options);
  assert.deepEqual(cent.shares, { Genesis: 0, Ken: 0, Jeremy: 1 });
});
test("finance PDF includes every section, embeds serif peso fonts and paginates very long notes", async () => {
  const s = source();
  const assets = await loadTimesheetPdfAssets();
  const baseline = await PDFDocument.load(
    await createFinanceReportPdf(buildFinanceReport(s, options, true), assets),
  );
  const longPayment = s.finance.expenses.find(
    (e) => e.paid_on >= options.start && e.paid_on <= options.end,
  )!;
  longPayment.notes = "Fictional long reference and notes. ".repeat(350);
  const bytes = await createFinanceReportPdf(
    buildFinanceReport(s, options, true),
    assets,
  );
  const pdf = await PDFDocument.load(bytes);
  assert(pdf.getPageCount() > baseline.getPageCount() + 3);
  for (const page of pdf.getPages()) {
    assert.equal(page.getWidth(), PageSizes.A4[1]);
    assert.equal(page.getHeight(), PageSizes.A4[0]);
  }
  assert.match(pdf.getTitle() || "", /Finance report/);
});

test("refund-only income stays negative in summaries, graphs, PDF and account warnings", async () => {
  const s = source();
  s.finance.income = [
    {
      id: "negative",
      business_date: "2026-11-02",
      category_id: "income-0",
      amount_cents: -25000,
      notes: "Cash return included in income; manual account handling required",
    },
  ];
  s.finance.expenses = [];
  s.finance.payouts = [];
  const r = buildFinanceReport(
    {
      ...s,
      balances: {
        settings: { start_date: "2026-11-01", cash: 0, bank: 0, booking: 0 },
        allocations: [],
        movements: [],
      },
    },
    options,
    true,
  );
  assert.equal(r.cash.income, -25000);
  assert.equal(r.cash.net, -25000);
  assert.equal(r.cash.distributable, 0);
  assert.equal(r.balances!.unassignedIn, 0);
  assert.equal(r.balances!.unassignedRefunds, 25000);
  const bytes = await createFinanceReportPdf(r, await loadTimesheetPdfAssets());
  const pdf = await PDFDocument.load(bytes);
  assert(pdf.getPageCount() > 3);
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({ data: bytes.slice(), verbosity: 0 });
  try {
    const doc = await task.promise;
    let text = "";
    for (let i = 1; i <= doc.numPages; i++)
      text += (await (await doc.getPage(i)).getTextContent()).items
        .map((x) => ("str" in x ? x.str : ""))
        .join(" ");
    assert.match(text, /-₱250\.00/);
    assert.match(text, /Income refund corrections/);
    assert.match(text, /manual account handling/);
  } finally {
    await task.destroy();
  }
});
