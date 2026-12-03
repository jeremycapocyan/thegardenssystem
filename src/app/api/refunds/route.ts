import {
  refundAuth,
  refundError,
  refundWorkspace,
  refundCommand,
} from "@/lib/refunds-server";
export const runtime = "nodejs";
export async function GET(request: Request) {
  const auth = await refundAuth(request);
  if (auth instanceof Response) return auth;
  try {
    return await refundWorkspace(auth.actor);
  } catch (e) {
    return refundError(e);
  }
}
export async function POST(request: Request) {
  const auth = await refundAuth(request);
  if (auth instanceof Response) return auth;
  try {
    return await refundCommand(auth.actor, request);
  } catch (e) {
    return refundError(e);
  }
}
