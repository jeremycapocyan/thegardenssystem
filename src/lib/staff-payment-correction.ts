import type { CashData } from "./balances";
import type { StaffCash, TeamData } from "./team";
import { todayInManila, toDate } from "./finance";
export interface PaymentCorrectionPreview {
  payment_id: string;
  kind: "advance" | "salary";
  paid_on: string;
  amount_cents: number;
  reference: string;
  current_account: "cash" | "bank" | null;
  assignments: {
    account: "cash" | "bank" | "booking";
    amount_cents: number;
    posted_on: string;
  }[];
  unassigned_cents: number;
  posting_date: string;
  post_to_balances: boolean;
  opening_date: string | null;
  recovered_cents: number;
  maximum_cents: number;
  fingerprint: string;
}
export interface PaymentCorrection {
  amount_cents: number;
  paid_on: string;
  account: "cash" | "bank";
  reference: string;
  reason: string;
}
export function paymentCorrectionPreview(
  payment: StaffCash,
  team: TeamData,
  data: CashData,
): PaymentCorrectionPreview {
  const expense = data.finance.expenses.find(
    (e) => e.staff_payment_id === payment.id,
  );
  if (
    !expense ||
    expense.amount_cents !== payment.amount_cents ||
    expense.paid_on !== payment.paid_on
  )
    throw Error(
      "The linked Wages expense does not match this payment. Reconcile it first.",
    );
  const allocations = data.allocations.filter(
      (a) => a.expense_id === expense.id,
    ),
    posted = allocations[0]?.posted_on || payment.paid_on,
    assigned = allocations.reduce((n, a) => n + a.amount_cents, 0);
  if (
    assigned > payment.amount_cents ||
    allocations.some(
      (a) => (a.posted_on || payment.paid_on) !== posted || a.onda_key,
    )
  )
    throw Error(
      "This payment has conflicting account assignments or posting dates. Reconcile them first.",
    );
  const recovered = team.recoveries
    .filter((r) => r.cash_id === payment.id)
    .reduce((n, r) => n + r.amount_cents, 0);
  const maximum =
    (payment.kind === "salary"
      ? team.payroll.find((p) => p.id === payment.payroll_id)?.payable_cents
      : team.requests.find((r) => r.id === payment.request_id)?.amount_cents) ||
    0;
  const other = team.cash
    .filter(
      (c) =>
        c.id !== payment.id &&
        (payment.kind === "salary"
          ? c.payroll_id === payment.payroll_id
          : c.request_id === payment.request_id),
    )
    .reduce((n, c) => n + c.amount_cents, 0);
  return {
    payment_id: payment.id,
    kind: payment.kind,
    paid_on: payment.paid_on,
    amount_cents: payment.amount_cents,
    reference: payment.reference,
    current_account: payment.funding_account || null,
    assignments: allocations.map((a) => ({
      account: a.account,
      amount_cents: a.amount_cents,
      posted_on: posted,
    })),
    unassigned_cents: payment.amount_cents - assigned,
    posting_date: posted,
    post_to_balances:
      !!data.settings && payment.paid_on >= data.settings.start_date,
    opening_date: data.settings?.start_date || null,
    recovered_cents: recovered,
    maximum_cents: maximum - other,
    fingerprint: JSON.stringify({
      payment,
      expense,
      opening: data.settings?.start_date,
      allocations,
      recovered,
      maximum: maximum - other,
    }),
  };
}
export function correctPaymentDemo(
  team: TeamData,
  data: CashData,
  id: string,
  action: "edit" | "void",
  payload: PaymentCorrection,
  expected: string,
  today = todayInManila(),
) {
  const next = structuredClone(team),
    cash = structuredClone(data);
  const payment = next.cash.find((c) => c.id === id);
  if (!payment) {
    if (action === "void" && next.voided_cash?.some((c) => c.id === id))
      return { team: next, balances: cash };
    throw Error("Payment not found.");
  }
  const p = paymentCorrectionPreview(payment, next, cash),
    expense = cash.finance.expenses.find((e) => e.staff_payment_id === id)!;
  const reason = payload.reason.trim();
  if (reason.length < 3 || reason.length > 1000)
    throw Error("Enter a correction reason (3 to 1,000 characters).");
  let posted = p.posting_date;
  if (action === "void") {
    if (p.recovered_cents > 0)
      throw Error(
        "This advance was recovered in finalized payroll and cannot be removed.",
      );
  } else {
    if (!["cash", "bank"].includes(payload.account))
      throw Error("Choose Cash on hand or Bank.");
    if (!p.opening_date) throw Error("Set opening balances first.");
    if (
      !Number.isSafeInteger(payload.amount_cents) ||
      payload.amount_cents <= 0 ||
      payload.amount_cents > p.maximum_cents
    )
      throw Error("Payment cannot exceed the remaining approved amount.");
    toDate(payload.paid_on);
    if (payload.paid_on < "2000-01-01" || payload.paid_on > today)
      throw Error("Choose the actual payment date, not a future date.");
    if (payload.reference.length > 120)
      throw Error("Reference must be at most 120 characters.");
    if (
      p.recovered_cents > 0 &&
      (payload.amount_cents !== payment.amount_cents ||
        payload.paid_on !== payment.paid_on)
    )
      throw Error(
        "This advance was recovered in finalized payroll. Only its account or reference can be corrected.",
      );
    const allocations = cash.allocations.filter(
        (a) => a.expense_id === expense.id,
      ),
      before = payload.paid_on < p.opening_date;
    if (
      payload.amount_cents === payment.amount_cents &&
      payload.paid_on === payment.paid_on &&
      payload.reference.trim() === payment.reference &&
      payload.account === payment.funding_account &&
      (before
        ? allocations.length === 0
        : allocations.length === 1 &&
          allocations[0].staff_cash_id === id &&
          allocations[0].account === payload.account &&
          allocations[0].amount_cents === payment.amount_cents)
    )
      return { team: next, balances: cash };
    if (payload.paid_on !== payment.paid_on) posted = payload.paid_on;
  }
  if (expected !== p.fingerprint)
    throw Error(
      "Payment or related records changed. Refresh and review again.",
    );
  const before = structuredClone(payment);
  cash.allocations = cash.allocations.filter(
    (a) => a.expense_id !== expense.id,
  );
  if (action === "void") {
    next.cash = next.cash.filter((c) => c.id !== id);
    next.voided_cash = [
      ...(next.voided_cash || []),
      { ...payment, voided_at: new Date().toISOString(), void_reason: reason },
    ];
    cash.finance.expenses = cash.finance.expenses.filter(
      (e) => e.id !== expense.id,
    );
  } else {
    Object.assign(payment, {
      amount_cents: payload.amount_cents,
      paid_on: payload.paid_on,
      funding_account: payload.account,
      reference: payload.reference.trim(),
    });
    Object.assign(expense, {
      amount_cents: payload.amount_cents,
      paid_on: payload.paid_on,
      reference: payload.reference.trim(),
    });
    if (payload.paid_on >= p.opening_date!)
      cash.allocations.push({
        id,
        account: payload.account,
        expense_id: expense.id,
        income_id: null,
        payout_id: null,
        amount_cents: payload.amount_cents,
        posted_on: posted,
        staff_cash_id: id,
      });
  }
  next.payment_corrections = [
    ...(next.payment_corrections || []),
    {
      payment_id: id,
      action,
      reason,
      at: new Date().toISOString(),
      before,
      after: action === "void" ? null : structuredClone(payment),
    },
  ];
  return { team: next, balances: cash };
}
