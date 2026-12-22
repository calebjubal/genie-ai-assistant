/**
 * The one wrapper around every REST route: who is asking, is the input valid,
 * and how a refusal becomes a response.
 *
 * Why: a check written once here cannot be forgotten in one of twenty routes.
 */
import type { z } from "zod";
import { getDb, type Db } from "@/db/client";
import type { Ctx } from "@/domain/context";
import { withinLimit } from "@/domain/ratelimit";
import { refuse, type Refusal, type RefusalCode, type Result } from "@/domain/result";
import { verifyToken } from "@/domain/users";

export const SESSION_COOKIE = "twiggy_session";

const STATUS: Partial<Record<RefusalCode, number>> = {
  NOT_FOUND: 404, INVALID_INPUT: 400, UNAUTHORIZED: 401, LOGIN_FAILED: 401, RATE_LIMITED: 429, EMAIL_TAKEN: 409,
};

export const refusalBody = ({ code, message, nextStep, details }: Refusal) =>
  ({ error: { code, message, next_step: nextStep, ...details } });

/** 422 means "understood, but a rule says no". */
export const respond = (result: Result<unknown>, status = 200): Response =>
  result.ok ? Response.json(result.data, { status }) : Response.json(refusalBody(result), { status: STATUS[result.code] ?? 422 });

export function sessionToken(request: Request): string | undefined {
  const pair = (request.headers.get("cookie") ?? "").split(/;\s*/).find((c) => c.startsWith(`${SESSION_COOKIE}=`));
  return pair?.slice(SESSION_COOKIE.length + 1);
}

/** Vercel sets x-real-ip itself, so a caller cannot fake it there. */
export const clientIp = (request: Request) =>
  request.headers.get("x-real-ip") ?? request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "local";

const unauthorized = refuse("UNAUTHORIZED", "Log in, or send a valid bearer token.");

export async function authenticate(request: Request, db: Db): Promise<Ctx | null> {
  const now = () => new Date();
  const bearer = request.headers.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (bearer) {
    const owner = await verifyToken(db, bearer, ["mcp", "eval"], now());
    return owner && { db, userId: owner.userId, via: "api", now };
  }
  const cookie = sessionToken(request);
  const owner = cookie ? await verifyToken(db, cookie, ["web"], now()) : null;
  return owner && { db, userId: owner.userId, via: "web", now };
}

/**
 * Why (M1): browsers attach cookies to requests started by other sites. A
 * change sent with a cookie must come from our own pages.
 */
function isCrossSite(request: Request): boolean {
  if (request.method === "GET" || request.headers.has("authorization")) return false;
  const origin = request.headers.get("origin");
  if (!origin) return false;
  return !URL.canParse(origin) || new URL(origin).host !== request.headers.get("host");
}

interface Options<S extends z.ZodType> {
  /** Checked against the JSON body, or the query string for GET. */
  input?: S;
  /** Requests per minute from one address. */
  perMinute?: { name: string; limit: number };
}
type Params = Record<string, string>;
type NextContext = { params: Promise<Params> };

/** Query strings are text. Turns "300" and "true" into the types the schemas expect. */
function readQuery(url: string): Record<string, unknown> {
  const lists = new Set(["avoid_allergens"]);
  const words = new Set(["query", "cuisine", "sort"]);
  return Object.fromEntries([...new URL(url).searchParams].map(([key, value]) => {
    if (lists.has(key)) return [key, value.split(",")];
    if (words.has(key)) return [key, value];
    if (value === "true" || value === "false") return [key, value === "true"];
    return [key, value.trim() !== "" && !Number.isNaN(Number(value)) ? Number(value) : value];
  }));
}

async function prepare<S extends z.ZodType>(request: Request, options: Options<S>) {
  if (isCrossSite(request)) return { stop: respond(refuse("UNAUTHORIZED", "This request came from another site.")) };
  const db = await getDb();
  const { perMinute, input } = options;
  if (perMinute && !(await withinLimit(db, `${perMinute.name}:${clientIp(request)}`, perMinute.limit, new Date()))) {
    return { stop: respond(refuse("RATE_LIMITED", "Too many requests.", "Wait a minute and try again.")) };
  }
  if (!input) return { db, data: undefined as z.output<S> };
  const raw: unknown = request.method === "GET" ? readQuery(request.url)
    // An empty body means "no options", which previews and similar calls allow.
    : await request.text().then((text) => (text.trim() ? JSON.parse(text) : {})).catch(() => undefined);
  const parsed = input.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`);
    return { stop: respond(refuse("INVALID_INPUT", issues.join("; "))) };
  }
  return { db, data: parsed.data };
}

const failed = (error: unknown) => {
  // The details go to the server log. A caller gets no internals.
  console.error(error);
  return Response.json({ error: { code: "INTERNAL", message: "Something went wrong. Nothing was changed." } }, { status: 500 });
};

/** A route that needs a signed-in user. */
export function userRoute<S extends z.ZodType>(
  options: Options<S>, handle: (ctx: Ctx, data: z.output<S>, params: Params, request: Request) => Promise<Result<unknown> | Response>,
) {
  return async (request: Request, next: NextContext): Promise<Response> => {
    try {
      const ready = await prepare(request, options);
      if (ready.stop) return ready.stop;
      const ctx = await authenticate(request, ready.db);
      if (!ctx) return respond(unauthorized);
      const result = await handle(ctx, ready.data, await next.params, request);
      return result instanceof Response ? result : respond(result);
    } catch (error) { return failed(error); }
  };
}

/** A route anyone may call: sign-up, login and the eval token. */
export function publicRoute<S extends z.ZodType>(
  options: Options<S>, handle: (db: Db, data: z.output<S>, request: Request) => Promise<Response>,
) {
  return async (request: Request): Promise<Response> => {
    try {
      const ready = await prepare(request, options);
      return ready.stop ?? (await handle(ready.db, ready.data, request));
    } catch (error) { return failed(error); }
  };
}

/** Not readable by page scripts, and not sent along with most cross-site requests. */
export function sessionCookie(token: string, expires: Date): string {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Expires=${expires.toUTCString()}${secure}`;
}
