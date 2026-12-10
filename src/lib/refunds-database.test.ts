import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";
import { buildOndaAccountPreview } from "./onda-accounts";
import { report, refund, tx } from "../../scripts/onda-fixtures";
test("refund requests, credits and closing checks preserve one financial posting", async (t) => {
  const db = await PGlite.create({ extensions: { btree_gist } });
  const [admin, viewer, employee, hr] = Array.from({ length: 4 }, () =>
    randomUUID(),
  );
  await db.exec(
    "create role anon;create role authenticated;create role service_role;create schema auth;create table auth.users(id uuid primary key);create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema auth to anon,authenticated,service_role;grant execute on function auth.uid() to anon,authenticated,service_role;",
  );
  for (const id of [admin, viewer, employee, hr])
    await db.query("insert into auth.users values($1)", [id]);
  for (const f of (await fs.readdir("supabase/migrations"))
    .filter((f) => f.endsWith(".sql"))
    .sort())
    await db.exec(await fs.readFile("supabase/migrations/" + f, "utf8"));
  await db.query(
    "insert into garden_profiles(id,display_name,role,finance_access,team_access,active) values($1,'Finance','admin',true,false,true),($2,'Viewer','viewer',true,false,true),($3,'Employee','employee',false,false,true),($4,'HR','admin',false,true,true)",
    [admin, viewer, employee, hr],
  );
  const one = async (sql: string, args: unknown[] = []) =>
    (await db.query<any>(sql, args)).rows[0];
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [
    admin,
  ]);
  await db.query("select garden_cash_setup('2020-01-01',1000000,1000000,0)");
  const category = (
    await one("select id from garden_categories where name='Court rental'")
  ).id;
  const now = new Date(),
    day = new Date(now.valueOf() + 8 * 3600000).toISOString().slice(0, 10),
    start = new Date(now.valueOf() - 3600000).toISOString(),
    end = now.toISOString();
  const submit = async (resolution = "refund", hours: unknown = 0) => {
    const id = randomUUID(),
      data = {
        email: id + "@example.test",
        name: "Fictional customer",
        phone: "09123456789",
        service: "court",
        court: "1",
        court_hours_used: hours,
        starts_at: start,
        ends_at: end,
        reason: "Rain",
        resolution,
        amount_cents: 100000,
        mode: "bank",
        bank_name: "Example Bank",
        account_name: "Sample",
        account_number: "12345678",
      };
    await db.query("select garden_refund_reserve($1,$2,$3,$4)", [
      id,
      id.replaceAll("-", "").repeat(2),
      id.replaceAll("-", "").repeat(2),
      "c".repeat(64),
    ]);
    const r = (
      await one("select garden_refund_submit($1,$2,$3,$4,$5) v", [
        id,
        JSON.stringify(data),
        id,
        id.replaceAll("-", "").repeat(2),
        "c".repeat(64),
      ])
    ).v;
    assert(r.code.startsWith("GR-"));
    return id;
  };
  const cmd = async (
    id: string,
    action: string,
    data: Record<string, unknown> = {},
    key = randomUUID(),
    actor = admin,
  ) => {
    const r = await one(
      "select version from garden_refund_requests where id=$1",
      [id],
    );
    return (
      await one("select garden_refund_command($1,$2,$3,$4) v", [
        actor,
        key,
        action,
        JSON.stringify({ request_id: id, version: r.version, ...data }),
      ])
    ).v;
  };
  const approve = (id: string, key = "BK-" + id) =>
    cmd(id, "approve", {
      booking_key: key,
      gross_cents: 100000,
      category_id: category,
      verified: true,
      reason: "Receipt and times verified",
    });
  await t.test(
    "public roles cannot inspect customers, receipt metadata or invoke management functions",
    async () => {
      for (const role of ["anon", "authenticated"]) {
        await db.exec("set role " + role);
        await assert.rejects(
          db.query("select * from garden_refund_requests"),
          /permission denied/,
        );
        await assert.rejects(
          db.query("select garden_refund_workspace($1)", [admin]),
          /permission denied/,
        );
        await db.exec("reset role");
      }
      for (const actor of [viewer, employee, hr])
        await assert.rejects(
          db.query("select garden_refund_workspace($1)", [actor]),
          /Finance/,
        );
    },
  );
  await t.test(
    "approval has no expense or income; paid refunds create expenses and deduct Bank exactly once",
    async () => {
      const id = await submit();
      await approve(id);
      assert.equal(
        (await one("select count(*)::int n from garden_income")).n,
        0,
      );
      const key = randomUUID(),
        payload = {
          request_id: id,
          version: 2,
          amount_cents: 60000,
          paid_on: day,
          account: "bank",
          reference: "BANK-TEST",
        };
      for (let i = 0; i < 2; i++)
        await db.query("select garden_refund_command($1,$2,$3,$4)", [
          admin,
          key,
          "pay",
          JSON.stringify(payload),
        ]);
      assert.equal(
        (await one("select count(*)::int n from garden_refund_payments")).n,
        1,
      );
      assert.equal(
        (await one("select count(*)::int n from garden_income")).n,
        0,
      );
      assert.equal(
        (
          await one(
            "select (garden_account_position('bank',$1)->>'ledger_cents')::int n",
            [day],
          )
        ).n,
        940000,
      );
      await cmd(id, "pay", {
        amount_cents: 40000,
        paid_on: day,
        account: "cash",
        reference: "CASH-TEST",
      });
      assert.equal(
        (
          await one("select state from garden_refund_requests where id=$1", [
            id,
          ])
        ).state,
        "completed",
      );
      await assert.rejects(
        cmd(id, "pay", {
          amount_cents: 1,
          paid_on: day,
          account: "cash",
          reference: "TOO-MUCH",
        }),
        /exceed/,
      );
      assert.equal(
        (await one("select count(*)::int n from garden_expenses")).n,
        2,
      );
      assert.equal(
        (await one("select sum(amount_cents)::int n from garden_expenses")).n,
        100000,
      );
    },
  );
  await t.test(
    "protected refund entries cannot be changed independently; corrections restore balances and retain history",
    async () => {
      const row = await one("select * from garden_refund_payments limit 1");
      await db.exec("set role authenticated");
      await db.query("select set_config('request.jwt.claim.sub',$1,false)", [
        admin,
      ]);
      await assert.rejects(
        db.query(
          "update garden_expenses set notes='Independent change' where id=$1",
          [row.expense_id],
        ),
        /Refunds/,
      );
      await db.exec("reset role");
      await cmd(row.request_id, "edit_payment", {
        payment_id: row.id,
        amount_cents: 60000,
        paid_on: day,
        account: "cash",
        reference: "CORRECTION",
        reason: "Correct account",
      });
      assert.equal(
        (
          await one(
            "select (garden_account_position('bank',$1)->>'ledger_cents')::int n",
            [day],
          )
        ).n,
        1000000,
      );
      await cmd(row.request_id, "void_payment", {
        payment_id: row.id,
        reason: "Fictional entry corrected",
      });
      assert.equal(
        (
          await one("select count(*)::int n from garden_expenses where id=$1", [
            row.expense_id,
          ])
        ).n,
        0,
      );
    },
  );
  await t.test(
    "voucher credit is not money and cannot be redeemed twice or beyond its balance",
    async () => {
      const id = await submit("voucher");
      await approve(id);
      const count = (await one("select count(*)::int n from garden_income")).n;
      await cmd(id, "redeem", {
        amount_cents: 30000,
        used_on: day,
        reference: "FUTURE-BOOKING-1",
      });
      await assert.rejects(
        cmd(id, "redeem", {
          amount_cents: 30000,
          used_on: day,
          reference: "FUTURE-BOOKING-1",
        }),
        /duplicate key/,
      );
      await assert.rejects(
        cmd(id, "redeem", {
          amount_cents: 80000,
          used_on: day,
          reference: "FUTURE-BOOKING-2",
        }),
        /voucher balance/,
      );
      await assert.rejects(
        cmd(id, "void_voucher", { reason: "Cannot remove used credit" }),
        /unused/,
      );
      assert.equal(
        (await one("select count(*)::int n from garden_income")).n,
        count,
      );
    },
  );
  await t.test(
    "closing checks retain an honest variance and become stale after money changes",
    async () => {
      const pos = (
        await one("select garden_account_position('bank',$1) v", [day])
      ).v;
      const r = (
        await one(
          "select garden_reconciliation_save($1,$2,'bank',$3,990000,'Fictional closing statement',$4) v",
          [admin, randomUUID(), day, pos.fingerprint],
        )
      ).v;
      assert.equal(r.ledger_cents, 1000000);
      assert.equal(r.observed_cents, 990000);
      const id = await submit();
      await approve(id);
      await cmd(id, "pay", {
        amount_cents: 100000,
        paid_on: day,
        account: "bank",
        reference: "NEW-BANK-PAYMENT",
      });
      const current = (
        await one("select garden_account_position('bank',$1) v", [day])
      ).v;
      assert.notEqual(current.fingerprint, pos.fingerprint);
      await assert.rejects(
        db.query(
          "select garden_reconciliation_save($1,$2,'bank',$3,990000,'Old preview',$4)",
          [admin, randomUUID(), day, pos.fingerprint],
        ),
        /changed/,
      );
    },
  );
  await t.test(
    "a full gross refund including fees is matched by a later Onda PDF without a second bank deduction",
    async () => {
      const id = await submit();
      const ref = "BK-REFUND-FEES";
      await approve(id, ref);
      await cmd(id, "pay", {
        amount_cents: 100000,
        paid_on: day,
        account: "bank",
        reference: "ACTUAL-BANK-RETURN",
      });
      const payment = await one(
        "select * from garden_refund_payments where request_id=$1",
        [id],
      );
      const paid = tx(ref, day, 98000, { gross: 100000, fee: 2000 }),
        returned = refund(ref, day, 100000);
      const exported = report([paid], [returned], {
        start: day,
        end: day,
        generatedAt: new Date(now.valueOf() + 60000).toISOString(),
      });
      async function stage() {
        const context = (await one("select garden_onda_context($1) v", [admin]))
          .v;
        const plan = buildOndaAccountPreview(exported, context);
        assert.deepEqual(plan.blockers, []);
        const upload = randomUUID();
        await db.query(
          "select garden_onda_prepare($1,$2,$3,$4,1000,$5,$6,$7)",
          [
            admin,
            upload,
            upload.replaceAll("-", "").repeat(2),
            "Fictional.pdf",
            JSON.stringify(exported),
            JSON.stringify(plan),
            context.fingerprint,
          ],
        );
        return { upload, plan };
      }
      let staged = await stage();
      assert.equal(staged.plan.refund_matches?.[0].payment_id, payment.id);
      const bankBefore = (
        await one("select garden_account_position('bank',$1) v", [day])
      ).v.ledger_cents;
      await db.query(
        "select garden_onda_confirm_transactions($1,$2,$3,$4,false)",
        [admin, staged.upload, "{}", "{}"],
      );
      const source = await one(
        "select id,refund_payment_id,payment_account,amount_cents::int amount,onda_hidden from garden_income where onda_key=$1",
        ["refund:" + returned.identity],
      );
      assert.equal(
        source.id,
        (
          await one(
            "select income_id from garden_refund_payments where id=$1",
            [payment.id],
          )
        ).income_id,
      );
      assert.equal(source.refund_payment_id, payment.id);
      assert.equal(source.payment_account, "bank");
      assert.equal(source.amount, 0);
      assert.equal(source.onda_hidden, true);
      assert.equal(
        (
          await one(
            "select amount_cents::int n from garden_expenses where id=$1",
            [payment.expense_id],
          )
        ).n,
        100000,
      );
      assert.equal(
        (
          await one(
            "select refund_payment_id from garden_cash_allocations where expense_id=$1",
            [payment.expense_id],
          )
        ).refund_payment_id,
        payment.id,
      );
      assert.equal(
        (await one("select garden_account_position('bank',$1) v", [day])).v
          .ledger_cents,
        bankBefore,
      );
      staged = await stage();
      assert.equal(staged.plan.refund_matches?.length, 0);
      await db.query(
        "select garden_onda_confirm_transactions($1,$2,$3,$4,false)",
        [admin, staged.upload, "{}", "{}"],
      );
      assert.equal(
        (
          await one(
            "select count(*)::int n from garden_income where onda_key=$1",
            ["refund:" + returned.identity],
          )
        ).n,
        1,
      );
      assert.equal(
        (await one("select garden_account_position('bank',$1) v", [day])).v
          .ledger_cents,
        bankBefore,
      );
      await assert.rejects(
        cmd(id, "void_payment", {
          payment_id: payment.id,
          reason: "Cannot remove source return",
        }),
        /recorded by Onda/,
      );
      await assert.rejects(
        cmd(id, "edit_payment", {
          payment_id: payment.id,
          amount_cents: 99000,
          paid_on: day,
          account: "bank",
          reference: "CHANGED",
          reason: "Invalid source correction",
        }),
        /source amount and date/,
      );
      const context = (await one("select garden_onda_context($1) v", [admin]))
        .v;
      const changed = buildOndaAccountPreview(
        {
          ...exported,
          generatedAt: new Date(now.valueOf() + 120000).toISOString(),
          transactions: [{ ...paid, status: "Refunded" }],
        },
        context,
      );
      assert(
        changed.blockers.some((s) =>
          s.includes("reverses the original receipt"),
        ),
      );
    },
  );
  await t.test(
    "replacement bookings and voucher uses cannot be claimed for another resolution",
    async () => {
      const id = await submit("reschedule");
      await approve(id, "BK-ORIGINAL-RESCHEDULE");
      await cmd(id, "reschedule", {
        starts_at: new Date(Date.now() + 86400000).toISOString(),
        ends_at: new Date(Date.now() + 90000000).toISOString(),
        reference: "BK-REPLACEMENT",
        reason: "Availability checked and Onda updated",
      });
      const other = await submit();
      await assert.rejects(
        approve(other, "BK-REPLACEMENT"),
        /already reserved/,
      );
      await assert.rejects(
        approve(other, "FUTURE-BOOKING-1"),
        /already reserved/,
      );
    },
  );
  await t.test(
    "receipt submission keys, shared throttles and duplicate requests are enforced by the database",
    async () => {
      const ip = "a".repeat(64);
      for (let i = 0; i < 5; i++)
        await db.query("select garden_refund_reserve($1,$2,$3,$4)", [
          randomUUID(),
          ip,
          randomUUID().replaceAll("-", "").repeat(2),
          "c".repeat(64),
        ]);
      await assert.rejects(
        db.query("select garden_refund_reserve($1,$2,$3,$4)", [
          randomUUID(),
          ip,
          "b".repeat(64),
          "c".repeat(64),
        ]),
        /Too many/,
      );
    },
  );
  await t.test(
    "the same receipt can cover different bookings without merging their requests",
    async () => {
      const first = await submit();
      const original = await one(
        "select * from garden_refund_requests where id=$1",
        [first],
      );
      const data = {
        ...original.data,
        court: "2",
        booking_reference: "BK-SECOND-COURT",
      };
      let second = "";
      for (let n = 0; n < 2; n++) {
        const id = randomUUID();
        await db.query("select garden_refund_reserve($1,$2,$3,$4)", [
          id,
          id.replaceAll("-", "").repeat(2),
          id.replaceAll("-", "").repeat(2),
          "c".repeat(64),
        ]);
        const saved = (
          await one("select garden_refund_submit($1,$2,$3,$4,$5) v", [
            id,
            JSON.stringify(data),
            id,
            original.receipt_sha,
            "c".repeat(64),
          ])
        ).v;
        if (n === 0) {
          assert.equal(saved.id, id);
          assert.notEqual(saved.id, first);
          second = saved.id;
        } else assert.equal(saved.id, second);
      }
    },
  );
  await t.test(
    "finance viewer reports contain financial totals without customer contact or bank details",
    async () => {
      await db.query("select set_config('request.jwt.claim.sub',$1,false)", [
        viewer,
      ]);
      const report = (await one("select garden_finance_report_snapshot() v")).v;
      assert(report.refund_finance.payments.length > 0);
      assert(!JSON.stringify(report).includes("sample@example.test"));
      assert(!JSON.stringify(report).includes("12345678"));
      assert(!JSON.stringify(report).includes("Example Bank"));
      await db.query("select set_config('request.jwt.claim.sub',$1,false)", [
        admin,
      ]);
    },
  );
  await t.test(
    "future GCash submissions require the receiving name and a valid mobile number",
    async () => {
      const original = await one(
        "select * from garden_refund_requests limit 1",
      );
      for (const [mode, accountName, number, valid] of [
        ["gcash", "", "09171234567", false],
        ["gcash", "Sample", "12345", false],
        ["cash", "Sample", "09171234567", false],
        ["gcash", "Sample", "09171234567", true],
      ] as const) {
        const id = randomUUID(),
          data = {
            ...original.data,
            email: id + "@example.test",
            mode,
            account_name: accountName,
            account_number: number,
            bank_name: mode === "gcash" ? "GCash" : "",
          };
        await db.query("select garden_refund_reserve($1,$2,$3,$4)", [
          id,
          id.replaceAll("-", "").repeat(2),
          id.replaceAll("-", "").repeat(2),
          "c".repeat(64),
        ]);
        const call = () =>
          db.query("select garden_refund_submit($1,$2,$3,$4,$5)", [
            id,
            JSON.stringify(data),
            id,
            original.receipt_sha,
            "c".repeat(64),
          ]);
        if (valid) await call();
        else await assert.rejects(call(), /GCash|receiving/);
      }
    },
  );
  await t.test(
    "historical income-backed payments retain their original accounting and correction path",
    async () => {
      const request = await submit();
      await approve(request, "BK-HISTORICAL-REFUND");
      const payment = randomUUID(),
        income = randomUUID();
      await db.exec("begin");
      await db.query("select set_config('gardens.refunds_write','on',true)");
      await db.query(
        "insert into garden_refund_payments(id,request_id,paid_on,amount_cents,account,reference,income_id,created_income,created_by) values($1,$2,$3,100000,'cash','HISTORICAL',$4,true,$5)",
        [payment, request, day, income, admin],
      );
      await db.query(
        "insert into garden_income(id,business_date,category_id,amount_cents,notes,refund_payment_id) values($1,$2,$3,-100000,'Earlier refund',$4)",
        [income, day, category, payment],
      );
      await db.exec("commit");
      await cmd(request, "edit_payment", {
        payment_id: payment,
        amount_cents: 100000,
        paid_on: day,
        account: "bank",
        reference: "HISTORICAL-CORRECTION",
        reason: "Correct account only",
      });
      assert.equal(
        (
          await one(
            "select amount_cents::int n from garden_income where id=$1",
            [income],
          )
        ).n,
        -100000,
      );
      assert.equal(
        (
          await one(
            "select count(*)::int n from garden_expenses where refund_payment_id=$1",
            [payment],
          )
        ).n,
        0,
      );
      await cmd(request, "void_payment", {
        payment_id: payment,
        reason: "Fictional legacy correction",
      });
      assert.equal(
        (
          await one(
            "select amount_cents::int n from garden_income where id=$1",
            [income],
          )
        ).n,
        0,
      );
    },
  );
  await t.test(
    "explicit reclassification keeps refund identities, cash and profit; Onda matching reuses the source",
    async () => {
      async function legacy(reference: string, allocated = true) {
        const request = await submit();
        await approve(request, reference);
        const payment = randomUUID(),
          income = randomUUID(),
          allocation = randomUUID();
        await db.exec("begin");
        await db.query("select set_config('gardens.refunds_write','on',true)");
        await db.query(
          "insert into garden_refund_payments(id,request_id,paid_on,amount_cents,account,reference,income_id,created_income,created_by) values($1,$2,$3,100000,'cash','ORIGINAL-REFERENCE',$4,true,$5)",
          [payment, request, day, income, admin],
        );
        await db.query(
          "insert into garden_income(id,business_date,category_id,amount_cents,notes,refund_payment_id,payment_account) values($1,$2,$3,-100000,'Earlier refund',$4,'cash')",
          [income, day, category, payment],
        );
        if (allocated)
          await db.query(
            "insert into garden_cash_allocations(id,income_id,account,amount_cents,posted_on,refund_payment_id,created_by,updated_by) values($1,$2,'cash',-100000,$3,$4,$5,$5)",
            [allocation, income, day, payment, admin],
          );
        await db.query(
          "update garden_refund_requests set state='completed' where id=$1",
          [request],
        );
        await db.exec("commit");
        return { request, payment, income, allocation };
      }
      const ref = "BK-RECLASSIFY",
        item = await legacy(ref);
      const position = async () =>
        (await one("select garden_account_position('cash',$1) v", [day])).v
          .ledger_cents;
      const result = async () =>
        (
          await one(
            "select (coalesce((select sum(amount_cents) from garden_income where business_date=$1),0)-coalesce((select sum(amount_cents) from garden_expenses where paid_on=$1),0))::text result",
            [day],
          )
        ).result;
      const cashBefore = await position(),
        resultBefore = await result();
      const paymentBefore = await one(
        "select paid_on::text,amount_cents::text,account,reference,created_at from garden_refund_payments where id=$1",
        [item.payment],
      );
      const payload = {
        payment_id: item.payment,
        reason: "Move earlier refund to Customer refunds expenses",
      };
      for (const actor of [viewer, employee, hr])
        await assert.rejects(
          cmd(item.request, "reclassify_expense", payload, randomUUID(), actor),
          /Finance/,
        );
      await assert.rejects(
        cmd(item.request, "reclassify_expense", { ...payload, reason: "" }),
        /reason/,
      );
      await assert.rejects(
        cmd(item.request, "reclassify_expense", { ...payload, version: 0 }),
        /changed/,
      );
      const version = (
        await one("select version from garden_refund_requests where id=$1", [
          item.request,
        ])
      ).version;
      const key = randomUUID(),
        exact = { ...payload, request_id: item.request, version };
      for (let n = 0; n < 2; n++)
        await db.query(
          "select garden_refund_command($1,$2,'reclassify_expense',$3)",
          [admin, key, JSON.stringify(exact)],
        );
      await assert.rejects(
        cmd(item.request, "reclassify_expense", payload),
        /already recorded/,
      );
      const payment = await one(
        "select * from garden_refund_payments where id=$1",
        [item.payment],
      );
      assert.equal(payment.income_id, item.income);
      assert.equal(payment.created_income, false);
      assert.equal(payment.created_expense, true);
      assert.deepEqual(
        await one(
          "select paid_on::text,amount_cents::text,account,reference,created_at from garden_refund_payments where id=$1",
          [item.payment],
        ),
        paymentBefore,
      );
      assert.equal(
        (
          await one("select state from garden_refund_requests where id=$1", [
            item.request,
          ])
        ).state,
        "completed",
      );
      const source = await one(
        "select amount_cents::int amount,onda_hidden from garden_income where id=$1",
        [item.income],
      );
      assert.deepEqual(source, { amount: 0, onda_hidden: true });
      const expense = await one(
        "select e.amount_cents::int amount,e.paid_on::text date,e.reference,c.name from garden_expenses e join garden_categories c on c.id=e.category_id where e.id=$1",
        [payment.expense_id],
      );
      assert.deepEqual(expense, {
        amount: 100000,
        date: day,
        reference: "ORIGINAL-REFERENCE",
        name: "Customer refunds",
      });
      const allocation = await one(
        "select id,income_id,expense_id,account,amount_cents::int amount,posted_on::text date,refund_payment_id from garden_cash_allocations where id=$1",
        [item.allocation],
      );
      assert.deepEqual(allocation, {
        id: item.allocation,
        income_id: null,
        expense_id: payment.expense_id,
        account: "cash",
        amount: 100000,
        date: day,
        refund_payment_id: item.payment,
      });
      assert.equal(await result(), resultBefore);
      assert.equal(await position(), cashBefore);
      // Matching and re-uploading the later source must not replace the retained Income ID.
      const returned = refund(ref, day, 100000),
        exported = report(
          [
            tx(ref, day, 98000, { gross: 100000, fee: 2000 }),
            tx("BK-REFUND-FEES", day, 98000, { gross: 100000, fee: 2000 }),
          ],
          [returned, refund("BK-REFUND-FEES", day, 100000)],
          {
            start: day,
            end: day,
            generatedAt: new Date(now.valueOf() + 180000).toISOString(),
          },
        );
      for (let n = 0; n < 2; n++) {
        const context = (await one("select garden_onda_context($1) v", [admin]))
          .v;
        const plan = buildOndaAccountPreview(exported, context);
        assert.deepEqual(plan.blockers, []);
        const upload = randomUUID();
        await db.query(
          "select garden_onda_prepare($1,$2,$3,$4,1000,$5,$6,$7)",
          [
            admin,
            upload,
            upload.replaceAll("-", "").repeat(2),
            "Fictional-reclassification.pdf",
            JSON.stringify(exported),
            JSON.stringify(plan),
            context.fingerprint,
          ],
        );
        await db.query(
          "select garden_onda_confirm_transactions($1,$2,'{}','{}',false)",
          [admin, upload],
        );
        assert.equal(
          (
            await one(
              "select income_id from garden_refund_payments where id=$1",
              [item.payment],
            )
          ).income_id,
          item.income,
        );
        assert.equal(
          (
            await one("select id from garden_income where onda_key=$1", [
              "refund:" + returned.identity,
            ])
          ).id,
          item.income,
        );
        assert.equal(
          (
            await one(
              "select count(*)::int n from garden_expenses where refund_payment_id=$1",
              [item.payment],
            )
          ).n,
          1,
        );
        assert.equal(await position(), cashBefore);
      }
      // Unassigned earlier payments stay unassigned; corrections/voids use the expense path.
      const unassigned = await legacy("BK-RECLASSIFY-UNASSIGNED", false);
      await cmd(unassigned.request, "reclassify_expense", {
        payment_id: unassigned.payment,
        reason: "Explicit historical classification correction",
      });
      const changed = await one(
        "select expense_id from garden_refund_payments where id=$1",
        [unassigned.payment],
      );
      assert.equal(
        (
          await one(
            "select count(*)::int n from garden_cash_allocations where expense_id=$1",
            [changed.expense_id],
          )
        ).n,
        0,
      );
      await cmd(unassigned.request, "edit_payment", {
        payment_id: unassigned.payment,
        amount_cents: 100000,
        paid_on: day,
        account: "bank",
        reference: "CORRECTED",
        reason: "Assign actual paying account",
      });
      assert.equal(
        (
          await one(
            "select account from garden_cash_allocations where expense_id=$1",
            [changed.expense_id],
          )
        ).account,
        "bank",
      );
      await cmd(unassigned.request, "void_payment", {
        payment_id: unassigned.payment,
        reason: "Remove fictional corrected payment",
      });
      assert.equal(
        (
          await one("select count(*)::int n from garden_expenses where id=$1", [
            changed.expense_id,
          ])
        ).n,
        0,
      );
      await assert.rejects(
        cmd(unassigned.request, "reclassify_expense", {
          payment_id: unassigned.payment,
          reason: "Voided payment",
        }),
        /active refund/,
      );
      const inconsistent = await legacy("BK-RECLASSIFY-INCONSISTENT");
      await db.exec("begin");
      await db.query("select set_config('gardens.refunds_write','on',true)");
      await db.query(
        "update garden_cash_allocations set amount_cents=-50000 where id=$1",
        [inconsistent.allocation],
      );
      await db.exec("commit");
      await assert.rejects(
        cmd(inconsistent.request, "reclassify_expense", {
          payment_id: inconsistent.payment,
          reason: "Invalid partial assignment",
        }),
        /assignments are inconsistent/,
      );
      assert.equal(
        (
          await one(
            "select created_expense from garden_refund_payments where id=$1",
            [inconsistent.payment],
          )
        ).created_expense,
        false,
      );
    },
  );
  await t.test(
    "court usage is required for new refunds, stored for review and never posts money on submission",
    async () => {
      const before = (await one("select count(*)::int n from garden_income")).n;
      for (const hours of [null, "", -1, 1.001, 1.01, "0.5", true])
        await assert.rejects(
          submit("refund", hours),
          /hours of court used|Hours of court used/,
        );
      for (const hours of [0, 0.5, 1]) {
        const id = await submit("refund", hours);
        assert.equal(
          (
            await one("select data from garden_refund_requests where id=$1", [
              id,
            ])
          ).data.court_hours_used,
          hours,
        );
      }
      const legacy = await submit("refund", 0);
      await db.query(
        "update garden_refund_requests set data=data-'court_hours_used' where id=$1",
        [legacy],
      );
      const workspace = (
        await one("select garden_refund_workspace($1) v", [admin])
      ).v;
      assert.equal(
        workspace.requests.find((r: any) => r.id === legacy).data
          .court_hours_used,
        undefined,
      );
      assert.equal(
        (await one("select count(*)::int n from garden_income")).n,
        before,
      );
    },
  );
  await db.close();
});
