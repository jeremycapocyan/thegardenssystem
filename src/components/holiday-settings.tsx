"use client";
import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  CalendarDays,
  CheckCircle2,
  ExternalLink,
  Pencil,
  Plus,
  X,
} from "lucide-react";
import { getBackend } from "@/lib/backend";
import { canManage } from "@/lib/access";
import { displayDate, todayInManila } from "@/lib/finance";
import { payrollEnd, type TeamData } from "@/lib/team";
import {
  demoHolidayReview,
  HOLIDAY_LABELS,
  type Holiday,
  type HolidayReviewPreview,
} from "@/lib/holiday-pay";
import { useWorkspace } from "./workspace-provider";

interface HolidayRevision {
  id: number;
  action: string;
  occurred_at: string;
  before_record: Record<string, unknown> | null;
  after_record: Record<string, unknown> | null;
}

export function HolidaySettings({
  data,
  period,
  command,
}: {
  data: TeamData;
  period: string;
  command: (
    action: string,
    payload: Record<string, unknown>,
  ) => Promise<unknown>;
}) {
  const ws = useWorkspace();
  const [review, setReview] = useState<HolidayReviewPreview | null>(null),
    [year, setYear] = useState(period.slice(0, 4)),
    [editor, setEditor] = useState<Holiday | "new" | null>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const [history, setHistory] = useState<HolidayRevision[] | null>(null);
  const key = useRef<string>("");
  useEffect(() => {
    let current = true;
    setReview(null);
    setHistory(null);
    (async () => {
      try {
        let r: HolidayReviewPreview;
        if (ws.mode === "demo")
          r = demoHolidayReview(
            data,
            period,
            payrollEnd(period, data.cutoff_rules),
          );
        else {
          const response = await getBackend()!.rpc(
            "garden_holiday_review_preview",
            { p_start: period },
          );
          if (response.error)
            throw Error(
              "Unable to load the cutoff holiday review. Refresh and try again.",
            );
          r = response.data;
        }
        if (current) setReview(r);
      } catch (e) {
        if (current)
          setError(
            e instanceof Error ? e.message : "Unable to load holiday settings.",
          );
      }
    })();
    return () => {
      current = false;
    };
  }, [data, period, ws.mode]);
  if (!canManage(ws.profile, "team")) return null;
  async function run(action: string, payload: Record<string, unknown>) {
    setBusy(true);
    setError("");
    setNotice("");
    key.current ||= crypto.randomUUID();
    try {
      await command(action, { ...payload, command_id: key.current });
      key.current = "";
      setNotice(
        "Saved. Refresh payroll previews to use the reviewed holiday rules.",
      );
      return true;
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Unable to save holiday settings.",
      );
      return false;
    } finally {
      setBusy(false);
    }
  }
  function prepareEdit(value: Holiday | "new") {
    key.current = "";
    setEditor(value);
    setError("");
  }
  async function saveHoliday(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const f = new FormData(event.currentTarget);
    const saved = await run("holiday_save", {
      ...Object.fromEntries(f.entries()),
      id: editor && editor !== "new" ? editor.id : undefined,
      version: editor && editor !== "new" ? editor.version : undefined,
      active: f.get("active") === "on",
    });
    if (saved) setEditor(null);
  }
  const entries = (data.holidays || []).filter((h) => h.date.startsWith(year));
  const old = editor && editor !== "new" ? editor : null;
  const coverage = data.holiday_years?.find((y) => y.year === Number(year));
  return (
    <section
      className="panel holiday-settings"
      aria-labelledby="holiday-settings-title"
    >
      <div className="panel-heading">
        <div>
          <span className="eyebrow">
            QUEZON CITY · STANDARD HOLIDAY BENEFITS
          </span>
          <h2 id="holiday-settings-title">Holidays</h2>
          <p>
            Regular, special non-working, and special working days, with
            official sources.
          </p>
        </div>
        <button
          className="button secondary"
          onClick={() => prepareEdit("new")}
          disabled={busy}
        >
          <Plus size={16} aria-hidden="true" />
          Add holiday
        </button>
      </div>
      <div className="holiday-body">
        <p className="form-note">
          Holiday benefits apply from{" "}
          {data.holiday_policy
            ? displayDate(data.holiday_policy.effective_from)
            : "policy activation"}
          . The Gardens grants standard benefits despite any small-service
          exemption. Ordinary-day overtime, ordinary rest-day premiums and night
          differential are outside this update.
        </p>
        {error && (
          <div className="error-box" role="alert">
            {error}
          </div>
        )}
        {notice && (
          <p className="success-box" role="status">
            {notice}
          </p>
        )}
        <div className="holiday-review-card">
          <h3>
            <CalendarDays size={18} aria-hidden="true" />
            Cutoff calendar review
          </h3>
          <p>
            {displayDate(period)} —{" "}
            {displayDate(payrollEnd(period, data.cutoff_rules))}
          </p>
          {review?.active ? (
            <>
              <span className={`badge ${review.reviewed ? "success" : "warm"}`}>
                {review.reviewed
                  ? "Reviewed for current calendar"
                  : "Review required before finalization"}
              </span>
              {review.missing_years.length > 0 && (
                <p className="negative">
                  Add year coverage for {review.missing_years.join(", ")} before
                  reviewing.
                </p>
              )}
              {review.holidays.length ? (
                <ul>
                  {review.holidays.map((h) => (
                    <li key={h.id}>
                      <strong>{displayDate(h.date)}</strong> · {h.name} ·{" "}
                      {HOLIDAY_LABELS[h.kind]}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted">
                  No listed holidays in this cutoff. Still check for newly
                  declared dates.
                </p>
              )}
              <p className="form-note">
                Check national, NCR and Quezon City declarations, including
                later Eid proclamations. Calendar edits invalidate this review.
                Finalized statements keep their original calendar.
              </p>
              {!review.reviewed && (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    await run("holiday_review", {
                      period_start: period,
                      fingerprint: review.fingerprint,
                      confirmed: true,
                    });
                  }}
                >
                  <label className="holiday-check">
                    <input
                      type="checkbox"
                      required
                      disabled={busy || !!review.missing_years.length}
                    />
                    <span>
                      I checked official declarations for this cutoff and
                      confirmed the applicable dates and classifications.
                    </span>
                  </label>
                  <button
                    className="button primary"
                    disabled={busy || !!review.missing_years.length}
                  >
                    <CheckCircle2 size={16} aria-hidden="true" />
                    {busy ? "Saving…" : "Confirm cutoff calendar"}
                  </button>
                </form>
              )}
            </>
          ) : (
            <p className="muted">
              {review
                ? "This cutoff uses the previous payroll rules."
                : "Loading cutoff review…"}
            </p>
          )}
        </div>
        {editor && (
          <form
            key={old?.id || "new"}
            onSubmit={saveHoliday}
            className="holiday-editor"
          >
            <div className="section-heading">
              <h3>
                {old
                  ? "Edit holiday classification"
                  : "Add an official holiday"}
              </h3>
              <button
                type="button"
                className="icon-button"
                aria-label="Close holiday editor"
                onClick={() => setEditor(null)}
              >
                <X size={18} />
              </button>
            </div>
            <div className="refund-grid">
              <label className="field">
                <span>Date · Manila</span>
                <input
                  name="date"
                  type="date"
                  min="2000-01-01"
                  max="2100-12-31"
                  defaultValue={old?.date || todayInManila()}
                  required
                />
              </label>
              <label className="field">
                <span>Holiday name</span>
                <input
                  name="name"
                  maxLength={160}
                  defaultValue={old?.name}
                  required
                />
              </label>
              <label className="field">
                <span>Official classification</span>
                <select name="kind" defaultValue={old?.kind || "regular"}>
                  {Object.entries(HOLIDAY_LABELS).map(([value, label]) => (
                    <option value={value} key={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>Applies in</span>
                <select name="scope" defaultValue={old?.scope || "quezon_city"}>
                  <option value="national">Nationwide</option>
                  <option value="ncr">NCR</option>
                  <option value="quezon_city">Quezon City</option>
                </select>
              </label>
              <label className="field">
                <span>Official source URL · HTTPS</span>
                <input
                  name="source_url"
                  type="url"
                  pattern="https://.*"
                  maxLength={1000}
                  defaultValue={old?.source_url}
                  required
                />
              </label>
              <label className="field">
                <span>Law / proclamation / advisory</span>
                <input
                  name="source_reference"
                  maxLength={250}
                  defaultValue={old?.source_reference}
                  required
                />
              </label>
              <label className="field">
                <span>Reason for this change</span>
                <textarea name="reason" required maxLength={1000} />
              </label>
              <label className="holiday-check">
                <input
                  type="checkbox"
                  name="active"
                  defaultChecked={old?.active ?? true}
                />
                <span>
                  Active calendar entry. Uncheck only when officially superseded
                  or entered incorrectly.
                </span>
              </label>
            </div>
            <p className="form-note">
              One classification per date. For overlapping holidays, use the
              official combined classification and cite its advisory. Special
              working days have no holiday premium.
            </p>
            <div className="staff-actions">
              <button className="button primary" disabled={busy}>
                {busy ? "Saving…" : "Save holiday"}
              </button>
              <button
                className="button secondary"
                type="button"
                onClick={() => setEditor(null)}
              >
                Cancel
              </button>
            </div>
          </form>
        )}
        <label className="field holiday-year">
          <span>Calendar year</span>
          <input
            type="number"
            min="2000"
            max="2100"
            value={year}
            onChange={(e) => setYear(e.target.value)}
          />
        </label>
        <p className="form-note">
          {year === "2027"
            ? "Eid dates awaiting proclamation are not guessed. "
            : ""}
          January 6 is a special working holiday under RA 12218 unless changed
          by proclamation; August 19 is special non-working in Quezon City under
          RA 6741.
        </p>
      </div>
      <div className="table-scroll">
        <table>
          <caption className="sr-only">
            Holiday calendar and official sources
          </caption>
          <thead>
            <tr>
              <th>Date</th>
              <th>Holiday</th>
              <th>Classification</th>
              <th>Source</th>
              <th>Status</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((h) => (
              <tr key={h.id}>
                <td>{displayDate(h.date)}</td>
                <td>
                  <strong>{h.name}</strong>
                  <small className="account-block">
                    {h.scope.replaceAll("_", " ")}
                  </small>
                </td>
                <td>{HOLIDAY_LABELS[h.kind]}</td>
                <td>
                  <a
                    className="text-link"
                    href={h.source_url}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {h.source_reference}
                    <ExternalLink size={12} aria-hidden="true" />
                  </a>
                </td>
                <td>
                  <span className={`badge ${h.active ? "success" : "neutral"}`}>
                    {h.active ? "Active" : "Superseded"}
                  </span>
                </td>
                <td>
                  <button
                    className="button secondary compact"
                    onClick={() => prepareEdit(h)}
                    disabled={busy}
                  >
                    <Pencil size={14} aria-hidden="true" />
                    Edit
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="holiday-body">
        <details>
          <summary>Annual calendar coverage</summary>
          <p className="form-note">
            {coverage
              ? `Official base calendar recorded for ${year}. Review later proclamations each cutoff.`
              : `No coverage recorded for ${year}. Add the official annual calendar and its holiday dates.`}
          </p>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              await run("holiday_year", {
                ...Object.fromEntries(f.entries()),
                year: Number(year),
                version: coverage?.version,
              });
            }}
            className="form-grid"
          >
            <label className="field">
              <span>Annual proclamation URL</span>
              <input
                type="url"
                pattern="https://.*"
                name="source_url"
                defaultValue={coverage?.source_url}
                key={`${year}-url`}
                required
                maxLength={1000}
              />
            </label>
            <label className="field">
              <span>Proclamation reference</span>
              <input
                name="source_reference"
                defaultValue={coverage?.source_reference}
                key={`${year}-ref`}
                required
                maxLength={250}
              />
            </label>
            <label className="field">
              <span>Calendar review reason</span>
              <input name="reason" required maxLength={1000} />
            </label>
            <button className="button secondary" disabled={busy}>
              Save year coverage
            </button>
          </form>
        </details>
        <details
          onToggle={async (e) => {
            if (!e.currentTarget.open || history || ws.mode === "demo") return;
            const response = await getBackend()!.rpc("garden_holiday_history");
            if (response.error)
              setError("Unable to load revision history. Try again.");
            else setHistory(response.data);
          }}
        >
          <summary>Holiday revision history</summary>
          <p className="form-note">
            The latest 100 calendar, review and eligibility changes. Saved
            statements retain their own calendar evidence.
          </p>
          {ws.mode === "demo" && (
            <p className="muted">
              Revision history is retained in the shared live workspace.
            </p>
          )}
          {history?.map((r) => {
            const row = r.after_record || r.before_record || {};
            const before = r.before_record?.kind;
            return (
              <div className="holiday-revision" key={r.id}>
                <strong>
                  {String(
                    row.name ||
                      row.date ||
                      row.holiday_date ||
                      row.period_start ||
                      row.year ||
                      "Holiday policy",
                  )}
                </strong>
                <p>
                  {r.action} ·{" "}
                  {new Date(r.occurred_at).toLocaleString("en-PH", {
                    timeZone: "Asia/Manila",
                  })}{" "}
                  Manila · version {String(row.version || "—")}
                </p>
                {row.kind ? (
                  <p>
                    {before && before !== row.kind
                      ? `${String(before)} → `
                      : ""}
                    {HOLIDAY_LABELS[row.kind as Holiday["kind"]]}
                  </p>
                ) : null}
                {row.reason ? <p>{String(row.reason)}</p> : null}
                {row.source_url ? (
                  <a
                    href={String(row.source_url)}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {String(row.source_reference || "Official source")}
                  </a>
                ) : null}
              </div>
            );
          })}
          {history?.length === 0 && <p>No changes recorded.</p>}
        </details>
        <details className="holiday-eligibility">
          <summary>Resolve unworked regular-holiday eligibility</summary>
          <p className="form-note">
            Use for missing preceding-workday history or a more favorable
            company benefit. Verified eligible pay cannot be removed. Finalized
            periods remain locked.
          </p>
          <form
            className="refund-grid"
            onSubmit={async (e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              await run("holiday_eligibility", {
                ...Object.fromEntries(f.entries()),
                eligible: f.get("eligible") === "true",
              });
            }}
          >
            <label className="field">
              <span>Employee</span>
              <select name="employee_id" required>
                <option value="">Choose employee</option>
                {data.employees.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Regular holiday date</span>
              <input type="date" name="date" required />
            </label>
            <label className="field">
              <span>Verified entitlement</span>
              <select name="eligible">
                <option value="true">Eligible · pay holiday benefit</option>
                <option value="false">Not eligible · verified evidence</option>
              </select>
            </label>
            <label className="field">
              <span>Verification reason</span>
              <textarea name="reason" required maxLength={1000} />
            </label>
            <button className="button secondary" disabled={busy}>
              Save eligibility review
            </button>
          </form>
        </details>
      </div>
    </section>
  );
}
