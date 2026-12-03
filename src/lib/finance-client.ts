import { getBackend } from "./backend";
export async function financeFetch(path: string, init: RequestInit = {}) {
  const api = getBackend(),
    session = await api?.auth.getSession();
  if (!session?.data.session) throw Error("Sign in again.");
  const r = await fetch(path, {
    ...init,
    headers: {
      ...init.headers,
      Authorization: `Bearer ${session.data.session.access_token}`,
    },
    cache: "no-store",
  });
  if (!r.ok) {
    const b = await r.json().catch(() => ({}));
    throw Error(b.message || "Unable to load. Refresh and retry.");
  }
  return r;
}
