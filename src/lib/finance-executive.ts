import { money, monthEnd, monthStart } from "./finance";
import type { FinanceReport } from "./finance-report";

/** Interpret the existing report; never introduce a second calculation ledger. */
export function executiveAnalysis(r: FinanceReport) {
  const generatedDay = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(r.generatedAt));
  const complete =
    r.options.end <= r.options.asOf && r.options.end <= generatedDay;
  const fullMonth =
    r.options.start === monthStart(r.options.start) &&
    r.options.end === monthEnd(r.options.start);
  const basis = r.distribution.payout_basis_cents;
  const margin = r.cash.income > 0 ? (basis / r.cash.income) * 100 : null;
  const partnerDebt = r.partnerCashAdvances.reduce(
    (n, a) => n + a.remaining,
    0,
  );
  const capitalRecovery = r.partnerDebts.reduce((n, d) => n + d.remaining, 0);
  const overdueBills = r.bills.reduce((n, b) => n + b.overdue, 0);
  const overdueInstallments = r.installments.reduce((n, a) => n + a.overdue, 0);
  const overduePartners = r.partnerCashAdvances.reduce(
    (n, a) => n + a.overdue,
    0,
  );
  const balances = r.balances?.available ? r.balances : null;
  const balanceExplanation = r.balanceData?.settings
    ? `Cash tracking starts on ${r.balanceData.settings.start_date}, after the selected balance date. Earlier account balances are unavailable.`
    : "Cash/account opening balances are not configured. Available funds cannot be assessed from this report.";
  const allocationGap = balances
    ? balances.unassignedIn +
      balances.unassignedOut +
      balances.unassignedRefunds
    : 0;
  const settlementReview = r.ownerMonths.some((m) =>
    m.owners.some((o) => o.needsReview),
  );
  const assessment =
    !r.income.length && !r.expenses.length && !basis
      ? "No income or business payments are recorded for this period. Confirm that records are complete before drawing a performance conclusion."
      : basis < 0
        ? `Recorded income falls short of payout costs by ${money(-basis)}. Owner shares for this period are zero; losses are not carried forward.`
        : `Recorded income leaves ${money(basis)} available for owner allocations before capital recovery${margin === null ? "." : ` (${margin.toFixed(1)}% of income).`}`;
  const adjustment =
    (r.distribution.funded_purchases_cents ||
    r.distribution.reimbursed_cost_cents
      ? `Partner-funded purchases defer ${money(r.distribution.funded_purchases_cents)} of payout costs; reimbursements bring ${money(r.distribution.reimbursed_cost_cents)} into this period. The recorded operating result remains ${money(r.cash.net)}.`
      : "No partner-funded purchase or reimbursement adjustments apply in this period. Payout results and recorded operating results use the same cost basis.") +
    (r.distribution.unused_return_cents
      ? ` Unused advance returns of ${money(r.distribution.unused_return_cents)} change cash and debt only; they are excluded from payout costs.`
      : "");
  const recordIssues = [
    r.warnings.some((w) => w.includes("matching payment details"))
      ? "possible duplicate payments"
      : "",
    r.warnings.some((w) => w.includes("no payment reference"))
      ? "payments without references"
      : "",
    r.warnings.some((w) => w.includes("missing category"))
      ? "missing categories"
      : "",
    r.warnings.some((w) => w.includes("link or due month"))
      ? "missing obligation links or due months"
      : "",
    settlementReview ? "changed confirmed settlements" : "",
  ].filter(Boolean);
  const priorities: { title: string; detail: string }[] = [];
  if (settlementReview)
    priorities.push({
      title: "Review changed owner settlements",
      detail:
        "Recorded activity differs from a confirmed monthly settlement. Keep the frozen allocation until an authorized review and reconfirmation.",
    });
  const reconciliationIssues = r.reconciliationChecks.filter(
    (c) => c.stale || c.observed_cents !== c.ledger_cents,
  );
  if (reconciliationIssues.length)
    priorities.push({
      title: "Resolve closing balance exceptions",
      detail: `${reconciliationIssues.length} saved closing check(s) have a variance or changed source records. Reconcile the statements before relying on available funds.`,
    });
  if (r.refunds.overdue_count)
    priorities.push({
      title: "Review overdue customer refunds",
      detail: `${r.refunds.overdue_count} approved refund(s) remain unpaid beyond three calendar days. Approved unpaid refunds total ${money(r.refunds.outstanding_refunds_cents)}.`,
    });
  if (!balances)
    priorities.push({
      title: "Establish the cash position",
      detail: balanceExplanation,
    });
  else if (allocationGap)
    priorities.push({
      title: "Reconcile account assignments",
      detail: `Unassigned receipts ${money(balances.unassignedIn)}, payments ${money(balances.unassignedOut)} and refund corrections ${money(balances.unassignedRefunds)} are excluded from tracked funds.`,
    });
  if (overdueBills || overdueInstallments || overduePartners)
    priorities.push({
      title: "Review overdue obligations",
      detail: `Overdue: fixed bills ${money(overdueBills)}, installments ${money(overdueInstallments)}, partner repayments ${money(overduePartners)}. Check payment records and due schedules.`,
    });
  if (r.warnings.length)
    priorities.push({
      title: "Validate supporting records",
      detail: `${r.warnings.length} record check(s): ${recordIssues.join(", ") || "supporting-record exceptions"}. Review the affected entries in the detailed report.`,
    });
  if (basis < 0)
    priorities.push({
      title: "Review the payout shortfall",
      detail:
        "Review income completeness and the largest recorded payment categories before confirming owner allocations.",
    });
  if (partnerDebt)
    priorities.push({
      title: "Plan partner reimbursements",
      detail: `Gardens owes partners ${money(partnerDebt)} as of the balance date. Future eligible reimbursements reduce the payout basis when paid.`,
    });
  if (!complete)
    priorities.push({
      title: "Close the reporting period",
      detail:
        "This period extends beyond the as-of or generation date. Treat the results as provisional and rerun after closing entries.",
    });
  while (priorities.length < 3)
    priorities.push(
      priorities.length === 0
        ? {
            title: "Confirm record completeness",
            detail:
              "Reconcile recorded receipts and payments with source reports and account statements before approving this brief.",
          }
        : priorities.length === 1
          ? {
              title: "Review owner allocations",
              detail:
                "Confirm the full calendar-month settlement and any capital recovery before releasing owner payouts.",
            }
          : {
              title: "Keep cash and performance separate",
              detail:
                "Use tracked funds to assess payment capacity. Payout income is an allocation basis and is not the cash available to spend.",
            },
    );
  const categories = r.expenseCategories.slice(0, 4).map((c) => ({ ...c }));
  if (r.expenseCategories.length > 4)
    categories.push({
      name: "Other categories",
      count: r.expenseCategories.slice(4).reduce((n, c) => n + c.count, 0),
      amount: r.expenseCategories.slice(4).reduce((n, c) => n + c.amount, 0),
    });
  return {
    complete,
    fullMonth,
    margin,
    assessment,
    adjustment,
    partnerDebt,
    capitalRecovery,
    overdueBills,
    overdueInstallments,
    overduePartners,
    balances,
    balanceExplanation,
    allocationGap,
    settlementReview,
    priorities: priorities.slice(0, 3),
    categories,
  };
}

export const executiveReportFileName = (r: FinanceReport) =>
  `The-Gardens-CEO-Finance-${r.options.start}-to-${r.options.end}${r.sample ? "-SAMPLE" : ""}.pdf`;
