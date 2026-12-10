"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useWorkspace } from "./workspace-provider";
import { getBackend } from "@/lib/backend";
import { money, periodRange } from "@/lib/finance";
import { canManage } from "@/lib/access";
import type { RefundSummary } from "@/lib/refunds";
export function RefundActionSummary() {
  const ws = useWorkspace(),
    [summary, setSummary] = useState<RefundSummary | null>(null),
    [error, setError] = useState("");
  useEffect(() => {
    let mounted = true;
    async function load() {
      if (ws.mode === "demo") {
        setSummary({
          pending_count: 1,
          overdue_count: 0,
          outstanding_refunds_cents: 0,
          voucher_credit_cents: 100000,
          paid_cents: 0,
        });
        return;
      }
      const range = periodRange(ws.period, ws.reference),
        r = await getBackend()?.rpc("garden_refund_summary", {
          p_start: range.start,
          p_end: range.end,
          p_asof: ws.asOf,
        });
      if (!mounted) return;
      if (r?.error)
        setError("Unable to load customer credit summary. Refresh to retry.");
      else if (r) {
        setSummary(r.data);
        setError("");
      }
    }
    void load();
    return () => {
      mounted = false;
    };
  }, [ws.mode, ws.period, ws.reference, ws.asOf, ws.syncedAt]);
  return (
    <section className="panel cash-help">
      <span className="eyebrow">CUSTOMER REQUESTS & CREDIT</span>
      <h2>Refunds and vouchers</h2>
      {error && <p className="error-box">{error}</p>}
      {summary ? (
        <>
          <p>
            <b>{summary.pending_count}</b> requests awaiting review ·{" "}
            <b>{summary.overdue_count}</b> refunds beyond three calendar days.
          </p>
          <p>
            Approved refunds unpaid:{" "}
            <b>{money(summary.outstanding_refunds_cents)}</b> · Unused vouchers:{" "}
            <b>{money(summary.voucher_credit_cents)}</b>
          </p>
          <p className="refund-inline-note">
            Outstanding credit is separate from available cash. Actual paid
            refunds are counted once in the recorded result. New tracker
            payments are expenses. Refresh the workspace to check for new
            requests.
          </p>
        </>
      ) : (
        <p>Loading customer credit summary…</p>
      )}
      {canManage(ws.profile, "finance") && (
        <Link href="/refunds/" className="button secondary">
          Review requests
        </Link>
      )}
    </section>
  );
}
