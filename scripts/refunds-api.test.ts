import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { GET as list, POST as command } from "../src/app/api/refunds/route";
import { GET as receipt } from "../src/app/api/refunds/[id]/receipt/route";
import {
  GET as closing,
  POST as saveClosing,
} from "../src/app/api/refunds/reconciliation/route";
import { POST as submit } from "../src/app/api/refunds/submit/route";
import { POST as confirmOnda } from "../src/app/api/finance/imports/onda/[id]/confirm/route";
test("public forms and private refund APIs keep identity, totals and receipt access server-controlled", async (t) => {
  const ids = {
    admin: randomUUID(),
    viewer: randomUUID(),
    employee: randomUUID(),
    hr: randomUUID(),
    disabled: randomUUID(),
    accounts: randomUUID(),
  };
  let reserved = 0,
    saved = 0,
    uploads = 0,
    actor = "";
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c.toString();
    const path = req.url || "";
    res.setHeader("Content-Type", "application/json");
    const send = (b: unknown, status = 200) => {
      res.statusCode = status;
      res.end(JSON.stringify(b));
    };
    if (path.startsWith("/auth/v1/user"))
      return send({
        id: String(req.headers.authorization || "").replace("Bearer ", ""),
        aud: "authenticated",
      });
    if (path.startsWith("/rest/v1/garden_profiles")) {
      const id = new URL("http://localhost" + path).searchParams
        .get("id")
        ?.slice(3);
      const kind = Object.entries(ids).find(([, v]) => v === id)?.[0];
      return send({
        id,
        role:
          kind === "viewer"
            ? "viewer"
            : kind === "employee"
              ? "employee"
              : "admin",
        active: kind !== "disabled",
        finance_access: kind === "admin",
        team_access: kind === "hr",
        manage_accounts: kind === "accounts",
      });
    }
    if (path === "/rest/v1/rpc/garden_refund_reserve") {
      reserved++;
      return send(true);
    }
    if (path === "/rest/v1/rpc/garden_refund_submit") {
      saved++;
      const b = JSON.parse(raw);
      assert.equal(b.p_data.email, "sample@example.test");
      assert.equal(b.p_data.amount_cents, 100000);
      assert.equal(b.p_data.court_hours_used, 0.5);
      return send({ code: "GR-FICTIONAL", id: b.p_id });
    }
    if (path.startsWith("/storage/v1/object/garden-refund-receipts/")) {
      uploads++;
      return send({ Key: "fixture" });
    }
    if (path === "/rest/v1/rpc/garden_refund_workspace")
      return send({
        requests: [],
        payments: [],
        vouchers: [],
        redemptions: [],
      });
    if (path.startsWith("/rest/v1/garden_onda_imports"))
      return send([
        {
          id: "fixture",
          actor_id: ids.admin,
          state: "preview",
          plan: {
            encoding_version: 2,
            refund_matches: [
              {
                payment_id: randomUUID(),
                identity: "BK-SAMPLE/2026-12-03/100000/1",
              },
            ],
            proposals: [],
            entries: [],
            blockers: [],
          },
        },
      ]);
    if (path === "/rest/v1/rpc/garden_onda_confirm_transactions")
      return send({ matched: 1 });
    if (path === "/rest/v1/rpc/garden_refund_command") {
      actor = JSON.parse(raw).p_actor;
      return send({ saved: true });
    }
    if (path === "/rest/v1/rpc/garden_reconciliation_workspace")
      return send({ checks: [], missing_references: 0, latest_onda_end: null });
    return send({ message: "Unknown fixture endpoint" }, 404);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw Error("No fixture port");
  const prior = {
    url: process.env.NEXT_PUBLIC_SUPABASE_URL,
    key: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    secret: process.env.SUPABASE_SERVICE_ROLE_KEY,
  };
  process.env.NEXT_PUBLIC_SUPABASE_URL = `http://127.0.0.1:${addr.port}`;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "fictional";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "fictional-private";
  const request = (method: string, token?: string, body?: BodyInit) =>
    new Request("http://localhost/api/refunds/", {
      method,
      headers: token ? { Authorization: "Bearer " + token } : {},
      body,
    });
  try {
    await t.test(
      "unauthenticated and unrelated roles cannot list, approve, inspect receipts or reconcile",
      async () => {
        for (const token of [
          undefined,
          ids.viewer,
          ids.employee,
          ids.hr,
          ids.disabled,
          ids.accounts,
        ]) {
          const expected = token ? 403 : 401;
          assert.equal((await list(request("GET", token))).status, expected);
          assert.equal(
            (await command(request("POST", token))).status,
            expected,
          );
          assert.equal((await closing(request("GET", token))).status, expected);
          assert.equal(
            (await saveClosing(request("POST", token))).status,
            expected,
          );
          assert.equal(
            (
              await receipt(request("GET", token), {
                params: Promise.resolve({ id: randomUUID() }),
              })
            ).status,
            expected,
          );
        }
      },
    );
    await t.test(
      "an authorized command derives the admin from the verified login, ignoring an actor supplied by the client",
      async () => {
        const body = {
          id: randomUUID(),
          action: "reject",
          data: { request_id: randomUUID(), version: 1, reason: "Fixture" },
          actor: ids.viewer,
        };
        const response = await command(
          request("POST", ids.admin, JSON.stringify(body)),
        );
        assert.equal(response.status, 200);
        assert.equal(actor, ids.admin);
      },
    );
    await t.test(
      "public receipt submissions are validated and create only a pending request",
      async () => {
        const png = await sharp({
          create: { width: 100, height: 100, channels: 3, background: "#fff" },
        })
          .png()
          .toBuffer();
        function form() {
          const f = new FormData();
          const values = {
            id: randomUUID(),
            name: "Sample",
            email: "sample@example.test",
            phone: "09123456789",
            service: "court",
            court_hours_used: "0.5",
            court: "1",
            starts_at: "2020-01-01T15:30",
            ends_at: "2020-01-01T17:30",
            reason: "Rain",
            resolution: "refund",
            amount: "1,000.00",
            mode: "gcash",
            account_name: "Sample GCash Account",
            account_number: "09171234567",
          };
          for (const [k, v] of Object.entries(values)) f.set(k, v);
          f.set(
            "receipt",
            new File([new Uint8Array(png)], "receipt.png", {
              type: "image/png",
            }),
          );
          return f;
        }
        const response = await submit(request("POST", undefined, form()));
        assert.equal(response.status, 200);
        assert.equal((await response.json()).code, "GR-FICTIONAL");
        assert.equal(reserved, 1);
        assert.equal(saved, 1);
        assert.equal(uploads, 1);
        for (const hours of ["", "-1", "2.01"]) {
          const invalid = form();
          invalid.set("court_hours_used", hours);
          assert.equal(
            (await submit(request("POST", undefined, invalid))).status,
            400,
          );
        }
        assert.equal(saved, 1);
        assert.equal(uploads, 1);
        const broken = form();
        broken.set(
          "receipt",
          new File(
            [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0])],
            "broken.png",
          ),
        );
        assert.equal(
          (await submit(request("POST", undefined, broken))).status,
          400,
        );
        assert.equal(saved, 1);
        const spam = form();
        spam.set("website", "robot");
        assert.equal(
          (await submit(request("POST", undefined, spam))).status,
          400,
        );
        assert.equal(saved, 1);
      },
    );
    await t.test(
      "Onda confirmation requires explicit review of stored refund matches",
      async () => {
        const params = { params: Promise.resolve({ id: randomUUID() }) };
        const no = await confirmOnda(
          request(
            "POST",
            ids.admin,
            JSON.stringify({ resolutions: {}, accounts: {} }),
          ),
          params,
        );
        assert.equal(no.status, 400);
        assert.match((await no.json()).message, /existing refund matches/);
        const yes = await confirmOnda(
          request(
            "POST",
            ids.admin,
            JSON.stringify({
              resolutions: {},
              accounts: {},
              confirm_refund_matches: true,
            }),
          ),
          params,
        );
        assert.equal(yes.status, 200);
      },
    );
  } finally {
    process.env.NEXT_PUBLIC_SUPABASE_URL = prior.url;
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = prior.key;
    process.env.SUPABASE_SERVICE_ROLE_KEY = prior.secret;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
