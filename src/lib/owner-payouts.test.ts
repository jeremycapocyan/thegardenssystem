import test from "node:test";
import assert from "node:assert/strict";
import { EMPTY_DATA, type Dataset } from "./types";
import { emptyPartners, previewPartnerSettlement } from "./partners";
import { cumulativeOwnerBalances, ownerPaymentPlan } from "./owner-payouts";
import { roiSummary } from "./roi";
function fixture() {
  const d: Dataset = {
    ...structuredClone(EMPTY_DATA),
    partners: emptyPartners(),
  };
  d.income = [
    {
      id: "jan",
      business_date: "2020-01-01",
      category_id: "c",
      amount_cents: 2500000,
      notes: "",
    },
    {
      id: "feb",
      business_date: "2020-02-01",
      category_id: "c",
      amount_cents: 2000000,
      notes: "",
    },
  ];
  for (const month of ["2020-01-01", "2020-02-01"]) {
    const p = previewPartnerSettlement(d, month, "2020-03-01");
    d.partners!.settlements.push({
      id: month,
      month,
      net_cents: p.net_cents,
      profit_hash: p.profit_hash,
      snapshot: p,
      confirmed_at: "2020-03-01T00:00:00Z",
      reversed_at: null,
    });
  }
  return d;
}
test("owner arrears accumulate once and payments settle the oldest confirmed month first", () => {
  const d = fixture(),
    plan = ownerPaymentPlan(
      d,
      "Genesis",
      "2020-02-01",
      "2020-03-01",
      1200000,
      "2020-03-01",
    );
  assert.deepEqual(plan.allocations, [
    { month: "2020-01-01", amount_cents: 1000000 },
    { month: "2020-02-01", amount_cents: 200000 },
  ]);
  assert.deepEqual(plan.blockers, []);
  d.payouts = plan.allocations.map((a, i) => ({
    id: String(i),
    owner: "Genesis",
    paid_on: "2020-03-01",
    settlement_month: a.month,
    amount_cents: a.amount_cents,
    reference: "",
    notes: "",
    owner_payment_id: "payment",
  }));
  const b = cumulativeOwnerBalances(d, "2020-02-01", "2020-03-01")[0];
  assert.equal(b.previous_unpaid, 0);
  assert.equal(b.selected_unpaid, 600000);
  assert.equal(b.confirmed_unpaid, 600000);
  assert.equal(
    cumulativeOwnerBalances(d, "2020-02-01", "2020-02-28")[0].confirmed_unpaid,
    1800000,
  );
  // Backdating does not make already-recorded payments available to pay twice.
  assert(
    ownerPaymentPlan(
      d,
      "Genesis",
      "2020-02-01",
      "2020-02-29",
      700000,
      "2020-03-01",
    ).blockers.length,
  );
  assert.equal(
    ownerPaymentPlan(
      d,
      "Genesis",
      "2020-02-01",
      "2020-03-01",
      1800000,
      "2020-03-01",
      "payment",
    ).available_cents,
    1800000,
  );
});
test("estimates, source changes, overpayments and losses never silently clear arrears", () => {
  const d = fixture();
  d.partners!.settlements = d.partners!.settlements.slice(0, 1);
  assert.match(
    ownerPaymentPlan(
      d,
      "Genesis",
      "2020-02-01",
      "2020-03-01",
      100,
      "2020-03-01",
    ).blockers.join(" "),
    /Confirm/,
  );
  d.income[0].amount_cents++;
  assert.match(
    ownerPaymentPlan(
      d,
      "Genesis",
      "2020-02-01",
      "2020-03-01",
      100,
      "2020-03-01",
    ).blockers.join(" "),
    /Review/,
  );
  d.income[0].amount_cents--;
  d.income[1].amount_cents = -2000000;
  assert.equal(
    cumulativeOwnerBalances(d, "2020-02-01", "2020-03-01")[0].total_unpaid,
    1000000,
  );
  d.payouts.push({
    id: "old",
    owner: "Genesis",
    settlement_month: "2020-01-01",
    paid_on: "2020-02-01",
    amount_cents: 1000001,
    notes: "",
    reference: "",
  });
  assert.equal(
    cumulativeOwnerBalances(d, "2020-02-01", "2020-03-01")[0].overpaid,
    1,
  );
  assert.match(
    ownerPaymentPlan(
      d,
      "Genesis",
      "2020-02-01",
      "2020-03-01",
      100,
      "2020-03-01",
    ).blockers.join(" "),
    /overpayments/,
  );
});
test("confirmed debts to Gardens reduce only monthly entitlement and cannot be counted as returned capital", () => {
  const d = fixture();
  d.partners!.settlements[0].snapshot.owners[0].withheld = 300000;
  const p = ownerPaymentPlan(
    d,
    "Genesis",
    "2020-02-01",
    "2020-03-01",
    1200000,
    "2020-03-01",
  );
  assert.deepEqual(p.allocations, [
    { month: "2020-01-01", amount_cents: 700000 },
    { month: "2020-02-01", amount_cents: 500000 },
  ]);
  assert.equal(p.available_cents, 1500000);
  assert.equal(
    cumulativeOwnerBalances(d, "2020-02-01", "2020-03-01")[0].confirmed_unpaid,
    1500000,
  );
});

test("capital recovery uses actual payouts, is capped per owner and retains contribution records", () => {
  const d = fixture(),
    capital = {
      capital: [
        {
          id: "g",
          owner: "Genesis" as const,
          invested_on: "2020-01-01",
          amount_cents: 1000000,
          reference: "",
          notes: "",
        },
        {
          id: "k",
          owner: "Ken" as const,
          invested_on: "2020-01-01",
          amount_cents: 1000000,
          reference: "",
          notes: "",
        },
      ],
      exclusions: [],
    };
  assert.equal(roiSummary(d, capital, "2020-03-01").capitalReturned, 0);
  d.payouts.push({
    id: "paid",
    owner: "Genesis",
    paid_on: "2020-03-01",
    settlement_month: "2020-01-01",
    amount_cents: 1200000,
    reference: "",
    notes: "",
  });
  const r = roiSummary(d, capital, "2020-03-01");
  assert.equal(r.capitalReturned, 1000000);
  assert.equal(r.ownerRemaining, 1000000);
  assert.equal(r.payoutSurplus, 200000);
  assert.equal(r.owners[0].percent, 100);
  assert.equal(r.ownerRecoveryPercent, 50);
  assert.equal(roiSummary(d, capital, "2020-02-29").capitalReturned, 0);
  assert.equal(capital.capital[0].amount_cents, 1000000);
  capital.capital.push({
    ...capital.capital[0],
    id: "more",
    invested_on: "2020-03-01",
    amount_cents: 500000,
  });
  assert.equal(
    roiSummary(d, capital, "2020-03-01").owners[0].remaining,
    300000,
  );
});
