import { refundAuth, refundError, refundReceipt } from "@/lib/refunds-server";
export const runtime = "nodejs";
export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await refundAuth(request);
  if (auth instanceof Response) return auth;
  try {
    return await refundReceipt(auth.actor, (await context.params).id);
  } catch (e) {
    return refundError(e);
  }
}
