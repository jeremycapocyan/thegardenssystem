import { money } from "@/lib/finance";
import type { PayrollPreview } from "@/lib/team";
export function HolidayEarnings({
  report,
  onSettings,
}: {
  report: PayrollPreview;
  onSettings?: () => void;
}) {
  if (!report.holiday_policy) return null;
  return (
    <div className="holiday-earnings">
      <dl>
        <div>
          <dt>Holiday pay additions</dt>
          <dd>{money(report.holiday_cents || 0)}</dd>
        </div>
        <div>
          <dt>Additional regular hours</dt>
          <dd>{money(report.additional_regular_cents || 0)}</dd>
        </div>
      </dl>
      <p>
        Gross includes these amounts once. Holiday overtime is already included
        in overtime pay. Additional regular hours are approved hours before the
        eight-hour overtime threshold.
      </p>
      {onSettings && (
        <button type="button" className="text-button" onClick={onSettings}>
          {report.holiday_calendar_reviewed
            ? "View reviewed holiday calendar"
            : "Review holiday calendar before finalizing"}
        </button>
      )}
    </div>
  );
}
