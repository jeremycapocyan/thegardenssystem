import "server-only";
import { createHash, createHmac } from "node:crypto";
import sharp from "sharp";
import { staffService } from "./staff-server";
import { ondaAuth, ondaUuid } from "./onda-server";
import { receiptType, RECEIPT_LIMIT, validateRefundForm } from "./refunds";
const BUCKET = "garden-refund-receipts";
export const refundReply = (data: unknown, status = 200) =>
  Response.json(data, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
export const refundAuth = ondaAuth;
export function refundError(e: unknown) {
  const message =
    e instanceof Error ? e.message : "Unable to save. Refresh and try again.";
  return refundReply(
    { message },
    /Too many/.test(message)
      ? 429
      : /permission/i.test(message)
        ? 403
        : /changed|expired|already|duplicate key/i.test(message)
          ? 409
          : 400,
  );
}
export async function submitRefund(request: Request) {
  if (
    Number(request.headers.get("content-length") || 0) >
    RECEIPT_LIMIT + 64000
  )
    throw Error("Upload one receipt image up to 3 MB.");
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin)
    throw Error("Open the official Gardens request form.");
  const form = await request.formData(),
    id = form.get("id"),
    file = form.get("receipt");
  if (form.get("website")) throw Error("The request could not be submitted.");
  if (
    !ondaUuid(id) ||
    !(file instanceof File) ||
    form.getAll("receipt").length !== 1 ||
    file.size > RECEIPT_LIMIT
  )
    throw Error("Upload one receipt image up to 3 MB.");
  const input = Object.fromEntries(
    [...form.entries()].filter(
      ([k]) => !["receipt", "id", "website"].includes(k),
    ),
  );
  const data = validateRefundForm(input),
    original = new Uint8Array(await file.arrayBuffer()),
    type = receiptType(original);
  let bytes: Uint8Array;
  try {
    const image = sharp(original, {
      limitInputPixels: 20_000_000,
      failOn: "warning",
    });
    const info = await image.metadata();
    if (
      !["jpeg", "png", "webp"].includes(info.format || "") ||
      (info.pages || 1) > 1
    )
      throw Error("Unsupported image");
    bytes = new Uint8Array(
      await image
        .rotate()
        .toFormat(info.format as "jpeg" | "png" | "webp")
        .toBuffer(),
    );
    if (bytes.length > RECEIPT_LIMIT) throw Error("Oversized image");
  } catch {
    throw Error(
      "Receipt image could not be read. Upload a clear JPG, PNG or WebP screenshot up to 3 MB.",
    );
  }
  const sha = createHash("sha256").update(bytes).digest("hex"),
    hash = createHash("sha256")
      .update(JSON.stringify(data) + sha)
      .digest("hex");
  const secret =
    process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;
  if (!secret) throw Error("The request form is temporarily unavailable.");
  const h = (s: string) =>
    createHmac("sha256", secret)
      .update("gardens-refunds:" + s)
      .digest("hex");
  const ip = (
    request.headers.get("x-vercel-forwarded-for") ||
    request.headers.get("x-forwarded-for") ||
    "unknown"
  )
    .split(",")[0]
    .trim();
  const api = staffService(),
    reserved = await api.rpc("garden_refund_reserve", {
      p_id: id,
      p_ip: h(ip),
      p_email: h(data.email),
      p_hash: hash,
    });
  if (reserved.error) throw Error(reserved.error.message);
  const upload = await api.storage
    .from(BUCKET)
    .upload(id, bytes, { contentType: type, upsert: false });
  if (upload.error && !/already exists|duplicate/i.test(upload.error.message))
    throw Error("Receipt upload failed. Retry this submission.");
  if (upload.error) {
    const prior = await api.storage.from(BUCKET).download(id);
    if (
      prior.error ||
      createHash("sha256")
        .update(new Uint8Array(await prior.data.arrayBuffer()))
        .digest("hex") !== sha
    )
      throw Error("This submission changed. Reload the form and try again.");
  }
  const saved = await api.rpc("garden_refund_submit", {
    p_id: id,
    p_data: data,
    p_path: id,
    p_sha: sha,
    p_hash: hash,
  });
  if (saved.error) throw Error(saved.error.message);
  if (saved.data.id !== id) await api.storage.from(BUCKET).remove([id]);
  return refundReply({
    code: saved.data.code,
    duplicate: saved.data.id !== id,
    message:
      "Request received. Keep this reference. An admin will verify your booking and receipt.",
  });
}
export async function refundWorkspace(actor: string) {
  const r = await staffService().rpc("garden_refund_workspace", {
    p_actor: actor,
  });
  if (r.error) throw Error(r.error.message);
  return refundReply(r.data);
}
export async function refundCommand(actor: string, request: Request) {
  const body = await request.json();
  if (
    !ondaUuid(body.id) ||
    typeof body.action !== "string" ||
    !body.data ||
    !ondaUuid(body.data.request_id)
  )
    throw Error("Invalid request action.");
  const r = await staffService().rpc("garden_refund_command", {
    p_actor: actor,
    p_id: body.id,
    p_action: body.action,
    p: body.data,
  });
  if (r.error) throw Error(r.error.message);
  return refundReply(r.data);
}
export async function refundReceipt(actor: string, id: string) {
  if (!ondaUuid(id)) throw Error("Request not found.");
  // Authorize in the database before accessing private storage.
  const metadata = await staffService().rpc("garden_refund_receipt", {
    p_actor: actor,
    p_id: id,
  });
  if (metadata.error || !metadata.data)
    return refundReply({ message: "Request not found." }, 404);
  const file = await staffService()
    .storage.from(BUCKET)
    .download(metadata.data.path);
  if (file.error) throw Error("Receipt temporarily unavailable.");
  const bytes = new Uint8Array(await file.data.arrayBuffer());
  if (createHash("sha256").update(bytes).digest("hex") !== metadata.data.sha256)
    throw Error("The stored receipt could not be verified.");
  return new Response(Buffer.from(bytes), {
    headers: {
      "Content-Type": receiptType(bytes),
      "Content-Disposition": 'inline; filename="receipt"',
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'",
    },
  });
}
export async function reconciliation(actor: string, request: Request) {
  const api = staffService();
  if (request.method === "GET") {
    const params = new URL(request.url).searchParams;
    if (params.has("account")) {
      // Position RPC checks the acting identity; use a service-only wrapper through workspace below.
      const r = await api.rpc("garden_reconciliation_position", {
        p_actor: actor,
        p_account: params.get("account"),
        p_asof: params.get("date"),
      });
      if (r.error) throw Error(r.error.message);
      return refundReply(r.data);
    }
    const r = await api.rpc("garden_reconciliation_workspace", {
      p_actor: actor,
    });
    if (r.error) throw Error(r.error.message);
    return refundReply(r.data);
  }
  const b = await request.json();
  if (!ondaUuid(b.id) || !Number.isSafeInteger(b.observed_cents))
    throw Error("Check the closing balance.");
  const r = await api.rpc("garden_reconciliation_save", {
    p_actor: actor,
    p_id: b.id,
    p_account: b.account,
    p_asof: b.as_of,
    p_observed: b.observed_cents,
    p_reference: b.reference,
    p_fingerprint: b.fingerprint,
  });
  if (r.error) throw Error(r.error.message);
  return refundReply(r.data);
}
