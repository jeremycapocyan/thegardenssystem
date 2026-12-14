import { addDays, toDate } from "./finance";
import { payrollBounds } from "./payroll-periods";
import type { PayrollDay, PayrollPreview, TeamData } from "./team";

export type HolidayKind =
  | "regular"
  | "special_nonworking"
  | "special_working"
  | "double_regular"
  | "double_special";
export interface Holiday {
  id: string;
  date: string;
  name: string;
  kind: HolidayKind;
  scope: "national" | "ncr" | "quezon_city";
  source_url: string;
  source_reference: string;
  active: boolean;
  version: number;
  reason: string;
}
export interface HolidayYear {
  year: number;
  source_url: string;
  source_reference: string;
  version: number;
}
export interface HolidayPolicy {
  id: string;
  effective_from: string;
  location: string;
  rule_version: string;
  source_url: string;
}
export interface HolidayReview {
  id: string;
  period_start: string;
  fingerprint: string;
  reviewed_at: string;
}
export interface HolidayEligibility {
  id: string;
  employee_id: string;
  holiday_date: string;
  eligible: boolean;
  reason: string;
}
export interface HolidaySegment {
  date: string;
  name: string;
  kind: HolidayKind | "ordinary";
  multiplier: number;
  seconds: number;
  overtime: boolean;
  rest_day: boolean;
}
export interface HolidayFields {
  holiday_cents?: number;
  holiday_unworked_cents?: number;
  holiday_premium_cents?: number;
  additional_regular_seconds?: number;
  additional_regular_cents?: number;
  holiday_segments?: HolidaySegment[];
  holiday_name?: string;
  holiday_kind?: HolidayKind;
  holiday_eligibility?: string;
}
export interface HolidayReviewPreview {
  start: string;
  end: string;
  active: boolean;
  fingerprint: string;
  reviewed: boolean;
  holidays: Holiday[];
  missing_years: number[];
}
export const HOLIDAY_LABELS: Record<HolidayKind, string> = {
  regular: "Regular holiday",
  special_nonworking: "Special non-working",
  special_working: "Special working",
  double_regular: "Double regular holiday",
  double_special: "Double special non-working",
};
const rate = 8125;
const daily = (data: TeamData, eid: string, date: string) => {
  const employee = data.employees.find((e) => e.id === eid)!;
  const s = data.schedules
    .filter((s) => s.employee_id === eid && s.effective_from <= date)
    .sort((a, b) => b.effective_from.localeCompare(a.effective_from))[0];
  const o = data.overrides.find(
    (o) => o.employee_id === eid && o.work_date === date,
  );
  const start = (
      (o?.working && o.start_time) ||
      s?.start_time ||
      "15:30"
    ).slice(0, 5),
    end = ((o?.working && o.end_time) || s?.end_time || "23:30").slice(0, 5);
  const seconds =
    (new Date(`${date}T${end}:00+08:00`).valueOf() -
      new Date(`${date}T${start}:00+08:00`).valueOf()) /
    1000;
  const employed =
    employee.started_on <= date &&
    (!employee.ended_on || employee.ended_on >= date);
  const weekly = s?.weekdays.includes(toDate(date).getUTCDay()) ?? false;
  return {
    employed,
    working: employed && (o?.working ?? weekly),
    rest: o?.rest_day_for_premium ?? !weekly,
    seconds,
    base: Math.round((rate * seconds) / 3600),
  };
};
export const holidayMultiplier = (
  kind: HolidayKind | undefined,
  rest = false,
) => {
  if (kind === "regular") return rest ? 2.6 : 2;
  if (kind === "special_nonworking") return rest ? 1.5 : 1.3;
  if (kind === "double_regular") return rest ? 3.9 : 3;
  if (kind === "double_special") return rest ? 1.95 : 1.5;
  return 1;
};
const observed = (data: TeamData, date: string) =>
  data.holidays?.find((h) => h.active && h.date === date);
const localDate = (ms: number) =>
  new Date(ms + 8 * 3600000).toISOString().slice(0, 10);
