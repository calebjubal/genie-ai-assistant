/** The chat endpoint and the readable trace, with stand-ins for the API and for Google. */
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { GET, POST } from "@/app/genie/route";
import { describe as describeCall } from "@/genie/trace";

vi.mock("next/server", () => ({ after: (work: Promise<unknown>) => void work }));

const ID = "7c0f6f0e-2f4b-4c39-9f55-0c1a1f2b3c4d";
let saved: { path: string; body: any; cookie: string }[];
let messages: () => Response;

beforeEach(() => {
  saved = [];
  messages = () => Response.json({ history: [], noted_allergens: [] });
  vi.stubEnv("GOOGLE_GENERATIVE_AI_API_KEY", "secret-key");
  vi.stubEnv("GROQ_API_KEY", "");
  vi.stubEnv("OPENROUTER_API_KEY", "");
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.stubGlobal("fetch", async (input: URL | string, init: RequestInit) => {
    const url = new URL(input);
    if (url.hostname.endsWith("googleapis.com")) {
      const chunk = {
        candidates: [{ content: { role: "model", parts: [{ text: "Hello!" }] }, finishReason: "STOP" }],
        usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 2, totalTokenCount: 9 },
      };
      return new Response(`data: ${JSON.stringify(chunk)}\n\n`, { headers: { "content-type": "text/event-stream" } });
    }
    if (init.method === "POST")
      saved.push({ path: url.pathname, body: JSON.parse(String(init.body)), cookie: (init.headers as any).cookie });
    if (url.pathname === "/api/chat/messages") return messages();
    if (url.pathname === "/api/orders") return Response.json([]);
    if (url.pathname === "/api/profile")
      return Response.json({ diet: "veg", allergens: [], city: "Pune", budget: null });
    return Response.json({ restaurant: null, items: [], total: 0, avoiding_allergens: [], warnings: [] });
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const post = (headers: Record<string, string>, body: unknown = { conversation_id: ID, text: "hi" }) =>
  POST(
    new Request("https://web.example/genie", {
      method: "POST",
      headers: { host: "web.example", ...headers },
      body: JSON.stringify(body),
    }),
  );
const login = { cookie: "theme=dark; twiggy_session=twg_abc; other=1" };

test.each([
  ["without a login", {}, undefined, 401],
  ["from another site", { ...login, origin: "https://evil.example" }, undefined, 403],
  ["from a page without an origin of its own", { ...login, origin: "null" }, undefined, 403],
  ["with a forged history but no message", login, { conversation_id: ID, messages: [] }, 422],
])("a message %s is refused before anything is saved", async (_, headers, body, status) => {
  expect((await post(headers as Record<string, string>, body)).status).toBe(status);
  expect(saved).toEqual([]);
});

test("the answer is saved before the stream ends, with only our own cookie passed on", async () => {
  const response = await post({ ...login, origin: "https://web.example" });
  const text = await response.text();
  expect(text).toContain("Hello!");
  expect(text).toContain('"inputTokens":7');
  expect(saved.map((call) => call.path)).toEqual(["/api/chat/messages", "/api/chat/replies"]);
  expect(saved[1]!.body).toMatchObject({
    conversation_id: ID,
    model: "google/gemini-3.5-flash-lite",
    parts: [{ type: "step-start" }, { type: "text", text: "Hello!" }],
  });
  expect(new Set(saved.map((call) => call.cookie))).toEqual(new Set(["twiggy_session=twg_abc"]));
});

test("a limit in the API stops the turn before a model is paid for", async () => {
  messages = () =>
    Response.json({ error: { code: "RATE_LIMITED", message: "Too many requests.", next_step: null } }, { status: 429 });
  expect((await post(login)).status).toBe(429);
  expect(saved).toHaveLength(1);
});

test("without a key it says so, and the menu never shows a key", async () => {
  expect(await GET().text()).not.toContain("secret-key");
  vi.stubEnv("GOOGLE_GENERATIVE_AI_API_KEY", "");
  expect((await post(login)).status).toBe(503);
  expect(await GET().json()).toEqual({ models: [] });
});

test("a trace line is written from the tool's real answer", () => {
  const line = (tool: string, output?: object, input = {}) =>
    describeCall({ id: "1", tool, input, output: output as never });
  expect(line("search_restaurants").verdict).toBe("working");
  expect(line("add_to_cart", { error: { code: "ALLERGEN", message: "Contains peanut." } })).toEqual({
    verdict: "refused",
    text: "Contains peanut.",
  });
  expect(line("place_order", { status: "needs_second_confirmation", total: 2058 })).toMatchObject({
    verdict: "needs you",
    text: expect.stringContaining("Not placed yet. ₹2,058"),
  });
  const applied = { city: "Pune", max_price: 300, avoiding_allergens: ["tree_nut"] };
  expect(line("search_restaurants", { applied, total_matches: 1, no_match: null }, { query: "dosa" }).text).toBe(
    "Searched Pune for “dosa” up to ₹300 without tree nut: 1 dish found",
  );
});
