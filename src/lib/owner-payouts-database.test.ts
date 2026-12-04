import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";
import {
  cumulativeOwnerBalances,
  type OwnerPaymentPreview,
} from "./owner-payouts";
import type { Dataset } from "./types";

test("combined owner payments preserve confirmed months, cash and immutable recovery", async (t) => {
  const db = await PGlite.create({ extensions: { btree_gist } }),
    admin = randomUUID(),
    viewer = randomUUID(),
    employee = randomUUID(),
    hr = randomUUID();
  await db.exec(
    "create role anon;create role authenticated;create role service_role;create schema auth;create table auth.users(id uuid primary key);create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema auth to anon,authenticated;grant execute on function auth.uid() to anon,authenticated;",
  );
  for (const id of [admin, viewer, employee, hr])
    await db.query("insert into auth.users values($1)", [id]);
  for (const file of (await fs.readdir("supabase/migrations"))
    .filter((f) => f.endsWith(".sql"))
    .sort())
    await db.exec(await fs.readFile("supabase/migrations/" + file, "utf8"));
  await db.query(
    "insert into garden_profiles(id,display_name,role,finance_access,team_access,manage_accounts) values($1,'Finance','admin',true,false,false),($2,'Viewer','viewer',true,false,false),($3,'Employee','employee',false,false,false),($4,'HR','admin',false,true,false)",
    [admin, viewer, employee, hr],
  );
  async function as<T>(id: string, fn: () => Promise<T>) {
    await db.exec("set role authenticated");
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [id]);
    try {
      return await fn();
    } finally {
      await db.exec("reset role");
    }
  }
  const one = async <T>(sql: string, args: unknown[] = []) =>
    (await db.query<{ v: T }>(sql, args)).rows[0].v;
  const preview = (action: string, id: string, p: object) =>
    as(admin, () =>
      one<OwnerPaymentPreview>(
        "select garden_owner_payment_preview($1,$2,$3) v",
        [action, id, JSON.stringify(p)],
      ),
    );
  const command = (
    action: string,
    id: string,
    p: object,
    expected: string,
    retry = randomUUID(),
  ) =>
    as(admin, () =>
      one("select garden_owner_payment_command($1,$2,$3,$4,$5) v", [
        action,
        id,
        retry,
        JSON.stringify(p),
        expected,
      ]),
    );
  await as(admin, () =>
    db.query("select garden_cash_setup('2020-01-01',5000000,5000000,0)"),
  );
  const cat = await one<string>(
    "select id v from garden_categories where kind='income' limit 1",
  );
  const jan = randomUUID(),
    feb = randomUUID();
  await as(admin, () =>
    db.query(
      "insert into garden_income(id,business_date,category_id,amount_cents,notes) values($1,'2020-01-01',$3,2500000,''),($2,'2020-02-01',$3,2000000,'')",
      [jan, feb, cat],
    ),
  );
  const id = randomUUID(),
    p = {
      owner: "Genesis",
      through_month: "2020-02-01",
      paid_on: "2020-03-01",
      amount_cents: 1200000,
      account: "cash",
      reference: "SAMPLE-ONLY",
      notes: "Fictional combined payout",
    };
  await t.test(
    "only finance admins can post and inspect private payment attempts",
    async () => {
      for (const who of [viewer, employee, hr])
        await assert.rejects(
          as(who, () =>
            db.query("select garden_owner_payment_preview('create',$1,$2)", [
              id,
              JSON.stringify(p),
            ]),
          ),
          (e) => (e as { code: string }).code === "42501",
        );
      for (const who of [employee, hr])
        await assert.rejects(
          as(who, () =>
            db.query("select garden_owner_balances('2020-02-01','2020-03-01')"),
          ),
          (e) => (e as { code: string }).code === "42501",
        );
      assert.equal((await preview("create", id, p)).blockers.length, 3);
    },
  );
  for (const month of ["2020-01-01", "2020-02-01"]) {
    const v = await as(admin, () =>
      one<{ fingerprint: string }>("select garden_partner_preview($1) v", [
        month,
      ]),
    );
    await as(admin, () =>
      db.query("select garden_partner_command('settle',$1,$2)", [
        randomUUID(),
        JSON.stringify({ month, fingerprint: v.fingerprint }),
      ]),
    );
  }
  const frozen = await one(
    "select jsonb_agg(snapshot order by month) v from garden_owner_settlements",
  );
  await t.test(
    "SQL balances match shared display calculations and oldest-first allocation",
    async () => {
      const source = await as(admin, () =>
        one<Dataset>("select garden_snapshot() v"),
      );
      const server = await as(viewer, () =>
        one("select garden_owner_balances('2020-02-01','2020-03-01') v"),
      );
      assert.deepEqual(
        server,
        cumulativeOwnerBalances(source, "2020-02-01", "2020-03-01"),
      );
      const v = await preview("create", id, p);
      assert.deepEqual(v.blockers, []);
      assert.deepEqual(v.allocations, [
        { month: "2020-01-01", amount_cents: 1000000 },
        { month: "2020-02-01", amount_cents: 200000 },
      ]);
      const retry = randomUUID(),
        first = await command("create", id, p, v.fingerprint, retry);
      assert.deepEqual(
        await command("create", id, p, v.fingerprint, retry),
        first,
      );
      await assert.rejects(
        command("create", id, { ...p, amount_cents: 1 }, v.fingerprint, retry),
        /Retry key/,
      );
      assert.equal(
        await one(
          "select sum(amount_cents)::int v from garden_payouts where owner_payment_id=$1",
          [id],
        ),
        1200000,
      );
      assert.equal(
        await one(
          "select sum(amount_cents)::int v from garden_cash_allocations where payout_id in(select id from garden_payouts where owner_payment_id=$1)",
          [id],
        ),
        1200000,
      );
      assert.equal(await one("select count(*)::int v from garden_expenses"), 0);
      assert.equal(
        await one("select count(*)::int v from garden_cash_movements"),
        0,
      );
      assert.equal(
        await one(
          "select (garden_account_position('cash','2020-03-01')->>'ledger_cents')::int v",
        ),
        3800000,
      );
    },
  );
  await t.test(
    "guards protect every payment fragment and its account",
    async () => {
      const child = await one<string>(
        "select id v from garden_payouts where owner_payment_id=$1 limit 1",
        [id],
      );
      for (const sql of [
        "update garden_payouts set amount_cents=amount_cents+1 where id=$1",
        "delete from garden_payouts where id=$1",
      ])
        await assert.rejects(
          as(admin, () => db.query(sql, [child])),
          /combined payment|assignment/,
        );
      const a = await one<string>(
        "select id v from garden_cash_allocations where payout_id=$1",
        [child],
      );
      await assert.rejects(
        as(admin, () => db.query("select garden_cash_unassign($1)", [a])),
        /combined payment/,
      );
      await assert.rejects(
        as(admin, () =>
          db.query(
            "select garden_cash_allocate($1,'payouts',$2,'bank',1,'2020-03-01')",
            [a, child],
          ),
        ),
        /combined payment/,
      );
    },
  );
  await t.test(
    "stale and excessive payments make no partial changes; backdating reserves later payments",
    async () => {
      const another = randomUUID(),
        v = await preview("create", another, { ...p, amount_cents: 600000 });
      await as(admin, () =>
        db.query(
          "update garden_income set amount_cents=amount_cents+1 where id=$1",
          [jan],
        ),
      );
      await assert.rejects(
        command(
          "create",
          another,
          { ...p, amount_cents: 600000 },
          v.fingerprint,
        ),
        /Records changed/,
      );
      await as(admin, () =>
        db.query(
          "update garden_income set amount_cents=amount_cents-1 where id=$1",
          [jan],
        ),
      );
      assert(
        (
          await preview("create", another, {
            ...p,
            amount_cents: 700000,
            paid_on: "2020-02-29",
          })
        ).blockers.length,
      );
      assert.equal(
        await one("select count(*)::int v from garden_owner_payments"),
        1,
      );
    },
  );
  await t.test(
    "corrections reallocate cash and months atomically; void restores arrears and retries once",
    async () => {
      const edit = {
          ...p,
          amount_cents: 1100000,
          account: "bank",
          reason: "Correct funding account and amount",
        },
        v = await preview("edit", id, edit);
      assert.deepEqual(v.blockers, []);
      await command("edit", id, edit, v.fingerprint);
      assert.equal(
        await one(
          "select (garden_account_position('cash','2020-03-01')->>'ledger_cents')::int v",
        ),
        5000000,
      );
      assert.equal(
        await one(
          "select (garden_account_position('bank','2020-03-01')->>'ledger_cents')::int v",
        ),
        3900000,
      );
      assert.deepEqual(
        await one(
          "select jsonb_agg(snapshot order by month) v from garden_owner_settlements",
        ),
        frozen,
      );
      const vp = { reason: "Fictional cancellation" },
        vv = await preview("void", id, vp),
        retry = randomUUID();
      const first = await command("void", id, vp, vv.fingerprint, retry);
      assert.deepEqual(
        await command("void", id, vp, vv.fingerprint, retry),
        first,
      );
      assert.equal(await one("select count(*)::int v from garden_payouts"), 0);
      assert.equal(
        await one("select count(*)::int v from garden_cash_allocations"),
        0,
      );
      assert.equal(
        await one(
          "select (garden_account_position('bank','2020-03-01')->>'ledger_cents')::int v",
        ),
        5000000,
      );
      assert.equal(
        await one("select version v from garden_owner_payments where id=$1", [
          id,
        ]),
        3,
      );
      assert.equal(
        await as(hr, () =>
          one(
            "select count(*)::int v from garden_audit where table_name='garden_owner_payments'",
          ),
        ),
        0,
      );
      assert.equal(
        await as(admin, () =>
          one(
            "select count(*)::int v from garden_audit where table_name='garden_owner_payments'",
          ),
        ),
        3,
      );
    },
  );
  await db.close();
});