export function holidayEligibility(
  data: TeamData,
  eid: string,
  date: string,
): { eligible: boolean | null; reason: string } {
  const decision = data.holiday_eligibility?.find(
    (e) => e.employee_id === eid && e.holiday_date === date,
  );
  if (decision) return { eligible: decision.eligible, reason: decision.reason };
  const employee = data.employees.find((e) => e.id === eid)!;
  for (
    let d = addDays(date, -1);
    d >= employee.started_on;
    d = addDays(d, -1)
  ) {
    const a = data.attendance.find(
      (a) => a.employee_id === eid && a.work_date === d && !a.voided,
    );
    const leave = data.requests.find(
      (r) =>
        r.employee_id === eid &&
        r.kind !== "advance" &&
        r.status === "approved" &&
        r.start_date! <= d &&
        r.end_date! >= d,
    );
    if (a) {
      if (!a.clock_out)
        return { eligible: null, reason: `${d}: preceding attendance is open` };
      if (new Date(a.clock_out) > new Date(a.clock_in))
        return { eligible: true, reason: `Worked ${d}` };
    }
    if (leave?.paid_leave) return { eligible: true, reason: `Paid leave ${d}` };
    const h = observed(data, d);
    if (!daily(data, eid, d).working || (h && h.kind !== "special_working"))
      continue;
    if (
      data.requests.some(
        (r) =>
          r.employee_id === eid &&
          r.kind !== "advance" &&
          r.status === "pending" &&
          r.start_date! <= d &&
          r.end_date! >= d,
      )
    )
      return {
        eligible: null,
        reason: `${d}: preceding leave needs a decision`,
      };
    return { eligible: false, reason: `No work or paid leave on ${d}` };
  }
  return {
    eligible: null,
    reason:
      "No preceding workday in employment records; verify holiday eligibility",
  };
}
// Demo fingerprints are not authorization tokens; live fingerprints are computed in PostgreSQL.
function fingerprint(value: unknown) {
  let hash = 2166136261;
  for (const char of JSON.stringify(value))
    hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return `demo:${hash >>> 0}`;
}
export function demoHolidayReview(
  data: TeamData,
  start: string,
  end: string,
): HolidayReviewPreview {
  const active =
    !!data.holiday_policy && start >= data.holiday_policy.effective_from;
  const missing_years = [
    ...new Set([
      Number(start.slice(0, 4)),
      Number(addDays(end, 1).slice(0, 4)),
    ]),
  ].filter((y) => !data.holiday_years?.some((r) => r.year === y));
  const holidays = (data.holidays || []).filter(
    (h) => h.active && h.date >= start && h.date <= end,
  );
  const fp = fingerprint([
    data.holiday_policy,
    (data.holidays || []).filter((h) => h.date <= addDays(end, 1)),
    data.holiday_years,
    start,
    end,
  ]);
  return {
    start,
    end,
    active,
    holidays,
    missing_years,
    fingerprint: fp,
    reviewed: !!data.holiday_reviews?.some(
      (r) => r.period_start === start && r.fingerprint === fp,
    ),
  };
}
export function applyHolidayPayroll(
  data: TeamData,
  eid: string,
  preview: PayrollPreview,
  now: Date,
): PayrollPreview {
  if (
    !data.holiday_policy ||
    preview.period_start < data.holiday_policy.effective_from
  )
    return preview;
  const result = structuredClone(preview),
    review = demoHolidayReview(data, result.period_start, result.period_end);
  result.holiday_policy = structuredClone(data.holiday_policy);
  result.holiday_calendar = structuredClone(
    (data.holidays || []).filter(
      (h) => h.date <= addDays(result.period_end, 1),
    ),
  );
  result.holiday_years = structuredClone(data.holiday_years || []);
  result.holiday_review_fingerprint = review.fingerprint;
  result.holiday_calendar_reviewed = review.reviewed;
  if (!review.reviewed)
    result.blockers.push(
      "Review the holiday calendar for this cutoff before finalizing.",
    );
  if (review.missing_years.length)
    result.blockers.push(
      `Holiday calendar coverage missing: ${review.missing_years.join(", ")}.`,
    );
  for (const day of result.days) {
    const shift = daily(data, eid, day.date),
      h = observed(data, day.date);
    if (!shift.employed) continue;
    day.holiday_cents = 0;
    day.holiday_premium_cents = 0;
    day.holiday_unworked_cents = 0;
    day.additional_regular_seconds = 0;
    day.additional_regular_cents = 0;
    if (h) {
      day.holiday_name = h.name;
      day.holiday_kind = h.kind;
    }
    const a = data.attendance.find((a) => a.id === day.attendance_id);
    if (!a && h && h.kind !== "special_working") {
      if (
        now.valueOf() <
        new Date(`${addDays(day.date, 1)}T00:00:00+08:00`).valueOf()
      ) {
        day.status = "Upcoming holiday";
        day.deduction_cents = 0;
        day.regular_cents = 0;
        day.leave_cents = 0;
        day.total_cents = 0;
        result.blockers.push(`${day.date}: holiday has not finished.`);
        continue;
      }
      if (h.kind === "regular" || h.kind === "double_regular") {
        const eligible = holidayEligibility(data, eid, day.date);
        day.holiday_eligibility = eligible.reason;
        if (eligible.eligible === null)
          result.blockers.push(`${day.date}: ${eligible.reason}.`);
        day.holiday_unworked_cents = eligible.eligible
          ? shift.base * (h.kind === "double_regular" ? 2 : 1)
          : 0;
        day.holiday_cents = day.holiday_unworked_cents;
        day.regular_cents = 0;
        day.leave_cents = 0;
        day.deduction_cents = 0;
        day.status = eligible.eligible
          ? "Holiday · paid (not worked)"
          : "Holiday · eligibility review / unpaid";
      } else {
        day.status = day.leave_cents
          ? "Special holiday · paid leave"
          : "Special holiday · not worked";
        day.deduction_cents = 0;
      }
      day.total_cents =
        day.regular_cents + day.ot_cents + day.leave_cents + day.holiday_cents;
      continue;
    }
    if (!a?.clock_out || !day.scheduled || day.status === "Leave conflict")
      continue;
    const from = new Date(
        `${day.date}T${day.scheduled_start?.slice(0, 5) || "15:30"}:00+08:00`,
      ).valueOf(),
      finish = new Date(
        `${day.date}T${day.scheduled_end?.slice(0, 5) || "23:30"}:00+08:00`,
      ).valueOf();
    const clockIn = new Date(a.clock_in).valueOf(),
      clockOut = new Date(a.clock_out).valueOf();
    const intervals = [
      {
        from: Math.max(clockIn, from),
        to: Math.min(clockOut, finish),
        extra: false,
      },
      {
        from: Math.max(clockIn, finish),
        to: Math.min(
          clockOut,
          Math.max(clockIn, finish) + (day.approved_ot_seconds || 0) * 1000,
        ),
        extra: true,
      },
    ];
    let worked = 0,
      premium = 0,
      ot = 0,
      additional = 0,
      removedScheduledOT = 0,
      otSeconds = 0;
    const segments: HolidaySegment[] = [];
    for (const interval of intervals) {
      let cursor = interval.from;
      while (cursor < interval.to) {
        const date = localDate(cursor),
          holiday = observed(data, date),
          rest = daily(data, eid, date).rest;
        const overtime = worked >= 28800,
          multiplier = holidayMultiplier(holiday?.kind, rest);
        const boundary = new Date(
          `${addDays(date, 1)}T00:00:00+08:00`,
        ).valueOf();
        const stop = Math.min(
            interval.to,
            boundary,
            overtime ? Infinity : cursor + (28800 - worked) * 1000,
          ),
          seconds = (stop - cursor) / 1000;
        if (overtime) {
          ot +=
            ((rate * seconds) / 3600) * multiplier * (multiplier > 1 ? 1.3 : 1);
          otSeconds += seconds;
          if (!interval.extra) removedScheduledOT += seconds;
        } else {
          premium += ((rate * seconds) / 3600) * (multiplier - 1);
          if (interval.extra) additional += seconds;
        }
        segments.push({
          date,
          name: holiday?.name || "Ordinary day",
          kind: holiday?.kind || "ordinary",
          multiplier: multiplier * (overtime && multiplier > 1 ? 1.3 : 1),
          seconds,
          overtime,
          rest_day: rest,
        });
        cursor = stop;
        worked += seconds;
      }
    }
    if (
      !segments.some(
        (s) => s.kind !== "ordinary" && s.kind !== "special_working",
      )
    )
      continue;
    day.holiday_segments = segments;
    day.holiday_name = [
      ...new Set(
        segments.filter((s) => s.kind !== "ordinary").map((s) => s.name),
      ),
    ].join(" / ");
    day.additional_regular_seconds = additional;
    day.additional_regular_cents = Math.round((rate * additional) / 3600);
    day.regular_cents = Math.max(
      0,
      day.regular_cents - Math.round((rate * removedScheduledOT) / 3600),
    );
    day.ot_cents = Math.round(ot);
    day.holiday_premium_cents = Math.round(premium);
    day.holiday_cents = day.holiday_premium_cents;
    day.holiday_overtime_seconds = otSeconds;
    day.total_cents =
      day.regular_cents +
      day.additional_regular_cents +
      day.ot_cents +
      day.leave_cents +
      day.holiday_cents;
  }
  const sum = (key: keyof PayrollDay) =>
    result.days.reduce((n, d) => n + Number(d[key] || 0), 0);
  result.holiday_cents = sum("holiday_cents");
  result.additional_regular_cents = sum("additional_regular_cents");
  result.regular_cents = sum("regular_cents");
  result.ot_cents = sum("ot_cents");
  result.leave_cents = sum("leave_cents");
  result.deduction_cents = sum("deduction_cents");
  result.gross_cents = sum("total_cents");
  result.recovery_cents = Math.min(
    result.gross_cents,
    result.advance_balance_cents,
  );
  result.payable_cents = result.gross_cents - result.recovery_cents;
  result.holiday_fingerprint = fingerprint([
    review.fingerprint,
    data.employees.find((e) => e.id === eid),
    data.schedules.filter((s) => s.employee_id === eid),
    data.overrides.filter((s) => s.employee_id === eid),
    data.attendance.filter((s) => s.employee_id === eid),
    data.requests.filter((s) => s.employee_id === eid),
    data.holiday_eligibility?.filter((s) => s.employee_id === eid),
    result.advance_balance_cents,
    review.reviewed,
  ]);
  return result;
}

