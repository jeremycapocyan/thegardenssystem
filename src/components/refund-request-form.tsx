"use client";
import { useRef, useState } from "react";
import { validateRefundForm, RECEIPT_LIMIT } from "@/lib/refunds";
import { LoaderCircle, CheckCircle2 } from "lucide-react";
export function RefundRequestForm() {
  const [resolution, setResolution] = useState("refund"),
    [service, setService] = useState("court"),
    [mode, setMode] = useState("gcash");
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [code, setCode] = useState(""),
    [duplicate, setDuplicate] = useState(false);
  const id = useRef(crypto.randomUUID()),
    running = useRef(false);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    try {
      const form = new FormData(e.currentTarget);
      validateRefundForm(Object.fromEntries(form));
      const file = form.get("receipt");
      if (!(file instanceof File) || !file.size || file.size > RECEIPT_LIMIT)
        throw Error("Choose one receipt screenshot up to 3 MB.");
      form.set("id", id.current);
      const r = await fetch("/api/refunds/submit/", {
        method: "POST",
        body: form,
      });
      const body = await r.json();
      if (!r.ok)
        throw Error(body.message || "Unable to submit. Please try again.");
      setCode(body.code);
      setDuplicate(body.duplicate === true);
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Connection failed. Retry with the same details; repeated taps will not create another request.",
      );
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  return (
    <main className="customer-request" id="main-content">
      <header className="customer-request-brand">
        <img
          src="/brand/gardens-crest.jpg"
          alt="The Gardens crest"
          width="70"
          height="70"
        />
        <div>
          <span className="eyebrow">THE GARDENS</span>
          <h1>Let’s sort your booking.</h1>
          <p>Refund, reschedule or keep your payment as a voucher.</p>
        </div>
      </header>
      {code ? (
        <section className="panel customer-request-success">
          <CheckCircle2 size={42} />
          <h2>
            {duplicate
              ? "An earlier request already exists."
              : "We received your request."}
          </h2>
          {duplicate && (
            <p>
              We kept the existing request and its reference. Please contact The
              Gardens if you want to change that request’s details or
              resolution.
            </p>
          )}
          <p>Keep this reference for your follow-up:</p>
          <strong>{code}</strong>
          <p>
            An admin will verify the original booking and receipt. Approved
            refunds are processed within 2–3 calendar days after approval. This
            submission does not confirm a refund or replacement booking.
          </p>
          <a className="button secondary" href="/refund-request/">
            Start another request
          </a>
        </section>
      ) : (
        <>
          <aside className="customer-request-policy">
            <strong>Before you submit</strong>
            <p>
              Requests open 48 hours before your original session starts and
              remain available afterward. Approved refunds are processed within{" "}
              <b>2–3 calendar days after approval</b>. Replacement sessions
              depend on availability. Vouchers have no expiry.
            </p>
          </aside>
          <form
            className="panel customer-request-form"
            onSubmit={(e) => void submit(e)}
            onChange={() => {
              if (!running.current) id.current = crypto.randomUUID();
            }}
          >
            <fieldset disabled={busy}>
              <legend>1. Your details</legend>
              <div className="refund-grid">
                <label className="field">
                  <span>Name</span>
                  <input
                    name="name"
                    autoComplete="name"
                    required
                    maxLength={120}
                  />
                </label>
                <label className="field">
                  <span>Email address</span>
                  <input
                    name="email"
                    type="email"
                    autoComplete="email"
                    required
                    maxLength={254}
                  />
                </label>
                <label className="field">
                  <span>Phone number</span>
                  <input
                    name="phone"
                    type="tel"
                    autoComplete="tel"
                    required
                    maxLength={30}
                  />
                </label>
                <label className="field">
                  <span>Booking / payment reference (if available)</span>
                  <input
                    name="booking_reference"
                    maxLength={100}
                    placeholder="BK-… or ER-…"
                  />
                </label>
              </div>
            </fieldset>
            <fieldset disabled={busy}>
              <legend>2. Original booking</legend>
              <div className="refund-grid">
                <label className="field">
                  <span>Booking type</span>
                  <select
                    name="service"
                    value={service}
                    onChange={(e) => setService(e.target.value)}
                  >
                    <option value="court">Court reservation</option>
                    <option value="open_play">Open play</option>
                  </select>
                </label>
                {service === "court" && (
                  <label className="field">
                    <span>Court</span>
                    <select name="court" required>
                      <option value="">Choose court</option>
                      {[1, 2, 3].map((n) => (
                        <option key={n} value={n}>
                          Court {n}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <label className="field">
                  <span>Session start · Manila time</span>
                  <input name="starts_at" type="datetime-local" required />
                </label>
                <label className="field">
                  <span>Session end · Manila time</span>
                  <input name="ends_at" type="datetime-local" required />
                </label>
              </div>
              <p className="muted">
                For overnight sessions, choose the following date for the end
                time.
              </p>
            </fieldset>
            <fieldset disabled={busy}>
              <legend>3. What would you like to do?</legend>
              <div className="refund-grid">
                <label className="field">
                  <span>Request type</span>
                  <select
                    name="resolution"
                    value={resolution}
                    onChange={(e) => setResolution(e.target.value)}
                  >
                    <option value="refund">Refund</option>
                    <option value="reschedule">Reschedule</option>
                    <option value="voucher">Voucher</option>
                  </select>
                </label>
                <label className="field">
                  <span>Reason</span>
                  <select name="reason" required>
                    <option value="">Choose reason</option>
                    <option>Rain</option>
                    <option>Emergency</option>
                  </select>
                </label>
                <label className="field">
                  <span>Full amount paid (₱)</span>
                  <input
                    name="amount"
                    inputMode="decimal"
                    placeholder="1,000.00"
                    required
                    maxLength={30}
                  />
                </label>
                {resolution === "refund" && (
                  <label className="field">
                    <span>Mode of refund</span>
                    <select
                      name="mode"
                      value={mode}
                      onChange={(e) => setMode(e.target.value)}
                    >
                      <option value="gcash">GCash</option>
                      <option value="bank">Bank</option>
                    </select>
                  </label>
                )}
                {service === "court" && resolution === "refund" && (
                  <label className="field">
                    <span>Hours of court used</span>
                    <input
                      name="court_hours_used"
                      type="number"
                      inputMode="decimal"
                      min="0"
                      max="24"
                      step="0.01"
                      required
                      placeholder="e.g. 1.5"
                    />
                    <small>
                      Enter 0 if you did not use the court. For example, 1.5
                      means 1 hour and 30 minutes. Do not exceed your reserved
                      session’s duration.
                    </small>
                  </label>
                )}
                {resolution === "refund" && (
                  <>
                    {mode === "bank" && (
                      <label className="field">
                        <span>Bank name</span>
                        <input name="bank_name" required maxLength={100} />
                      </label>
                    )}
                    <label className="field" key={`${mode}-account-name`}>
                      <span>
                        {mode === "gcash"
                          ? "GCash account name"
                          : "Bank account name"}
                      </span>
                      <input name="account_name" required maxLength={120} />
                    </label>
                    <label className="field" key={`${mode}-account-number`}>
                      <span>
                        {mode === "gcash"
                          ? "GCash mobile number"
                          : "Bank account number"}
                      </span>
                      <input
                        name="account_number"
                        inputMode={mode === "gcash" ? "tel" : "numeric"}
                        placeholder={
                          mode === "gcash" ? "09171234567" : undefined
                        }
                        required
                        maxLength={50}
                      />
                    </label>
                  </>
                )}
                {resolution === "reschedule" && (
                  <>
                    <label className="field">
                      <span>Preferred new start · Manila time</span>
                      <input
                        name="preferred_start"
                        type="datetime-local"
                        required
                      />
                    </label>
                    <label className="field">
                      <span>Preferred new end · Manila time</span>
                      <input
                        name="preferred_end"
                        type="datetime-local"
                        required
                      />
                    </label>
                  </>
                )}
              </div>
              {resolution === "voucher" && (
                <p className="setup-note">
                  Once approved, your full verified payment becomes a voucher
                  with no expiry. Staff record its use against future bookings.
                  No cash is refunded.
                </p>
              )}
              <label className="field">
                <span>Additional details (optional)</span>
                <textarea name="explanation" rows={3} maxLength={1500} />
              </label>
              <label className="field">
                <span>Receipt screenshot · JPG, PNG or WebP · up to 3 MB</span>
                <input
                  name="receipt"
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  required
                />
              </label>
              <label className="refund-honeypot" aria-hidden="true">
                Website
                <input name="website" tabIndex={-1} autoComplete="off" />
              </label>
              <p className="muted">
                Your contact information, receipt and bank details are used to
                review and process this request. Only authorized Finance admins
                can review these details.
              </p>
              <label className="refund-check">
                <input type="checkbox" required />I confirm the details and
                receipt belong to my booking and the amount is accurate.
              </label>
              {error && (
                <p className="error-box" role="alert">
                  {error}
                </p>
              )}
              <button className="button primary" type="submit" disabled={busy}>
                {busy && <LoaderCircle className="spin" size={16} />}{" "}
                {busy ? "Submitting…" : "Submit request"}
              </button>
            </fieldset>
          </form>
        </>
      )}
      <footer className="customer-request-footer">
        The Gardens Pickleball Courts · Philippine pesos · Asia/Manila
      </footer>
    </main>
  );
}
