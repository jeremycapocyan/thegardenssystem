import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";

test("Employee payroll database and permissions", async (t) => {
  const db = await PGlite.create({ extensions: { btree_gist } });
  const admin = randomUUID(),
    viewer = randomUUID(),
    u1 = randomUUID(),
    u2 = randomUUID(),
    u3 = randomUUID(),
    outsider = randomUUID();
  const e1 = randomUUID(),
    e2 = randomUUID(),
    e3 = randomUUID();
  await db.exec(`create role anon;create role authenticated;create role service_role;create schema auth;
 create table auth.users(id uuid primary key);
 create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
 grant usage on schema auth to anon,authenticated;grant execute on function auth.uid() to anon,authenticated;`);
  for (const id of [admin, viewer, u1, u2, u3, outsider])
    await db.query("insert into auth.users values($1)", [id]);
  const folder = new URL("../supabase/migrations/", import.meta.url);
  for (const file of (await fs.readdir(folder))
    .filter((f) => f.endsWith(".sql"))
    .sort())
    await db.exec(await fs.readFile(new URL(file, folder), "utf8"));
  await db.query(
    "insert into garden_profiles(id,display_name,role) values($1,'Jeremy','admin'),($2,'Genesis','viewer')",
    [admin, viewer],
  );
  async function as(id, fn, role = "authenticated") {
    await db.exec(`set role ${role}`);
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [
      id || "",
    ]);
    try {
      return await fn();
    } finally {
      await db.exec("reset role");
      await db.query("select set_config('request.jwt.claim.sub','',false)");
    }
  }
  async function command(user, action, payload) {
    return as(
      user,
      async () =>
        (
          await db.query(
            "select public.garden_team_command($1,$2::jsonb) as value",
            [action, JSON.stringify(payload)],
          )
        ).rows[0].value,
    );
  }
  const preview = () =>
    as(
      admin,
      async () =>
        (
          await db.query(
            "select garden_payroll_preview($1,'2020-01-01') as v",
            [e1],
          )
        ).rows[0].v,
    );
  const employee = (id, name) => ({
    id,
    name,
    email: `${name.toLowerCase()}@example.invalid`,
    started_on: "2020-01-01",
    effective_from: "2020-01-01",
    weekdays: [0, 1, 2, 3, 4, 5, 6],
    active: true,
  });
  await t.test(
    "admin registers employees; invitations cannot promote owner accounts",
    async () => {
      for (const [eid, uid, name] of [
        [e1, u1, "Alex"],
        [e2, u2, "Sam"],
        [e3, u3, "Pat"],
      ]) {
        await command(admin, "employee", employee(eid, name));
        await db.query("select garden_bind_employee($1,$2)", [eid, uid]);
      }
      await assert.rejects(
        db.query("select garden_bind_employee($1,$2)", [e2, viewer]),
        /owner or administrator/,
      );
      await as(u1, () =>
        assert.rejects(
          db.query("select garden_bind_employee($1,$2)", [e1, u2]),
          (e) => e.code === "42501",
        ),
      );
    },
  );
  await t.test(
    "employees see only own HR records and no owner finance records",
    async () => {
      await as(u1, async () => {
        assert.equal(
          (await db.query("select * from garden_employees")).rows.length,
          1,
        );
        assert.equal(
          (await db.query("select * from garden_employees where id=$1", [e2]))
            .rows.length,
          0,
        );
        assert.equal(
          (await db.query("select garden_is_member() as v")).rows[0].v,
          false,
        );
        const data = (await db.query("select garden_snapshot() as v")).rows[0]
          .v;
        assert.deepEqual(data.income, []);
        assert.deepEqual(data.categories, []);
        await assert.rejects(
          db.query("update garden_employees set name='Forged' where id=$1", [
            e1,
          ]),
          (e) => e.code === "42501",
        );
      });
      await as(viewer, async () => {
        assert.equal(
          (await db.query("select * from garden_employees")).rows.length,
          0,
        );
        assert.equal(
          (await db.query("select garden_team_snapshot() as v")).rows[0].v
            .employees.length,
          0,
        );
      });
      await as(outsider, async () =>
        assert.equal(
          (await db.query("select * from garden_employees")).rows.length,
          0,
        ),
      );
      await as(
        "",
        () =>
          assert.rejects(
            db.query("select garden_team_snapshot()"),
            (e) => e.code === "42501",
          ),
        "anon",
      );
    },
  );
  let qr,
    nonce = randomUUID();
  await t.test(
    "QR time-in is server stamped, identity-bound and idempotent",
    async () => {
      qr = (await command(admin, "qr", {})).id;
      await assert.rejects(
        command(u3, "clock_in", { id: randomUUID(), qr: randomUUID() }),
        /no longer valid/,
      );
      const before = Date.now();
      await command(u3, "clock_in", {
        id: nonce,
        qr,
        employee_id: e1,
        clock_in: "2000-01-01T00:00:00Z",
      });
      await command(u3, "clock_in", { id: nonce, qr });
      const rows = (
        await db.query("select * from garden_attendance where employee_id=$1", [
          e3,
        ])
      ).rows;
      assert.equal(rows.length, 1);
      assert(Math.abs(new Date(rows[0].clock_in).valueOf() - before) < 10000);
      await assert.rejects(
        command(u3, "clock_in", { id: randomUUID(), qr }),
        /already timed in/,
      );
      await assert.rejects(
        command(u3, "clock_out", { id: randomUUID(), qr }),
        /one minute/,
      );
      await db.query(
        "update garden_attendance set clock_in=now()-interval '61 seconds' where employee_id=$1",
        [e3],
      );
      await command(u3, "clock_out", { id: randomUUID(), qr });
      qr = (await command(admin, "qr", {})).id;
      await assert.rejects(
        command(u2, "clock_in", { id: randomUUID(), qr: rows[0].id }),
        /no longer valid/,
      );
    },
  );
  const correct = (date, clock_in, clock_out) =>
    command(admin, "correct", {
      employee_id: e1,
      date,
      clock_in,
      clock_out,
      reason: "Test fixture correction",
    });
  await t.test(
    "salary uses missed-time deductions, approved overnight overtime and exact centavos",
    async () => {
      await correct(
        "2020-01-01",
        "2020-01-01T08:00:00Z",
        "2020-01-01T15:30:00Z",
      );
      await correct(
        "2020-01-02",
        "2020-01-02T07:30:00Z",
        "2020-01-02T16:30:00Z",
      );
      let p = await preview();
      assert.equal(p.days[0].regular_cents, 60937);
      assert.equal(p.days[1].regular_cents, 65000);
      assert.equal(p.days[1].overtime_seconds, 3600);
      assert(p.blockers.some((b) => b.includes("overtime")));
      await assert.rejects(
        command(admin, "finalize", {
          employee_id: e1,
          period_start: "2020-01-01",
        }),
        /Resolve all/,
      );
      await command(admin, "overtime", {
        employee_id: e1,
        attendance_id: p.days[1].attendance_id,
        seconds: 3600,
      });
      p = await preview();
      assert.equal(p.days[1].total_cents, 73125);
      assert.equal(p.gross_cents, 134062);
      await assert.rejects(
        command(u1, "overtime", {
          employee_id: e1,
          attendance_id: p.days[1].attendance_id,
          seconds: 3600,
        }),
        (e) => e.code === "42501",
      );
    },
  );
  let leave = randomUUID();
  await t.test(
    "incomplete request payloads and forged direct writes are rejected",
    async () => {
      await assert.rejects(
        command(u1, "request", {
          id: randomUUID(),
          kind: "advance",
          reason: "No amount",
        }),
        (e) => e.code === "23514",
      );
      await assert.rejects(
        command(u1, "request", {
          id: randomUUID(),
          kind: "leave",
          start_date: "2020-01-03",
          reason: "No end date",
        }),
        (e) => e.code === "23514",
      );
      await as(u1, () =>
        assert.rejects(
          db.query(
            "insert into garden_staff_requests(employee_id,kind,amount_cents,reason) values($1,'advance',100,'Forged')",
            [e2],
          ),
          (e) => e.code === "42501",
        ),
      );
    },
  );
  await t.test(
    "leave approval, overlapping requests, conflicts, void corrections and rest days",
    async () => {
      await command(u1, "request", {
        id: leave,
        kind: "sick",
        start_date: "2020-01-03",
        end_date: "2020-01-03",
        reason: "Feeling ill",
      });
      assert(
        (await preview()).blockers.some((b) => b.includes("pending leave")),
      );
      await command(admin, "decide", {
        request_id: leave,
        status: "approved",
        paid_leave: true,
        note: "Approved paid sick day",
      });
      let other = randomUUID();
      await command(u1, "request", {
        id: other,
        kind: "leave",
        start_date: "2020-01-03",
        end_date: "2020-01-03",
        reason: "Overlap",
      });
      await assert.rejects(
        command(admin, "decide", {
          request_id: other,
          status: "approved",
          paid_leave: true,
        }),
        /cannot overlap/,
      );
      await command(u1, "withdraw", { request_id: other });
      await correct(
        "2020-01-03",
        "2020-01-03T07:30:00Z",
        "2020-01-03T08:30:00Z",
      );
      let p = await preview();
      assert(p.blockers.some((b) => b.includes("overlaps attendance")));
      await command(admin, "void", {
        employee_id: e1,
        attendance_id: p.days[2].attendance_id,
        reason: "Accidental attendance on sick day",
      });
      await command(admin, "override", {
        employee_id: e1,
        date: "2020-01-04",
        working: false,
        reason: "Rest day",
      });
      p = await preview();
      assert.equal(p.days[2].leave_cents, 65000);
      assert.equal(p.days[3].status, "Rest day");
      assert.equal(p.gross_cents, 199062);
      assert.equal(p.blockers.length, 0);
      const unpaid = randomUUID();
      await command(u1, "request", {
        id: unpaid,
        kind: "leave",
        start_date: "2020-01-05",
        end_date: "2020-01-05",
        reason: "Personal leave",
      });
      await command(admin, "decide", {
        request_id: unpaid,
        status: "approved",
        paid_leave: false,
      });
      assert.equal((await preview()).days[4].total_cents, 0);
    },
  );
  const advance = randomUUID();
  const cash1 = randomUUID(),
    cash2 = randomUUID();
  let firstPayroll;
  await t.test(
    "early arrival earns no extra pay; undertime, leap dates, missing punches, and unscheduled work need correct treatment",
    async () => {
      const eid = randomUUID(),
        uid = randomUUID();
      await db.query("insert into auth.users values($1)", [uid]);
      await command(admin, "employee", employee(eid, "Taylor"));
      await db.query("select garden_bind_employee($1,$2)", [eid, uid]);
      await command(admin, "correct", {
        employee_id: eid,
        date: "2020-02-01",
        clock_in: "2020-02-01T06:30:00Z",
        clock_out: "2020-02-01T14:30:00Z",
        reason: "Undertime fixture",
      });
      const p = await as(
        admin,
        async () =>
          (
            await db.query(
              "select garden_payroll_preview($1,'2020-02-01') as v",
              [eid],
            )
          ).rows[0].v,
      );
      assert.equal(p.days[0].regular_cents, 56875);
      assert.equal(p.days[0].overtime_seconds, 0);
      assert.equal(p.days[0].undertime_seconds, 3600);
      const leap = await as(
        admin,
        async () =>
          (
            await db.query(
              "select garden_payroll_preview($1,'2020-02-16') as v",
              [eid],
            )
          ).rows[0].v,
      );
      assert.equal(leap.period_end, "2020-02-29");
      await command(admin, "correct", {
        employee_id: eid,
        date: "2020-02-02",
        clock_in: "2020-02-02T07:30:00Z",
        clock_out: null,
        reason: "Missing time out fixture",
      });
      await assert.rejects(
        command(admin, "finalize", {
          employee_id: eid,
          period_start: "2020-02-01",
        }),
        /Resolve all/,
      );
      await command(admin, "override", {
        employee_id: eid,
        date: "2020-02-01",
        working: false,
        reason: "Rest day fixture",
      });
      const conflict = await as(
        admin,
        async () =>
          (
            await db.query(
              "select garden_payroll_preview($1,'2020-02-01') as v",
              [eid],
            )
          ).rows[0].v,
      );
      assert.equal(conflict.days[0].status, "Unscheduled work");
      assert.equal(conflict.days[0].total_cents, 0);
      await command(admin, "settings", {
        category_id: (
          await db.query("select id from garden_categories where name='Wages'")
        ).rows[0].id,
      });
    },
  );
  await t.test(
    "only actual advance releases create expenses; repeated payment requests create one entry",
    async () => {
      await command(u1, "request", {
        id: advance,
        kind: "advance",
        amount_cents: 250000,
        reason: "Requested advance",
      });
      await command(admin, "decide", {
        request_id: advance,
        status: "approved",
      });
      assert.equal(
        (await db.query("select count(*) from garden_expenses")).rows[0].count,
        0,
      );
      for (const [id, amount] of [
        [cash1, 100000],
        [cash2, 150000],
      ]) {
        const p = {
          id,
          request_id: advance,
          amount_cents: amount,
          paid_on: "2020-01-01",
          reference: "Test release",
        };
        await command(admin, "release", p);
        await command(admin, "release", p);
      }
      assert.equal(
        (await db.query("select count(*) from garden_expenses")).rows[0].count,
        2,
      );
      await assert.rejects(
        command(admin, "release", {
          id: randomUUID(),
          request_id: advance,
          amount_cents: 1,
          paid_on: "2020-01-01",
        }),
        /cannot exceed/,
      );
      await as(admin, async () => {
        await assert.rejects(
          db.query(
            "update garden_expenses set amount_cents=1 where staff_payment_id=$1",
            [cash1],
          ),
          /cannot be edited/,
        );
        await assert.rejects(
          db.query("delete from garden_expenses where staff_payment_id=$1", [
            cash1,
          ]),
          /cannot be edited/,
        );
      });
    },
  );
  await t.test(
    "finalizing payroll recovers advances once, carries the remainder, and freezes the statement",
    async () => {
      firstPayroll = await command(admin, "finalize", {
        employee_id: e1,
        period_start: "2020-01-01",
      });
      assert.equal(firstPayroll.gross_cents, 199062);
      assert.equal(firstPayroll.recovery_cents, 199062);
      assert.equal(firstPayroll.payable_cents, 0);
      await command(admin, "finalize", {
        employee_id: e1,
        period_start: "2020-01-01",
      });
      assert.equal(
        (await db.query("select count(*) from garden_payroll")).rows[0].count,
        1,
      );
      const allocations = (
        await db.query(
          "select cash_id,amount_cents from garden_advance_recoveries order by amount_cents desc",
        )
      ).rows;
      assert.equal(allocations.length, 2);
      assert.equal(
        allocations.find((a) => a.cash_id === cash1).amount_cents,
        100000,
      );
      await assert.rejects(
        correct("2020-01-01", "2020-01-01T07:30:00Z", "2020-01-01T15:30:00Z"),
        /locked/,
      );
      await assert.rejects(
        command(u1, "request", {
          id: randomUUID(),
          kind: "leave",
          start_date: "2020-01-01",
          end_date: "2020-01-01",
          reason: "Late leave",
        }),
        /finalized/,
      );
    },
  );
  await t.test(
    "partial salary payments reconcile with cash expenses and cannot overpay",
    async () => {
      await correct(
        "2020-01-16",
        "2020-01-16T07:30:00Z",
        "2020-01-16T15:30:00Z",
      );
      const payroll = await command(admin, "finalize", {
        employee_id: e1,
        period_start: "2020-01-16",
      });
      assert.equal(payroll.gross_cents, 65000);
      assert.equal(payroll.recovery_cents, 50938);
      assert.equal(payroll.payable_cents, 14062);
      for (const amount of [5000, 9062]) {
        const p = {
          id: randomUUID(),
          payroll_id: payroll.id,
          amount_cents: amount,
          paid_on: "2020-02-01",
        };
        await command(admin, "pay", p);
        await command(admin, "pay", p);
      }
      await assert.rejects(
        command(admin, "pay", {
          id: randomUUID(),
          payroll_id: payroll.id,
          amount_cents: 1,
          paid_on: "2020-02-01",
        }),
        /cannot exceed/,
      );
      assert.equal(
        Number(
          (
            await db.query(
              "select sum(amount_cents) as total from garden_expenses",
            )
          ).rows[0].total,
        ),
        264062,
      );
      await as(u2, async () => {
        assert.equal(
          (await db.query("select * from garden_payroll")).rows.length,
          0,
        );
        await assert.rejects(
          db.query("select garden_payroll_preview($1,$2)", [e1, "2020-01-01"]),
          (e) => e.code === "42501",
        );
      });
    },
  );
  await t.test(
    "deactivation blocks employee mutations but retains own history; audit is private",
    async () => {
      await command(admin, "employee", {
        ...employee(e1, "Alex"),
        employee_id: e1,
        effective_from: "2020-02-01",
        active: false,
        ended_on: "2020-01-31",
      });
      await assert.rejects(
        command(u1, "request", {
          id: randomUUID(),
          kind: "advance",
          amount_cents: 100,
          reason: "Blocked",
        }),
        /inactive/,
      );
      await as(u1, async () => {
        assert.equal(
          (await db.query("select * from garden_payroll")).rows.length,
          2,
        );
        assert.equal(
          (await db.query("select * from garden_audit")).rows.length,
          0,
        );
        await assert.rejects(
          db.query("update garden_profiles set role='admin' where id=$1", [u1]),
          (e) => e.code === "42501",
        );
      });
      assert(
        (
          await db.query(
            "select count(*) from garden_audit where table_name='garden_attendance'",
          )
        ).rows[0].count > 0,
      );
    },
  );
  await t.test(
    "date-specific shifts replace recurring hours, reset overtime and preserve finalized reports",
    async () => {
      const eid = randomUUID();
      await command(admin, "employee", {
        ...employee(eid, "ShiftSample"),
        start_time: "05:30",
        end_time: "11:30",
      });
      const change = (date, extra = {}) =>
        command(admin, "override", {
          employee_id: eid,
          date,
          working: true,
          start_time: "15:30",
          end_time: "23:30",
          reason: "Cover evening",
          ...extra,
        });
      const get = () =>
        as(
          admin,
          async () =>
            (
              await db.query(
                "select garden_payroll_preview($1,'2020-01-01') v",
                [eid],
              )
            ).rows[0].v,
        );
      for (const [start, end] of [
        ["23:30", "15:30"],
        ["05:30", "05:30"],
        ["05:30:01", "11:30"],
        ["05:30", null],
        ["25:30", "23:30"],
      ])
        await assert.rejects(
          change("2020-01-01", { start_time: start, end_time: end }),
          /valid start|later than start/,
        );
      await assert.rejects(change("2020-01-01", { reason: " " }), /reason/);
      await assert.rejects(
        command(viewer, "override", {
          employee_id: eid,
          date: "2020-01-01",
          working: false,
          reason: "Forbidden",
        }),
        (e) => e.code === "42501",
      );
      await assert.rejects(
        command(u1, "override", {
          employee_id: eid,
          date: "2020-01-01",
          working: false,
          reason: "Forbidden",
        }),
        (e) => e.code === "42501",
      );
      await change("2020-01-01");
      await change("2020-01-01");
      assert.equal(
        (
          await db.query(
            "select count(*)::int n from garden_schedule_overrides where employee_id=$1",
            [eid],
          )
        ).rows[0].n,
        1,
      );
      await command(admin, "correct", {
        employee_id: eid,
        date: "2020-01-01",
        clock_in: "2020-01-01T15:30:00+08:00",
        clock_out: "2020-01-02T00:30:00+08:00",
        reason: "Test overnight",
      });
      let p = await get();
      assert.equal(p.days[0].regular_cents, 65000);
      assert.equal(p.days[0].deduction_cents, 0);
      assert.equal(p.days[0].overtime_seconds, 3600);
      assert.equal(p.days[1].scheduled_cents, 48750);
      await command(admin, "overtime", {
        employee_id: eid,
        attendance_id: p.days[0].attendance_id,
        seconds: 3600,
      });
      assert.equal((await get()).days[0].ot_cents, 8125);
      await change("2020-01-01", { end_time: "23:00" });
      p = await get();
      assert.equal(p.days[0].ot_cents, 0);
      assert.equal(p.days[0].ot_reviewed, false);
      assert.equal(p.days[0].overtime_seconds, 5400);
      await change("2020-01-01");
      await command(admin, "overtime", {
        employee_id: eid,
        attendance_id: p.days[0].attendance_id,
        seconds: 3600,
      });
      await change("2020-01-02", { working: false });
      await change("2020-01-03", { start_time: null, end_time: null });
      p = await get();
      assert.equal(p.days[1].status, "Rest day");
      assert.equal(p.days[2].scheduled_cents, 48750);
      await change("2020-01-04");
      await db.query(
        "insert into garden_staff_requests(employee_id,kind,start_date,end_date,reason,status,paid_leave) values($1,'leave','2020-01-04','2020-01-04','Test','approved',true)",
        [eid],
      );
      assert.equal((await get()).days[3].leave_cents, 65000);
      const finalized = await command(admin, "finalize", {
        employee_id: eid,
        period_start: "2020-01-01",
      });
      await assert.rejects(change("2020-01-01"), /Finalized payroll/);
      const report = await as(
        admin,
        async () =>
          (
            await db.query(
              "select garden_timesheet_report('2020-01-01','2020-01-15',$1) v",
              [eid],
            )
          ).rows[0].v,
      );
      assert.equal(
        report.employees[0].days[0].scheduled_shift,
        "15:30 - 23:30",
      );
      assert.equal(report.employees[0].days[0].finalized, true);
      assert.deepEqual(
        (
          await db.query("select snapshot from garden_payroll where id=$1", [
            finalized.id,
          ])
        ).rows[0].snapshot,
        finalized.snapshot,
      );
      // A one-day replacement must not leak into a weekly edit from an older client.
      await change("2020-01-20");
      await command(admin, "employee", {
        ...employee(eid, "ShiftSample"),
        employee_id: eid,
        effective_from: "2020-01-20",
      });
      const weekly = (
        await db.query(
          "select start_time::text s,end_time::text e from garden_employee_schedules where employee_id=$1 and effective_from='2020-01-20'",
          [eid],
        )
      ).rows[0];
      assert.deepEqual(weekly, { s: "05:30:00", e: "11:30:00" });
    },
  );
  await t.test(
    "custom morning shifts use the hourly rate for attendance, leave and overtime",
    async () => {
      const morningId = randomUUID();
      const details = {
        ...employee(morningId, "Morning sample"),
        start_time: "05:30",
        end_time: "09:30",
      };
      const save = (effective_from, start_time, end_time) =>
        command(admin, "employee", {
          ...details,
          employee_id: morningId,
          effective_from,
          start_time,
          end_time,
        });
      const correctMorning = (date, start, finish) =>
        command(admin, "correct", {
          employee_id: morningId,
          date,
          clock_in: `${date}T${start}:00+08:00`,
          clock_out: finish ? `${date}T${finish}:00+08:00` : null,
          reason: "Fictional shift test",
        });
      const get = () =>
        as(
          admin,
          async () =>
            (
              await db.query(
                "select garden_payroll_preview($1,'2020-01-01') v",
                [morningId],
              )
            ).rows[0].v,
        );
      for (const [start, end] of [
        ["09:30", "05:30"],
        ["05:30", "05:30"],
        ["25:30", "09:30"],
        ["05:30:01", "09:30"],
        ["05:30", "24:00"],
      ])
        await assert.rejects(
          command(admin, "employee", {
            ...details,
            start_time: start,
            end_time: end,
          }),
          /valid start|later than start/,
        );
      await command(admin, "employee", details);
      await correctMorning("2020-01-01", "05:00", "09:30");
      await correctMorning("2020-01-02", "05:45", "09:15");
      await correctMorning("2020-01-03", "05:30", "10:30");
      await correctMorning("2020-01-04", "05:30", null);
      for (const [date, paid] of [
        ["2020-01-05", true],
        ["2020-01-06", false],
      ]) {
        const requestId = randomUUID();
        await db.query(
          "insert into garden_staff_requests(id,employee_id,kind,start_date,end_date,reason,status,paid_leave) values($1,$2,'leave',$3,$3,'Fictional leave','approved',$4)",
          [requestId, morningId, date, paid],
        );
      }
      await command(admin, "override", {
        employee_id: morningId,
        date: "2020-01-07",
        working: false,
        reason: "Fictional rest day",
      });
      let p = await get();
      assert.equal(p.days[0].regular_cents, 32500);
      assert.equal(p.days[0].late_seconds, 0);
      assert.equal(p.days[0].overtime_seconds, 0);
      assert.equal(p.days[0].scheduled_start, "05:30:00");
      assert.equal(p.days[0].scheduled_seconds, 14400);
      assert.equal(p.days[1].deduction_cents, 4063);
      assert.equal(p.days[1].regular_cents, 28437);
      assert.equal(p.days[1].late_seconds, 900);
      assert.equal(p.days[1].undertime_seconds, 900);
      assert.equal(p.days[2].overtime_seconds, 3600);
      assert(p.blockers.some((b) => b.includes("2020-01-03: overtime")));
      await assert.rejects(
        command(admin, "overtime", {
          employee_id: morningId,
          attendance_id: p.days[2].attendance_id,
          seconds: 3601,
        }),
        /cannot exceed/,
      );
      await command(admin, "overtime", {
        employee_id: morningId,
        attendance_id: p.days[2].attendance_id,
        seconds: 3600,
      });
      p = await get();
      assert.equal(p.days[2].total_cents, 40625);
      assert.equal(p.days[3].status, "Missing time out");
      assert.equal(p.days[4].leave_cents, 32500);
      assert.equal(p.days[5].leave_cents, 0);
      assert.equal(p.days[6].status, "Rest day");
      assert.equal(p.days[7].deduction_cents, 32500);
      await as(u2, () =>
        assert.rejects(
          db.query("select garden_staff_shift($1,'2020-01-01')", [morningId]),
          (e) => e.code === "42501",
        ),
      );
      await assert.rejects(
        command(viewer, "employee", { ...details, employee_id: morningId }),
        (e) => e.code === "42501",
      );
      await assert.rejects(
        command(u2, "employee", { ...details, employee_id: morningId }),
        (e) => e.code === "42501",
      );

      // Effective dates preserve earlier days and changes revoke affected overtime reviews.
      await correctMorning("2020-01-04", "05:30", "09:30");
      await save("2020-01-08", "15:30", "23:30");
      await command(admin, "correct", {
        employee_id: morningId,
        date: "2020-01-09",
        clock_in: "2020-01-09T15:30:00+08:00",
        clock_out: "2020-01-10T00:30:00+08:00",
        reason: "Fictional overnight timeout",
      });
      p = await get();
      assert.equal(p.days[0].regular_cents, 32500);
      assert.equal(p.days[7].scheduled_cents, 65000);
      assert.equal(p.days[8].overtime_seconds, 3600);
      await command(admin, "overtime", {
        employee_id: morningId,
        attendance_id: p.days[8].attendance_id,
        seconds: 3600,
      });
      await save("2020-01-09", "14:30", "22:30");
      p = await get();
      assert.equal(p.days[8].ot_reviewed, false);
      assert.equal(p.days[8].approved_ot_seconds, 0);
      assert.equal(p.days[8].overtime_seconds, 7200);
      assert.equal(p.days[2].ot_reviewed, true);
      await command(admin, "overtime", {
        employee_id: morningId,
        attendance_id: p.days[8].attendance_id,
        seconds: 7200,
      });
      const finalized = await command(admin, "finalize", {
        employee_id: morningId,
        period_start: "2020-01-01",
      });
      const frozen = structuredClone(finalized.snapshot);
      await assert.rejects(
        save("2020-01-15", "06:00", "10:00"),
        /Finalized payroll/,
      );
      await save("2020-01-16", "06:00", "10:00");
      const saved = (
        await db.query("select snapshot from garden_payroll where id=$1", [
          finalized.id,
        ])
      ).rows[0].snapshot;
      assert.deepEqual(saved, frozen);
      // Old clients that omit hours preserve the effective schedule, rather than reset it.
      await command(admin, "employee", {
        ...employee(morningId, "Morning sample"),
        employee_id: morningId,
        effective_from: "2020-01-17",
      });
      const hours = (
        await db.query(
          "select start_time::text s,end_time::text e from garden_employee_schedules where employee_id=$1 and effective_from='2020-01-17'",
          [morningId],
        )
      ).rows[0];
      assert.deepEqual(hours, { s: "06:00:00", e: "10:00:00" });
      const timesheet = await as(
        admin,
        async () =>
          (
            await db.query(
              "select garden_timesheet_report('2020-01-01','2020-01-20',$1) v",
              [morningId],
            )
          ).rows[0].v,
      );
      assert.equal(
        timesheet.employees[0].days[0].scheduled_shift,
        "05:30 - 09:30",
      );
      assert.equal(timesheet.employees[0].days[0].finalized, true);
      assert.equal(
        timesheet.employees[0].days[15].scheduled_shift,
        "06:00 - 10:00",
      );
      assert.equal(timesheet.employees[0].days[15].finalized, false);
    },
  );
  await t.test(
    "HR payments atomically assign Cash/Bank, protect allocations and retry without duplicate expenses",
    async (paymentTest) => {
      const hr = randomUUID(),
        finance = randomUUID(),
        uid = randomUUID(),
        eid = randomUUID(),
        rid = randomUUID();
      for (const user of [hr, finance, uid])
        await db.query("insert into auth.users values($1)", [user]);
      await db.query(
        "insert into garden_profiles(id,display_name,role,finance_access,team_access,manage_accounts) values($1,'HR only','admin',false,true,false),($2,'Finance only','admin',true,false,false)",
        [hr, finance],
      );
      await command(hr, "employee", employee(eid, "AccountFixture"));
      await db.query("select garden_bind_employee($1,$2)", [eid, uid]);
      await command(uid, "request", {
        id: rid,
        kind: "advance",
        amount_cents: 50000,
        reason: "Fictional advance",
      });
      await command(hr, "decide", { request_id: rid, status: "approved" });
      const count = async () =>
        (
          await db.query(
            "select (select count(*)::int from garden_staff_cash) payments,(select count(*)::int from garden_expenses) expenses,(select count(*)::int from garden_cash_allocations) allocations",
          )
        ).rows[0];
      const before = await count();
      const release = {
        id: randomUUID(),
        request_id: rid,
        amount_cents: 5000,
        paid_on: "2020-01-09",
        reference: "Before opening",
        account: "cash",
      };
      await assert.rejects(
        command(hr, "release", release),
        /configure opening balances/,
      );
      assert.deepEqual(await count(), before);
      await as(admin, () =>
        db.query("select garden_cash_setup('2020-01-10',1000000,1000000,0)"),
      );
      await command(hr, "release", release);
      await command(hr, "release", release);
      assert.equal(
        (
          await db.query(
            "select count(*)::int n from garden_cash_allocations where staff_cash_id=$1",
            [release.id],
          )
        ).rows[0].n,
        0,
      );
      const first = {
        ...release,
        id: randomUUID(),
        amount_cents: 10000,
        paid_on: "2020-01-15",
        reference: "Cash advance",
        account: "cash",
      };
      await assert.rejects(
        command(hr, "release", { ...first, account: "booking" }),
        /Cash on hand or Bank/,
      );
      await assert.rejects(
        command(hr, "release", { ...first, account: null }),
        /Cash on hand or Bank/,
      );
      for (const actor of [uid, viewer, finance])
        await assert.rejects(
          command(actor, "release", first),
          (e) => e.code === "42501",
        );
      await command(hr, "release", first);
      await command(hr, "release", first);
      await assert.rejects(
        command(hr, "release", { ...first, account: "bank" }),
        /different funding account/,
      );
      const second = {
        ...first,
        id: randomUUID(),
        account: "bank",
        reference: "Bank advance",
      };
      await command(hr, "release", second);
      await command(hr, "correct", {
        employee_id: eid,
        date: "2020-01-16",
        clock_in: "2020-01-16T07:30:00Z",
        clock_out: "2020-01-16T15:30:00Z",
        reason: "Complete sample shift",
      });
      const statement = await command(hr, "finalize", {
        employee_id: eid,
        period_start: "2020-01-16",
      });
      assert.equal(statement.gross_cents, 65000);
      assert.equal(statement.recovery_cents, 25000);
      assert.equal(statement.payable_cents, 40000);
      const pay1 = {
        id: randomUUID(),
        payroll_id: statement.id,
        amount_cents: 10000,
        paid_on: "2020-01-31",
        reference: "Bank salary",
        account: "bank",
      };
      const pay2 = {
        ...pay1,
        id: randomUUID(),
        amount_cents: 30000,
        reference: "Cash salary",
        account: "cash",
      };
      await command(hr, "pay", pay1);
      await command(hr, "pay", pay1);
      await command(hr, "pay", pay2);
      await assert.rejects(
        command(hr, "pay", { ...pay1, id: randomUUID(), amount_cents: 1 }),
        /cannot exceed/,
      );
      const totals = (
        await db.query(
          "select sum(c.amount_cents)::int paid,sum(a.amount_cents)::int assigned,count(c.id)::int payments,count(a.id)::int allocations from garden_staff_cash c join garden_expenses e on e.staff_payment_id=c.id left join garden_cash_allocations a on a.staff_cash_id=c.id where c.employee_id=$1",
          [eid],
        )
      ).rows[0];
      assert.deepEqual(totals, {
        paid: 65000,
        assigned: 60000,
        payments: 5,
        allocations: 4,
      });
      const snapshot = (
        await as(admin, () => db.query("select garden_balances_snapshot() v"))
      ).rows[0].v;
      const accountTotals = { cash: 0, bank: 0 };
      for (const a of snapshot.allocations.filter((a) => a.staff_cash_id))
        accountTotals[a.account] += a.amount_cents;
      assert.deepEqual(accountTotals, { cash: 40000, bank: 20000 });
      await assert.rejects(
        as(admin, () =>
          db.query("select garden_cash_unassign($1)", [first.id]),
        ),
        (e) => e.code === "42501",
      );
      await assert.rejects(
        as(admin, () =>
          db.query(
            "select garden_cash_allocate($1,'expenses',(select id from garden_expenses where staff_payment_id=$1),'bank',10000)",
            [first.id],
          ),
        ),
        (e) => e.code === "42501",
      );
      await as(hr, async () => {
        assert.equal(
          (await db.query("select * from garden_cash_allocations")).rows.length,
          0,
        );
        assert.equal(
          (
            await db.query("select garden_team_snapshot() v")
          ).rows[0].v.cash.find((c) => c.id === pay1.id).funding_account,
          "bank",
        );
      });
      const report = (
        await db.query("select garden_prepare_payroll_report($1,$2,$3) v", [
          hr,
          statement.id,
          randomUUID(),
        ])
      ).rows[0].v.report.data;
      assert.deepEqual(report.payments.map((p) => p.funding_account).sort(), [
        "bank",
        "cash",
      ]);
      await paymentTest.test(
        "audited edits and removals reconcile expenses, account balances, paid totals and frozen reports",
        async () => {
          const correction = (
            actor,
            id,
            action = "preview",
            payload = {},
            expected = null,
          ) =>
            as(
              actor,
              async () =>
                (
                  await db.query(
                    "select garden_staff_payment_correct($1,$2,$3,$4) v",
                    [id, action, JSON.stringify(payload), expected],
                  )
                ).rows[0].v,
            );
          for (const actor of [uid, viewer, finance])
            await assert.rejects(
              correction(actor, pay1.id),
              (e) => e.code === "42501",
            );
          const current = await correction(hr, pay1.id),
            expenseId = (
              await db.query(
                "select id from garden_expenses where staff_payment_id=$1",
                [pay1.id],
              )
            ).rows[0].id;
          const edited = {
            account: "cash",
            paid_on: "2020-01-30",
            amount_cents: 8000,
            reference: "Corrected receipt",
            reason: "Recorded incorrect source and amount",
          };
          await assert.rejects(
            correction(
              hr,
              pay1.id,
              "edit",
              { ...edited, reason: "" },
              current.fingerprint,
            ),
            /correction reason/,
          );
          await assert.rejects(
            correction(
              hr,
              pay1.id,
              "edit",
              { ...edited, amount_cents: 10001 },
              current.fingerprint,
            ),
            /remaining approved amount/,
          );
          const saved = await correction(
            hr,
            pay1.id,
            "edit",
            edited,
            current.fingerprint,
          );
          await correction(hr, pay1.id, "edit", edited, current.fingerprint);
          assert.equal(saved.amount_cents, 8000);
          assert.equal(saved.current_account, "cash");
          assert.equal(
            (
              await db.query(
                "select id,amount_cents::int n,paid_on::text d,reference from garden_expenses where staff_payment_id=$1",
                [pay1.id],
              )
            ).rows[0].id,
            expenseId,
          );
          const account = (
            await db.query(
              "select account,amount_cents::int n,posted_on::text d from garden_cash_allocations where staff_cash_id=$1",
              [pay1.id],
            )
          ).rows[0];
          assert.deepEqual(account, {
            account: "cash",
            n: 8000,
            d: "2020-01-30",
          });
          await assert.rejects(
            correction(
              hr,
              pay1.id,
              "edit",
              { ...edited, amount_cents: 7000 },
              current.fingerprint,
            ),
            /changed/,
          );
          const frozen = (
            await db.query(
              "select data from garden_payroll_reports where id=$1",
              [report.id],
            )
          ).rows[0].data;
          assert.equal(frozen.paid_cents, 40000);
          assert.equal(frozen.balance_cents, 0);
          const afterEdit = (
            await db.query("select garden_prepare_payroll_report($1,$2,$3) v", [
              hr,
              statement.id,
              randomUUID(),
            ])
          ).rows[0].v.report.data;
          assert.equal(afterEdit.paid_cents, 38000);
          assert.equal(afterEdit.balance_cents, 2000);
          const removed = await correction(
            hr,
            pay1.id,
            "void",
            { reason: "Duplicate or incorrect payment entry" },
            saved.fingerprint,
          );
          assert.equal(removed.voided, true);
          await correction(
            hr,
            pay1.id,
            "void",
            { reason: "Lost response retry" },
            saved.fingerprint,
          );
          assert.equal(
            (
              await db.query(
                "select count(*)::int n from garden_expenses where staff_payment_id=$1",
                [pay1.id],
              )
            ).rows[0].n,
            0,
          );
          assert.equal(
            (
              await db.query(
                "select count(*)::int n from garden_cash_allocations where staff_cash_id=$1",
                [pay1.id],
              )
            ).rows[0].n,
            0,
          );
          assert(
            (
              await db.query(
                "select voided_at from garden_staff_cash where id=$1",
                [pay1.id],
              )
            ).rows[0].voided_at,
          );
          assert.equal(
            (
              await as(hr, () => db.query("select garden_team_snapshot() v"))
            ).rows[0].v.cash.some((c) => c.id === pay1.id),
            false,
          );
          const afterVoid = (
            await db.query("select garden_prepare_payroll_report($1,$2,$3) v", [
              hr,
              statement.id,
              randomUUID(),
            ])
          ).rows[0].v.report.data;
          assert.equal(afterVoid.paid_cents, 30000);
          assert.equal(afterVoid.balance_cents, 10000);
          assert.equal(
            (
              await as(hr, () =>
                db.query(
                  "select garden_payroll_cutoff_summary('2020-01-16') v",
                ),
              )
            ).rows[0].v.employees.find((e) => e.employee_id === eid).paid_cents,
            30000,
          );
          await assert.rejects(command(hr, "pay", pay1), /payment was removed/);
          const recovered = await correction(hr, first.id);
          await assert.rejects(
            correction(
              hr,
              first.id,
              "void",
              { reason: "Cannot remove recovered funds" },
              recovered.fingerprint,
            ),
            /recovered in finalized payroll/,
          );
          await assert.rejects(
            correction(
              hr,
              first.id,
              "edit",
              { ...edited, amount_cents: 9000, paid_on: first.paid_on },
              recovered.fingerprint,
            ),
            /Only its account or reference/,
          );
          await correction(
            hr,
            first.id,
            "edit",
            {
              ...edited,
              amount_cents: first.amount_cents,
              paid_on: first.paid_on,
              account: "bank",
            },
            recovered.fingerprint,
          );
          const recoveryAfter = (
            await db.query(
              "select recovery_cents::int n from garden_payroll where id=$1",
              [statement.id],
            )
          ).rows[0].n;
          assert.equal(recoveryAfter, 25000);
          const extra = {
            ...first,
            id: randomUUID(),
            amount_cents: 5000,
            paid_on: "2020-02-01",
            reference: "Unrecovered advance",
          };
          await command(hr, "release", extra);
          const extraPreview = await correction(hr, extra.id);
          assert.equal(extraPreview.recovered_cents, 0);
          await correction(
            hr,
            extra.id,
            "void",
            { reason: "Incorrect unrecovered advance" },
            extraPreview.fingerprint,
          );
          assert.equal(
            (
              await as(hr, () =>
                db.query("select garden_payroll_preview($1,'2020-02-01') v", [
                  eid,
                ]),
              )
            ).rows[0].v.advance_balance_cents,
            0,
          );
          const historical = await correction(hr, pay2.id);
          await correction(
            hr,
            pay2.id,
            "edit",
            {
              ...edited,
              amount_cents: 30000,
              account: "cash",
              paid_on: "2020-01-05",
              reference: pay2.reference,
            },
            historical.fingerprint,
          );
          assert.equal(
            (
              await db.query(
                "select count(*)::int n from garden_cash_allocations where staff_cash_id=$1",
                [pay2.id],
              )
            ).rows[0].n,
            0,
          );
          const restore = await correction(hr, pay2.id);
          await correction(
            hr,
            pay2.id,
            "edit",
            {
              ...edited,
              amount_cents: 30000,
              account: "cash",
              paid_on: pay2.paid_on,
              reference: pay2.reference,
            },
            restore.fingerprint,
          );
          await assert.rejects(
            as(admin, () =>
              db.query(
                "delete from garden_expenses where staff_payment_id=$1",
                [pay2.id],
              ),
            ),
            /cannot be edited/,
          );
          assert.equal(
            (
              await db.query(
                "select count(*)::int n from garden_audit where record_id=$1 and action='PAYMENT_VOID'",
                [pay1.id],
              )
            ).rows[0].n,
            1,
          );
        },
      );
    },
  );
  await db.close();
});
