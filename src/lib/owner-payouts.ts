import { addMonths, monthEnd, monthStart, settlements } from "./finance";
import { OWNERS, type Dataset, type Owner } from "./types";

export interface OwnerPayment {
  id: string;
  owner: Owner;
  paid_on: string;
  through_month: string;
  amount_cents: number;
  account: "cash" | "bank";
  reference: string;
  notes: string;
  version: number;
  voided_at: string | null;
}
export interface OwnerMonthBalance {
  month: string;
  entitlement: number;
  withheld: number;
  paid: number;
  balance: number;
  confirmed: boolean;
  needs_review: boolean;
}
export interface OwnerCumulativeBalance {
  owner: Owner;
  months: OwnerMonthBalance[];
  previous_unpaid: number;
  selected_unpaid: number;
  confirmed_unpaid: number;
  estimated_unpaid: number;
  total_unpaid: number;
  overpaid: number;
}
export interface OwnerPaymentPreview {
  fingerprint: string;
  allocations: { month: string; amount_cents: number }[];
  blockers: string[];
  available_cents: number;
}
export function assertOwnerPaymentFragmentEditable(
  data: Dataset,
  payoutId: string | undefined | null,
) {
  if (
    payoutId &&
    data.payouts.some((p) => p.id === payoutId && p.owner_payment_id)
  )
    throw Error(
      "Use Owner payouts payment history to correct the entire combined payment.",
    );
}
export function cumulativeOwnerBalances(
  data: Dataset,
  through: string,
  asOf: string,
  exclude?: string,
): OwnerCumulativeBalance[] {
  const source = exclude
    ? {
        ...data,
        payouts: data.payouts.filter((p) => p.owner_payment_id !== exclude),
      }
    : data;
  const dates = [
    ...data.income.map((i) => i.business_date),
    ...data.expenses.map((e) => e.paid_on),
    ...data.payouts.map((p) => p.settlement_month),
    ...(data.partners?.settlements.map((s) => s.month) || []),
  ];
  const last = monthStart(through),
    first = dates.sort()[0];
  const months: string[] = [];
  if (first)
    for (let m = monthStart(first); m <= last; m = addMonths(m, 1))
      months.push(m);
  return OWNERS.map((owner) => {
    const rows = months.map((month) => {
      const b = settlements(source, month, asOf).find(
        (o) => o.owner === owner,
      )!;
      return {
        month,
        entitlement: b.entitlement,
        withheld: b.withheld,
        paid: b.paid,
        balance: b.balance,
        confirmed: b.confirmed,
        needs_review: b.needsReview,
      };
    });
    const sum = (predicate: (r: OwnerMonthBalance) => boolean) =>
      rows.filter(predicate).reduce((n, r) => n + Math.max(0, r.balance), 0);
    return {
      owner,
      months: rows,
      previous_unpaid: sum((r) => r.month < last),
      selected_unpaid: sum((r) => r.month === last),
      confirmed_unpaid: sum((r) => r.confirmed),
      estimated_unpaid: sum((r) => !r.confirmed),
      total_unpaid: sum(() => true),
      overpaid: rows.reduce((n, r) => n + Math.max(0, -r.balance), 0),
    };
  });
}
export function ownerPaymentPlan(
  data: Dataset,
  owner: Owner,
  through: string,
  paidOn: string,
  amount: number,
  today: string,
  exclude?: string,
): Omit<OwnerPaymentPreview, "fingerprint"> {
  const b = cumulativeOwnerBalances(data, through, today, exclude).find(
    (o) => o.owner === owner,
  )!;
  const blockers: string[] = [];
  if (b.overpaid)
    blockers.push(
      "Resolve earlier overpayments before making another combined payment.",
    );
  if (b.months.some((m) => m.needs_review))
    blockers.push("Review changed confirmed settlements before payment.");
  if (
    b.months.some(
      (m) => !m.confirmed && m.balance > 0 && monthEnd(m.month) <= paidOn,
    )
  )
    blockers.push("Confirm the unpaid calendar months before payment.");
  const eligible = b.months.filter(
    (m) =>
      m.confirmed &&
      !m.needs_review &&
      monthEnd(m.month) <= paidOn &&
      m.month < monthStart(today) &&
      m.balance > 0,
  );
  const available_cents = eligible.reduce((n, r) => n + r.balance, 0);
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > available_cents)
    blockers.push(
      "Payment must be positive and cannot exceed the confirmed unpaid balance.",
    );
  let remaining = amount;
  const allocations = eligible.flatMap((m) => {
    const take = Math.min(Math.max(0, remaining), m.balance);
    remaining -= take;
    return take ? [{ month: m.month, amount_cents: take }] : [];
  });
  return { blockers, available_cents, allocations };
}
