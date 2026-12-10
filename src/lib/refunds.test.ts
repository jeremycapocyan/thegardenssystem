import test from "node:test";
import assert from "node:assert/strict";
import {
  validateRefundForm,
  receiptType,
  refundFinanceSummary,
} from "./refunds";
const input = () => ({
  email: "Customer@EXAMPLE.test",
  name: "Sample Customer",
  phone: "09123456789",
  service: "court",
  court: "2",
  court_hours_used: "0",
  starts_at: "2026-12-05T19:00",
  ends_at: "2026-12-05T21:00",
  reason: "Rain",
  resolution: "refund",
  amount: "1,025.50",
  mode: "bank",
  bank_name: "Example Bank",
  account_name: "Sample Customer",
  account_number: "12345678",
});
test("requests open precisely 48 hours before Manila start and have no deadline afterward", () => {
  assert.throws(
    () => validateRefundForm(input(), new Date("2026-12-03T10:59:59Z")),
    /48 hours/,
  );
  const r = validateRefundForm(input(), new Date("2026-12-03T11:00:00Z"));
  assert.equal(r.starts_at, "2026-12-05T11:00:00.000Z");
  assert.equal(r.amount_cents, 102550);
  assert.equal(r.email, "customer@example.test");
  assert.doesNotThrow(() =>
    validateRefundForm(input(), new Date("2027-01-01T00:00:00Z")),
  );
});
test("conditional fields, real dates, overnight ends and future reschedules are validated", () => {
  const now = new Date("2026-12-04T00:00:00Z");
  assert.throws(
    () => validateRefundForm({ ...input(), account_number: "" }, now),
    /account number/,
  );
  assert.throws(
    () =>
      validateRefundForm({ ...input(), starts_at: "2026-02-30T19:00" }, now),
    /valid session/,
  );
  assert.throws(
    () => validateRefundForm({ ...input(), ends_at: "2026-12-05T18:00" }, now),
    /session end/,
  );
  assert.doesNotThrow(() =>
    validateRefundForm({ ...input(), ends_at: "2026-12-06T01:00" }, now),
  );
  const v = validateRefundForm(
    { ...input(), resolution: "voucher", bank_name: "", account_number: "" },
    now,
  );
  assert.equal(v.mode, "");
  assert.equal(v.account_number, "");
  assert.throws(
    () =>
      validateRefundForm(
        {
          ...input(),
          resolution: "reschedule",
          preferred_start: "2026-12-03T19:00",
          preferred_end: "2026-12-03T21:00",
        },
        now,
      ),
    /future replacement/,
  );
});
test("only receipt image signatures within the upload limit are accepted", () => {
  assert.throws(
    () => receiptType(new TextEncoder().encode("<svg>unsafe document</svg>")),
    /JPG/,
  );
  assert.equal(
    receiptType(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0])),
    "image/png",
  );
  assert.throws(() => receiptType(new Uint8Array(3000001)), /3 MB/);
});

test("court refunds require actual hours used, including zero, bounded by reserved duration", () => {
  const now = new Date("2026-12-06T00:00:00Z");
  for (const hours of ["0", "0.5", "1.25", "2"])
    assert.equal(
      validateRefundForm({ ...input(), court_hours_used: hours }, now)
        .court_hours_used,
      Number(hours),
    );
  for (const hours of [
    undefined,
    null,
    "",
    -1,
    "NaN",
    "Infinity",
    "1e0",
    "0.001",
    "2.01",
    true,
  ])
    assert.throws(
      () => validateRefundForm({ ...input(), court_hours_used: hours }, now),
      /court hours used|hours of court used|Hours of court used/,
    );
  const overnight = validateRefundForm(
    {
      ...input(),
      starts_at: "2026-12-05T23:00",
      ends_at: "2026-12-06T01:00",
      court_hours_used: "1.5",
    },
    now,
  );
  assert.equal(overnight.court_hours_used, 1.5);
  for (const changes of [
    { service: "open_play", court: "" },
    { resolution: "voucher" },
    {
      resolution: "reschedule",
      preferred_start: "2026-12-07T19:00",
      preferred_end: "2026-12-07T21:00",
    },
  ])
    assert.equal(
      validateRefundForm(
        { ...input(), ...changes, court_hours_used: undefined },
        now,
      ).court_hours_used,
      null,
    );
});
test("refunds require GCash or Bank receiving details and normalize Philippine GCash numbers", () => {
  const now = new Date("2026-12-04T00:00:00Z");
  assert.throws(
    () => validateRefundForm({ ...input(), mode: "cash" }, now),
    /GCash or Bank/,
  );
  assert.throws(
    () =>
      validateRefundForm({ ...input(), mode: "gcash", account_name: "" }, now),
    /account name/,
  );
  assert.throws(
    () =>
      validateRefundForm(
        { ...input(), mode: "gcash", account_number: "" },
        now,
      ),
    /account number/,
  );
  assert.throws(
    () =>
      validateRefundForm(
        { ...input(), mode: "gcash", account_number: "12345678" },
        now,
      ),
    /valid GCash/,
  );
  const r = validateRefundForm(
    {
      ...input(),
      mode: "gcash",
      bank_name: "",
      account_number: "+63 917 123 4567",
    },
    now,
  );
  assert.equal(r.account_number, "09171234567");
  assert.equal(r.bank_name, "GCash");
  assert.equal(r.account_name, "Sample Customer");
  assert.throws(
    () => validateRefundForm({ ...input(), bank_name: "" }, now),
    /bank name/,
  );
});
test("period refund totals and as-of customer liabilities use separate dates without subtracting refunds twice", () => {
  const s = {
    payments: [
      {
        id: "p",
        request_id: "r",
        paid_on: "2026-12-05",
        amount_cents: 100000,
        account: "bank",
        reference: "test",
        voided_at: null,
      },
    ],
    credits: [
      {
        id: "v",
        amount_cents: 50000,
        issued_at: "2026-12-01T00:00:00Z",
        voided_at: null,
      },
    ],
    redemptions: [
      {
        voucher_id: "v",
        used_on: "2026-12-04",
        amount_cents: 20000,
        voided_at: null,
      },
    ],
    obligations: [
      {
        id: "r",
        approved_at: "2026-12-01T00:00:00Z",
        amount_cents: 100000,
        state: "completed",
      },
    ],
  };
  const early = refundFinanceSummary(
    s,
    "2026-12-01",
    "2026-12-31",
    "2026-12-03",
  );
  assert.equal(early.paid_cents, 100000);
  assert.equal(early.outstanding_refunds_cents, 100000);
  assert.equal(early.voucher_credit_cents, 50000);
  const later = refundFinanceSummary(
    s,
    "2026-12-01",
    "2026-12-31",
    "2026-12-06",
  );
  assert.equal(later.outstanding_refunds_cents, 0);
  assert.equal(later.voucher_credit_cents, 30000);
});
