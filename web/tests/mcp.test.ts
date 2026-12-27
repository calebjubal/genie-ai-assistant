/** The MCP layer alone, with a stand-in for the Commerce API. Needs no server and no dataset. */
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { handleMcp } from "@/mcp/server";
import { connect } from "./connect";

const URL_ = "https://web.example/mcp";
const cart = { restaurant: null, items: [], total: 0, eta_minutes: null, avoiding_allergens: [], warnings: [] };
let calls: { url: URL; init: RequestInit }[];
let answer: (url: URL) => Response | Promise<Response>;

beforeEach(() => {
  calls = [];
  answer = () => Response.json(cart);
  vi.stubEnv("COMMERCE_API_URL", "https://api.example");
  vi.stubEnv("PROXY_SECRET", "the-shared-secret");
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("fetch", async (url: URL, init: RequestInit) => {
    if (url.pathname === "/api/profile")
      return new Response("{}", {
        status: new Headers(init.headers).get("authorization") === "Bearer good" ? 200 : 401,
      });
    calls.push({ url, init });
    return answer(url);
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Calls our handler directly, as Genie will. Extra headers play the part of a visitor. */
const direct =
  (headers: Record<string, string> = {}) =>
  (url: string | URL, init?: RequestInit) => {
    const request = new Request(url, init);
    for (const [name, value] of Object.entries(headers)) request.headers.set(name, value);
    return handleMcp(request);
  };
const twiggy = (headers?: Record<string, string>) => connect(URL_, "good", { fetch: direct(headers) });
const post = (headers: Record<string, string>) =>
  handleMcp(
    new Request(URL_, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    }),
  );

test.each([
  ["no token", {}],
  ["a login cookie instead of a token", { cookie: "twiggy_session=good" }],
  ["a token the API does not accept", { authorization: "Bearer made-up" }],
])("%s gets a 401", async (_, headers) => {
  const response = await post(headers as Record<string, string>);
  expect(response.status).toBe(401);
  expect(response.headers.get("www-authenticate")).toContain("Bearer");
});

test("offers exactly the ten tools, fully typed, with no way to override a rule", async () => {
  const { client } = await twiggy();
  const { tools } = await client.listTools();
  expect(tools.map((tool) => tool.name).sort()).toEqual([
    "add_to_cart",
    "cancel_order",
    "get_menu",
    "get_suggestions",
    "place_order",
    "preview_order",
    "search_restaurants",
    "track_order",
    "update_cart_item",
    "view_cart",
  ]);
  const inputs = tools.flatMap((tool) => Object.keys(tool.inputSchema.properties ?? {}));
  expect(inputs.filter((name) => /force|override|address|user|skip|approved/i.test(name))).toEqual([]);
  for (const tool of tools)
    expect(tool).toMatchObject({
      description: expect.any(String),
      outputSchema: { type: "object" },
      annotations: { openWorldHint: false },
    });
});

test("tells every assistant about opening hours, and to speak for Twiggy only", async () => {
  const { client } = await twiggy();
  expect(client.getInstructions()).toMatch(
    /is_open says whether a restaurant takes orders right now. It is always right.*tell the user when they open/,
  );
  expect(client.getInstructions()).toMatch(/no restaurant on Twiggy in that city.*Never say that the city has none/);
  const { tools } = await client.listTools();
  const search = JSON.stringify(tools.find((tool) => tool.name === "search_restaurants")?.outputSchema);
  expect(search).toContain("is_open decides whether it takes orders now");
});

test("sends the user's own token and address, and marks the channel", async () => {
  const { call } = await twiggy({
    "x-real-ip": "203.0.113.7",
    "x-twiggy-client-ip": "1.1.1.1",
    "x-twiggy-channel": "genie",
  });
  await call("view_cart");
  expect(calls[0]!.init.headers).toEqual({
    authorization: "Bearer good",
    "x-twiggy-proxy-secret": "the-shared-secret",
    "x-twiggy-client-ip": "203.0.113.7",
    "x-twiggy-channel": "mcp",
  });
});

test("turns search inputs into query parameters", async () => {
  const { call } = await twiggy();
  await call("search_restaurants", { query: "dosa & chai", avoid_allergens: ["soy", "egg"], max_price: null });
  expect(calls[0]!.url.search).toBe("?query=dosa+%26+chai&avoid_allergens=soy&avoid_allergens=egg");
});

test("passes a refusal on with its code and next step", async () => {
  answer = () =>
    Response.json(
      { error: { code: "ALLERGEN", message: "Contains peanut.", next_step: "Pick another dish." } },
      { status: 422 },
    );
  const { call } = await twiggy();
  expect(await call("add_to_cart", { dish_id: "D1" })).toMatchObject({
    refused: true,
    data: { error: { code: "ALLERGEN", next_step: "Pick another dish." } },
  });
});

test("an invented allergy input is refused, not quietly dropped", async () => {
  const { call } = await twiggy();
  const result = await call("add_to_cart", { dish_id: "D1", exclude_allergens: ["peanut"] });
  expect(result).toMatchObject({ refused: true, code: "INVALID_INPUT" });
  expect(result.text).toContain("avoid_allergens");
  expect(calls).toEqual([]);
});

test("a harmless extra input is ignored", async () => {
  const { call } = await twiggy();
  expect((await call("add_to_cart", { dish_id: "D1", restaurant_id: "R1" })).refused).toBe(false);
  expect(calls[0]!.init.body).toBe('{"dish_id":"D1"}');
});

test.each(["..", "../profile", "a/b", ""])("the id %j cannot reach another route", async (id) => {
  const { call } = await twiggy();
  for (const tool of ["cancel_order", "track_order"]) expect((await call(tool, { order_id: id })).refused).toBe(true);
  expect((await call("get_menu", { restaurant_id: id })).refused).toBe(true);
  expect(calls).toEqual([]);
});

test.each([
  ["no connection", () => Promise.reject(new Error("down"))],
  ["an error page", () => new Response("<h1>502</h1>", { status: 502 })],
])("%s says that the outcome is unknown, without internals", async (_, broken) => {
  answer = broken;
  const { call } = await twiggy();
  const result = await call("place_order", { confirmation_id: "cnf_1" });
  expect(result).toMatchObject({ refused: true, code: "INTERNAL" });
  expect(result.text).toContain("never order twice");
  expect(result.text).not.toMatch(/api\.example|502|down/);
});
