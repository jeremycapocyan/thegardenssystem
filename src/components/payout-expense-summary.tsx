import { money } from "@/lib/finance";
import { payoutExpenseTotal, type DistributionBasis } from "@/lib/distribution";
export function PayoutExpenseSummary({
  recordedExpenses,
  distribution,
}: {
  recordedExpenses: number;
  distribution: DistributionBasis;
}) {
  return (
    <section
      className="panel payout-reconciliation"
      aria-label="Payout basis reconciliation"
    >
      <h2>How the payout amount is calculated</h2>
      <dl className="payment-breakdown">
        <div>
          <dt>Recorded business payments</dt>
          <dd>{money(recordedExpenses)}</dd>
        </div>
        <div>
          <dt>Less partner-funded purchases</dt>
          <dd>{money(distribution.funded_purchases_cents)}</dd>
        </div>
        <div>
          <dt>Add costs repaid to partners</dt>
          <dd>{money(distribution.reimbursed_cost_cents)}</dd>
        </div>
        <div>
          <dt>Expenses counted for payouts</dt>
          <dd>{money(payoutExpenseTotal(recordedExpenses, distribution))}</dd>
        </div>
        <div>
          <dt>Income available for payouts</dt>
          <dd>{money(distribution.payout_basis_cents)}</dd>
        </div>
        <div>
          <dt>Recorded operating result</dt>
          <dd>{money(distribution.operating_result_cents)}</dd>
        </div>
      </dl>
      <p>
        The payment log includes supplier purchases. The linked partner-funded
        portion counts for owner payouts as Gardens repays the partner. Cash
        balances follow the actual payments. Returns of unused advances (
        {money(distribution.unused_return_cents)}) do not count as payout costs.
      </p>
    </section>
  );
}
