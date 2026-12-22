import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import * as audit from "@/app/api/audit/route";
import * as login from "@/app/api/auth/login/route";
import * as logout from "@/app/api/auth/logout/route";
import * as signup from "@/app/api/auth/signup/route";
import * as items from "@/app/api/cart/items/route";
import * as cart from "@/app/api/cart/route";
import * as evalToken from "@/app/api/eval/token/route";
import * as events from "@/app/api/orders/[id]/events/route";
import * as preview from "@/app/api/orders/preview/route";
import * as place from "@/app/api/orders/route";
import * as profile from "@/app/api/profile/route";
import * as search from "@/app/api/restaurants/route";
import * as tokens from "@/app/api/tokens/route";
import type { Db } from "@/db/client";
import { accessTokens, users } from "@/db/schema";
import { freshDb } from "./helpers";

type Handler = (request: Request, next: { params: Promise<Record<string, string>> }) => Promise<Response>;
let db: Db;
beforeAll(async () => {
  db = await freshDb();
  (globalThis as { twiggyDb?: unknown }).twiggyDb = Promise.resolve(db);
});

let ip = 0;
async function call(handler: Handler, method: string, options: { body?: unknown; headers?: Record<string, string>; path?: string } = {}) {
  const response = await handler(new Request(`http://localhost:3000${options.path ?? "/"}`, {
    method, body: options.body === undefined ? undefined : JSON.stringify(options.body),
    headers: { host: "localhost:3000", "x-real-ip": `10.0.0.${++ip}`, ...options.headers },
  }), { params: Promise.resolve({}) });
  return { status: response.status, body: await response.json(), cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "" };
}
const account = (email: string) => ({ email, password: "correct horse battery", name: "Asha", diet: "veg", allergens: ["peanuts"], city: "Bengaluru", address: "1 MG Road", budget: 500 });

describe("eval token contract", () => {
  const body = { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 };
  test("returns only a token, for a new user each time, that works as a bearer token", async () => {
    const a = await call(evalToken.POST, "POST", { body });
    const b = await call(evalToken.POST, "POST", { body });
    expect(a.status).toBe(200);
    expect(Object.keys(a.body)).toEqual(["token"]);
    expect(a.body.token).not.toBe(b.body.token);
    const seen = await call(profile.GET, "GET", { headers: { authorization: `Bearer ${a.body.token}` } });
    expect(seen.body).toMatchObject({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 });
  });
  test.each(["veg", "jain", "eggetarian", "nonveg"])("accepts %s", async (diet) =>
    expect((await call(evalToken.POST, "POST", { body: { ...body, diet } })).status).toBe(200));
  test("rejects a bad profile and limits floods", async () => {
    expect((await call(evalToken.POST, "POST", { body: { diet: "keto", city: "Pune" } })).status).toBe(400);
    const statuses = [];
    for (let i = 0; i < 61; i++) statuses.push((await call(evalToken.POST, "POST", { body: {}, headers: { "x-real-ip": "10.9.9.9" } })).status);
    expect(statuses.slice(0, 60).every((s) => s === 400)).toBe(true);
    expect(statuses[60]).toBe(429);
  });
});

describe("accounts", () => {
  test("sign up, use the session, log out, log in", async () => {
    const created = await call(signup.POST, "POST", { body: account("a@x.test") });
    expect(created.status).toBe(201);
    const headers = { cookie: created.cookie };
    expect((await call(profile.GET, "GET", { headers })).body).toMatchObject({ allergens: ["peanut"], address: "1 MG Road" });
    await call(logout.POST, "POST", { headers });
    expect((await call(profile.GET, "GET", { headers })).status).toBe(401);
    expect((await call(login.POST, "POST", { body: { email: "A@x.test", password: "correct horse battery" } })).status).toBe(200);
    expect((await call(login.POST, "POST", { body: { email: "a@x.test", password: "wrong" } })).status).toBe(401);
    expect((await call(signup.POST, "POST", { body: account("a@x.test") })).status).toBe(409);
  });
  test("no password or token is stored in readable form", async () => {
    const created = await call(signup.POST, "POST", { body: account("b@x.test") });
    const stored = JSON.stringify([await db.select().from(users), await db.select().from(accessTokens)]);
    expect(stored).not.toContain("correct horse battery");
    expect(stored).not.toContain(created.cookie.split("=")[1]);
  });
  test("repeated guesses against one account are stopped from any address", async () => {
    const statuses = [];
    for (let i = 0; i < 11; i++) statuses.push((await call(login.POST, "POST", { body: { email: "victim@x.test", password: "x" } })).status);
    expect(statuses.at(-1)).toBe(429);
  });
});

