/** How a tool call reaches the Commerce API. The API decides everything; this only carries it. */
import { commerceUrl, vouchFor } from "../commerce";

/** Who is calling, as the headers that prove it to the API. */
export type Caller = { headers: Record<string, string> };
export type ApiCall = {
  method: "GET" | "POST" | "PATCH";
  path: string;
  query?: Record<string, unknown>;
  body?: Record<string, unknown>;
};
export type Refusal = {
  code: string;
  message: string;
  next_step?: string | null;
  cart_restaurant?: string;
  new_restaurant?: string;
};
type ApiAnswer = { ok: true; data: Record<string, unknown> } | { ok: false; error: Refusal };

const TIMEOUT_MS = 20_000;

/** Reads the bearer token. Why no cookie: another website could make a browser send one along. */
export function callerOf(request: Request): Caller | null {
  const token = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!token) return null;
  // The channel goes into the user's audit log.
  return { headers: { authorization: `Bearer ${token}`, ...vouchFor(request), "x-twiggy-channel": "mcp" } };
}

function send(caller: Caller, { method, path, query = {}, body }: ApiCall): Promise<Response> {
  const url = commerceUrl(path);
  for (const [name, value] of Object.entries(query)) {
    if (value === null || value === undefined) continue;
    for (const item of Array.isArray(value) ? value : [value]) url.searchParams.append(name, String(item));
  }
  return fetch(url, {
    method,
    headers: body ? { ...caller.headers, "content-type": "application/json" } : caller.headers,
    body: body && JSON.stringify(body),
    cache: "no-store",
    // The token must never follow a redirect to another address.
    redirect: "error",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
}

/** True only if the API clearly says that this token is not valid. */
export async function isRejected(caller: Caller): Promise<boolean> {
  try {
    return (await send(caller, { method: "GET", path: "/api/profile" })).status === 401;
  } catch {
    return false;
  }
}

export async function callApi(caller: Caller, call: ApiCall): Promise<ApiAnswer> {
  try {
    const response = await send(caller, call);
    const data = await response.json();
    if (response.ok) return { ok: true, data };
    if (data?.error?.code) return { ok: false, error: data.error };
    throw new Error(`The Commerce API answered ${response.status} without an error code`);
  } catch (error) {
    console.error(`${call.method} ${call.path} failed:`, error);
    // Why: after a lost answer nobody knows whether the change was made. A model that
    // repeats add_to_cart would double the quantity, so it is told what is safe.
    return {
      ok: false,
      error: {
        code: "INTERNAL",
        message: "Twiggy did not answer, so it is not known whether this was done.",
        next_step:
          "Look with view_cart or track_order before repeating a change. Repeating place_order with the same " +
          "confirmation_id is safe: it can never order twice.",
      },
    };
  }
}
