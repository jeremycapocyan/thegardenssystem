import type { Holiday, HolidayYear } from "./holiday-pay";

const proclamation = (year: number) =>
  year === 2026
    ? "https://lawphil.net/executive/proc/proc2025/proc_1006_2025.html"
    : "https://lawphil.net/executive/proc/proc2026/proc_1427_2026.html";
export const HOLIDAY_RULE_SOURCE =
  "https://dole.gov.ph/php_assets/uploads/2026/10/LA-17-26-Payment-of-Wages-for-the-Regular-Holidays-Special-Non-Working-Days-Special-Working-Day-for-2027.pdf";
export function seededHolidayCalendar(): {
  holidays: Holiday[];
  holiday_years: HolidayYear[];
} {
  const holidays: Holiday[] = [];
  for (const year of [2026, 2027]) {
    const regular =
      year === 2026
        ? [
            "01-01|New Year's Day",
            "04-02|Maundy Thursday",
            "04-03|Good Friday",
            "04-09|Araw ng Kagitingan",
            "05-01|Labor Day",
            "06-12|Independence Day",
            "08-31|National Heroes Day",
            "11-30|Bonifacio Day",
            "12-25|Christmas Day",
            "12-30|Rizal Day",
          ]
        : [
            "01-01|New Year's Day",
            "03-25|Maundy Thursday",
            "03-26|Good Friday",
            "04-09|Araw ng Kagitingan",
            "05-01|Labor Day",
            "06-12|Independence Day",
            "08-30|National Heroes Day",
            "11-30|Bonifacio Day",
            "12-25|Christmas Day",
            "12-30|Rizal Day",
          ];
    const special = [
      "08-21|Ninoy Aquino Day",
      "11-01|All Saints' Day",
      "11-02|All Souls' Day",
      "12-08|Feast of the Immaculate Conception of Mary",
      "12-24|Christmas Eve",
      "12-31|Last Day of the Year",
      ...(year === 2026
        ? ["02-17|Chinese New Year", "04-04|Black Saturday"]
        : ["02-06|Chinese New Year", "03-27|Black Saturday"]),
    ];
    function add(
      value: string,
      kind: Holiday["kind"],
      scope: Holiday["scope"] = "national",
      url = proclamation(year),
      reference = `Proclamation ${year === 2026 ? "1006 s.2025" : "1427 s.2026"}`,
    ) {
      const [day, name] = value.split("|");
      holidays.push({
        id: `holiday-${year}-${day}`,
        date: `${year}-${day}`,
        name,
        kind,
        scope,
        source_url: url,
        source_reference: reference,
        active: true,
        version: 1,
        reason: "Verified initial calendar",
      });
    }
    regular.forEach((day) => add(day, "regular"));
    special.forEach((day) => add(day, "special_nonworking"));
    add("02-25|EDSA People Power Revolution Anniversary", "special_working");
    add(
      "08-19|Quezon Day",
      "special_nonworking",
      "quezon_city",
      "https://lawphil.net/statutes/repacts/ra1989/ra_6741_1989.html",
      "Republic Act 6741",
    );
    add(
      "01-06|Tandang Sora Day",
      "special_working",
      "quezon_city",
      "https://lawphil.net/statutes/repacts/ra2025/ra_12218_2025.html",
      "Republic Act 12218 · working unless superseded by proclamation",
    );
    if (year === 2026) {
      add(
        "03-20|Eid'l Fitr",
        "regular",
        "national",
        "https://lawphil.net/executive/proc/proc2026/proc_1189_2026.html",
        "Proclamation 1189 s.2026",
      );
      add(
        "05-27|Eid'l Adha",
        "regular",
        "national",
        "https://lawphil.net/executive/proc/proc2026/proc_1264_2026.html",
        "Proclamation 1264 s.2026",
      );
      for (const day of ["11-16", "11-17", "11-18"])
        add(
          `${day}|APEC · NCR special non-working day`,
          "special_nonworking",
          "ncr",
          "https://lawphil.net/executive/proc/proc2026/proc_1449_2026.html",
          "Proclamation 1449 s.2026",
        );
    }
  }
  return {
    holidays: holidays.sort((a, b) => a.date.localeCompare(b.date)),
    holiday_years: [2026, 2027].map((year) => ({
      year,
      source_url: proclamation(year),
      source_reference: `Annual proclamation · ${year}; later declarations require cutoff review`,
      version: 1,
    })),
  };
}