export function holidayDayDescription(day: PayrollDay): string {
  if (day.holiday_segments?.length)
    return [
      ...new Set(
        day.holiday_segments
          .filter((s) => s.kind !== "ordinary")
          .map(
            (s) =>
              `${s.date} · ${s.name} · ${Math.round(s.multiplier * 10000) / 100}%${s.overtime ? " OT" : ""}${s.rest_day ? " · rest day" : ""}`,
          ),
      ),
    ].join("; ");
  if (!day.holiday_name) return "—";
  return `${day.holiday_name} · ${day.holiday_kind ? HOLIDAY_LABELS[day.holiday_kind] : "Holiday"}${day.holiday_unworked_cents ? ` · ${day.holiday_kind === "double_regular" ? "200%" : "100%"} eligible, not worked` : ""}`;
}

export function applyHolidayDemoAction(
  data: TeamData,
  action: string,
  p: Record<string, unknown>,
  now = new Date(),
) {
  const key = String(p.command_id || ""),
    encoded = JSON.stringify({ action, p });
  if (!key) throw Error("Missing action key.");
  data.holiday_command_keys ??= {};
  if (data.holiday_command_keys[key]) {
    if (data.holiday_command_keys[key] !== encoded)
      throw Error("Action key already used.");
    return;
  }
  const reason = String(p.reason || "").trim();
  if (action === "holiday_save") {
    const date = String(p.date || "");
    toDate(date);
    if (
      !reason ||
      reason.length > 1000 ||
      !String(p.name || "").trim() ||
      String(p.name).length > 160 ||
      !Object.keys(HOLIDAY_LABELS).includes(String(p.kind)) ||
      !["national", "ncr", "quezon_city"].includes(String(p.scope)) ||
      !String(p.source_url || "").startsWith("https://") ||
      !String(p.source_reference || "").trim()
    )
      throw Error("Enter the holiday, official source and change reason.");
    const old = data.holidays?.find((h) => h.id === p.id);
    if (p.id && (!old || old.version !== p.version))
      throw Error("Holiday changed. Refresh before saving.");
    if (data.holidays?.some((h) => h.date === date && h.id !== p.id))
      throw Error(
        "This date is already listed. Edit its classification instead.",
      );
    const h: Holiday = {
      id: old?.id || crypto.randomUUID(),
      date,
      name: String(p.name).trim(),
      kind: p.kind as HolidayKind,
      scope: p.scope as Holiday["scope"],
      source_url: String(p.source_url),
      source_reference: String(p.source_reference),
      active: p.active !== false,
      version: (old?.version || 0) + 1,
      reason,
    };
    data.holidays = (data.holidays || [])
      .filter((h) => h.id !== old?.id)
      .concat(h)
      .sort((a, b) => a.date.localeCompare(b.date));
  } else if (action === "holiday_year") {
    const year = Number(p.year),
      old = data.holiday_years?.find((y) => y.year === year);
    if (
      !Number.isInteger(year) ||
      year < 2000 ||
      year > 2100 ||
      !reason ||
      !String(p.source_url || "").startsWith("https://") ||
      !String(p.source_reference || "").trim()
    )
      throw Error("Enter the year and official source.");
    if (old && old.version !== p.version)
      throw Error("Year coverage changed. Refresh.");
    data.holiday_years = (data.holiday_years || [])
      .filter((y) => y.year !== year)
      .concat({
        year,
        source_url: String(p.source_url),
        source_reference: String(p.source_reference),
        version: (old?.version || 0) + 1,
      });
  } else if (action === "holiday_review") {
    const start = String(p.period_start),
      bounds = payrollBounds(start, data.cutoff_rules);
    if (start !== bounds.start) throw Error("Choose a cutoff start.");
    const review = demoHolidayReview(data, start, bounds.end);
    if (review.fingerprint !== p.fingerprint)
      throw Error("Calendar changed. Refresh and review again.");
    if (!p.confirmed || review.missing_years.length)
      throw Error(
        "Confirm the official declarations and add missing year coverage.",
      );
    data.holiday_reviews = (data.holiday_reviews || [])
      .filter((r) => r.period_start !== start)
      .concat({
        id: crypto.randomUUID(),
        period_start: start,
        fingerprint: review.fingerprint,
        reviewed_at: now.toISOString(),
      });
  } else if (action === "holiday_eligibility") {
    const eid = String(p.employee_id),
      date = String(p.date);
    toDate(date);
    if (
      !data.employees.some(
        (e) =>
          e.id === eid &&
          e.started_on <= date &&
          (!e.ended_on || e.ended_on >= date),
      ) ||
      !reason ||
      typeof p.eligible !== "boolean" ||
      !data.holidays?.some(
        (h) =>
          h.date === date &&
          h.active &&
          ["regular", "double_regular"].includes(h.kind),
      )
    )
      throw Error(
        "Select the employee, regular holiday, eligibility and verification reason.",
      );
    if (
      data.payroll.some(
        (r) =>
          r.employee_id === eid &&
          r.period_start <= date &&
          r.period_end >= date,
      )
    )
      throw Error("Finalized payroll is locked.");
    const baseline = holidayEligibility(
      { ...data, holiday_eligibility: [] },
      eid,
      date,
    );
    if (baseline.eligible && !p.eligible)
      throw Error("Verified eligible holiday pay cannot be removed.");
    data.holiday_eligibility = (data.holiday_eligibility || [])
      .filter((r) => !(r.employee_id === eid && r.holiday_date === date))
      .concat({
        id: crypto.randomUUID(),
        employee_id: eid,
        holiday_date: date,
        eligible: p.eligible,
        reason,
      });
  } else throw Error("Unknown holiday action.");
  data.holiday_command_keys[key] = encoded;
}
