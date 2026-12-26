/** Who may use Genie's endpoints. The chat and the voice ask the same questions first. */
import { vouchFor } from "../commerce";
import type { Caller } from "../mcp/api";

export const refuse = (status: number, code: string, message: string) =>
  Response.json({ error: { code, message } }, { status, headers: { "cache-control": "no-store" } });

/** Why (M1): browsers attach the login cookie to requests that other sites start. */
export function fromAnotherSite(request: Request): boolean {
  const origin = request.headers.get("origin");
  const host = request.headers.get("host");
  return !!origin && origin !== `https://${host}` && origin !== `http://${host}`;
}

export function loggedIn(request: Request): Caller | null {
  const session = /(?:^|;\s*)twiggy_session=([\w-]+)/.exec(request.headers.get("cookie") ?? "")?.[1];
  if (!session) return null;
  // Only our own cookie is passed on. The channel makes the audit log say "genie".
  return { headers: { cookie: `twiggy_session=${session}`, ...vouchFor(request), "x-twiggy-channel": "genie" } };
}
