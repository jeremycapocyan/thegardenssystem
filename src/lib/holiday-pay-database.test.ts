import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";
import { previewPayroll, type TeamData } from "./team";
import { seededHolidayCalendar } from "./holiday-calendar";
import { demoHolidayReview } from "./holiday-pay";

test("holiday payroll uses official multipliers, frozen evidence and HR permissions", async (t) => {
  const db = await PGlite.create({ extensions: { btree_gist } });
  const [hr, finance, viewer, employee, account] = Array.from(
      { length: 5 },
      () => randomUUID(),
    ),
    eid = randomUUID();
  await db.exec(
    "create role anon;create role authenticated;create role service_role;create schema auth;create table auth.users(id uuid primary key);create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema auth to authenticated,anon,service_role;grant execute on function auth.uid() to authenticated,anon,service_role;",
  );
  for (const id of [hr, finance, viewer, employee, account])
    await db.query("insert into auth.users values($1)", [id]);
  for (const name of (await fs.readdir("supabase/migrations"))
    .filter((n) => n.endsWith(".sql"))
    .sort())
    await db.exec(await fs.readFile("supabase/migrations/" + name, "utf8"));
  const one = async (sql: string, args: unknown[] = []) =>
    (await db.query<any>(sql, args)).rows[0];
  await db.query(
    "insert into garden_profiles(id,display_name,role,team_access,finance_access,manage_accounts,active) values($1,'HR','admin',true,false,false,true),($2,'Finance','admin',false,true,false,true),($3,'Viewer','viewer',false,true,false,true),($4,'Employee','employee',false,false,false,true),($5,'Accounts','admin',false,false,true,true)",
    [hr, finance, viewer, employee, account],
  );
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [hr]);
  await db.query(
    "insert into garden_employees(id,profile_id,name,email,started_on) values($1,$2,'Fictional Employee','holiday@example.invalid','2019-01-01')",
    [eid, employee],
  );
  await db.query(
    "insert into garden_employee_schedules(employee_id,effective_from,weekdays,start_time,end_time) values($1,'2019-01-01',array[1,2,3,4,5,6],'15:30','23:30')",
    [eid],
  );
  await db.query(
    "insert into garden_attendance(employee_id,work_date,clock_in,clock_out,ot_reviewed,approved_ot_seconds) select $1,d::date,(d::date+time '15:30') at time zone 'Asia/Manila',(d::date+time '23:30') at time zone 'Asia/Manila',true,0 from generate_series(date '2019-12-31',date '2020-01-15',interval '1 day') d where extract(dow from d)<>0",
    [eid],
  );
  const preview = async () =>
    (await one("select garden_payroll_preview($1,'2020-01-01') v", [eid])).v;
  const cmd = async (
    action: string,
    payload: Record<string, unknown>,
    key = randomUUID(),
  ) =>
    (
      await one("select garden_holiday_command($1,$2) v", [
        action,
        JSON.stringify({ ...payload, command_id: key }),
      ])
    ).v;
  const holiday = async (date: string, kind = "regular", active = true) => {
    const old = await one("select * from garden_holidays where date=$1", [
      date,
    ]);
    return cmd("holiday_save", {
      id: old?.id,
      version: old?.version,
      date,
      kind,
      name: "Fictional holiday",
      scope: "quezon_city",
      source_url:
        "https://lawphil.net/statutes/repacts/ra1989/ra_6741_1989.html",
      source_reference: "Fictional test classification",
      active,
      reason: "Isolated calculation fixture",
    });
  };
  const review = async () => {
    const r = (
      await one("select garden_holiday_review_preview('2020-01-01') v")
    ).v;
    return cmd("holiday_review", {
      period_start: "2020-01-01",
      fingerprint: r.fingerprint,
      confirmed: true,
    });
  };
  const day = async (date = "2020-01-01") =>
    (await preview()).days.find((d: any) => d.date === date);
  const snapshot = async () =>
    (await one("select garden_team_snapshot() v")).v as TeamData;
  await t.test(
    "existing calculations remain unchanged until policy activation; seeds match the shared source",
    async () => {
      assert.equal((await preview()).holiday_fingerprint, undefined);
      const seeded = (
        await db.query<any>(
          "select date::text,name,kind,scope,source_url,source_reference,active,version,reason from garden_holidays order by date",
        )
      ).rows;
      assert.deepEqual(
        seeded,
        seededHolidayCalendar().holidays.map(({ id, ...h }) => h),
      );
    },
  );
  await db.query(
    "insert into garden_holiday_policies(effective_from,location,rule_version,source_url,created_by) values('2020-01-01','Quezon City, Metro Manila','ph-holiday-2026-v1','https://dole.gov.ph',$1)",
    [hr],
  );
  await t.test(
    "missing calendar coverage and reviews block finalization",
    async () => {
      let p = await preview();
      assert(p.blockers.some((b: string) => b.includes("calendar coverage")));
      assert(
        p.blockers.some((b: string) =>
          b.includes("Review the holiday calendar"),
        ),
      );
      await assert.rejects(review(), /missing year/);
      await cmd("holiday_year", {
        year: 2020,
        source_url: "https://dole.gov.ph",
        source_reference: "Fictional year",
        reason: "Test coverage",
      });
      await holiday("2020-01-01");
      await review();
      p = await preview();
      assert.deepEqual(p.blockers, []);
    },
  );
  await t.test(
    "year-end cutoffs require the next calendar year for overnight holiday work",
    async () => {
      const sqlReview = (
        await one("select garden_holiday_review_preview('2020-12-16') v")
      ).v;
      const demoReview = demoHolidayReview(
        await snapshot(),
        "2020-12-16",
        "2020-12-31",
      );
      assert.deepEqual(sqlReview.missing_years, [2021]);
      assert.deepEqual(demoReview.missing_years, sqlReview.missing_years);
    },
  );
  await t.test(
    "full shifts use 200/260/130/150 percent; special working days retain ordinary pay",
    async () => {
      for (const [kind, rest, total] of [
        ["regular", false, 130000],
        ["regular", true, 169000],
        ["special_nonworking", false, 84500],
        ["special_nonworking", true, 97500],
        ["special_working", false, 65000],
        ["double_regular", false, 195000],
        ["double_regular", true, 253500],
        ["double_special", false, 97500],
        ["double_special", true, 126750],
      ] as const) {
        await holiday("2020-01-01", kind);
        await db.query(
          "insert into garden_schedule_overrides(employee_id,work_date,working,reason,rest_day_for_premium) values($1,'2020-01-01',true,'Fictional designated rest day',$2) on conflict(employee_id,work_date) do update set rest_day_for_premium=excluded.rest_day_for_premium",
          [eid, rest],
        );
        const d = await day();
        assert.equal(d.total_cents, total, kind + " rest=" + rest);
        const demo = previewPayroll(
          await snapshot(),
          eid,
          "2020-01-01",
          new Date(),
        );
        assert.equal(demo.days[0].total_cents, total);
      }
      await db.query(
        "delete from garden_schedule_overrides where employee_id=$1",
        [eid],
      );
    },
  );
  await t.test(
    "holiday overtime and short-shift additional hours use the eight-hour threshold",
    async () => {
      await holiday("2020-01-01", "regular");
      await db.query(
        "update garden_attendance set clock_out='2020-01-02T00:30:00+08:00',approved_ot_seconds=3600 where employee_id=$1 and work_date='2020-01-01'",
        [eid],
      );
      // Half an hour is on the following ordinary date: 30m x 211.25 + 30m x 81.25.
      let d = await day();
      assert.equal(d.total_cents, 144625);
      assert.equal(d.ot_cents, 14625);
      await db.query(
        "update garden_employee_schedules set start_time='14:30',end_time='22:30' where employee_id=$1",
        [eid],
      );
      await db.query(
        "update garden_attendance set clock_in='2020-01-01T14:30:00+08:00',clock_out='2020-01-01T23:30:00+08:00' where employee_id=$1 and work_date='2020-01-01'",
        [eid],
      );
      d = await day();
      assert.equal(d.total_cents, 151125);
      assert.equal(d.ot_cents, 21125);
      await db.query(
        "update garden_employee_schedules set start_time='05:30',end_time='09:30' where employee_id=$1",
        [eid],
      );
      await db.query(
        "update garden_attendance set clock_in='2020-01-01T05:30:00+08:00',clock_out='2020-01-01T10:30:00+08:00' where employee_id=$1 and work_date='2020-01-01'",
        [eid],
      );
      d = await day();
      assert.equal(d.total_cents, 81250);
      assert.equal(d.ot_cents, 0);
      assert.equal(d.additional_regular_cents, 8125);
      assert.equal(d.additional_regular_seconds, 3600);
      const demo = previewPayroll(
        await snapshot(),
        eid,
        "2020-01-01",
        new Date(),
      );
      assert.equal(demo.days[0].total_cents, d.total_cents);
      await db.query(
        "update garden_attendance set clock_in='2020-01-01T06:00:00+08:00',clock_out='2020-01-01T09:00:00+08:00',approved_ot_seconds=0 where employee_id=$1 and work_date='2020-01-01'",
        [eid],
      );
      d = await day();
      assert.equal(d.total_cents, 48750);
      assert.equal(d.deduction_cents, 8125);
      await db.query(
        "update garden_employee_schedules set start_time='15:30',end_time='23:30' where employee_id=$1",
        [eid],
      );
      await db.query(
        "update garden_attendance set clock_in='2020-01-01T15:30:00+08:00',clock_out='2020-01-01T23:30:00+08:00',approved_ot_seconds=0 where employee_id=$1 and work_date='2020-01-01'",
        [eid],
      );
    },
  );
  await t.test(
    "elapsed-second rounding matches the database and rejects unapproved extra hours",
    async () => {
      await db.exec("begin");
      try {
        for (const kind of [
          "regular",
          "special_nonworking",
          "double_special",
        ]) {
          await holiday("2020-01-01", kind);
          for (const seconds of [1, 37, 360, 721, 1801, 3599]) {
            await db.query(
              "update garden_attendance set clock_in='2020-01-01T15:30:00+08:00'::timestamptz + $2*interval '1 second',clock_out='2020-01-02T00:17:13+08:00',approved_ot_seconds=2833 where employee_id=$1 and work_date='2020-01-01'",
              [eid, seconds],
            );
            const sqlDay = await day();
            const demoDay = previewPayroll(
              await snapshot(),
              eid,
              "2020-01-01",
              new Date(),
            ).days[0];
            for (const field of [
              "regular_cents",
              "deduction_cents",
              "additional_regular_cents",
              "holiday_cents",
              "ot_cents",
              "total_cents",
            ] as const)
              assert.equal(
                demoDay[field],
                sqlDay[field],
                `${kind} ${seconds}s ${field}`,
              );
            assert.equal(
              sqlDay.total_cents,
              sqlDay.regular_cents +
                sqlDay.additional_regular_cents +
                sqlDay.holiday_cents +
                sqlDay.ot_cents +
                sqlDay.leave_cents,
            );
          }
        }
        await db.query(
          "update garden_attendance set approved_ot_seconds=0 where employee_id=$1 and work_date='2020-01-01'",
          [eid],
        );
        assert.equal((await day()).ot_cents, 0);
      } finally {
        await db.exec("rollback");
      }
    },
  );
  await t.test(
    "open punches and pending preceding leave block payroll; upcoming holidays never become absences",
    async () => {
      await db.exec("begin");
      try {
        await holiday("2020-01-01");
        await db.query(
          "update garden_attendance set clock_out=null where employee_id=$1 and work_date='2020-01-01'",
          [eid],
        );
        assert(
          (await preview()).blockers.some((b: string) =>
            /time.out|open|missing/i.test(b),
          ),
        );
        await db.query(
          "delete from garden_attendance where employee_id=$1 and work_date in ('2020-01-01','2019-12-31')",
          [eid],
        );
        await db.query(
          "insert into garden_staff_requests(employee_id,kind,start_date,end_date,reason,status) values($1,'leave','2019-12-31','2019-12-31','Fictional pending request','pending')",
          [eid],
        );
        const d = await day();
        assert.equal(d.total_cents, 0);
        assert.match(d.holiday_eligibility, /needs a decision/);
        const upcoming = previewPayroll(
          await snapshot(),
          eid,
          "2020-01-01",
          new Date("2020-01-01T10:00:00+08:00"),
        ).days[0];
        assert.equal(upcoming.status, "Upcoming holiday");
        assert.equal(upcoming.total_cents, 0);
        assert.equal(upcoming.deduction_cents, 0);
      } finally {
        await db.exec("rollback");
      }
    },
  );
  await t.test(
    "unworked regular holidays on rest days and consecutive holidays use preceding paid work; calendar commands are retry-safe",
    async () => {
      await db.exec("begin");
      try {
        await holiday("2020-01-04");
        await holiday("2020-01-05");
        await db.query(
          "delete from garden_attendance where employee_id=$1 and work_date='2020-01-04'",
          [eid],
        );
        assert.equal((await day("2020-01-04")).holiday_cents, 65000);
        assert.equal((await day("2020-01-05")).holiday_cents, 65000);
        const key = randomUUID();
        const p = {
          employee_id: eid,
          date: "2020-01-05",
          eligible: true,
          reason: "Fictional verification",
        };
        assert.deepEqual(
          await cmd("holiday_eligibility", p, key),
          await cmd("holiday_eligibility", p, key),
        );
        for (const [payload, retryKey, message] of [
          [{ ...p, eligible: false }, key, /key already used/],
          [{ ...p, eligible: false }, randomUUID(), /cannot be removed/],
          [{ ...p, date: "2018-01-01" }, randomUUID(), /employment dates/],
        ] as const) {
          await db.exec("savepoint rejected_change");
          await assert.rejects(
            cmd("holiday_eligibility", payload, retryKey),
            message,
          );
          await db.exec("rollback to rejected_change");
        }
        assert((await one("select garden_holiday_history() v")).v.length > 0);
      } finally {
        await db.exec("rollback");
      }
    },
  );
  await t.test(
    "unworked holiday eligibility looks before the cutoff, skips closed holidays and never duplicates paid leave",
    async () => {
      await db.query(
        "delete from garden_attendance where employee_id=$1 and work_date='2020-01-01'",
        [eid],
      );
      let d = await day();
      assert.equal(d.total_cents, 65000);
      assert.equal(d.holiday_unworked_cents, 65000);
      assert.equal(d.deduction_cents, 0);
      await db.query(
        "insert into garden_staff_requests(employee_id,kind,start_date,end_date,reason,status,paid_leave) values($1,'leave','2020-01-01','2020-01-01','Fictional paid leave','approved',true)",
        [eid],
      );
      d = await day();
      assert.equal(d.total_cents, 65000);
      assert.equal(d.leave_cents, 0);
      await holiday("2020-01-01", "special_nonworking");
      d = await day();
      assert.equal(d.total_cents, 65000);
      assert.equal(d.holiday_cents, 0);
      await db.query("delete from garden_staff_requests where employee_id=$1", [
        eid,
      ]);
      d = await day();
      assert.equal(d.total_cents, 0);
      await holiday("2019-12-31", "special_nonworking");
      await db.query(
        "delete from garden_attendance where employee_id=$1 and work_date='2019-12-31'",
        [eid],
      );
      await holiday("2020-01-01", "regular");
      d = await day();
      assert.equal(d.total_cents, 0);
      assert(d.holiday_eligibility.includes("2019-12-30"));
      await cmd("holiday_eligibility", {
        employee_id: eid,
        date: "2020-01-01",
        eligible: true,
        reason: "Voluntary favorable benefit after HR review",
      });
      d = await day();
      assert.equal(d.total_cents, 65000);
      const demo = previewPayroll(
        await snapshot(),
        eid,
        "2020-01-01",
        new Date(),
      );
      assert.equal(demo.days[0].total_cents, d.total_cents);
    },
  );
  await t.test(
    "only HR can manage holidays, inspect calendar reviews, or mutate eligibility",
    async () => {
      for (const user of [finance, viewer, employee, account]) {
        await db.query("select set_config('request.jwt.claim.sub',$1,false)", [
          user,
        ]);
        await assert.rejects(
          cmd("holiday_review", {
            period_start: "2020-01-01",
            confirmed: true,
          }),
          /HR management/,
        );
        await assert.rejects(
          db.query("select garden_holiday_history()"),
          /HR management/,
        );
        await assert.rejects(
          db.query("select garden_holiday_review_preview('2020-01-01')"),
          /HR management/,
        );
        await db.exec("set role authenticated");
        assert.equal(
          (await one("select count(*)::int n from garden_holidays")).n,
          0,
        );
        await db.exec("reset role");
      }
      await db.query("select set_config('request.jwt.claim.sub',$1,false)", [
        hr,
      ]);
    },
  );
  await t.test(
    "calendar edits invalidate review and stale finalization; retries retain one statement and no expenses",
    async () => {
      await review();
      const p = await preview();
      assert.deepEqual(p.blockers, []);
      await holiday("2020-01-02", "special_nonworking");
      await assert.rejects(
        db.query("select garden_team_command('finalize',$1)", [
          JSON.stringify({
            employee_id: eid,
            period_start: "2020-01-01",
            expected_holiday_fingerprint: p.holiday_fingerprint,
          }),
        ]),
        /changed/,
      );
      await review();
      const ready = await preview();
      const payload = JSON.stringify({
        employee_id: eid,
        period_start: "2020-01-01",
        expected_holiday_fingerprint: ready.holiday_fingerprint,
      });
      const expenses = (
        await one("select count(*)::int n from garden_expenses")
      ).n;
      for (let n = 0; n < 2; n++)
        await db.query("select garden_team_command('finalize',$1)", [payload]);
      const saved = await one(
        "select * from garden_payroll where employee_id=$1",
        [eid],
      );
      assert.equal(saved.snapshot.holiday_cents, ready.holiday_cents);
      assert.deepEqual(saved.snapshot.holiday_calendar, ready.holiday_calendar);
      assert(
        ready.holiday_calendar.some(
          (h: any) => h.source_reference && h.source_url && h.version,
        ),
      );
      assert.deepEqual(saved.snapshot.holiday_years, ready.holiday_years);
      assert.equal(saved.gross_cents, ready.gross_cents);
      assert.equal(
        (await one("select count(*)::int n from garden_expenses")).n,
        expenses,
      );
      await holiday("2020-01-01", "double_regular");
      assert.deepEqual(
        (
          await one("select snapshot from garden_payroll where id=$1", [
            saved.id,
          ])
        ).snapshot,
        saved.snapshot,
      );
      const cutoff = (
        await one("select garden_payroll_cutoff_summary('2020-01-01') v")
      ).v;
      assert.equal(cutoff.employees[0].gross_cents, saved.gross_cents);
      assert.equal(
        cutoff.employees[0].holiday_cents,
        saved.snapshot.holiday_cents,
      );
      const report = (
        await one(
          "select garden_timesheet_report('2020-01-01','2020-01-15',$1) v",
          [eid],
        )
      ).v;
      assert.equal(
        report.employees[0].totals.holiday_cents,
        saved.snapshot.holiday_cents,
      );
    },
  );
  await db.close();
});
