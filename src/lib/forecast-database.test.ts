import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";
test("monthly forecast assumptions are finance-only, versioned and cannot post payments", async (t) => {
  const db = await PGlite.create({ extensions: { btree_gist } });
  try {
    await db.exec(
      "create role anon;create role authenticated;create role service_role;create schema auth;create table auth.users(id uuid primary key);create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema auth to anon,authenticated,service_role;grant execute on function auth.uid() to anon,authenticated,service_role;",
    );
    const ids = Array.from({ length: 7 }, () => randomUUID()),
      [finance, viewer, employee, hr, accounts, disabled, otherFinance] = ids;
    for (const id of ids)
      await db.query("insert into auth.users values($1)", [id]);
    for (const name of (await fs.readdir("supabase/migrations"))
      .filter((n) => n.endsWith(".sql"))
      .sort())
      await db.exec(await fs.readFile("supabase/migrations/" + name, "utf8"));
    await db.query(
      "insert into garden_profiles(id,display_name,role,finance_access,team_access,manage_accounts,active) values($1,'Finance','admin',true,false,false,true),($2,'Viewer','viewer',true,false,false,true),($3,'Employee','employee',false,false,false,true),($4,'HR','admin',false,true,false,true),($5,'Accounts','admin',false,false,true,true),($6,'Disabled','admin',true,true,true,false),($7,'Other finance','admin',true,false,false,true)",
      ids,
    );
    const as = async (id: string, fn: () => Promise<any>) => {
      await db.exec("set role authenticated");
      await db.query("select set_config('request.jwt.claim.sub',$1,false)", [
        id,
      ]);
      try {
        return await fn();
      } finally {
        await db.exec("reset role");
      }
    };
    const one = async (sql: string, args: any[] = []) =>
      (await db.query<any>(sql, args)).rows[0];
    const load = async () =>
      (await one("select garden_forecast_load('2026-12-01') v")).v;
    const payload = {
      payroll_cents: 1500000,
      other_costs_cents: 100000,
      variable_bps: 1000,
      partner_repayments_cents: null,
      extra_cash_cents: 0,
      open_weekdays: [0, 1, 2, 3, 4, 5, 6],
      notes: "Fictional test only",
    };
    const save = async (
      version: number,
      key = randomUUID(),
      p: any = payload,
      month = "2026-12-01",
    ) =>
      (
        await one("select garden_forecast_save($1,$2,$3,$4) v", [
          month,
          JSON.stringify(p),
          version,
          key,
        ])
      ).v;
    let initial: any;
    await t.test(
      "explicit zero budgets are valid; repeated saves produce one version and no transactions",
      async () => {
        await as(finance, async () => {
          assert.equal(await load(), null);
          const key = randomUUID();
          initial = await save(0, key);
          assert.deepEqual(await save(0, key), initial);
          assert.equal(initial.version, 1);
          assert.equal(initial.updated_by, finance);
          assert.equal((await load()).payroll_cents, 1500000);
        });
        for (const table of [
          "garden_income",
          "garden_expenses",
          "garden_staff_cash",
          "garden_payroll",
          "garden_cash_movements",
          "garden_payouts",
        ])
          assert.equal(
            (await one(`select count(*)::int n from ${table}`)).n,
            0,
            table,
          );
        assert.equal(
          (await one("select count(*)::int n from garden_forecast_budgets")).n,
          1,
        );
        await as(finance, async () => {
          const zero = await save(
            0,
            randomUUID(),
            {
              ...payload,
              payroll_cents: 0,
              other_costs_cents: 0,
              variable_bps: 0,
              extra_cash_cents: 0,
            },
            "2027-01-01",
          );
          assert.equal(zero.payroll_cents, 0);
        });
      },
    );
    await t.test(
      "stale edits and re-used request IDs cannot overwrite another budget",
      async () => {
        await as(otherFinance, async () => {
          const updated = await save(1, randomUUID(), {
            ...payload,
            payroll_cents: 1600000,
            actor: finance,
          });
          assert.equal(updated.version, 2);
          assert.equal(updated.updated_by, otherFinance);
        });
        await as(finance, () => assert.rejects(save(1), /Budget changed/));
        const command = (
          await one(
            "select id from garden_forecast_commands order by created_at limit 1",
          )
        ).id;
        await as(finance, () =>
          assert.rejects(
            save(2, command, { ...payload, notes: "Changed payload" }),
            /different budget/,
          ),
        );
        assert.equal(
          (
            await one(
              "select payroll_cents from garden_forecast_budgets where month='2026-12-01'",
            )
          ).payroll_cents,
          1600000,
        );
      },
    );
    await t.test(
      "viewers can read the shared plan; employees and unrelated managers cannot inspect or save budgets",
      async () => {
        await as(viewer, async () => {
          assert.equal((await load()).version, 2);
          await assert.rejects(save(2), /Finance management/);
        });
        for (const id of [employee, hr, accounts, disabled])
          await as(id, async () => {
            await assert.rejects(load(), /Finance access/);
            await assert.rejects(save(2), /Finance management/);
            assert.equal(
              (await one("select count(*)::int n from garden_forecast_budgets"))
                .n,
              0,
            );
          });
        await as(finance, () =>
          assert.rejects(
            db.query("update garden_forecast_budgets set payroll_cents=1"),
            /permission denied/,
          ),
        );
        await db.exec("set role anon");
        await assert.rejects(load(), /permission denied/);
        await db.exec("reset role");
      },
    );
    await t.test(
      "invalid periods, costs, percentages and duplicate operating days are rejected without partial saves",
      async () => {
        await as(finance, async () => {
          for (const bad of [
            { payroll_cents: -1 },
            { payroll_cents: 1.5 },
            { other_costs_cents: null },
            { variable_bps: 10000 },
            { open_weekdays: [] },
            { open_weekdays: [1, 1] },
            { open_weekdays: [8] },
            { extra_cash_cents: 9999999999999 },
            { notes: "x".repeat(1001) },
          ])
            await assert.rejects(save(2, randomUUID(), { ...payload, ...bad }));
          await assert.rejects(
            save(0, randomUUID(), payload, "2026-12-02"),
            /calendar month/,
          );
          assert.equal((await load()).version, 2);
        });
        assert.equal(
          (await one("select count(*)::int n from garden_forecast_commands")).n,
          3,
        );
      },
    );
  } finally {
    await db.close();
  }
});
