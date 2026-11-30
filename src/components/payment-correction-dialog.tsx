"use client";
import { useEffect, useRef, useState } from "react";
import { X, LoaderCircle } from "lucide-react";
import { money, parseMoney, todayInManila, displayDate } from "@/lib/finance";
import { ACCOUNTS } from "@/lib/balances";
import type {
  PaymentCorrection,
  PaymentCorrectionPreview,
} from "@/lib/staff-payment-correction";
export function PaymentCorrectionDialog({
  paymentId,
  initialAction,
  onClose,
  onPreview,
  onSave,
}: {
  paymentId: string;
  initialAction: "edit" | "void";
  onClose: () => void;
  onPreview: () => Promise<PaymentCorrectionPreview>;
  onSave: (
    action: "edit" | "void",
    payload: PaymentCorrection,
    fingerprint: string,
  ) => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null),
    working = useRef(false);
  const [preview, setPreview] = useState<PaymentCorrectionPreview | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [action, setAction] = useState(initialAction);
  const [amount, setAmount] = useState(""),
    [date, setDate] = useState(""),
    [account, setAccount] = useState(""),
    [reference, setReference] = useState(""),
    [reason, setReason] = useState("");
  async function load() {
    setBusy(true);
    setError("");
    try {
      const p = await onPreview();
      setPreview(p);
      setAmount((p.amount_cents / 100).toFixed(2));
      setDate(p.paid_on);
      setReference(p.reference);
      setAccount(
        p.current_account ||
          (p.assignments.length === 1 && p.assignments[0].account !== "booking"
            ? p.assignments[0].account
            : ""),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to load payment.");
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    dialog.current?.showModal();
    void load();
    return () => dialog.current?.close();
  }, [paymentId]);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    if (!preview || working.current) return;
    working.current = true;
    setBusy(true);
    setError("");
    try {
      await onSave(
        action,
        {
          amount_cents:
            action === "edit" ? parseMoney(amount) : preview.amount_cents,
          paid_on: String(form.get("paid_on") || date),
          account: account as "cash" | "bank",
          reference,
          reason: reason.trim(),
        },
        preview.fingerprint,
      );
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to correct payment.");
    } finally {
      setBusy(false);
      working.current = false;
    }
  }
  return (
    <dialog
      ref={dialog}
      className="record-dialog team-dialog payment-correction-dialog"
      aria-labelledby="payment-correction-title"
      onCancel={(e) => {
        if (busy) e.preventDefault();
        else onClose();
      }}
    >
      <div className="dialog-heading">
        <div>
          <span className="eyebrow">THE GARDENS · PAYMENT CORRECTION</span>
          <h2 id="payment-correction-title">
            {action === "edit"
              ? "Edit recorded payment"
              : "Remove recorded payment"}
          </h2>
        </div>
        <button
          className="icon-button"
          disabled={busy}
          onClick={onClose}
          aria-label="Close payment correction"
        >
          <X size={20} />
        </button>
      </div>
      <form onSubmit={submit}>
        <div className="form-grid">
          {preview && (
            <>
              <div className="field wide">
                <strong>
                  {preview.kind === "salary"
                    ? "Salary payment"
                    : "Salary advance"}{" "}
                  · {money(preview.amount_cents)} ·{" "}
                  {displayDate(preview.paid_on)}
                </strong>
                <small>
                  Current assignments:{" "}
                  {preview.assignments.length
                    ? preview.assignments
                        .map(
                          (a) =>
                            `${ACCOUNTS[a.account]} ${money(a.amount_cents)} (${displayDate(a.posted_on)})`,
                        )
                        .join("; ")
                    : "Not assigned"}
                </small>
              </div>
              <label className="field wide">
                <span>Correction</span>
                <select
                  value={action}
                  onChange={(e) => setAction(e.target.value as "edit" | "void")}
                  disabled={busy}
                >
                  <option value="edit">Edit payment details</option>
                  <option value="void">Remove incorrect payment</option>
                </select>
              </label>
              {action === "edit" ? (
                <>
                  <label className="field">
                    <span>Payment date</span>
                    <input
                      type="date"
                      name="paid_on"
                      required
                      max={todayInManila()}
                      key={preview.fingerprint}
                      defaultValue={preview.paid_on}
                      disabled={busy || preview.recovered_cents > 0}
                      onChange={(e) => setDate(e.target.value)}
                      onInput={(e) => setDate(e.currentTarget.value)}
                    />
                  </label>
                  <label className="field">
                    <span>Amount (₱)</span>
                    <input
                      required
                      inputMode="decimal"
                      value={amount}
                      disabled={busy || preview.recovered_cents > 0}
                      onChange={(e) => setAmount(e.target.value)}
                    />
                    <small>Maximum {money(preview.maximum_cents)}</small>
                  </label>
                  <label className="field">
                    <span>Paid from</span>
                    <select
                      required
                      value={account}
                      disabled={busy}
                      onChange={(e) => setAccount(e.target.value)}
                    >
                      <option value="" disabled>
                        Choose payment account
                      </option>
                      <option value="cash">Cash on hand</option>
                      <option value="bank">Bank</option>
                    </select>
                  </label>
                  <label className="field">
                    <span>Receipt / transfer reference</span>
                    <input
                      maxLength={120}
                      value={reference}
                      disabled={busy}
                      onChange={(e) => setReference(e.target.value)}
                    />
                  </label>
                  <p className="staff-info wide">
                    The existing payment and Wages expense will update together.{" "}
                    {preview.opening_date && date < preview.opening_date
                      ? "This date is before opening balances, so no account deduction is posted."
                      : `The full payment will be assigned to the selected account on ${date === preview.paid_on ? preview.posting_date : date}.`}{" "}
                    No additional expense is created. Existing PDF versions stay
                    unchanged.
                  </p>
                </>
              ) : (
                <p className="staff-info wide">
                  Removes this incorrect payment from the active payment history
                  and Expenses, reverses its account assignments, and restores
                  the unpaid salary or unreleased advance amount. The original
                  payment and correction reason remain in the audit history.
                  This does not send or retrieve money from a bank.
                </p>
              )}
              {action === "void" && !preview.post_to_balances && (
                <p className="staff-info wide">
                  No account deduction is posted for this payment in the tracked
                  range. Removing it leaves opening balances unchanged.
                </p>
              )}
              {preview.recovered_cents > 0 && (
                <p className="error-box wide">
                  This advance has {money(preview.recovered_cents)} recovered in
                  finalized payroll. Only its account or reference can be
                  corrected; removal and amount/date changes are blocked.
                </p>
              )}
              <label className="field wide">
                <span>Correction reason</span>
                <textarea
                  required
                  minLength={3}
                  maxLength={1000}
                  rows={3}
                  value={reason}
                  disabled={busy}
                  onChange={(e) => setReason(e.target.value)}
                />
              </label>
            </>
          )}
        </div>
        {error && (
          <div className="error-box" role="alert">
            {error}
          </div>
        )}
        <div className="dialog-footer">
          <button
            type="button"
            className="button secondary"
            disabled={busy}
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            type="button"
            className="button secondary"
            disabled={busy}
            onClick={() => void load()}
          >
            Refresh payment
          </button>
          <button
            className="button primary"
            disabled={
              busy ||
              !preview ||
              (action === "void" && preview.recovered_cents > 0)
            }
          >
            {busy && <LoaderCircle className="spin" size={16} />}{" "}
            {action === "edit" ? "Save correction" : "Remove payment"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
