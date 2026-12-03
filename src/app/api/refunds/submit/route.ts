import { refundError, submitRefund } from "@/lib/refunds-server";
export const runtime = "nodejs";
export async function POST(request: Request) {
  try {
    return await submitRefund(request);
  } catch (e) {
    return refundError(e);
  }
}
