import { parseMoney } from "./finance";
export const RECEIPT_LIMIT = 3_000_000;
export type Resolution = "refund" | "reschedule" | "voucher";
export interface RefundForm {
  email: string;
  name: string;
  phone: string;
  booking_reference: string;
  service: "court" | "open_play";
  court: string;
  court_hours_used?: number | null; // Missing in historical submissions.
  starts_at: string;
  ends_at: string;
  reason: "Rain" | "Emergency";
  explanation: string;
  resolution: Resolution;
  amount_cents: number;
  mode: "gcash" | "bank" | "cash" | ""; // cash is retained only for historical requests
  bank_name: string;
  account_name: string;
  account_number: string;
  preferred_start: string;
  preferred_end: string;
  confirmed_start?: string;
  confirmed_end?: string;
  replacement_reference?: string;
}
export interface RefundRequest {
  id: string;
  code: string;
  submitted_at: string;
  data: RefundForm;
  version: number;
  state: "pending" | "approved" | "rejected" | "completed";
  booking_key: string | null;
  category_id: string | null;
  approved_cents: number;
  approved_at: string | null;
  note: string;
  receipt_path: string;
}
export interface RefundPayment {
  id: string;
  request_id: string;
  paid_on: string;
  amount_cents: number;
  account: "cash" | "bank";
  reference: string;
  income_id: string | null;
  expense_id?: string | null;
  created_expense?: boolean;
  onda_identity: string | null;
  voided_at: string | null;
  reason: string;
  created_income?: boolean;
}
export interface CustomerVoucher {
  id: string;
  request_id: string;
  code: string;
  amount_cents: number;
  issued_at: string;
  voided_at: string | null;
  reason: string;
}
export interface VoucherRedemption {
  id: string;
  voucher_id: string;
  used_on: string;
  booking_reference: string;
  amount_cents: number;
  voided_at: string | null;
  reason: string;
}
export interface RefundSummary {
  paid_cents: number;
  outstanding_refunds_cents: number;
  voucher_credit_cents: number;
  pending_count: number;
  overdue_count: number;
}
export interface RefundWorkspace {
  imported_returns?: {
    identity: string;
    reference: string;
    date: string;
    amount_cents: number;
    account: string;
    request_id: string | null;
  }[];
  requests: RefundRequest[];
  payments: RefundPayment[];
  vouchers: CustomerVoucher[];
  redemptions: VoucherRedemption[];
  summary: RefundSummary;
}
export interface RefundFinance {
  payments: {
    id: string;
    request_id: string;
    paid_on: string;
    amount_cents: number;
    account: string;
    reference: string;
    voided_at: string | null;
  }[];
  credits: {
    id: string;
    amount_cents: number;
    issued_at: string;
    voided_at: string | null;
  }[];
  redemptions: {
    voucher_id: string;
    amount_cents: number;
    used_on: string;
    voided_at: string | null;
  }[];
  obligations: {
    id: string;
    approved_at: string;
    amount_cents: number;
    state: string;
  }[];
}
export interface ReconciliationEvidence {
  account: string;
  as_of: string;
  ledger_cents: number;
  observed_cents: number;
  stale: boolean;
}
export function refundFinanceSummary(
  source: RefundFinance | undefined,
  start: string,
  end: string,
  asOf: string,
) {
  const day = (s: string) =>
    new Date(Date.parse(s) + 8 * 3600000).toISOString().slice(0, 10);
  const allPayments = (source?.payments || []).filter((p) => !p.voided_at),
    payments = allPayments.filter((p) => p.paid_on <= asOf);
  const obligations = (source?.obligations || []).filter(
    (o) => day(o.approved_at) <= asOf,
  );
  const unpaid = (o: RefundFinance["obligations"][number]) =>
    Math.max(
      0,
      o.amount_cents -
        payments
          .filter((p) => p.request_id === o.id)
          .reduce((n, p) => n + p.amount_cents, 0),
    );
  return {
    paid_cents: allPayments
      .filter((p) => p.paid_on >= start && p.paid_on <= end)
      .reduce((n, p) => n + p.amount_cents, 0),
    outstanding_refunds_cents: obligations.reduce((n, o) => n + unpaid(o), 0),
    overdue_count: obligations.filter(
      (o) =>
        day(new Date(Date.parse(o.approved_at) + 3 * 86400000).toISOString()) <
          asOf && unpaid(o) > 0,
    ).length,
    voucher_credit_cents: (source?.credits || [])
      .filter((v) => !v.voided_at && day(v.issued_at) <= asOf)
      .reduce(
        (n, v) =>
          n +
          v.amount_cents -
          (source?.redemptions || [])
            .filter(
              (d) => d.voucher_id === v.id && !d.voided_at && d.used_on <= asOf,
            )
            .reduce((n, d) => n + d.amount_cents, 0),
        0,
      ),
  };
}
export function manilaInstant(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(value))
    throw Error("Choose a valid session date and time.");
  const date = new Date(value + "+08:00");
  if (
    !Number.isFinite(date.valueOf()) ||
    new Date(date.valueOf() + 8 * 3600000).toISOString().slice(0, 16) !==
      value.slice(0, 16)
  )
    throw Error("Choose a valid session date and time.");
  return date.toISOString();
}
export function validateRefundForm(
  input: Record<string, unknown>,
  now = new Date(),
): RefundForm {
  const str = (key: string, max: number, required = false) => {
    const v = String(input[key] ?? "").trim();
    if (
      (required && !v) ||
      v.length > max ||
      /[\u0000-\u0008\u000b-\u001f]/.test(v)
    )
      throw Error(`Check ${key.replaceAll("_", " ")}.`);
    return v;
  };
  const email = str("email", 254, true).toLowerCase(),
    name = str("name", 120, true),
    phone = str("phone", 30, true);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    throw Error("Enter a valid email address.");
  if (
    !/^\+?[\d\s()-]{7,30}$/.test(phone) ||
    phone.replace(/\D/g, "").length < 7
  )
    throw Error("Enter a valid phone number.");
  const service = str("service", 20),
    court = str("court", 1);
  if (
    !["court", "open_play"].includes(service) ||
    (service === "court" && !["1", "2", "3"].includes(court))
  )
    throw Error("Choose the reservation type and court.");
  const starts_at = manilaInstant(str("starts_at", 25, true)),
    ends_at = manilaInstant(str("ends_at", 25, true));
  if (
    ends_at <= starts_at ||
    Date.parse(ends_at) - Date.parse(starts_at) > 86400000
  )
    throw Error("The session end must follow its start, within 24 hours.");
  if (now.valueOf() < Date.parse(starts_at) - 48 * 3600000)
    throw Error(
      "Requests open 48 hours before the session starts. Please return within that window.",
    );
  const reason = str("reason", 20),
    resolution = str("resolution", 20);
  if (
    !["Rain", "Emergency"].includes(reason) ||
    !["refund", "reschedule", "voucher"].includes(resolution)
  )
    throw Error("Choose a reason and request type.");
  const amount_cents = parseMoney(str("amount", 30, true));
  let court_hours_used: number | null = null;
  if (service === "court" && resolution === "refund") {
    const hours = str("court_hours_used", 8, true);
    if (!/^\d{1,2}(\.\d{1,2})?$/.test(hours))
      throw Error(
        "Enter hours of court used as zero or a positive number with up to two decimal places.",
      );
    court_hours_used = Number(hours);
    if (
      court_hours_used * 3600000 >
      Date.parse(ends_at) - Date.parse(starts_at)
    )
      throw Error(
        "Hours of court used cannot exceed your reserved session’s duration.",
      );
  }
  if (!amount_cents) throw Error("Enter the amount paid.");
  const mode = resolution === "refund" ? str("mode", 10) : "";
  if (resolution === "refund" && !["gcash", "bank"].includes(mode))
    throw Error("Choose GCash or Bank for the refund.");
  const bank = mode === "bank",
    receiving = resolution === "refund";
  const bank_name = bank
      ? str("bank_name", 100, true)
      : mode === "gcash"
        ? "GCash"
        : "",
    account_name = receiving ? str("account_name", 120, true) : "";
  let account_number = receiving ? str("account_number", 50, true) : "";
  if (
    bank &&
    (!/^[\d -]{4,50}$/.test(account_number) ||
      account_number.replace(/\D/g, "").length < 4)
  )
    throw Error("Enter a valid bank account number.");
  if (mode === "gcash") {
    const mobile = account_number.replace(/[\s()-]/g, "");
    if (!/^(?:09\d{9}|\+?639\d{9})$/.test(mobile))
      throw Error(
        "Enter a valid GCash mobile number, such as 09171234567 or +639171234567.",
      );
    account_number = mobile.startsWith("09")
      ? mobile
      : "0" + mobile.replace(/^\+/, "").slice(2);
  }
  const preferred_start =
    resolution === "reschedule"
      ? manilaInstant(str("preferred_start", 25, true))
      : "";
  const preferred_end =
    resolution === "reschedule"
      ? manilaInstant(str("preferred_end", 25, true))
      : "";
  if (
    preferred_start &&
    (preferred_end <= preferred_start ||
      Date.parse(preferred_start) <= now.valueOf() ||
      Date.parse(preferred_end) - Date.parse(preferred_start) > 86400000)
  )
    throw Error(
      "Choose a future replacement session, with its end after its start.",
    );
  return {
    email,
    name,
    phone,
    booking_reference: str("booking_reference", 100).toUpperCase(),
    service: service as RefundForm["service"],
    court: service === "court" ? court : "",
    court_hours_used,
    starts_at,
    ends_at,
    reason: reason as RefundForm["reason"],
    explanation: str("explanation", 1500),
    resolution: resolution as Resolution,
    amount_cents,
    mode: mode as RefundForm["mode"],
    bank_name,
    account_name,
    account_number,
    preferred_start,
    preferred_end,
  };
}
export function receiptType(bytes: Uint8Array) {
  if (bytes.length < 12 || bytes.length > RECEIPT_LIMIT)
    throw Error("Upload one receipt image up to 3 MB.");
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    return "image/jpeg";
  if ([137, 80, 78, 71, 13, 10, 26, 10].every((b, i) => bytes[i] === b))
    return "image/png";
  if (
    String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" &&
    String.fromCharCode(...bytes.slice(8, 12)) === "WEBP"
  )
    return "image/webp";
  throw Error("Use a JPG, PNG or WebP receipt screenshot.");
}
export function requestPaid(w: RefundWorkspace, id: string) {
  return w.payments
    .filter((p) => p.request_id === id && !p.voided_at)
    .reduce((n, p) => n + p.amount_cents, 0);
}
export function voucherBalance(w: RefundWorkspace, v: CustomerVoucher) {
  return v.voided_at
    ? 0
    : v.amount_cents -
        w.redemptions
          .filter((r) => r.voucher_id === v.id && !r.voided_at)
          .reduce((n, r) => n + r.amount_cents, 0);
}
