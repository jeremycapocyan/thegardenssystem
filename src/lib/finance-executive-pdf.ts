import { PDFDocument, PageSizes, rgb, type PDFPage } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { displayDate, money } from "./finance";
import type { FinanceReport } from "./finance-report";
import type { TimesheetPdfAssets } from "./timesheet-pdf";
import { executiveAnalysis } from "./finance-executive";

const navy = rgb(0, 0.106, 0.239),
  burgundy = rgb(0.557, 0.188, 0.188),
  gold = rgb(0.71, 0.545, 0.145),
  cream = rgb(0.98, 0.973, 0.925),
  muted = rgb(0.36, 0.38, 0.41),
  rule = rgb(0.85, 0.85, 0.81),
  white = rgb(1, 1, 1);

/** Two-page management brief; financial values come from the shared report model. */
export async function createExecutiveFinancePdf(
  r: FinanceReport,
  assets: TimesheetPdfAssets,
) {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  doc.setTitle(
    `The Gardens - CEO Finance Brief - ${r.options.start} to ${r.options.end}`,
  );
  doc.setAuthor("The Gardens");
  doc.setCreationDate(new Date(r.generatedAt));
  doc.setModificationDate(new Date(r.generatedAt));
  const font = await doc.embedFont(assets.regular, { subset: true });
  const bold = await doc.embedFont(assets.bold, { subset: true });
  if (!font.getCharacterSet().includes(0x20b1))
    throw Error("The report font must support Philippine pesos.");
  const chars = new Set(font.getCharacterSet());
  let replaced = false;
  const clean = (s: string) =>
    Array.from(s.replace(/[\u0000-\u001f]/g, " "))
      .map((c) => {
        if (chars.has(c.codePointAt(0)!)) return c;
        replaced = true;
        return "?";
      })
      .join("");
  const crest = await doc.embedJpg(assets.crest),
    logo = await doc.embedPng(assets.wordmark);
  const [w, h] = PageSizes.A4,
    m = 38,
    cw = w - 2 * m;
  const a = executiveAnalysis(r);
  const generated = new Intl.DateTimeFormat("en-PH", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  }).format(new Date(r.generatedAt));
  let page: PDFPage;
  function text(
    s: string,
    x: number,
    top: number,
    size = 9,
    strong = false,
    color = navy,
  ) {
    page.drawText(clean(s), {
      x,
      y: h - top - size,
      size,
      font: strong ? bold : font,
      color,
    });
  }
  function wrap(s: string, width: number, size: number, strong = false) {
    const face = strong ? bold : font,
      lines: string[] = [];
    let line = "";
    for (const word of clean(s).split(/\s+/)) {
      const next = line ? line + " " + word : word;
      if (face.widthOfTextAtSize(next, size) <= width) {
        line = next;
        continue;
      }
      if (line) {
        lines.push(line);
        line = "";
      }
      for (const c of word) {
        if (face.widthOfTextAtSize(line + c, size) > width && line) {
          lines.push(line);
          line = "";
        }
        line += c;
      }
    }
    if (line) lines.push(line);
    return lines;
  }
  function paragraph(
    s: string,
    x: number,
    top: number,
    width: number,
    size = 9,
    max = 4,
    strong = false,
    color = navy,
  ) {
    const lines = wrap(s, width, size, strong);
    const shown = lines.slice(0, max);
    if (lines.length > max) {
      let last = shown[max - 1];
      while ((strong ? bold : font).widthOfTextAtSize(last + "…", size) > width)
        last = last.slice(0, -1);
      shown[max - 1] = last + "…";
    }
    shown.forEach((line, i) =>
      text(line, x, top + i * (size + 4), size, strong, color),
    );
    return shown.length * (size + 4);
  }
  function right(
    s: string,
    edge: number,
    top: number,
    size = 9,
    strong = false,
    color = navy,
  ) {
    text(
      s,
      edge - (strong ? bold : font).widthOfTextAtSize(clean(s), size),
      top,
      size,
      strong,
      color,
    );
  }
  function line(top: number) {
    page.drawLine({
      start: { x: m, y: h - top },
      end: { x: w - m, y: h - top },
      thickness: 0.5,
      color: rule,
    });
  }
  function heading(s: string, top: number, note?: string) {
    text(s, m, top, 12, true);
    if (note) right(note, w - m, top + 3, 7.5, false, muted);
  }
  function amount(
    s: string,
    x: number,
    top: number,
    maxWidth: number,
    size = 17,
    color = navy,
  ) {
    while (bold.widthOfTextAtSize(clean(s), size) > maxWidth && size > 8)
      size -= 0.5;
    text(s, x, top, size, true, color);
  }
  function newPage(title: string, number: number) {
    page = doc.addPage(PageSizes.A4);
    page.drawRectangle({
      x: 0,
      y: h - 110,
      width: w,
      height: 110,
      color: navy,
    });
    page.drawImage(crest, { x: m, y: h - 68, width: 42, height: 42 });
    const lw = 145,
      lh = (lw * logo.height) / logo.width;
    page.drawImage(logo, {
      x: w - m - lw,
      y: h - 26 - lh,
      width: lw,
      height: lh,
    });
    text(title, m + 55, 28, 18, true, white);
    text(
      `${displayDate(r.options.start)} – ${displayDate(r.options.end)}`,
      m + 55,
      56,
      9,
      false,
      cream,
    );
    text(
      `${r.sample ? "FICTIONAL SAMPLE · " : ""}${a.complete ? "Recorded period results" : "PERIOD IN PROGRESS"}`,
      m,
      86,
      8,
      true,
      cream,
    );
    right(
      `Balances: ${displayDate(r.options.asOf)}`,
      w - m,
      86,
      8,
      false,
      cream,
    );
    line(797);
    text(
      `${r.sample ? "SAMPLE · " : ""}Confidential · Management use · ${number} / 2`,
      m,
      807,
      7,
      false,
      muted,
    );
    right(`${generated} Manila`, w - m, 807, 7, false, muted);
    paragraph(`Prepared by ${r.preparedBy}`, m, 822, cw, 6.5, 1, false, muted);
  }
  function card(
    label: string,
    value: string,
    x: number,
    top: number,
    width: number,
    hint: string,
    highlight = false,
  ) {
    page.drawRectangle({
      x,
      y: h - top - 72,
      width,
      height: 72,
      color: highlight ? navy : cream,
    });
    text(label, x + 12, top + 9, 8, true, highlight ? cream : muted);
    amount(value, x + 12, top + 26, width - 24, 18, highlight ? white : navy);
    paragraph(
      hint,
      x + 12,
      top + 54,
      width - 24,
      6.8,
      1,
      false,
      highlight ? cream : muted,
    );
  }
  newPage("CEO Finance Brief", 1);
  const cardWidth = (cw - 12) / 2;
  card(
    "Recorded income",
    money(r.cash.income),
    m,
    128,
    cardWidth,
    "Collections in the selected period",
  );
  card(
    "Expenses counted for payouts",
    money(r.payoutExpenses),
    m + cardWidth + 12,
    128,
    cardWidth,
    "Adjusted costs for the selected period",
  );
  card(
    "Income available for payouts",
    money(r.distribution.payout_basis_cents),
    m,
    212,
    cardWidth,
    "Before deductions for debts to Gardens",
    true,
  );
  card(
    "Tracked cash & accounts",
    a.balances ? money(a.balances.total) : "Unavailable",
    m + cardWidth + 12,
    212,
    cardWidth,
    "As-of balance · separate from profit",
  );

  heading("How payout costs are calculated", 307);
  const reconciliation: [string, number, boolean?][] = [
    ["Recorded business payments", r.cash.expense],
    [
      "Less: linked partner-funded purchases",
      r.distribution.funded_purchases_cents
        ? -r.distribution.funded_purchases_cents
        : 0,
    ],
    [
      "Add: reimbursements of linked purchases",
      r.distribution.reimbursed_cost_cents,
    ],
    ["Expenses counted for payouts", r.payoutExpenses, true],
    ["Recorded operating result (income less recorded payments)", r.cash.net],
  ];
  reconciliation.forEach(([label, value, strong], i) => {
    const top = 333 + i * 21;
    if (strong)
      page.drawRectangle({
        x: m,
        y: h - top - 19,
        width: cw,
        height: 22,
        color: cream,
      });
    text(label, m + 7, top, 8.3, !!strong);
    right(money(value), w - m - 7, top, 9, !!strong);
  });

  heading("Management assessment", 455);
  const used = paragraph(a.assessment, m, 480, cw, 9, 3);
  paragraph(a.adjustment, m, 484 + used, cw, 8.5, 4, false, muted);
  text(
    `Customer refunds paid: ${money(r.refunds.paid_cents)} · counted once in the recorded result`,
    m,
    582,
    7.5,
    false,
    muted,
  );

  heading(
    "Where recorded payments went",
    604,
    "Actual payments · before payout adjustments",
  );
  if (!a.categories.length)
    paragraph(
      "No business payments are recorded in this period.",
      m,
      635,
      cw,
      9,
      2,
      false,
      muted,
    );
  a.categories.forEach((c, i) => {
    const top = 632 + i * 29,
      pct = r.cash.expense > 0 ? (c.amount / r.cash.expense) * 100 : 0;
    paragraph(c.name, m, top, 205, 8, 1);
    page.drawRectangle({
      x: m + 218,
      y: h - top - 10,
      width: 145,
      height: 7,
      color: cream,
    });
    page.drawRectangle({
      x: m + 218,
      y: h - top - 10,
      width: 145 * Math.max(0, Math.min(1, pct / 100)),
      height: 7,
      color: i === 0 ? burgundy : gold,
    });
    right(`${money(c.amount)} · ${pct.toFixed(0)}%`, w - m, top, 7.5);
  });
  text(
    "Supporting transactions, warnings and registers remain in the Detailed report.",
    m,
    782,
    7,
    false,
    muted,
  );

  newPage("Cash & Priorities", 2);
  const small = (cw - 16) / 3;
  for (const [i, key] of (["cash", "bank", "booking"] as const).entries()) {
    card(
      key === "cash"
        ? "Cash on hand"
        : key === "bank"
          ? "Bank"
          : "Booking system",
      a.balances ? money(a.balances.balances[key]) : "Unavailable",
      m + i * (small + 8),
      128,
      small,
      "At the balance date",
    );
  }
  paragraph(
    a.allocationGap
      ? `Account assignments need review: receipts ${money(a.balances!.unassignedIn)}, payments ${money(a.balances!.unassignedOut)}, refunds ${money(a.balances!.unassignedRefunds)}. These are excluded above.`
      : a.balances
        ? "Tracked funds reflect opening balances and assigned money movements. Reconcile with cash counts, bank and booking statements; balances are not payout income."
        : `${a.balanceExplanation} Unavailable does not mean zero funds.`,
    m,
    211,
    cw,
    8,
    3,
    false,
    muted,
  );

  heading(
    "Obligations & capital recovery",
    262,
    `As of ${displayDate(r.options.asOf)}`,
  );
  [
    ["Gardens owes partners · cash advances outstanding", a.partnerDebt],
    ["Partners owe Gardens · capital recovery outstanding", a.capitalRecovery],
    ["Overdue fixed bills · months included in this report", a.overdueBills],
    ["Overdue installments · all registered agreements", a.overdueInstallments],
    ["Approved customer refunds · unpaid", r.refunds.outstanding_refunds_cents],
    ["Customer vouchers · unused credit", r.refunds.voucher_credit_cents],
  ].forEach(([label, value], i) => {
    text(String(label), m, 286 + i * 16, 8);
    right(money(Number(value)), w - m, 286 + i * 16, 8.5, true);
  });
  line(382);
  heading("Accumulated owner balances · 40% / 40% / 20%", 394);
  const month = a.fullMonth ? r.ownerMonths[0] : null;
  const confirmed = !!month?.confirmed;
  text(
    month
      ? `${confirmed ? "Confirmed monthly settlement" : "Monthly estimate · not confirmed"}${a.settlementReview ? " · REVIEW REQUIRED" : ""}`
      : "Historical unpaid balances included · estimates require confirmation",
    m,
    416,
    7.7,
    true,
    confirmed && a.settlementReview ? burgundy : muted,
  );
  const columns = [m, m + 190, m + 293, m + 397, w - m];
  text("Owner", columns[0], 438, 7.5, true);
  ["Earlier unpaid", "Month unpaid", "Estimates", "Confirmed owed"].forEach(
    (s, i) => right(s, columns[i + 1], 438, 7, true),
  );
  (["Genesis", "Ken", "Jeremy"] as const).forEach((owner, i) => {
    const row = r.cumulativeOwners.find((o) => o.owner === owner),
      top = 458 + i * 19;
    text(owner, m, top, 8.5, true);
    right(money(row?.previous_unpaid || 0), columns[1], top, 8.5);
    right(money(row?.selected_unpaid || 0), columns[2], top, 8.5);
    right(money(row?.estimated_unpaid || 0), columns[3], top, 8.5);
    right(money(row?.confirmed_unpaid || 0), columns[4], top, 8.5);
  });
  paragraph(
    "Through the report end month, with payments through the as-of date. Earlier/month unpaid includes estimates; only confirmed amounts are payable. Oldest unpaid month is settled first.",
    m,
    521,
    cw,
    7.5,
    2,
    false,
    muted,
  );
  text(
    `Capital returned through actual payouts: ${money(r.roi.capitalReturned)} · Still to recover: ${money(r.roi.ownerRemaining)}`,
    m,
    550,
    7.5,
    true,
  );

  heading("Three management priorities", 565);
  a.priorities.forEach((p, i) => {
    const top = 591 + i * 62;
    page.drawCircle({ x: m + 9, y: h - top - 9, size: 9, color: burgundy });
    text(String(i + 1), m + 6, top + 2, 8, true, white);
    text(p.title, m + 27, top, 9, true);
    paragraph(p.detail, m + 27, top + 17, cw - 27, 8, 3, false, muted);
  });
  text(
    "Review items are based on recorded data; exporting does not approve or pay anything.",
    m,
    782,
    7,
    false,
    muted,
  );
  if (replaced) {
    // Keep unsupported-character disclosure visible without expanding the brief.
    for (const p of doc.getPages())
      p.drawText(
        "Some unsupported characters displayed as ?; consult source records.",
        { x: m, y: 5, size: 6, font, color: muted },
      );
  }
  return new Uint8Array(await doc.save());
}
