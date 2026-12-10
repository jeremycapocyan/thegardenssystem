"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useWorkspace } from "./workspace-provider";
import { financeFetch } from "@/lib/finance-client";
import { canManage } from "@/lib/access";
import {
  money,
  parseMoney,
  displayDate,
  todayInManila,
  csv,
} from "@/lib/finance";
import {
  manilaInstant,
  requestPaid,
  voucherBalance,
  type RefundRequest,
  type RefundWorkspace,
  type RefundPayment,
} from "@/lib/refunds";
import {
  Download,
  ExternalLink,
  RefreshCw,
  Copy,
  LoaderCircle,
} from "lucide-react";

function sampleRefunds(): RefundWorkspace {
  const base = {
    email: "sample@example.test",
    name: "Fictional Customer",
    phone: "09123456789",
    booking_reference: "BK-SAMPLE",
    service: "court" as const,
    court: "1",
    starts_at: "2026-12-03T08:00:00Z",
    ends_at: "2026-12-03T10:00:00Z",
    reason: "Rain" as const,
    explanation: "Fictional example only",
    amount_cents: 100000,
    mode: "bank" as const,
    bank_name: "Example Bank",
    account_name: "Fictional Customer",
    account_number: "1234567890",
    preferred_start: "",
    preferred_end: "",
  };
  const requests: RefundRequest[] = [
    {
      id: "11111111-1111-4111-8111-111111111101",
      code: "GR-SAMPLE-REFUND",
      submitted_at: "2026-12-03T02:00:00Z",
      data: { ...base, resolution: "refund" },
      version: 1,
      state: "pending",
      booking_key: null,
      category_id: null,
      approved_cents: 0,
      approved_at: null,
      note: "",
      receipt_path: "",
    },
    {
      id: "11111111-1111-4111-8111-111111111102",
      code: "GR-SAMPLE-VOUCHER",
      submitted_at: "2026-12-02T02:00:00Z",
      data: { ...base, resolution: "voucher", mode: "" },
      version: 2,
      state: "completed",
      booking_key: "BK-SAMPLE-CREDIT",
      category_id: null,
      approved_cents: 100000,
      approved_at: "2026-12-02T03:00:00Z",
      note: "Receipt verified",
      receipt_path: "",
    },
  ];
  return {
    requests,
    payments: [],
    vouchers: [
      {
        id: "v1",
        request_id: requests[1].id,
        code: "GV-SAMPLE",
        amount_cents: 100000,
        issued_at: "2026-12-02T03:00:00Z",
        voided_at: null,
        reason: "",
      },
    ],
    redemptions: [],
    summary: {
      paid_cents: 0,
      outstanding_refunds_cents: 0,
      voucher_credit_cents: 100000,
      pending_count: 1,
      overdue_count: 0,
    },
  };
}
const localTime = (value: string) =>
  value
    ? new Intl.DateTimeFormat("en-PH", {
        timeZone: "Asia/Manila",
        dateStyle: "medium",
        timeStyle: "short",
      }).format(new Date(value))
    : "—";
const inputTime = (value: string) =>
  value
    ? new Date(Date.parse(value) + 8 * 3600000).toISOString().slice(0, 16)
    : "";