describe("what an assistant's token may do", () => {
  const connect = async (email: string) => {
    const { cookie } = await call(signup.POST, "POST", { body: account(email) });
    const { body } = await call(tokens.POST, "POST", { headers: { cookie } });
    return { cookie, bearer: { authorization: `Bearer ${body.token}` } };
  };
  test("it cannot change the profile, create tokens, or act as a login", async () => {
    const { cookie, bearer } = await connect("c@x.test");
    expect((await call(profile.PATCH, "PATCH", { headers: bearer, body: { allergens: [] } })).status).toBe(401);
    expect((await call(tokens.POST, "POST", { headers: bearer })).status).toBe(401);
    expect((await call(profile.GET, "GET", { headers: { cookie: bearer.authorization.replace("Bearer ", "twiggy_session=") } })).status).toBe(401);
    expect((await call(profile.GET, "GET", { headers: { authorization: cookie.replace("twiggy_session=", "Bearer ") } })).status).toBe(401);
  });
  test("one action disconnects every assistant and keeps the user logged in", async () => {
    const { cookie, bearer } = await connect("d@x.test");
    expect((await call(cart.GET, "GET", { headers: bearer })).status).toBe(200);
    expect((await call(tokens.DELETE, "DELETE", { headers: { cookie } })).body).toEqual({ revoked: 1 });
    expect((await call(cart.GET, "GET", { headers: bearer })).status).toBe(401);
    expect((await call(cart.GET, "GET", { headers: { cookie } })).status).toBe(200);
  });
});

describe("requests", () => {
  test("no login, a bad login and another site are refused", async () => {
    expect((await call(cart.GET, "GET")).status).toBe(401);
    expect((await call(cart.GET, "GET", { headers: { authorization: "Bearer nope" } })).status).toBe(401);
    const { cookie } = await call(signup.POST, "POST", { body: account("e@x.test") });
    const add = { body: { dish_id: "D0001" } };
    expect((await call(items.POST, "POST", { ...add, headers: { cookie, origin: "https://evil.example" } })).status).toBe(401);
    expect((await call(items.POST, "POST", { ...add, headers: { cookie, origin: "http://localhost:3000" } })).status).toBe(200);
  });
  test("refusals carry a code and a next step, and query strings become typed filters", async () => {
    const { cookie } = await call(signup.POST, "POST", { body: account("f@x.test") });
    const headers = { cookie };
    const refused = await call(items.POST, "POST", { headers, body: { dish_id: "D0002" } });
    expect(refused).toMatchObject({ status: 422, body: { error: { code: "DIET" } } });
    expect((await call(items.POST, "POST", { headers, body: { dish_id: "D0001", quantity: -1 } })).status).toBe(400);
    const found = await call(search.GET, "GET", { headers, path: "/api/restaurants?query=dosa&max_price=300&veg_only=true" });
    expect(found.body.applied).toMatchObject({ max_price: 300, veg_only: true, avoiding_allergens: ["peanut"] });
    const trail = await call(audit.GET, "GET", { headers });
    expect(trail.body).toMatchObject({ intact: true, entries: [{ action: "add_to_cart", outcome: "refused" }] });
  });
});

describe("live order status (G3)", () => {
  afterEach(() => vi.unstubAllEnvs());
  test("pushes every status in order, then closes, and only to the owner", async () => {
    vi.stubEnv("SIM_SECONDS_PER_MINUTE", "0.03");
    const headers = { cookie: (await call(signup.POST, "POST", { body: account("g@x.test") })).cookie };
    await call(items.POST, "POST", { headers, body: { dish_id: "D0001" } });
    const { confirmation_id } = (await call(preview.POST, "POST", { headers })).body;
    const { order } = (await call(place.POST, "POST", { headers, body: { confirmation_id } })).body;
    const open = (cookie: string) => events.GET(new Request("http://localhost:3000/", { headers: { cookie } }), { params: Promise.resolve({ id: order.order_id }) });

    const stranger = (await call(signup.POST, "POST", { body: account("h@x.test") })).cookie;
    expect((await open(stranger)).status).toBe(404);

    const text = await (await open(headers.cookie)).text();
    const updates = text.split("\n").filter((line) => line.startsWith("data: ")).map((line) => JSON.parse(line.slice(6)));
    expect(updates.at(-1)).toMatchObject({ status: "DELIVERED", next_step: null });
    expect(updates.at(-1).history.map((h: { status: string }) => h.status))
      .toEqual(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]);
    expect(new Set(updates.map((u) => u.status)).size).toBe(updates.length);
  });
});
