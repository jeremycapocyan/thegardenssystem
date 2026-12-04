"use client";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useWorkspace } from "./workspace-provider";
import { getBackend, friendlyError } from "@/lib/backend";
import { canManage } from "@/lib/access";
import {
  money,
  displayMonth,
  displayDate,
  parseMoney,
  todayInManila,
  monthStart,
} from "@/lib/finance";
import { OWNERS, type Owner } from "@/lib/types";
import {
  cumulativeOwnerBalances,
  ownerPaymentPlan,
  type OwnerCumulativeBalance,
  type OwnerPayment,
  type OwnerPaymentPreview,
} from "@/lib/owner-payouts";
import type { CashData } from "@/lib/balances";
import { useRoi } from "./use-roi";
import { roiSummary } from "@/lib/roi";

export function OwnerCapitalReturned({ asOf }: { asOf: string }) {
  const ws = useWorkspace(),
    roi = useRoi();
  const report = roiSummary(ws.data, roi.data, asOf);
  return (
    <section className="panel" aria-label="Capital returned to partners">
      <div className="panel-heading">
        <div>
          <h2>Capital returned to partners</h2>
          <p>
            Actual owner payouts through {displayDate(asOf)}. Unpaid shares and
            repayments of partner loans do not count as returned capital.
          </p>
        </div>
      </div>
      {roi.error ? (
        <p className="error-box">{roi.error}</p>
      ) : roi.loading ? (
        <p className="staff-info">Loading capital…</p>
      ) : (
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>Partner</th>
                <th>Capital contributed</th>
                <th>Actual payouts received</th>
                <th>Capital recovered</th>
                <th>Still to recover</th>
                <th>Payouts beyond capital</th>
              </tr>
            </thead>
            <tbody>
              {report.owners.map((o) => (
                <tr key={o.owner}>
                  <td>{o.owner}</td>
                  <td>{money(o.contribution)}</td>
                  <td>{money(o.paid)}</td>
                  <td>
                    {money(o.recovered)} ·{" "}
                    {o.contribution
                      ? `${Math.min(100, (o.paid / o.contribution) * 100).toFixed(1)}%`
                      : "—"}
                  </td>
                  <td>{money(o.remaining)}</td>
                  <td>{money(o.surplus)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="staff-info">
        This tracks recovery of invested money through payouts. Original
        contributions and ownership stay unchanged. “Partners repay Gardens”
        below tracks a separate debt.
      </p>
    </section>
  );
}

export function OwnerPayoutsPanel({
  month,
  asOf,
  openRequest,
}: {
  month: string;
  asOf: string;
  openRequest: number;
}) {
  const ws = useWorkspace(),
    admin = canManage(ws.profile, "finance");
  const [balances, setBalances] = useState<OwnerCumulativeBalance[]>([]),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(false);
  const [editor, setEditor] = useState<{
    action: "create" | "edit" | "void";
    payment?: OwnerPayment;
  } | null>(null);
  useEffect(() => {
    if (openRequest) setEditor({ action: "create" });
  }, [openRequest]);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    const load = async () => {
      if (ws.mode === "demo")
        return cumulativeOwnerBalances(ws.data, month, asOf);
      const r = await getBackend()!.rpc("garden_owner_balances", {
        p_month: month,
        p_asof: asOf,
      });
      if (r.error) throw Error(friendlyError(r.error));
      return r.data as OwnerCumulativeBalance[];
    };
    void load()
      .then((rows) => {
        if (active) setBalances(rows);
      })
      .catch((e) => {
        if (active) setError(e.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [ws.data, ws.mode, month, asOf, ws.syncedAt]);
  const payments = (ws.data.owner_payments || [])
    .filter((p) => p.through_month <= month)
    .slice()
    .sort(
      (a, b) => b.paid_on.localeCompare(a.paid_on) || a.id.localeCompare(b.id),
    );
  return (
    <>
      <div className="section-heading">
        <div>
          <h2>Accumulated owner balances</h2>
          <p>
            Through {displayMonth(month)} · payments through {displayDate(asOf)}
            . Unpaid months carry forward without interest. Confirm each
            completed month using “Review monthly settlement” below before
            paying its shares.
          </p>
        </div>
        {admin && (
          <button
            className="button primary"
            onClick={() => setEditor({ action: "create" })}
          >
            Pay accumulated balance
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className="error-box">
          {error}
        </p>
      )}
      {loading ? (
        <p className="staff-info">Loading accumulated balances…</p>
      ) : (
        !error && (
          <div className="settlement-grid">
            {balances.map((b, i) => (
              <section className="settlement-card" key={b.owner}>
                <div className="settlement-owner">
                  <span className={`owner-avatar owner-${i}`}>
                    {b.owner[0]}
                  </span>
                  <h2>{b.owner}</h2>
                </div>
                <div className="settlement-amount">
                  <span>Confirmed still owed</span>
                  <strong>{money(b.confirmed_unpaid)}</strong>
                </div>
                <div className="settlement-detail">
                  <span>
                    Earlier months unpaid
                    <strong>{money(b.previous_unpaid)}</strong>
                  </span>
                  <span>
                    {displayMonth(month)} unpaid
                    <strong>{money(b.selected_unpaid)}</strong>
                  </span>
                </div>
                <p className="staff-info">
                  Unconfirmed estimates: {money(b.estimated_unpaid)}. Total
                  unpaid including estimates:{" "}
                  <strong>{money(b.total_unpaid)}</strong>. Confirmed amounts
                  above exclude estimates.
                </p>
                {b.overpaid > 0 && (
                  <p className="error-box">
                    Overpaid by {money(b.overpaid)}. Review the original monthly
                    payments before paying again.
                  </p>
                )}
                {b.months.some((m) => m.needs_review) && (
                  <p className="error-box">
                    A confirmed month changed. Review and reverse/reconfirm the
                    affected settlement before payment.
                  </p>
                )}
                <details>
                  <summary>Monthly breakdown</summary>
                  <div className="table-scroll">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Month</th>
                          <th>Gross share</th>
                          <th>Withheld · repay Gardens</th>
                          <th>Paid</th>
                          <th>Unpaid / overpaid</th>
                          <th>Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {b.months
                          .filter((r) => r.entitlement || r.paid || r.withheld)
                          .map((r) => (
                            <tr key={r.month}>
                              <td>{displayMonth(r.month)}</td>
                              <td>{money(r.entitlement)}</td>
                              <td>{money(r.withheld)}</td>
                              <td>{money(r.paid)}</td>
                              <td>{money(r.balance)}</td>
                              <td>
                                {r.needs_review
                                  ? "Review required"
                                  : r.confirmed
                                    ? "Confirmed"
                                    : "Estimate · confirm before paying"}
                              </td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </div>
                </details>
              </section>
            ))}
          </div>
        )
      )}
      <OwnerCapitalReturned asOf={asOf} />
      <section className="panel" id="owner-payment-history">
        <div className="panel-heading">
          <div>
            <h2>Combined payment history</h2>
            <p>
              Each payment is recorded once and allocated oldest month first.
              Monthly allocations appear below.
            </p>
          </div>
        </div>
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>Paid on</th>
                <th>Partner</th>
                <th>Account / reference</th>
                <th>Amount</th>
                <th>Months settled</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {payments.map((p) => (
                <tr key={p.id}>
                  <td>{displayDate(p.paid_on)}</td>
                  <td>{p.owner}</td>
                  <td>
                    {p.account === "cash" ? "Cash on hand" : "Bank"}
                    <small className="staff-block">{p.reference || "—"}</small>
                  </td>
                  <td>
                    {money(p.amount_cents)}
                    {p.voided_at && (
                      <strong className="staff-block">
                        Removed · cash reversed
                      </strong>
                    )}
                  </td>
                  <td>
                    {ws.data.payouts
                      .filter((r) => r.owner_payment_id === p.id)
                      .map((r) => (
                        <small className="staff-block" key={r.id}>
                          {displayMonth(r.settlement_month)} ·{" "}
                          {money(r.amount_cents)}
                        </small>
                      ))}
                  </td>
                  <td>
                    {admin && !p.voided_at && (
                      <div className="staff-actions">
                        <button
                          className="text-button"
                          onClick={() =>
                            setEditor({ action: "edit", payment: p })
                          }
                        >
                          Edit
                        </button>
                        <button
                          className="text-button"
                          onClick={() =>
                            setEditor({ action: "void", payment: p })
                          }
                        >
                          Remove
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!payments.length && (
          <p className="staff-info">
            No combined payments recorded. Existing monthly payouts remain in
            the allocation history.
          </p>
        )}
      </section>
      {editor && (
        <OwnerPaymentDialog
          key={editor.payment?.id || "new"}
          action={editor.action}
          payment={editor.payment}
          month={month}
          onClose={() => setEditor(null)}
        />
      )}
    </>
  );
}

function OwnerPaymentDialog({
  action,
  payment,
  month,
  onClose,
}: {
  action: "create" | "edit" | "void";
  payment?: OwnerPayment;
  month: string;
  onClose: () => void;
}) {
  const ws = useWorkspace(),
    ref = useRef<HTMLDialogElement>(null),
    [id] = useState(() => payment?.id || crypto.randomUUID()),
    [retry, setRetry] = useState(() => crypto.randomUUID());
  const [owner, setOwner] = useState<Owner>(payment?.owner || "Genesis"),
    [through, setThrough] = useState(payment?.through_month || month),
    [date, setDate] = useState(payment?.paid_on || todayInManila()),
    [amount, setAmount] = useState(
      payment ? (payment.amount_cents / 100).toFixed(2) : "",
    ),
    [account, setAccount] = useState(payment?.account || "cash"),
    [reference, setReference] = useState(payment?.reference || ""),
    [notes, setNotes] = useState(payment?.notes || ""),
    [reason, setReason] = useState("");
  const [preview, setPreview] = useState<OwnerPaymentPreview | null>(null),
    [error, setError] = useState(""),
    [pending, setPending] = useState(false);
  const reviewed = useRef<Record<string, unknown> | null>(null);
  useEffect(() => {
    ref.current?.showModal();
    return () => ref.current?.close();
  }, []);
  useEffect(() => {
    setPreview(null);
    reviewed.current = null;
  }, [owner, through, date, amount, account, reference, notes, reason]);
  function payload() {
    return {
      owner,
      through_month: through,
      paid_on: date,
      amount_cents:
        action === "void" ? payment!.amount_cents : parseMoney(amount),
      account,
      reference,
      notes,
      reason,
    };
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    setPending(true);
    setError("");
    try {
      if (!canManage(ws.profile, "finance"))
        throw Error("Finance management permission required.");
      if (action !== "create" && reason.trim().length < 3)
        throw Error("Enter a correction reason.");
      if (!preview) {
        const p = payload();
        let result: OwnerPaymentPreview;
        if (ws.mode === "demo") {
          const opening = JSON.parse(
            localStorage.getItem("gardens.balances.sample.v1") || "null",
          )?.settings?.start_date;
          if (
            action !== "void" &&
            (!opening || date < opening || date > todayInManila())
          )
            throw Error(
              "Use a payment date on or after opening balances and not in the future.",
            );
          result = {
            fingerprint: JSON.stringify(ws.data),
            ...(action === "void"
              ? { allocations: [], blockers: [], available_cents: 0 }
              : ownerPaymentPlan(
                  ws.data,
                  owner,
                  through,
                  date,
                  Number(p.amount_cents),
                  todayInManila(),
                  payment?.id,
                )),
          };
        } else {
          const r = await getBackend()!.rpc("garden_owner_payment_preview", {
            p_action: action,
            p_id: id,
            p_payload: p,
          });
          if (r.error) throw Error(friendlyError(r.error));
          result = r.data;
        }
        setRetry(crypto.randomUUID());
        reviewed.current = p;
        setPreview(result);
        return;
      }
      if (!reviewed.current) throw Error("Review the payment again.");
      if (ws.mode === "demo") {
        if (preview.fingerprint !== JSON.stringify(ws.data))
          throw Error("Records changed. Review the payment again.");
        if (preview.blockers.length) throw Error(preview.blockers.join(" "));
        const p = reviewed.current,
          next = structuredClone(ws.data),
          balances = JSON.parse(
            localStorage.getItem("gardens.balances.sample.v1") || "null",
          ) as Omit<CashData, "finance">;
        if (!balances?.settings) throw Error("Set opening balances first.");
        const oldIds = new Set(
          next.payouts
            .filter((r) => r.owner_payment_id === id)
            .map((r) => r.id),
        );
        next.payouts = next.payouts.filter((r) => !oldIds.has(r.id));
        balances.allocations = balances.allocations.filter(
          (r) => !r.payout_id || !oldIds.has(r.payout_id),
        );
        next.owner_payments = (next.owner_payments || [])
          .filter((r) => r.id !== id)
          .concat({
            id,
            owner,
            through_month: through,
            paid_on: date,
            amount_cents: Number(p.amount_cents),
            account: account as "cash" | "bank",
            reference,
            notes,
            version: (payment?.version || 0) + 1,
            voided_at: action === "void" ? new Date().toISOString() : null,
          });
        if (action !== "void")
          for (const a of preview.allocations) {
            const pid = crypto.randomUUID();
            next.payouts.push({
              id: pid,
              owner,
              paid_on: date,
              settlement_month: a.month,
              amount_cents: a.amount_cents,
              reference,
              notes,
              owner_payment_id: id,
            });
            balances.allocations.push({
              id: crypto.randomUUID(),
              payout_id: pid,
              income_id: null,
              expense_id: null,
              account: account as "cash" | "bank",
              amount_cents: a.amount_cents,
              posted_on: date,
            });
          }
        localStorage.setItem(
          "gardens.balances.sample.v1",
          JSON.stringify(balances),
        );
        ws.commitDemoFinance(next);
      } else {
        const r = await getBackend()!.rpc("garden_owner_payment_command", {
          p_action: action,
          p_id: id,
          p_retry: retry,
          p_payload: reviewed.current,
          p_expected: preview.fingerprint,
        });
        if (r.error) throw Error(friendlyError(r.error));
        await ws.refresh();
      }
      ws.setAsOf((previous) => (previous < date ? date : previous));
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to save payment.");
    } finally {
      setPending(false);
    }
  }
  return (
    <dialog
      ref={ref}
      className="record-dialog team-dialog"
      aria-labelledby="owner-payment-title"
      onCancel={() => {
        if (!pending) onClose();
      }}
    >
      <div className="dialog-heading">
        <h2 id="owner-payment-title">
          {action === "void"
            ? "Remove combined payment"
            : action === "edit"
              ? "Correct combined payment"
              : "Pay accumulated owner balance"}
        </h2>
        <button
          className="icon-button"
          aria-label="Close payment"
          disabled={pending}
          onClick={onClose}
        >
          ×
        </button>
      </div>
      <form onSubmit={submit}>
        <div className="form-grid">
          <label className="field">
            <span>Partner</span>
            <select
              value={owner}
              disabled={!!payment || !!preview}
              onChange={(e) => setOwner(e.target.value as Owner)}
            >
              {OWNERS.map((o) => (
                <option key={o}>{o}</option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Include months through</span>
            <input
              type="month"
              min="2000-01"
              max={todayInManila().slice(0, 7)}
              required
              value={through.slice(0, 7)}
              disabled={!!preview || action === "void"}
              onInput={(e) =>
                setThrough(
                  e.currentTarget.value ? e.currentTarget.value + "-01" : "",
                )
              }
              onChange={(e) =>
                setThrough(e.target.value ? e.target.value + "-01" : "")
              }
            />
          </label>
          <label className="field">
            <span>Actual payment date</span>
            <input
              type="date"
              required
              max={todayInManila()}
              value={date}
              onInput={(e) => setDate(e.currentTarget.value)}
              disabled={!!preview || action === "void"}
              onChange={(e) => setDate(e.target.value)}
            />
          </label>
          <label className="field">
            <span>Amount · ₱</span>
            <input
              required
              inputMode="decimal"
              value={amount}
              disabled={!!preview || action === "void"}
              onChange={(e) => setAmount(e.target.value)}
            />
          </label>
          <label className="field">
            <span>Paid from</span>
            <select
              value={account}
              disabled={!!preview || action === "void"}
              onChange={(e) => setAccount(e.target.value as "cash" | "bank")}
            >
              <option value="cash">Cash on hand</option>
              <option value="bank">Bank</option>
            </select>
          </label>
          <label className="field">
            <span>Reference</span>
            <input
              maxLength={120}
              value={reference}
              disabled={!!preview || action === "void"}
              onChange={(e) => setReference(e.target.value)}
            />
          </label>
          <label className="field wide">
            <span>Notes</span>
            <textarea
              maxLength={1000}
              value={notes}
              disabled={!!preview || action === "void"}
              onChange={(e) => setNotes(e.target.value)}
            />
          </label>
          {action !== "create" && (
            <label className="field wide">
              <span>Correction reason</span>
              <textarea
                required
                minLength={3}
                maxLength={1000}
                value={reason}
                disabled={!!preview}
                onChange={(e) => setReason(e.target.value)}
              />
            </label>
          )}
        </div>
        <p className="form-note">
          Confirmed months only, oldest unpaid month first. All recorded
          payments are reserved, including payments recorded after a backdated
          payment date. Owner payouts do not reduce business income.
        </p>
        {preview && (
          <section className="notice">
            <strong>
              {action === "void"
                ? "This reverses the entire payment and restores its unpaid monthly shares."
                : "Payment allocation"}
            </strong>
            {preview.allocations.map((a) => (
              <p key={a.month}>
                {displayMonth(a.month)}: {money(a.amount_cents)}
              </p>
            ))}
            {preview.blockers.map((b, i) => (
              <p className="negative" key={i}>
                {b}
              </p>
            ))}
            <button
              type="button"
              className="text-button"
              disabled={pending}
              onClick={() => setPreview(null)}
            >
              Back to edit
            </button>
          </section>
        )}
        {error && (
          <p className="error-box" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-footer">
          <button
            type="button"
            className="button secondary"
            disabled={pending}
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            className="button primary"
            disabled={pending || !!preview?.blockers.length}
          >
            {pending
              ? "Working…"
              : preview
                ? action === "void"
                  ? "Confirm removal"
                  : "Confirm payment"
                : "Review changes"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
