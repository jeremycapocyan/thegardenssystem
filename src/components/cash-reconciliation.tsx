"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useWorkspace } from "./workspace-provider";
import { canManage } from "@/lib/access";
import {
  ACCOUNTS,
  cashSummary,
  signedMoney,
  type CashData,
  type CashAccount,
} from "@/lib/balances";
import { financeFetch } from "@/lib/finance-client";
import { displayDate, money, todayInManila, csv } from "@/lib/finance";
type Position = {
  available: boolean;
  ledger_cents?: number;
  fingerprint?: string;
};
interface Check {
  id: string;
  account: CashAccount;
  as_of: string;
  observed_cents: number;
  ledger_cents: number;
  fingerprint: string;
  reference: string;
  current: Position;
}
export function CashReconciliation({ data }: { data: CashData }) {
  const ws = useWorkspace(),
    admin = canManage(ws.profile, "finance"),
    demo = ws.mode === "demo";
  const [checks, setChecks] = useState<Check[]>([]),
    [latest, setLatest] = useState<string | null>(null),
    [missing, setMissing] = useState(0),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const [account, setAccount] = useState<CashAccount>("cash"),
    [date, setDate] = useState(todayInManila()),
    [observed, setObserved] = useState(""),
    [reference, setReference] = useState(""),
    [position, setPosition] = useState<Position | null>(null),
    [busy, setBusy] = useState(false);
  const running = useRef(false),
    key = useRef(crypto.randomUUID());
  const load = useCallback(async () => {
    if (!admin) return;
    try {
      if (demo) {
        setMissing(
          data.finance.expenses.filter((e) => !e.reference.trim()).length +
            data.finance.payouts.filter((p) => !p.reference.trim()).length,
        );
        return;
      }
      const b = await (
        await financeFetch("/api/refunds/reconciliation/")
      ).json();
      setChecks(b.checks);
      setLatest(b.latest_onda_end);
      setMissing(b.missing_references);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Unable to load closing checks.",
      );
    }
  }, [admin, demo, data]);
  useEffect(() => {
    void load();
  }, [load]);
  function changed() {
    setPosition(null);
    setNotice("");
    setError("");
    key.current = crypto.randomUUID();
  }
  async function compare() {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    try {
      if (demo) {
        const b = cashSummary(data, date);
        setPosition(
          b.available
            ? {
                available: true,
                ledger_cents: b.balances[account],
                fingerprint: "sample",
              }
            : { available: false },
        );
      } else
        setPosition(
          await (
            await financeFetch(
              `/api/refunds/reconciliation/?account=${account}&date=${date}`,
            )
          ).json(),
        );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to compare.");
    } finally {
      setBusy(false);
      running.current = false;
    }
  }
  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!position?.available || running.current || demo) return;
    running.current = true;
    setBusy(true);
    setError("");
    try {
      await financeFetch("/api/refunds/reconciliation/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: key.current,
          account,
          as_of: date,
          observed_cents: signedMoney(observed),
          reference,
          fingerprint: position.fingerprint,
        }),
      });
      setNotice("Closing check saved. No account funds were changed.");
      key.current = crypto.randomUUID();
      await load();
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Unable to save. Retry the same check.",
      );
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  let actual: number | null = null;
  try {
    if (observed.trim()) actual = signedMoney(observed);
  } catch {}
  const activity = [
    ...data.finance.income.map((i) => i.business_date),
    ...data.finance.expenses.map((e) => e.paid_on),
  ]
    .sort()
    .at(-1);
  if (!admin) return null;
  function download() {
    const rows: (string | number)[][] = [
      [
        "Account",
        "Closing date",
        "Recorded ledger PHP",
        "Observed PHP",
        "Variance PHP",
        "Status",
        "Reference",
      ],
      ...checks.map((c) => [
        c.account,
        c.as_of,
        c.ledger_cents / 100,
        c.observed_cents / 100,
        (c.observed_cents - c.ledger_cents) / 100,
        c.current.fingerprint !== c.fingerprint
          ? "Source changed"
          : c.observed_cents === c.ledger_cents
            ? "Matched"
            : "Variance",
        c.reference,
      ]),
    ];
    const url = URL.createObjectURL(
      new Blob([csv(rows)], { type: "text/csv;charset=utf-8" }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = "The-Gardens-Closing-Checks.csv";
    a.click();
    URL.revokeObjectURL(url);
  }
  return (
    <section
      className="panel refund-module"
      aria-label="Account reconciliation"
    >
      <div>
        <span className="eyebrow">CLOSING CHECK</span>
        <h2>Compare the tracker with actual funds.</h2>
        <p>
          Count cash or check the closing Bank / Onda withdrawable balance for
          the same date. Saving a comparison does not move money or force a
          balance to equal profit.
        </p>
      </div>
      <p className="setup-note">
        Latest recorded activity:{" "}
        {activity ? displayDate(activity) : "No records"}. Latest confirmed Onda
        report through:{" "}
        {latest
          ? displayDate(latest)
          : demo
            ? "Sample workspace"
            : "No confirmed report"}
        .
        {missing > 0 && (
          <>
            {" "}
            <b>{missing} payment record(s) lack external references.</b> Review
            them in Expenses or Owner payouts; retain a receipt or a note
            explaining when no external reference exists.
          </>
        )}
      </p>
      {error && (
        <p className="error-box" role="alert">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      <form onSubmit={(e) => void save(e)}>
        <fieldset disabled={busy} style={{ border: 0, padding: 0 }}>
          <div className="refund-grid">
            <label className="field">
              <span>Account to compare</span>
              <select
                value={account}
                onChange={(e) => {
                  setAccount(e.target.value as CashAccount);
                  changed();
                }}
              >
                {Object.entries(ACCOUNTS).map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Closing date · end of day Manila</span>
              <input
                type="date"
                value={date}
                max={todayInManila()}
                required
                onChange={(e) => {
                  setDate(e.target.value);
                  changed();
                }}
              />
            </label>
            <label className="field">
              <span>Actual counted / statement balance (₱)</span>
              <input
                inputMode="decimal"
                value={observed}
                required
                placeholder="0.00"
                onChange={(e) => {
                  setObserved(e.target.value);
                  key.current = crypto.randomUUID();
                }}
              />
            </label>
            <label className="field">
              <span>Statement / cash-count reference and note</span>
              <input
                required
                maxLength={300}
                value={reference}
                onChange={(e) => {
                  setReference(e.target.value);
                  key.current = crypto.randomUUID();
                }}
                placeholder="Example: Bank closing statement, Dec 3"
              />
            </label>
          </div>
          <button
            className="button secondary"
            type="button"
            onClick={() => void compare()}
          >
            Compare balances
          </button>
          {position && !position.available && (
            <p className="error-box">
              Account tracking is unavailable before the opening date.
            </p>
          )}
          {position?.available && (
            <div className="setup-note">
              <p>
                Tracker: <b>{money(position.ledger_cents!)}</b> · Actual:{" "}
                <b>{actual === null ? "Enter an amount" : money(actual)}</b> ·
                Difference:{" "}
                <b>
                  {actual === null
                    ? "—"
                    : money(actual - position.ledger_cents!)}
                </b>
              </p>
              <p>
                A difference needs investigation; it is not automatically an
                expense or a correction.
              </p>
              <button
                type="submit"
                className="button primary"
                disabled={busy || actual === null || demo}
              >
                Save closing check
              </button>
              {demo && (
                <p>Read-only sample. Sign in to save a real closing check.</p>
              )}
            </div>
          )}
        </fieldset>
      </form>
      {checks.length > 0 && (
        <button className="button secondary" onClick={download}>
          Export closing checks CSV
        </button>
      )}
      {checks.length > 0 && (
        <div className="table-scroll">
          <table>
            <caption>
              Saved closing checks · backdated changes require review
            </caption>
            <thead>
              <tr>
                <th>Date / account</th>
                <th>Recorded tracker / actual</th>
                <th>Difference</th>
                <th>Review status</th>
                <th>Reference</th>
              </tr>
            </thead>
            <tbody>
              {checks.map((c) => (
                <tr key={c.id}>
                  <td>
                    {displayDate(c.as_of)}
                    <small>{ACCOUNTS[c.account]}</small>
                  </td>
                  <td>
                    {money(c.ledger_cents)} / {money(c.observed_cents)}
                  </td>
                  <td>{money(c.observed_cents - c.ledger_cents)}</td>
                  <td>
                    {c.current.fingerprint !== c.fingerprint
                      ? "Records changed · compare again"
                      : c.observed_cents === c.ledger_cents
                        ? "Matched"
                        : "Investigate variance"}
                  </td>
                  <td>{c.reference}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