export function RefundsPanel() {
  const ws = useWorkspace(),
    allowed = canManage(ws.profile, "finance"),
    demo = ws.mode === "demo";
  const [data, setData] = useState<RefundWorkspace | null>(null),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<string | null>(null),
    [filter, setFilter] = useState("all"),
    [kind, setKind] = useState("all"),
    [search, setSearch] = useState("");
  const [action, setAction] = useState(""),
    [editing, setEditing] = useState<RefundPayment | null>(null),
    [existing, setExisting] = useState(""),
    [bankVisible, setBankVisible] = useState(false),
    [receipt, setReceipt] = useState("");
  const commandId = useRef(crypto.randomUUID()),
    running = useRef(false),
    receiptUrl = useRef(""),
    receiptVersion = useRef(0);
  const load = useCallback(async () => {
    setLoading(true);
    try {
      if (demo) setData(sampleRefunds());
      else setData(await (await financeFetch("/api/refunds/")).json());
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to load requests.");
    } finally {
      setLoading(false);
    }
  }, [demo]);
  useEffect(() => {
    if (allowed) void load();
    else setLoading(false);
  }, [allowed, load]);
  useEffect(
    () => () => {
      if (receiptUrl.current) URL.revokeObjectURL(receiptUrl.current);
    },
    [],
  );
  function choose(id: string) {
    receiptVersion.current++;
    setSelected(id);
    setAction("");
    setEditing(null);
    setExisting("");
    setBankVisible(false);
    setError("");
    setNotice("");
    if (receiptUrl.current) URL.revokeObjectURL(receiptUrl.current);
    receiptUrl.current = "";
    setReceipt("");
  }
  function start(next: string, payment: RefundPayment | null = null) {
    setAction(next);
    setEditing(payment);
    setExisting("");
    commandId.current = crypto.randomUUID();
    setError("");
  }
  async function receiptView(r: RefundRequest) {
    const version = ++receiptVersion.current;
    if (demo) {
      setNotice(
        "Fictional example; no customer receipt is stored in the sample workspace.",
      );
      return;
    }
    try {
      const response = await financeFetch(`/api/refunds/${r.id}/receipt/`),
        blob = await response.blob();
      if (version !== receiptVersion.current) return;
      if (receiptUrl.current) URL.revokeObjectURL(receiptUrl.current);
      receiptUrl.current = URL.createObjectURL(blob);
      setReceipt(receiptUrl.current);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to open receipt.");
    }
  }
  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!data || !selected || running.current) return;
    if (demo) {
      setNotice(
        "This is a read-only fictional preview. Sign in to manage real requests.",
      );
      return;
    }
    running.current = true;
    setBusy(true);
    setError("");
    try {
      const f = new FormData(e.currentTarget),
        r = data.requests.find((r) => r.id === selected)!;
      const p: Record<string, unknown> = {
        request_id: r.id,
        version: r.version,
      };
      for (const [key, value] of f) p[key] = value;
      if (action === "approve") {
        p.gross_cents = parseMoney(String(f.get("gross")));
        p.verified = f.get("verified") === "on";
        delete p.gross;
      }
      if (["pay", "edit_payment", "redeem"].includes(action)) {
        p.amount_cents = parseMoney(String(f.get("amount")));
        delete p.amount;
      }
      if (editing) p.payment_id = editing.id;
      if (action === "reschedule") {
        p.starts_at = manilaInstant(String(f.get("starts_at")));
        p.ends_at = manilaInstant(String(f.get("ends_at")));
      }
      await financeFetch("/api/refunds/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: commandId.current, action, data: p }),
      });
      setNotice("Saved. Linked finance records are up to date.");
      setAction("");
      commandId.current = crypto.randomUUID();
      await load();
      await ws.refresh();
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Connection failed. Retry the same action to avoid a duplicate.",
      );
    } finally {
      setBusy(false);
      running.current = false;
    }
  }
  function exportCsv() {
    if (!data) return;
    const rows: (string | number)[][] = [
      [
        "Request",
        "Submitted",
        "Resolution",
        "State",
        "Verified PHP",
        "Refund paid PHP",
        "Unpaid PHP",
        "Voucher balance PHP",
      ],
    ];
    for (const r of data.requests) {
      const paid = requestPaid(data, r.id);
      rows.push([
        r.code,
        localTime(r.submitted_at),
        r.data.resolution,
        r.state,
        r.approved_cents / 100,
        paid / 100,
        r.state === "approved" && r.data.resolution === "refund"
          ? (r.approved_cents - paid) / 100
          : 0,
        data.vouchers
          .filter((v) => v.request_id === r.id)
          .reduce((n, v) => n + voucherBalance(data, v), 0) / 100,
      ]);
    }
    rows.push(
      [],
      [
        "Refund payment history",
        "Date",
        "PHP",
        "Account",
        "Reference",
        "State",
      ],
      ...data.payments.map((p) => [
        data.requests.find((r) => r.id === p.request_id)?.code || p.request_id,
        p.paid_on,
        p.amount_cents / 100,
        p.account,
        p.reference,
        p.voided_at ? "Voided" : "Active",
      ]),
      [],
      ["Voucher", "Date used", "Booking reference", "PHP", "State"],
      ...data.redemptions.map((d) => [
        data.vouchers.find((v) => v.id === d.voucher_id)?.code || d.voucher_id,
        d.used_on,
        d.booking_reference,
        d.amount_cents / 100,
        d.voided_at ? "Voided" : "Active",
      ]),
    );
    const url = URL.createObjectURL(
      new Blob([csv(rows)], { type: "text/csv;charset=utf-8" }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = "The-Gardens-Booking-Requests.csv";
    a.click();
    URL.revokeObjectURL(url);
  }
  if (!allowed)
    return (
      <div className="panel empty">
        <h2>Finance management access required</h2>
        <p>
          Customer requests and bank details are available only to authorized
          Finance admins.
        </p>
      </div>
    );
  const r = data?.requests.find((r) => r.id === selected),
    payments = data?.payments.filter((p) => p.request_id === selected) || [],
    vouchers = data?.vouchers.filter((v) => v.request_id === selected) || [];
  const existingRows = ws.data.income.filter(
    (i) =>
      i.amount_cents < 0 &&
      !i.refund_payment_id &&
      (!i.onda_reference || i.onda_reference === r?.booking_key),
  );
  const selectedIncome = existingRows.find((i) => i.id === existing);
  const shown =
    data?.requests.filter(
      (r) =>
        (filter === "all" || r.state === filter) &&
        (kind === "all" || r.data.resolution === kind) &&
        `${r.code} ${r.booking_key || r.data.booking_reference} ${r.data.name} ${r.data.email}`
          .toLowerCase()
          .includes(search.toLowerCase()),
    ) || [];
  return (
    <div className="refund-module">
      <section className="panel">
        <div className="section-heading">
          <div>
            <h2>One booking, one resolution.</h2>
            <p>
              Review the request and receipt, then record the agreed outcome.
              Only an actual refund payment changes money balances.
            </p>
          </div>
          <div className="refund-actions">
            <a
              className="button secondary"
              href="/refund-request/"
              target="_blank"
              rel="noreferrer"
            >
              <ExternalLink size={16} />
              Open customer form
            </a>
          </div>
        </div>
        <div className="refund-toolbar" style={{ marginTop: 16 }}>
          <button
            className="button secondary"
            onClick={() =>
              void navigator.clipboard
                .writeText(`${window.location.origin}/refund-request/`)
                .then(
                  () => setNotice("Customer form link copied."),
                  () =>
                    setNotice(
                      `Share ${window.location.origin}/refund-request/`,
                    ),
                )
            }
          >
            <Copy size={16} />
            Copy form link
          </button>
          <button
            className="button secondary"
            disabled={busy || loading}
            onClick={() => void load()}
          >
            <RefreshCw size={16} />
            Refresh
          </button>
          <button
            className="button secondary"
            disabled={!data}
            onClick={exportCsv}
          >
            <Download size={16} />
            Export summary
          </button>
        </div>
        {demo && (
          <p className="setup-note">
            Fictional read-only preview. No live requests, vouchers or payments
            are created here.
          </p>
        )}
      </section>
      {error && (
        <p className="error-box" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="setup-note" role="status">
          {notice}
        </p>
      )}
      {data && (
        <div className="refund-metrics">
          <section className="panel">
            <span>Requests to review</span>
            <strong>{data.summary.pending_count}</strong>
          </section>
          <section className="panel">
            <span>Refunds still unpaid</span>
            <strong>{money(data.summary.outstanding_refunds_cents)}</strong>
          </section>
          <section className="panel">
            <span>Voucher credit outstanding</span>
            <strong>{money(data.summary.voucher_credit_cents)}</strong>
          </section>
          <section className="panel">
            <span>Refunds past 3 calendar days</span>
            <strong>{data.summary.overdue_count}</strong>
          </section>
        </div>
      )}
      <section className="panel">
        <div className="refund-toolbar">
          <label className="field">
            <span>Search name, reference or email</span>
            <input value={search} onChange={(e) => setSearch(e.target.value)} />
          </label>
          <label className="field">
            <span>Status</span>
            <select value={filter} onChange={(e) => setFilter(e.target.value)}>
              {["all", "pending", "approved", "completed", "rejected"].map(
                (v) => (
                  <option key={v} value={v}>
                    {v}
                  </option>
                ),
              )}
            </select>
          </label>
          <label className="field">
            <span>Request type</span>
            <select value={kind} onChange={(e) => setKind(e.target.value)}>
              {["all", "refund", "reschedule", "voucher"].map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          </label>
        </div>
        {loading ? (
          <p>Loading requests…</p>
        ) : (
          <div className="table-scroll">
            <table>
              <caption className="sr-only">Booking requests</caption>
              <thead>
                <tr>
                  <th>Customer / request</th>
                  <th>Session · Manila</th>
                  <th>Type</th>
                  <th>Amount requested</th>
                  <th>Status</th>
                  <th>Review</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <b>{r.data.name}</b>
                      <small>{r.code}</small>
                      <small>
                        {r.booking_key ||
                          r.data.booking_reference ||
                          "Reference to verify"}
                      </small>
                    </td>
                    <td>
                      {localTime(r.data.starts_at)}
                      <small>
                        {r.data.service === "court"
                          ? `Court ${r.data.court}`
                          : "Open play"}
                      </small>
                    </td>
                    <td>{r.data.resolution}</td>
                    <td>{money(r.data.amount_cents)}</td>
                    <td>
                      <span className="badge neutral">{r.state}</span>
                      {r.state === "approved" &&
                        r.data.resolution === "refund" && (
                          <small>
                            {money(r.approved_cents - requestPaid(data!, r.id))}{" "}
                            unpaid
                          </small>
                        )}
                    </td>
                    <td>
                      <button
                        className="button secondary"
                        disabled={busy}
                        onClick={() => choose(r.id)}
                      >
                        View details
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!shown.length && <p className="empty">No matching requests.</p>}
          </div>
        )}
      </section>
      {!!data?.imported_returns?.length && (
        <section className="panel">
          <h2>Returns already imported from Onda</h2>
          <p>
            These have already reduced income. Do not record another payment.
            When reviewing a matching customer request, link the existing return
            instead.
          </p>
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Return date</th>
                  <th>Booking reference</th>
                  <th>Amount</th>
                  <th>Account</th>
                  <th>Customer request</th>
                </tr>
              </thead>
              <tbody>
                {data.imported_returns.map((o) => (
                  <tr key={o.identity}>
                    <td>{displayDate(o.date)}</td>
                    <td>{o.reference}</td>
                    <td>{money(o.amount_cents)}</td>
                    <td>{o.account}</td>
                    <td>
                      {o.request_id
                        ? data.requests.find((r) => r.id === o.request_id)
                            ?.code || "Linked"
                        : "No request linked"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {r && data && (
        <section className="refund-detail" aria-label="Request details">
          <div className="section-heading">
            <div>
              <span className="eyebrow">{r.code}</span>
              <h2>
                {r.data.name} · {r.data.resolution}
              </h2>
            </div>
            <button
              className="button secondary"
              disabled={busy}
              onClick={() => setSelected(null)}
            >
              Close details
            </button>
          </div>
          <dl>
            <dt>Submitted</dt>
            <dd>{localTime(r.submitted_at)}</dd>
            <dt>Contact</dt>
            <dd>
              {r.data.email} · {r.data.phone}
            </dd>
            <dt>Original session</dt>
            <dd>
              {localTime(r.data.starts_at)} – {localTime(r.data.ends_at)} ·{" "}
              {r.data.service === "court"
                ? `Court ${r.data.court}`
                : "Open play"}
            </dd>
            {r.data.service === "court" && r.data.resolution === "refund" && (
              <>
                <dt>Hours of court used</dt>
                <dd>
                  {r.data.court_hours_used == null
                    ? "Not recorded · earlier request"
                    : `${r.data.court_hours_used} hour${r.data.court_hours_used === 1 ? "" : "s"}`}
                </dd>
              </>
            )}
            <dt>Reason</dt>
            <dd>
              {r.data.reason} ·{" "}
              {r.data.explanation || "No additional explanation"}
            </dd>
            <dt>Requested / verified</dt>
            <dd>
              {money(r.data.amount_cents)} / {money(r.approved_cents)}
            </dd>
            <dt>Booking reference</dt>
            <dd>
              {r.booking_key || r.data.booking_reference || "Not yet verified"}
            </dd>
            <dt>Admin note</dt>
            <dd>{r.note || "—"}</dd>
            {r.data.resolution === "refund" && (
              <>
                <dt>Requested refund mode</dt>
                <dd>
                  {r.data.mode === "gcash"
                    ? "GCash"
                    : r.data.mode === "bank"
                      ? "Bank"
                      : "Cash · earlier request"}
                  {["bank", "gcash"].includes(r.data.mode) && (
                    <div>
                      {r.data.bank_name} · {r.data.account_name}
                      <br />
                      {bankVisible
                        ? r.data.account_number
                        : `•••• ${r.data.account_number.slice(-4)}`}{" "}
                      <button
                        className="button secondary"
                        onClick={() => setBankVisible(!bankVisible)}
                      >
                        {bankVisible ? "Hide" : "Show account number"}
                      </button>
                    </div>
                  )}
                </dd>
                <dt>Refund payment date</dt>
                <dd>
                  {payments
                    .filter((p) => !p.voided_at)
                    .map((p) => displayDate(p.paid_on))
                    .join(", ") || "Not paid"}
                </dd>
                <dt>Processing window</dt>
                <dd>
                  {r.approved_at
                    ? `${localTime(new Date(Date.parse(r.approved_at) + 2 * 86400000).toISOString())} to ${localTime(new Date(Date.parse(r.approved_at) + 3 * 86400000).toISOString())}`
                    : "2–3 calendar days after approval"}
                </dd>
              </>
            )}
            {r.data.resolution === "reschedule" && (
              <>
                <dt>Preferred replacement</dt>
                <dd>
                  {localTime(r.data.preferred_start)} –{" "}
                  {localTime(r.data.preferred_end)}
                </dd>
                {r.data.confirmed_start && (
                  <>
                    <dt>Confirmed replacement</dt>
                    <dd>
                      {localTime(r.data.confirmed_start)} –{" "}
                      {localTime(r.data.confirmed_end || "")} ·{" "}
                      {r.data.replacement_reference}
                    </dd>
                  </>
                )}
              </>
            )}
          </dl>
          <button
            className="button secondary"
            disabled={busy}
            onClick={() => void receiptView(r)}
          >
            View receipt privately
          </button>
          {receipt && (
            <div>
              <img
                className="refund-receipt"
                src={receipt}
                alt="Customer booking receipt"
              />
              <button
                className="button secondary"
                onClick={() => {
                  URL.revokeObjectURL(receipt);
                  receiptUrl.current = "";
                  setReceipt("");
                }}
              >
                Close receipt
              </button>
            </div>
          )}
          <div className="refund-actions">
            {r.state === "pending" && (
              <>
                <button
                  className="button primary"
                  disabled={busy}
                  onClick={() => start("approve")}
                >
                  Review & approve
                </button>
                <button
                  className="button secondary"
                  disabled={busy}
                  onClick={() => start("reject")}
                >
                  Reject
                </button>
              </>
            )}
            {r.state === "approved" && r.data.resolution === "refund" && (
              <button
                className="button primary"
                disabled={busy}
                onClick={() => start("pay")}
              >
                Record / link actual refund
              </button>
            )}
            {["approved", "completed"].includes(r.state) &&
              r.data.resolution === "reschedule" && (
                <button
                  className="button primary"
                  disabled={busy}
                  onClick={() => start("reschedule")}
                >
                  Confirm replacement booking
                </button>
              )}
          </div>
          {payments.length > 0 && (
            <>
              <h3>Refund payment history</h3>
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Date</th>
                      <th>Amount / account</th>
                      <th>Reference</th>
                      <th>Corrections</th>
                    </tr>
                  </thead>
                  <tbody>
                    {payments.map((p) => (
                      <tr key={p.id}>
                        <td>{displayDate(p.paid_on)}</td>
                        <td>
                          {money(p.amount_cents)} · {p.account}
                          <small>
                            {p.voided_at
                              ? "Voided"
                              : p.onda_identity
                                ? "Matched to Onda"
                                : "Recorded"}
                          </small>
                          <small>
                            {p.created_expense
                              ? "Customer refunds expense"
                              : "Earlier income adjustment"}
                          </small>
                        </td>
                        <td>
                          {p.reference}
                          <small>{p.reason}</small>
                        </td>
                        <td>
                          {!p.voided_at && (
                            <>
                              <button
                                className="button secondary"
                                disabled={busy}
                                onClick={() => start("edit_payment", p)}
                              >
                                Edit
                              </button>
                              {!p.onda_identity &&
                                (p.created_expense ||
                                  p.created_income !== false) && (
                                  <button
                                    className="button secondary"
                                    disabled={busy}
                                    onClick={() => start("void_payment", p)}
                                  >
                                    Remove
                                  </button>
                                )}
                            </>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
          {vouchers.map((v) => (
            <div key={v.id} className="panel" style={{ marginTop: 20 }}>
              <h3>{v.code}</h3>
              <p>
                {v.voided_at
                  ? "Voided"
                  : `${money(voucherBalance(data, v))} available · no expiry`}
              </p>
              {!v.voided_at && (
                <div className="refund-actions">
                  <button
                    className="button primary"
                    disabled={busy || !voucherBalance(data, v)}
                    onClick={() => start("redeem")}
                  >
                    Record voucher use
                  </button>
                  <button
                    className="button secondary"
                    disabled={
                      busy || voucherBalance(data, v) !== v.amount_cents
                    }
                    onClick={() => start("void_voucher")}
                  >
                    Void unused voucher
                  </button>
                </div>
              )}
              {data.redemptions
                .filter((d) => d.voucher_id === v.id)
                .map((d) => (
                  <p key={d.id}>
                    {displayDate(d.used_on)} · {d.booking_reference} ·{" "}
                    {money(d.amount_cents)}{" "}
                    {d.voided_at ? (
                      "· Voided"
                    ) : (
                      <button
                        className="button secondary"
                        disabled={busy}
                        onClick={() => {
                          start("void_redemption");
                          setExisting(d.id);
                        }}
                      >
                        Correct use
                      </button>
                    )}
                  </p>
                ))}
            </div>
          ))}
          {action && (
            <form
              key={`${action}:${editing?.id || ""}`}
              onSubmit={(e) => void save(e)}
              onChange={() => {
                if (!running.current) commandId.current = crypto.randomUUID();
              }}
            >
              <fieldset disabled={busy} style={{ border: 0, padding: 0 }}>
                <h3>{action.replaceAll("_", " ")}</h3>
                {action === "approve" && (
                  <>
                    <p className="setup-note">
                      Verify the receipt and original session in Onda. Approval
                      reserves the full payment for this outcome. Refund
                      approval alone moves no money; voucher approval issues the
                      credit.
                    </p>
                    <div className="refund-grid">
                      <label className="field">
                        <span>
                          Verified booking reference (or stable manual
                          reference)
                        </span>
                        <input
                          name="booking_key"
                          required
                          defaultValue={r.data.booking_reference}
                          maxLength={120}
                        />
                      </label>
                      <label className="field">
                        <span>Full customer payment, including fees (₱)</span>
                        <input
                          name="gross"
                          required
                          defaultValue={(r.data.amount_cents / 100).toFixed(2)}
                          inputMode="decimal"
                        />
                      </label>
                      <label className="field">
                        <span>Original income category</span>
                        <select
                          name="category_id"
                          required
                          defaultValue={
                            ws.data.categories.find(
                              (c) =>
                                c.name ===
                                (r.data.service === "court"
                                  ? "Court rental"
                                  : "Open play"),
                            )?.id
                          }
                        >
                          {ws.data.categories
                            .filter((c) => c.kind === "income" && c.active)
                            .map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.name}
                              </option>
                            ))}
                        </select>
                      </label>
                    </div>
                    <label className="refund-check">
                      <input name="verified" type="checkbox" required />I
                      verified the original booking times, receipt, full
                      payment, previous refunds and any existing credit.
                    </label>
                  </>
                )}
                {["pay", "edit_payment"].includes(action) && (
                  <>
                    <p className="setup-note">
                      Record money already returned. This does not initiate a
                      bank transfer. New payments automatically create a
                      Customer refunds expense and deduct the selected Cash or
                      Bank account once. Link an existing negative-income return
                      if it is already in the tracker.
                    </p>
                    {action === "pay" && (
                      <label className="field">
                        <span>Existing refund to link (optional)</span>
                        <select
                          name="existing_income_id"
                          value={existing}
                          onChange={(e) => setExisting(e.target.value)}
                        >
                          <option value="">
                            New actual payment · create refund expense
                          </option>
                          {existingRows.map((i) => (
                            <option key={i.id} value={i.id}>
                              {i.business_date} · {money(-i.amount_cents)} ·{" "}
                              {i.onda_reference || i.notes}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    <div className="refund-grid" key={existing}>
                      <label className="field">
                        <span>Actual payment date</span>
                        <input
                          name="paid_on"
                          type="date"
                          required
                          max={todayInManila()}
                          defaultValue={
                            editing?.paid_on ||
                            selectedIncome?.business_date ||
                            todayInManila()
                          }
                        />
                      </label>
                      <label className="field">
                        <span>Amount returned (₱)</span>
                        <input
                          name="amount"
                          required
                          inputMode="decimal"
                          defaultValue={(
                            (editing?.amount_cents ||
                              (selectedIncome
                                ? -selectedIncome.amount_cents
                                : 0) ||
                              r.approved_cents - requestPaid(data, r.id)) / 100
                          ).toFixed(2)}
                        />
                      </label>
                      <label className="field">
                        <span>Paid from</span>
                        <select
                          name="account"
                          defaultValue={
                            editing?.account ||
                            (["cash", "bank"].includes(
                              selectedIncome?.payment_account || "",
                            )
                              ? selectedIncome?.payment_account || ""
                              : "")
                          }
                          required
                        >
                          <option value="">
                            Choose the actual paying account
                          </option>
                          <option value="cash">Cash on hand</option>
                          <option value="bank">Bank</option>
                        </select>
                      </label>
                      <label className="field">
                        <span>Payment reference / receipt reference</span>
                        <input
                          name="reference"
                          required
                          maxLength={200}
                          defaultValue={editing?.reference || ""}
                        />
                      </label>
                    </div>
                  </>
                )}
                {action === "reschedule" && (
                  <>
                    <p className="setup-note">
                      Confirm availability and update Onda manually first. This
                      records the replacement without adding income again.
                    </p>
                    <div className="refund-grid">
                      <label className="field">
                        <span>Confirmed replacement start · Manila</span>
                        <input
                          type="datetime-local"
                          name="starts_at"
                          required
                          defaultValue={inputTime(
                            r.data.confirmed_start || r.data.preferred_start,
                          )}
                        />
                      </label>
                      <label className="field">
                        <span>Confirmed replacement end · Manila</span>
                        <input
                          type="datetime-local"
                          name="ends_at"
                          required
                          defaultValue={inputTime(
                            r.data.confirmed_end || r.data.preferred_end,
                          )}
                        />
                      </label>
                      <label className="field">
                        <span>Replacement booking reference</span>
                        <input name="reference" required maxLength={200} />
                      </label>
                    </div>
                  </>
                )}
                {action === "redeem" && (
                  <>
                    <p className="setup-note">
                      This uses existing credit and records no new cash income.
                      Record only additional money actually collected
                      separately; do not import the voucher value as a new paid
                      receipt.
                    </p>
                    <div className="refund-grid">
                      <label className="field">
                        <span>Date used</span>
                        <input
                          name="used_on"
                          type="date"
                          required
                          defaultValue={todayInManila()}
                          max={todayInManila()}
                        />
                      </label>
                      <label className="field">
                        <span>Credit used (₱)</span>
                        <input name="amount" required inputMode="decimal" />
                      </label>
                      <label className="field">
                        <span>Booking reference</span>
                        <input name="reference" required maxLength={200} />
                      </label>
                    </div>
                  </>
                )}
                {action === "void_redemption" && (
                  <input type="hidden" name="redemption_id" value={existing} />
                )}
                <label className="field">
                  <span>
                    {["approve", "pay", "redeem"].includes(action)
                      ? "Admin note (optional)"
                      : "Required reason / confirmation details"}
                  </span>
                  <textarea
                    name="reason"
                    required={!["approve", "pay", "redeem"].includes(action)}
                    rows={2}
                    maxLength={1500}
                  />
                </label>
                {demo && (
                  <p className="setup-note">
                    Read-only sample: save is unavailable. Sign in to manage
                    real requests.
                  </p>
                )}
                <div className="refund-actions">
                  <button
                    className="button primary"
                    type="submit"
                    disabled={busy || demo}
                  >
                    {busy && <LoaderCircle className="spin" size={16} />}Save{" "}
                    {action === "pay"
                      ? "actual refund"
                      : action === "approve"
                        ? "approval"
                        : "change"}
                  </button>
                  <button
                    className="button secondary"
                    type="button"
                    disabled={busy}
                    onClick={() => setAction("")}
                  >
                    Cancel
                  </button>
                </div>
              </fieldset>
            </form>
          )}
        </section>
      )}
    </div>
  );
}
