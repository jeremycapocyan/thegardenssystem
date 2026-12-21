"use client";
import "@/app/forecast.css";
import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  ArrowUpRight,
  Calculator,
  Download,
  RefreshCw,
  Save,
  Target,
} from "lucide-react";
import { useWorkspace } from "./workspace-provider";
import { canManage } from "@/lib/access";
import { getBackend, friendlyError } from "@/lib/backend";
import {
  displayDate,
  displayMonth,
  money,
  monthStart,
  parseMoney,
} from "@/lib/finance";
import {
  forecastCsv,
  monthlyForecast,
  scheduledPayrollBudget,
  validateForecastBudget,
  type ForecastBudget,
} from "@/lib/forecast";
import { demoTeam, TEAM_DEMO_STORE, type TeamData } from "@/lib/team";

const DEMO_KEY = "gardens.forecast.sample.v1";
const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
type Fields = {
  payroll: string;
  other: string;
  variable: string;
  partner: string;
  extra: string;
  days: number[];
  notes: string;
};
const fieldsFor = (b: ForecastBudget | null): Fields => ({
  payroll: b ? String(b.payroll_cents / 100) : "",
  other: b ? String(b.other_costs_cents / 100) : "",
  variable: b ? String(b.variable_bps / 100) : "0",
  partner:
    b?.partner_repayments_cents == null
      ? ""
      : String(b.partner_repayments_cents / 100),
  extra: b ? String(b.extra_cash_cents / 100) : "0",
  days: b?.open_weekdays || [0, 1, 2, 3, 4, 5, 6],
  notes: b?.notes || "",
});
function sampleBudgets(): Record<string, ForecastBudget> {
  try {
    return JSON.parse(localStorage.getItem(DEMO_KEY) || "{}");
  } catch {
    return {};
  }
}
export function MonthlyForecast() {
  const ws = useWorkspace(),
    month = monthStart(ws.reference),
    admin = canManage(ws.profile, "finance");
  const [saved, setSaved] = useState<ForecastBudget | null>(null),
    [fields, setFields] = useState<Fields>(fieldsFor(null));
  const [fetching, setLoading] = useState(true),
    [loadedMonth, setLoadedMonth] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [dirty, setDirty] = useState(false),
    [revision, setRevision] = useState(0);
  const [salary, setSalary] = useState<ReturnType<
    typeof scheduledPayrollBudget
  > | null>(null);
  const request = useRef<{ key: string; body: string } | null>(null);
  const loading = fetching || loadedMonth !== month;
  useEffect(() => {
    let current = true;
    setLoading(true);
    setError("");
    setNotice("");
    setSalary(null);
    setSaved(null);
    setFields(fieldsFor(null));
    setDirty(false);
    request.current = null;
    (async () => {
      try {
        let b: ForecastBudget | null;
        if (ws.mode === "demo") b = sampleBudgets()[month] || null;
        else {
          const r = await getBackend()!.rpc("garden_forecast_load", {
            p_month: month,
          });
          if (r.error) throw Error(friendlyError(r.error));
          b = r.data;
        }
        if (current) {
          setSaved(b);
          setFields(fieldsFor(b));
        }
      } catch (e) {
        if (current)
          setError(
            e instanceof Error ? e.message : "Unable to load this budget.",
          );
      } finally {
        if (current) {
          setLoadedMonth(month);
          setLoading(false);
        }
      }
    })();
    return () => {
      current = false;
    };
  }, [month, ws.mode, ws.syncedAt, revision]);
  function change<K extends keyof Fields>(key: K, value: Fields[K]) {
    setFields((f) => ({ ...f, [key]: value }));
    setDirty(true);
    setNotice("");
  }
  function readBudget(): ForecastBudget {
    return validateForecastBudget({
      month,
      payroll_cents: parseMoney(fields.payroll),
      other_costs_cents: parseMoney(fields.other),
      variable_bps: parseMoney(fields.variable),
      partner_repayments_cents:
        fields.partner.trim() === "" ? null : parseMoney(fields.partner),
      extra_cash_cents: parseMoney(fields.extra),
      open_weekdays: fields.days,
      notes: fields.notes.trim(),
      version: saved?.version || 0,
    });
  }
  let draft: ForecastBudget | null = null;
  try {
    draft = admin ? readBudget() : saved;
  } catch {}
  if (loading) draft = null;
  const f = monthlyForecast(ws.data, month, ws.asOf, loading ? null : draft);
  async function save(e: FormEvent) {
    e.preventDefault();
    setError("");
    setNotice("");
    setBusy(true);
    try {
      const b = readBudget(),
        { month: _, version: __, ...payload } = b,
        body = JSON.stringify({ month, payload, version: b.version });
      if (request.current && request.current.body !== body)
        throw Error(
          "A previous save may still be pending. Reload the saved budget before submitting changed assumptions.",
        );
      request.current ??= { key: crypto.randomUUID(), body };
      let result: ForecastBudget;
      if (ws.mode === "demo") {
        const all = sampleBudgets();
        if ((all[month]?.version || 0) !== b.version)
          throw Error("Budget changed. Reload before saving.");
        result = {
          ...b,
          version: b.version + 1,
          updated_at: new Date().toISOString(),
        };
        all[month] = result;
        localStorage.setItem(DEMO_KEY, JSON.stringify(all));
      } else {
        const r = await getBackend()!.rpc("garden_forecast_save", {
          p_month: month,
          p_payload: payload,
          p_version: b.version,
          p_request: request.current.key,
        });
        if (r.error) {
          if (
            r.error.code !== "40001" &&
            r.error.code !== "42501" &&
            r.error.code !== "23514" &&
            !r.error.message?.includes("budget")
          )
            throw Error(
              "Save could not be confirmed. Retry the same values or reload the saved budget first.",
            );
          request.current = null;
          throw Error(friendlyError(r.error));
        }
        result = r.data;
      }
      request.current = null;
      setSaved(result);
      setFields(fieldsFor(result));
      setDirty(false);
      setNotice(
        "Monthly assumptions saved. No financial entries were created.",
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to save this budget.");
    } finally {
      setBusy(false);
    }
  }
  async function calculateSalary() {
    setBusy(true);
    setError("");
    try {
      let team: TeamData;
      if (ws.mode === "demo") {
        const raw = localStorage.getItem(TEAM_DEMO_STORE);
        team = raw ? JSON.parse(raw) : demoTeam();
      } else {
        const r = await getBackend()!.rpc("garden_team_snapshot");
        if (r.error) throw Error(friendlyError(r.error));
        team = r.data;
      }
      setSalary(scheduledPayrollBudget(team, month));
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Unable to estimate scheduled payroll.",
      );
    } finally {
      setBusy(false);
    }
  }
  function download() {
    const blob = new Blob([forecastCsv(f, admin && (dirty || !saved))], {
        type: "text/csv;charset=utf-8;",
      }),
      url = URL.createObjectURL(blob),
      a = document.createElement("a");
    a.href = url;
    a.download = `The-Gardens-Break-Even-${month.slice(0, 7)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const max = Math.max(
    1,
    f.payment_target_cents || 0,
    Math.max(0, f.actual_income_cents),
  );
  return (
    <div className="forecast-workspace">
      <section
        className="panel forecast-controls"
        aria-label="Projection controls"
      >
        <label className="field">
          <span>Projection month</span>
          <input
            type="month"
            min="2000-01"
            max="2100-12"
            value={month.slice(0, 7)}
            disabled={busy}
            onChange={(e) => {
              if (e.target.value) ws.setReference(e.target.value + "-01");
            }}
          />
        </label>
        <label className="field">
          <span>Income recorded through</span>
          <input
            type="date"
            min="2000-01-01"
            max="2100-12-31"
            value={ws.asOf}
            disabled={busy}
            onChange={(e) => {
              if (e.target.value) ws.setAsOf(e.target.value);
            }}
          />
        </label>
        <span
          className={`badge ${draft && !(admin && dirty) ? "success" : "warm"}`}
        >
          {loading
            ? "Loading budget…"
            : !draft
              ? "Budget incomplete"
              : admin && dirty
                ? "Unsaved scenario"
                : "Saved budget estimate"}
        </span>
        <button
          className="button secondary"
          disabled={busy || loading}
          onClick={() => setRevision((r) => r + 1)}
        >
          <RefreshCw size={16} aria-hidden="true" />
          Reload saved budget
        </button>
        <button
          className="button secondary"
          disabled={loading}
          onClick={download}
        >
          <Download size={16} aria-hidden="true" />
          Export plan CSV
        </button>
      </section>
      {error && (
        <div className="error-box" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <p className="forecast-notice" role="status">
          {notice}
        </p>
      )}
      {!draft && !loading && (
        <div className="forecast-notice">
          {admin
            ? "Enter payroll and other monthly costs below, including zero where applicable, to calculate a complete target."
            : "Ask a finance admin to save the payroll and operating budgets for this month."}{" "}
          Registered commitments alone are not the full cost of running the
          court.
        </div>
      )}
      <div className="forecast-kpis">
        <article className="panel forecast-kpi forecast-primary">
          <span className="eyebrow">
            <Target size={16} aria-hidden="true" />
            MONTHLY INCOME TARGET
          </span>
          <strong>
            {f.payment_target_cents === null
              ? "Complete your budget"
              : money(f.payment_target_cents)}
          </strong>
          <p>
            Income needed for operating costs, scheduled installments and
            planned partner repayments.
          </p>
          <small>{displayMonth(month)} · after Onda fees</small>
        </article>
        <article className="panel forecast-kpi">
          <span>Operating break-even</span>
          <strong>
            {f.operating_target_cents === null
              ? "—"
              : money(f.operating_target_cents)}
          </strong>
          <p>Covers planned operating costs before financing payments.</p>
        </article>
        <article className="panel forecast-kpi">
          <span>Average per operating day</span>
          <strong>
            {f.daily_target_cents === null ? "—" : money(f.daily_target_cents)}
          </strong>
          <p>
            Full-month target spread across {f.open_days} selected operating
            days.
          </p>
        </article>
      </div>
      <div className="forecast-grid">
        <section
          className="panel forecast-section"
          aria-labelledby="forecast-progress"
        >
          <div className="panel-heading">
            <div>
              <h2 id="forecast-progress">How close are we?</h2>
              <p>Recorded income through {displayDate(ws.asOf)}</p>
            </div>
          </div>
          <div className="forecast-content">
            {[
              { name: "Monthly income target", amount: f.payment_target_cents },
              { name: "Income recorded", amount: f.actual_income_cents },
            ].map((r) => (
              <div className="forecast-bar-row" key={r.name}>
                <div>
                  <span>{r.name}</span>
                  <strong>{r.amount === null ? "—" : money(r.amount)}</strong>
                </div>
                <div className="forecast-track" aria-hidden="true">
                  <span
                    className={r.name === "Income recorded" ? "actual" : ""}
                    style={{
                      width: `${Math.min(100, (Math.max(0, r.amount || 0) / max) * 100)}%`,
                    }}
                  />
                </div>
              </div>
            ))}
            <dl className="forecast-progress-totals">
              <div>
                <dt>Income still needed</dt>
                <dd>{f.gap_cents === null ? "—" : money(f.gap_cents)}</dd>
              </div>
              <div>
                <dt>Needed per remaining operating day</dt>
                <dd>
                  {f.remaining_daily_cents === null
                    ? "—"
                    : money(f.remaining_daily_cents)}
                </dd>
              </div>
            </dl>
            <p className="form-note">
              {f.remaining_open_days} operating days after{" "}
              {displayDate(ws.asOf)}.{" "}
              {f.gap_cents === 0
                ? "The planned income target has been reached."
                : !f.remaining_open_days && draft
                  ? "No operating days remain; the income target has not been reached."
                  : "Daily targets round up to the next centavo."}
            </p>
            <p className="form-note">
              Income is measured after Onda fees, as recorded in Income. Do not
              include those fees again in the variable-cost percentage.
              Withdrawable funds may differ; check{" "}
              <Link href="/balances/">Cash & balances</Link>.
            </p>
          </div>
        </section>
        <section
          className="panel forecast-section"
          aria-labelledby="forecast-breakdown"
        >
          <div className="panel-heading">
            <div>
              <h2 id="forecast-breakdown">What the target covers</h2>
              <p>Planning amounts for the entire month</p>
            </div>
          </div>
          <div className="forecast-content">
            <dl className="forecast-breakdown">
              <div>
                <dt>Registered fixed bills</dt>
                <dd>{money(f.fixed_cents)}</dd>
              </div>
              <div>
                <dt>Payroll budget</dt>
                <dd>{draft ? money(draft.payroll_cents) : "Not entered"}</dd>
              </div>
              <div>
                <dt>Other monthly operating costs</dt>
                <dd>
                  {draft ? money(draft.other_costs_cents) : "Not entered"}
                </dd>
              </div>
              <div>
                <dt>Additional costs that grow with income</dt>
                <dd>
                  {draft ? `${draft.variable_bps / 100}%` : "Not entered"}
                </dd>
              </div>
              <div className="forecast-subtotal">
                <dt>Operating break-even</dt>
                <dd>
                  {f.operating_target_cents === null
                    ? "—"
                    : money(f.operating_target_cents)}
                </dd>
              </div>
              <div>
                <dt>Scheduled installment payments</dt>
                <dd>{money(f.installment_cents)}</dd>
              </div>
              <div>
                <dt>Partner repayment budget</dt>
                <dd>{money(f.partner_cents)}</dd>
              </div>
              <div>
                <dt>Other cash commitments</dt>
                <dd>{draft ? money(draft.extra_cash_cents) : "Not entered"}</dd>
              </div>
            </dl>
            <p className="form-note">
              Income target = (monthly operating budgets + financing
              commitments) ÷ (1 − variable-cost percentage). Financing
              repayments also require enough income to cover the related
              variable costs.
            </p>
            <p className="form-note">
              Partner repayments increase this planning target once; they do not
              create a second expense. Capital invested, owner payouts and
              outstanding debt balances are not monthly operating costs.
            </p>
          </div>
        </section>
      </div>
      {admin && (
        <section
          className="panel forecast-section"
          aria-labelledby="forecast-assumptions"
        >
          <div className="panel-heading">
            <div>
              <h2 id="forecast-assumptions">Monthly assumptions</h2>
              <p>
                Edit a scenario, then save it so finance viewers can see the
                same plan.
              </p>
            </div>
            <Calculator size={22} aria-hidden="true" />
          </div>
          <form onSubmit={save} className="forecast-content">
            <fieldset disabled={busy || loading} className="forecast-fieldset">
              <div className="form-grid">
                <label className="field">
                  <span>Payroll budget · ₱</span>
                  <input
                    inputMode="decimal"
                    value={fields.payroll}
                    onChange={(e) => change("payroll", e.target.value)}
                    required
                    placeholder="Full month's planned wages"
                  />
                  <small>
                    Enter the full month's payroll cost, not only earnings or
                    payments recorded so far.
                  </small>
                </label>
                <label className="field">
                  <span>Other monthly operating costs · ₱</span>
                  <input
                    inputMode="decimal"
                    value={fields.other}
                    onChange={(e) => change("other", e.target.value)}
                    required
                    placeholder="Supplies, maintenance, utilities not in bills…"
                  />
                  <small>
                    Exclude registered fixed bills, payroll and costs already
                    included in the percentage.
                  </small>
                </label>
                <label className="field">
                  <span>Additional variable costs · % of income</span>
                  <input
                    inputMode="decimal"
                    value={fields.variable}
                    onChange={(e) => change("variable", e.target.value)}
                    required
                  />
                  <small>
                    0–95%. Exclude Onda fees already deducted from Income. Use
                    zero if all planned costs are in the monthly budgets.
                  </small>
                </label>
                <label className="field">
                  <span>Partner repayments · ₱</span>
                  <input
                    inputMode="decimal"
                    value={fields.partner}
                    onChange={(e) => change("partner", e.target.value)}
                    placeholder={`Use schedule: ${money(f.partner_repayments.reduce((s, r) => s + r.amount_cents, 0))}`}
                  />
                  <small>
                    Blank uses active Partner Advance schedules. Enter a total
                    override for this month, including any older
                    direct-to-supplier reimbursements.
                  </small>
                </label>
                <label className="field">
                  <span>Other cash commitments · ₱</span>
                  <input
                    inputMode="decimal"
                    value={fields.extra}
                    onChange={(e) => change("extra", e.target.value)}
                    required
                  />
                  <small>
                    Optional catch-up payments or one-off purchases funded by
                    Gardens. Exclude commitments already listed above.
                  </small>
                </label>
                <label className="field">
                  <span>Planning notes</span>
                  <textarea
                    maxLength={1000}
                    value={fields.notes}
                    onChange={(e) => change("notes", e.target.value)}
                    placeholder="Assumptions, expected repairs or changes…"
                  />
                </label>
              </div>
              <fieldset className="forecast-days">
                <legend>Court operating days for daily income targets</legend>
                {weekdays.map((d, i) => (
                  <label key={d}>
                    <input
                      type="checkbox"
                      checked={fields.days.includes(i)}
                      onChange={(e) =>
                        change(
                          "days",
                          e.target.checked
                            ? [...fields.days, i].sort()
                            : fields.days.filter((n) => n !== i),
                        )
                      }
                    />
                    <span>{d}</span>
                  </label>
                ))}
              </fieldset>
              {canManage(ws.profile, "team") && (
                <div className="forecast-salary">
                  <button
                    type="button"
                    className="button secondary"
                    onClick={calculateSalary}
                    disabled={busy || loading}
                  >
                    <Calculator size={16} aria-hidden="true" />
                    {busy
                      ? "Calculating…"
                      : "Estimate payroll from HR schedules"}
                  </button>
                  {salary && (
                    <div>
                      <p>
                        <strong>{money(salary.total_cents)}</strong> ·{" "}
                        {salary.employee_count} employees ·{" "}
                        {salary.scheduled_shifts} scheduled shifts · holiday
                        additions {money(salary.holiday_additions_cents)}
                      </p>
                      <p className="form-note">{salary.assumption}</p>
                      {salary.warnings.map((w) => (
                        <p className="form-note" key={w}>
                          {w}
                        </p>
                      ))}
                      <button
                        type="button"
                        className="button secondary"
                        disabled={salary.warnings.some((w) =>
                          /no effective schedule|coverage is missing|end date/.test(
                            w,
                          ),
                        )}
                        onClick={() =>
                          change("payroll", String(salary.total_cents / 100))
                        }
                      >
                        Use as payroll budget
                      </button>
                    </div>
                  )}
                </div>
              )}
              <p className="form-note">
                Review holiday declarations, payroll contributions, taxes,
                repairs and other costs applicable to your business. Only
                amounts included in these budgets are projected.
              </p>
              <div className="forecast-form-actions">
                <button className="button primary" disabled={busy || loading}>
                  <Save size={16} aria-hidden="true" />
                  {busy ? "Saving…" : "Save monthly assumptions"}
                </button>
                <span className="form-note">
                  {saved
                    ? `Saved version ${saved.version}${saved.updated_at ? ` · ${new Date(saved.updated_at).toLocaleString("en-PH", { timeZone: "Asia/Manila" })} Manila` : ""}`
                    : "This month has no saved budget yet."}
                </span>
              </div>
            </fieldset>
          </form>
        </section>
      )}
      <section className="panel forecast-section">
        <div className="panel-heading">
          <div>
            <h2>Source commitments</h2>
            <p>
              These update from the existing trackers when records are
              refreshed.
            </p>
          </div>
          <Link href="/fixed-bills/" className="button secondary">
            Review commitments
            <ArrowUpRight size={16} aria-hidden="true" />
          </Link>
        </div>
        <div className="table-scroll">
          <table>
            <caption className="sr-only">
              Monthly forecast source commitments
            </caption>
            <thead>
              <tr>
                <th>Type</th>
                <th>Commitment</th>
                <th>Scheduled due</th>
                <th>Amount</th>
              </tr>
            </thead>
            <tbody>
              {[
                ...f.bills.map((r) => ({ ...r, type: "Fixed bill" })),
                ...f.installments.map((r) => ({ ...r, type: "Installment" })),
                ...f.partner_repayments.map((r) => ({
                  ...r,
                  type: "Partner repayment schedule",
                })),
              ].map((r) => (
                <tr key={`${r.type}-${r.id}`}>
                  <td>{r.type}</td>
                  <td>{r.name}</td>
                  <td>{r.due_on ? displayDate(r.due_on) : "—"}</td>
                  <td>{money(r.amount_cents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="forecast-content form-note">
          The source list is not a second payment log. Earlier arrears are not
          automatically added again; budget catch-up amounts under Other cash
          commitments. Prepayments before this month reduce remaining scheduled
          installment and partner payments. A partner override replaces its
          scheduled total.
        </p>
      </section>
      <p className="forecast-footer">
        This is a planning estimate, separate from actual expenses, payout
        entitlements and ROI. It does not post or finalize anything. Actual
        expenses recorded through the selected date:{" "}
        <strong>{money(f.actual_expenses_cents)}</strong>.
      </p>
    </div>
  );
}
