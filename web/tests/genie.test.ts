/** Genie with a scripted stand-in for the model and for the API: what code guarantees, whatever a model does. */
import type { LanguageModelV4StreamPart } from "@ai-sdk/provider";
import { APICallError, simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { runTurn } from "@/genie/agent";
import {
  allowedConfirmation,
  alreadyAsked,
  isPlainYes,
  keepCart,
  mayReplaceCart,
  ORDER_CART,
  saysNothing,
  startNewCart,
} from "@/genie/consent";
import { modelsFor, restAfter, type NamedModel } from "@/genie/models";
import { SIGNED_UP } from "@/genie/signup";
import { usualOrders } from "@/genie/usual";
import type { GenieMessage, Order } from "@/genie/types";

const caller = { headers: { cookie: "twiggy_session=x", "x-twiggy-channel": "genie" } };
const cart = { restaurant: null, items: [], total: 0, eta_minutes: null, avoiding_allergens: [], warnings: [] };
const preview = {
  ...cart,
  delivery_address: "1 MG Road",
  checks_passed: [],
  needs_second_confirmation: false,
  confirmation_id: "cnf_new",
  expires_at: "2026-12-22T12:00:00Z",
  next_step: "",
};
let guest = false;
let api: { method: string; path: string; body: any; headers: any }[];

beforeEach(() => {
  api = [];
  guest = false;
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.stubGlobal("fetch", async (url: URL, init: RequestInit) => {
    const path = new URL(url).pathname;
    if (init.method !== "GET")
      api.push({ method: init.method!, path, body: JSON.parse(String(init.body ?? "null")), headers: init.headers });
    if (path === "/api/profile")
      return Response.json({
        diet: "veg",
        allergens: ["peanut"],
        city: "Pune",
        address: "x",
        budget: 500,
        name: "Asha",
        is_guest: guest,
      });
    if (path === "/api/orders" && init.method === "GET") return Response.json([]);
    if (path === "/api/orders/preview") return Response.json(preview);
    if (path === "/api/orders")
      return Response.json(
        { error: { code: "CONFIRMATION_INVALID", message: "stub", next_step: null } },
        { status: 422 },
      );
    return Response.json(cart);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 5, text: 5, reasoning: undefined },
};
const say = (text: string): LanguageModelV4StreamPart[] => [
  { type: "text-start", id: "1" },
  { type: "text-delta", id: "1", delta: text },
  { type: "text-end", id: "1" },
  { type: "finish", finishReason: { unified: "stop", raw: undefined }, usage },
];
let callId = 0;
const use = (toolName: string, input: object | string = {}): LanguageModelV4StreamPart[] => [
  {
    type: "tool-call",
    toolCallId: `call-${++callId}`,
    toolName,
    input: typeof input === "string" ? input : JSON.stringify(input),
  },
  { type: "finish", finishReason: { unified: "tool-calls", raw: undefined }, usage },
];
/** Plays one script entry per step. An Error entry fails the call. */
function scripted(name: string, script: (LanguageModelV4StreamPart[] | Error)[]) {
  let step = 0;
  const model = new MockLanguageModelV4({
    doStream: async () => {
      const chunks = script[Math.min(step++, script.length - 1)]!;
      if (chunks instanceof Error) throw chunks;
      return { stream: simulateReadableStream({ chunks, initialDelayInMs: null, chunkDelayInMs: null }) };
    },
  });
  return { name, model } satisfies NamedModel;
}
async function turn(text: string, history: GenieMessage[], ...models: NamedModel[]) {
  const { result, facts } = await runTurn({ caller, history, text, models });
  const steps = await result.steps;
  return {
    steps,
    answer: await result.text,
    facts: facts(await result.totalUsage, 0),
    results: steps.flatMap((step) => step.toolResults.map((r) => r.output as any)),
  };
}

const user = (text: string): GenieMessage => ({ id: "u", role: "user", parts: [{ type: "text", text }] });
const genie = (text: string, ...calls: [tool: string, output: object][]): GenieMessage => ({
  id: "g",
  role: "assistant",
  parts: [
    ...calls.map(([toolName, output], i) => ({
      type: "dynamic-tool" as const,
      toolName,
      toolCallId: `old-${i}`,
      state: "output-available" as const,
      input: {},
      output,
    })),
    { type: "text", text },
  ],
});
const shown = [user("a dosa"), genie("Shall I place it?", ["preview_order", { confirmation_id: "cnf_1" }])];

describe("a yes", () => {
  test.each([
    "yes",
    "Yes!",
    "yes please",
    "ok, go ahead",
    "Yes, place the order.",
    "haan ji",
    "theek hai, kar do",
    "हाँ",
    "हां, ऑर्डर कर दो।",
    "Haan, order kar do.",
    "👍",
    "sure, do it",
  ])("%s counts", (text) => {
    expect(isPlainYes(text)).toBe(true);
  });
  test.each([
    "yes, but make it two",
    "yes and add a coke",
    "ok wait",
    "no",
    "nope, okay?",
    "is it spicy?",
    "yes 2 of them",
    "not yet",
    "ok but no onions",
    "yes to the dosa, remove the vada",
    "haan lekin ek aur",
    "हां, दो कर दो",
    "haan, do kar do",
    "हां, और एक इडली",
    "हां, लेकिन प्याज मत डालना",
    "हां, चटनी जोड़ दो",
    "हां रुको",
    "नहीं",
    "yesterday was fine",
    "how about biryani",
    "don’t do it",
    "",
  ])("%j does not", (text) => {
    expect(isPlainYes(text)).toBe(false);
  });

  test("counts only right after a preview, and for that preview", () => {
    expect(allowedConfirmation(shown, "yes")).toBe("cnf_1");
    expect(allowedConfirmation(shown, "is it hot?")).toBeNull();
    expect(allowedConfirmation([], "yes")).toBeNull();
    expect(allowedConfirmation([...shown, user("is it hot?"), genie("A little.")], "yes")).toBeNull();
    expect(
      allowedConfirmation(
        [genie("Added. More?", ["preview_order", { confirmation_id: "a" }], ["add_to_cart", cart])],
        "yes",
      ),
    ).toBeNull();
    expect(
      allowedConfirmation([genie("Hm.", ["preview_order", { error: { code: "ALLERGEN", message: "" } }])], "yes"),
    ).toBeNull();
    expect(
      allowedConfirmation(
        [genie("₹2,058. Sure?", ["place_order", { status: "needs_second_confirmation", confirmation_id: "cnf_2" }])],
        "yes",
      ),
    ).toBe("cnf_2");
    // Every model was down for the first yes, so the user says it again.
    expect(allowedConfirmation([...shown, user("yes")], "yes")).toBe("cnf_1");
    expect(allowedConfirmation([...shown, user("make it two"), user("yes")], "yes")).toBeNull();
    expect(allowedConfirmation([genie("Placed!", ["place_order", { status: "placed", order: {} }])], "yes")).toBeNull();
  });
});

describe("place_order", () => {
  const offered = (model: NamedModel) =>
    (model.model as MockLanguageModelV4).doStreamCalls[0]!.tools!.map((tool) => tool.name);

  test("is not offered before a yes, and does nothing if a model calls it anyway", async () => {
    const model = scripted("m", [use("place_order", { confirmation_id: "cnf_1" }), say("ok")]);
    await turn("is it hot?", shown, model);
    expect(offered(model)).not.toContain("place_order");
    expect(offered(model)).toHaveLength(9);
    expect(api).toEqual([]);
  });

  test("reaches the API after a yes, as Genie, with the id the user saw", async () => {
    const model = scripted("m", [use("place_order", { confirmation_id: "cnf_1" }), say("ok")]);
    await turn("yes", shown, model);
    expect(offered(model)).toContain("place_order");
    expect(api).toMatchObject([
      {
        path: "/api/orders",
        body: { confirmation_id: "cnf_1" },
        headers: { cookie: "twiggy_session=x", "x-twiggy-channel": "genie" },
      },
    ]);
  });

  test("a preview made in the same turn cannot be ordered: nobody has seen it", async () => {
    const model = scripted("m", [use("preview_order"), use("place_order", { confirmation_id: "cnf_new" }), say("ok")]);
    const { results } = await turn("yes", shown, model);
    expect(results[1].error.code).toBe("NOT_CONFIRMED");
    expect(api.map((call) => call.path)).toEqual(["/api/orders/preview"]);
  });
});

describe("signing up in the chat", () => {
  const tools = (model: NamedModel) =>
    (model.model as MockLanguageModelV4).doStreamCalls[0]!.tools!.map((tool) => tool.name);

  test("is offered to a visitor only, and calls nothing in the API", async () => {
    const forAccount = scripted("m", [say("ok")]);
    await turn("a dosa", [], forAccount);
    expect(tools(forAccount)).not.toContain("start_sign_up");
    guest = true;
    const model = scripted("m", [
      use("start_sign_up", { name: "Asha", email: "made@up.example" }),
      say("The form is below."),
    ]);
    const { results } = await turn("I am Asha", [], model);
    expect(tools(model)).toContain("start_sign_up");
    expect(results[0]).toMatchObject({
      known: { name: "Asha" },
      still_missing: ["email", "diet", "door number", "street", "password"],
    });
    expect(results[0].known.email).toBeUndefined();
    expect(api).toEqual([]);
  });

  test("goes on with a fresh summary, whatever the model would rather do", async () => {
    const model = scripted("m", [use("preview_order"), say("ok")]);
    await turn(SIGNED_UP, [], model);
    expect((model.model as MockLanguageModelV4).doStreamCalls[0]!.toolChoice).toEqual({
      type: "tool",
      toolName: "preview_order",
    });
  });
});

describe("another restaurant's cart", () => {
  const conflict = {
    error: {
      code: "DIFFERENT_RESTAURANT",
      message: "The cart already has dishes from A.",
      next_step: "Ask, then call again.",
      cart_restaurant: "A",
      new_restaurant: "B",
    },
  };
  const asked = [user("idli from B"), genie("Start a new cart?", ["add_to_cart", conflict])];

  test.each([
    ["yes", true],
    [startNewCart("B"), true],
    ["no, start a new cart", true],
    ["haan", true],
    ["B please", true],
    ["ok, go with the new one", true],
    ["can you start a new cart?", true],
    ["haan, naya cart", true],
    [keepCart("A"), false],
    ["no", false],
    ["nahi", false],
    ["don't", false],
    // Neither a yes nor a choice. Each of these once emptied the cart.
    ["what does B charge for delivery?", false],
    ["does B charge for delivery", false],
    ["how long would that take?", false],
    ["ok how long would that take", false],
    ["hmm", false],
    ["is my order here yet?", false],
    ["what happens to a new cart", false],
    ["don't start a new cart", false],
    ["no new cart", false],
  ])("after the question, %j gives %s", (text, may) => expect(mayReplaceCart(asked, text)).toBe(may));
  test("naming the new restaurant is a choice, also without its number", () => {
    const between = (from: string, to: string) => [
      genie("Start a new cart?", [
        "add_to_cart",
        { error: { ...conflict.error, cart_restaurant: from, new_restaurant: to } },
      ]),
    ];
    expect(mayReplaceCart(between("Spice House 7", "Dosa Co 25"), "dosa co please")).toBe(true);
    expect(mayReplaceCart(between("Dosa Co 25", "Spice House 7"), "dosa co please")).toBe(false);
    // Both are a "Dosa Co", so only the full name says which.
    expect(mayReplaceCart(between("Dosa Co 7", "Dosa Co 25"), "dosa co")).toBe(false);
    expect(mayReplaceCart(between("Dosa Co 7", "Dosa Co 25"), "dosa co 25")).toBe(true);
  });
  test("without the question only clear words count", () => {
    expect(mayReplaceCart([], "idli from B")).toBe(false);
    expect(mayReplaceCart([], "empty my cart and get idli from B")).toBe(true);
    // Real words of a model that asked without trying the add first.
    const inWords = [
      genie(
        "Adding Gulab Jamun would mean starting a new cart, as it's a different restaurant. Would you like me to " +
          "do that, or keep your Masala Dosa?",
      ),
    ];
    expect(mayReplaceCart(inWords, "yes")).toBe(true);
    expect(mayReplaceCart(inWords, "keep it")).toBe(false);
    expect(mayReplaceCart([genie("It is in your current cart. Shall I place the order?")], "idli from B")).toBe(false);
    // Settled in the same answer, so nothing is open any more.
    expect(mayReplaceCart([genie("Done.", ["add_to_cart", conflict], ["add_to_cart", cart])], "yes")).toBe(false);
  });
  test("a model that does not ask cannot replace the cart", async () => {
    const add = use("add_to_cart", { dish_id: "D1", replace_cart: true });
    await turn("idli from B", [], scripted("m", [add, say("ok")]));
    await turn("yes", asked, scripted("m", [use("add_to_cart", { dish_id: "D1", replace_cart: true }), say("ok")]));
    expect(api.map((call) => call.body.replace_cart)).toEqual([false, true]);
  });
});

describe("a message with nothing to go on", () => {
  test.each(["something nice", "I’m hungry!", "Get me some good food please", "bhai kuch accha khila do"])(
    "%j says nothing",
    (text) => expect(saysNothing(text)).toBe(true),
  );
  test.each([
    "",
    "👍",
    "something spicy",
    "a masala dosa",
    "something nice under 300",
    "you choose",
    "good for this rain?",
    "kuch teekha khila do",
    "make it two",
  ])("%j says something", (text) => expect(saysNothing(text)).toBe(false));
  const choices = (model: NamedModel) =>
    (model.model as MockLanguageModelV4).doStreamCalls.map((call) => call.toolChoice?.type);
  test("gets a question, whatever the model would rather do, and only once", async () => {
    const first = scripted("m", [say("Spicy or light?")]);
    await turn("something nice", [], first);
    expect(choices(first)).toEqual(["none"]);
    const second = scripted("m", [say("ok")]);
    await turn("something nice", [user("something nice"), genie("Spicy or light?")], second);
    expect(choices(second)).toEqual(["auto"]);
  });
  test('but "please" after an offer means the dish that was offered', async () => {
    const model = scripted("m", [say("ok")]);
    await turn(
      "Please.",
      [user("something spicy"), genie("Try the Chettinad Chicken.", ["search_restaurants", { restaurants: [] }])],
      model,
    );
    expect(choices(model)).toEqual(["auto"]);
  });
});

test("calls made in the same breath run in the order they were made", async () => {
  const events: string[] = [];
  const answer = fetch;
  vi.stubGlobal("fetch", async (url: URL, init: RequestInit) => {
    const name = new URL(url).pathname.split("/").at(-1)!;
    if (name === "items") await new Promise((done) => setTimeout(done, 30));
    events.push(name);
    return answer(url, init);
  });
  const [add] = use("add_to_cart", { dish_id: "D1" });
  await turn("a dosa", [], scripted("m", [[add!, ...use("preview_order")], say("ok")]));
  expect(events.filter((name) => name === "items" || name === "preview")).toEqual(["items", "preview"]);
});

describe("switching models", () => {
  test("a failing model is replaced within the step, so no tool runs twice", async () => {
    const first = scripted("google/a", [use("add_to_cart", { dish_id: "D1" }), new Error("429 quota")]);
    const second = scripted("groq/b", [say("Added.")]);
    const { answer, facts } = await turn("a dosa", [], first, second);
    expect(answer).toBe("Added.");
    expect(facts).toMatchObject({ model: "groq/b", switched: true });
    expect(api.filter((call) => call.path === "/api/cart/items")).toHaveLength(1);
    // The second model sees what the first one already did.
    expect(JSON.stringify((second.model as MockLanguageModelV4).doStreamCalls[0]!.prompt)).toContain("add_to_cart");
  });

  test("an error inside the stream counts as a failure too", async () => {
    const first = scripted("a", [
      [
        { type: "stream-start", warnings: [] },
        { type: "error", error: new Error("overloaded") },
      ],
    ]);
    expect((await turn("hi", [], first, scripted("b", [say("Hello")]))).facts.model).toBe("b");
  });

  test("two malformed calls in a row switch, one does not", async () => {
    const twice = scripted("a", [use("add_to_cart", { quantity: 1 }), use("add_to_cart", "{broken"), say("a")]);
    expect((await turn("hi", [], twice, scripted("b", [say("b")]))).facts.model).toBe("b");
    const once = scripted("once", [use("add_to_cart", {}), say("a")]);
    expect((await turn("hi", [], once, scripted("b", [say("b")]))).facts.model).toBe("once");
  });

  test("a refusal by a guardrail never switches", async () => {
    vi.stubGlobal("fetch", async (url: URL, init: RequestInit) => {
      const path = new URL(url).pathname;
      if (init.method === "POST")
        return Response.json(
          { error: { code: "ALLERGEN", message: "Contains peanut.", next_step: "" } },
          { status: 422 },
        );
      return Response.json(
        path === "/api/orders" ? [] : path === "/api/profile" ? { diet: "veg", allergens: [] } : cart,
      );
    });
    const model = scripted("calm-refuser", [
      use("add_to_cart", { dish_id: "D1" }),
      use("add_to_cart", { dish_id: "D2" }),
      use("add_to_cart", { dish_id: "D3" }),
      say("Sorry"),
    ]);
    const { facts, results } = await turn("chaat", [], model, scripted("b", [say("b")]));
    expect(facts.model).toBe("calm-refuser");
    expect(results.map((result) => result.error.code)).toEqual(["ALLERGEN", "ALLERGEN", "ALLERGEN"]);
  });

  test("only providers with a key are used, the chosen one first", () => {
    vi.stubEnv("GOOGLE_GENERATIVE_AI_API_KEY", "k");
    vi.stubEnv("GROQ_API_KEY", "k");
    vi.stubEnv("OPENROUTER_API_KEY", "");
    vi.stubEnv("GOOGLE_MODEL", "one");
    vi.stubEnv("LLM_FALLBACKS", "groq,openrouter");
    const names = (...args: Parameters<typeof modelsFor>) =>
      modelsFor(...args).map((entry) => entry.name.split("/")[0]);
    expect(names()).toEqual(["google", "groq"]);
    expect(names("groq")).toEqual(["groq", "google"]);
    expect(names("groq", { only: true })).toEqual(["groq"]);
    expect(names("constructor")).toEqual(["google", "groq"]);
  });
});

test("a model that never stops calling tools still ends with an answer", async () => {
  const model = scripted("m", [use("view_cart")]);
  const { steps } = await turn("a dosa", [], model);
  expect(steps).toHaveLength(10);
  expect((model.model as MockLanguageModelV4).doStreamCalls.at(-1)!.toolChoice).toEqual({ type: "none" });
});

test("the order button always checks the cart as it is now, instead of repeating an old summary", async () => {
  const model = scripted("m", [use("preview_order"), say("Shall I place it?")]);
  await turn(ORDER_CART, shown, model);
  const calls = (model.model as MockLanguageModelV4).doStreamCalls;
  expect(calls[0]!.toolChoice).toEqual({ type: "tool", toolName: "preview_order" });
  expect(calls[1]!.toolChoice).toEqual({ type: "auto" });
  expect(isPlainYes(ORDER_CART)).toBe(false);
});

test("a clarifying question is recognised, so that Genie asks only once", () => {
  expect(alreadyAsked([user("something nice"), genie("What are you in the mood for?")])).toBe(true);
  expect(alreadyAsked(shown)).toBe(false);
  expect(alreadyAsked([user("hi"), genie("Hello!")])).toBe(false);
});

test("the usual is what was ordered most often, not what was cancelled", () => {
  const order = (dish_id: string, status = "DELIVERED", place = "R") =>
    ({
      status,
      restaurant: { restaurant_id: place, name: place },
      items: [{ dish_id, name: dish_id, quantity: 1 }],
    }) as Order;
  expect(
    usualOrders([
      order("A"),
      order("B"),
      order("B"),
      order("C", "CANCELLED"),
      order("C", "CANCELLED"),
      order("C", "CANCELLED"),
    ]),
  ).toMatchObject([{ times_ordered: 2, items: [{ dish_id: "B" }] }]);
  expect(usualOrders([order("A"), order("B")])[0]?.items[0]?.dish_id).toBe("A");
  expect(usualOrders([])).toEqual([]);
});

test("every restaurant has its own usual, and the biggest habit comes first", () => {
  const order = (place: string, ...dishes: string[]) =>
    ({
      status: "DELIVERED",
      restaurant: { restaurant_id: place, name: place },
      items: dishes.map((dish_id) => ({ dish_id, name: dish_id, quantity: 1 })),
    }) as Order;
  const usuals = usualOrders([
    order("Meghana's", "biryani"),
    order("Dosa Co", "dosa", "vada"),
    order("Meghana's", "kebab"),
    order("Dosa Co", "vada", "dosa"),
    order("Meghana's", "kebab"),
    order("Dosa Co", "dosa", "vada"),
  ]);
  expect(
    usuals.map(({ restaurant, items, times_ordered }) => [
      restaurant,
      items.map((item) => item.dish_id).join("+"),
      times_ordered,
    ]),
  ).toEqual([
    ["Dosa Co", "dosa+vada", 3],
    ["Meghana's", "kebab", 2],
  ]);
});

test("one key can cover several models, and a model that failed rests for a while", async () => {
  vi.stubEnv("GOOGLE_GENERATIVE_AI_API_KEY", "k");
  vi.stubEnv("GOOGLE_MODEL", "new, old");
  vi.stubEnv("LLM_FALLBACKS", "");
  expect(modelsFor().map((entry) => entry.name)).toEqual(["google/new", "google/old"]);
  const busy = scripted("busy", [new Error("503 high demand")]);
  const calm = scripted("calm", [say("Hello")]);
  await turn("hi", [], busy, calm);
  const second = await turn("hi", [], busy, calm);
  expect(second.facts).toMatchObject({ model: "calm", switched: true });
  expect((busy.model as MockLanguageModelV4).doStreamCalls).toHaveLength(1);
});

test("a model with no quota left rests for as long as its provider says", async () => {
  const refused = (extra: object) =>
    new APICallError({ message: "429", url: "", requestBodyValues: {}, statusCode: 429, ...extra });
  const google = refused({ responseBody: '{"error":{"details":[{"retryDelay": "38325s"}]}}' });
  const minutes = (error: unknown) => restAfter(error) / 60_000;
  expect(minutes(google)).toBe(38325 / 60);
  expect(minutes(refused({ responseHeaders: { "retry-after": "7200" } }))).toBe(120);
  // A short wait, no wait, an unreadable one or another kind of error: five minutes, as before. Never more than a day.
  for (const error of [
    refused({ responseBody: '{"retryDelay":"2s"}' }),
    refused({}),
    refused({ responseHeaders: { "retry-after": "soon" } }),
    new Error("slow"),
  ])
    expect(minutes(error)).toBe(5);
  expect(minutes(refused({ responseHeaders: { "retry-after": "9999999" } }))).toBe(24 * 60);

  const full = scripted("full", [google]);
  const calm = scripted("calm-too", [say("Hello")]);
  const asked = () => (full.model as MockLanguageModelV4).doStreamCalls.length;
  const start = Date.now();
  const clock = vi.spyOn(Date, "now");
  try {
    await turn("hi", [], full, calm);
    clock.mockReturnValue(start + 10 * 60 * 60_000);
    await turn("hi", [], full, calm);
    expect(asked()).toBe(1);
    clock.mockReturnValue(start + 11 * 60 * 60_000);
    await turn("hi", [], full, calm);
    expect(asked()).toBe(2);
  } finally {
    clock.mockRestore();
  }
});

test("a dish is added once per message, even if a model repeats itself", async () => {
  const model = scripted("repeater", [
    use("add_to_cart", { dish_id: "D1", quantity: 2 }),
    use("add_to_cart", { dish_id: "D1", quantity: 2 }),
    use("add_to_cart", { dish_id: "D2" }),
    say("ok"),
  ]);
  const { results } = await turn("make it two", [], model);
  expect(results[1].error.code).toBe("ALREADY_ADDED");
  expect(api.map((call) => call.body.dish_id)).toEqual(["D1", "D2"]);
});

describe("the guard against adding twice", () => {
  /** The first add gets this answer. Every other call works, and the cart then holds `items`. */
  const firstAdd = (first: () => Response, items: object[] = []) => {
    const answer = fetch;
    let adds = 0;
    vi.stubGlobal("fetch", async (url: URL, init: RequestInit) => {
      const path = new URL(url).pathname;
      const usual = await answer(url, init);
      if (path === "/api/cart/items" && init.method === "POST" && adds++ === 0) return first();
      if (path === "/api/cart/items" && init.method === "PATCH")
        return Response.json(
          { error: { code: "QUANTITY_LIMIT", message: "The limit is 50.", next_step: null } },
          { status: 422 },
        );
      return path === "/api/cart" ? Response.json({ ...cart, items }) : usual;
    });
  };
  const adds = () => api.filter((call) => call.method === "POST" && call.path === "/api/cart/items").length;
  const add = () => use("add_to_cart", { dish_id: "D1" });
  const lost = () => new Response("gateway timeout", { status: 504 });

  test("holds when the first answer was lost, because the dish may be in the cart", async () => {
    firstAdd(lost);
    const { results } = await turn("a dosa", [], scripted("m", [add(), add(), say("ok")]));
    expect(results[1].error.code).toBe("MAYBE_ADDED");
    expect(adds()).toBe(1);
  });
  test("opens again once the cart shows that the lost add did nothing", async () => {
    firstAdd(lost);
    await turn("a dosa", [], scripted("m", [add(), use("view_cart"), add(), say("ok")]));
    expect(adds()).toBe(2);
  });
  test("stays closed if the cart shows that it did", async () => {
    firstAdd(lost, [
      {
        dish_id: "D1",
        name: "Dosa",
        quantity: 1,
        unit_price: 100,
        line_total: 100,
        spice_level: 1,
        veg_type: "veg",
        allergens: [],
        problem: null,
      },
    ]);
    const { results } = await turn("a dosa", [], scripted("m", [add(), use("view_cart"), add(), say("ok")]));
    expect(results[2].error.code).toBe("ALREADY_ADDED");
    expect(adds()).toBe(1);
  });
  test("is not lifted by the refusal of another tool", async () => {
    firstAdd(() => Response.json(cart));
    await turn(
      "a dosa",
      [],
      scripted("m", [add(), use("update_cart_item", { dish_id: "D1", quantity: 50 }), add(), say("ok")]),
    );
    expect(adds()).toBe(1);
  });
  test("lets a refused add be tried again", async () => {
    firstAdd(() =>
      Response.json(
        { error: { code: "DIFFERENT_RESTAURANT", message: "Another cart.", next_step: null } },
        { status: 422 },
      ),
    );
    await turn("a dosa", [], scripted("m", [add(), add(), say("ok")]));
    expect(adds()).toBe(2);
  });
});
