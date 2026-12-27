/**
 * Voice: only real speech leaves the page, doubtful words count for nothing, and the summary is read from the preview.
 */
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { POST } from "@/app/genie/voice/route";
import { isPlainYes } from "@/genie/consent";
import { believable, STYLE } from "@/genie/hear";
import type { GenieMessage } from "@/genie/types";
import { answerAloud, forTheEar, orderAloud, saysAll } from "@/genie/spoken";
import { pieces } from "@/ui/voice/aloud";
import { Ear, PAUSE_MS, wav } from "@/ui/voice/ear";

// --- Listening ---------------------------------------------------------------
const RATE = 48_000;
const PIECE = RATE / 50;
/** Sound with the given loudness for a while, in the pieces the microphone sends. */
function* sound(ms: number, volume: number): Generator<Float32Array> {
  for (let at = 0; at < ms; at += 20) yield Float32Array.from({ length: PIECE }, (_, i) => volume * Math.sin(i / 9));
}
function listen(ear: Ear, ...parts: [number, number][]) {
  const said: Float32Array[] = [];
  for (const [ms, volume] of parts)
    for (const piece of sound(ms, volume)) {
      const heard = ear.hear(piece);
      if (heard.said) said.push(heard.said);
    }
  return said;
}

test("a sentence is cut out of the silence around it", () => {
  const said = listen(new Ear(RATE), [5_000, 0.001], [1_000, 0.2], [2_000, 0.001]);
  expect(said).toHaveLength(1);
  const seconds = said[0]!.length / RATE;
  expect(seconds).toBeGreaterThan(1);
  expect(seconds).toBeLessThan(1 + 0.3 + PAUSE_MS / 1000 + 0.1);
});

test.each([
  ["silence", [[60_000, 0]]],
  [
    "a key press",
    [
      [1_000, 0.001],
      [60, 0.4],
      [3_000, 0.001],
    ],
  ],
  ["a quiet fan", [[30_000, 0.01]]],
] as [string, [number, number][]][])("%s is not sent anywhere", (_, parts) => {
  expect(listen(new Ear(RATE), ...parts)).toEqual([]);
});

test("a short yes is heard, and a pause to think does not cut a sentence in two", () => {
  expect(listen(new Ear(RATE), [1_000, 0.001], [240, 0.15], [1_500, 0.001])).toHaveLength(1);
  expect(listen(new Ear(RATE), [500, 0.001], [600, 0.2], [600, 0.001], [600, 0.2], [1_500, 0.001])).toHaveLength(1);
});

test("a loud fan is taken for speech once, and then for a part of the room", () => {
  const ear = new Ear(RATE);
  expect(listen(ear, [60_000, 0.05])).toHaveLength(1);
  expect(listen(ear, [800, 0.4], [1_500, 0.05])).toHaveLength(1);
});

test("the recording is a WAV file as Whisper wants it", () => {
  const file = new DataView(
    wav(
      Float32Array.from({ length: 48_000 }, () => 0.5),
      48_000,
    ),
  );
  expect(file.byteLength).toBe(44 + 16_000 * 2);
  expect(file.getUint32(24, true)).toBe(16_000);
  expect(file.getInt16(44, true)).toBeCloseTo(0.5 * 0x7fff, -1);
});

// --- Writing down --------------------------------------------------------------
const heard = (text: string, avg_logprob = -0.3, no_speech_prob = 0) => ({ text, avg_logprob, no_speech_prob });

test("doubtful words count for nothing, and take the rest with them", () => {
  expect(believable([heard(" Yes, "), heard(" place the order.")])).toBe("Yes, place the order.");
  expect(believable([heard(" .")])).toBe("");
  expect(believable([heard(" Okay.", -1.2)])).toBe("");
  expect(believable([heard(" Okay.", -0.3, 0.8)])).toBe("");
  // What Whisper really made of noise and silence: the beginning of our own hint, and Turkish subtitles.
  expect(believable([heard(" Mujhe ek", -0.8)])).toBe("");
  expect(believable([heard(" Altyazı M.K.", -0.2)])).toBe("");
  // The end of the hint, cut off, written down for two seconds of noise. It was searched for as an order.
  expect(believable([heard(" Paneer tikka, idli, biryani, gulab jamun, moong.", -0.2)])).toBe("");
  expect(believable([heard(" Paneer tikka, idli,"), heard(" biryani.")])).toBe("");
  // People do ask for one or two of them.
  for (const order of [
    "Biryani, gulab jamun.",
    "Order karo.",
    "Mujhe ek masala dosa chahiye, 300 ke andar.",
    "Two paneer tikka and one idli.",
  ])
    expect(believable([heard(order)])).toBe(order);
  // Without its second half this would order.
  expect(isPlainYes(believable([heard(" Yes,"), heard(" but no onions.", -1.3)]))).toBe(false);
});

test("nothing in the hint could be taken for a yes", () => expect(isPlainYes(STYLE.slice(0, 80))).toBe(false));

let groq: () => Response;
let asked: string[];
beforeEach(() => {
  asked = [];
  groq = () => Response.json({ segments: [heard(" Ek masala dosa.")] });
  vi.stubEnv("GROQ_API_KEY", "secret-key");
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.stubGlobal("fetch", async (input: URL | string, init: RequestInit) => {
    const { hostname, pathname } = new URL(input);
    asked.push(hostname === "api.groq.com" ? String((init.body as FormData).get("model")) : pathname);
    if (hostname === "api.groq.com") return groq();
    return (init.headers as Record<string, string>).cookie === "twiggy_session=over"
      ? Response.json({ error: { code: "RATE_LIMITED", message: "Too many requests." } }, { status: 429 })
      : Response.json({ ok: true });
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const RECORDING = wav(new Float32Array(1_000), 16_000);
const send = (headers: Record<string, string>, body: BodyInit = RECORDING) =>
  POST(
    new Request("https://web.example/genie/voice", {
      method: "POST",
      headers: { host: "web.example", ...headers },
      body,
    }),
  );
const login = { cookie: "twiggy_session=twg_abc" };

test.each([
  ["without a login", {}, RECORDING, 401],
  ["from another site", { ...login, origin: "https://evil.example" }, RECORDING, 403],
  ["that is no recording", login, "hello, I am text", 422],
  ["that is too long", login, new Uint8Array(1_000_000), 422],
  ["after too many others", { cookie: "twiggy_session=over" }, RECORDING, 429],
] as [string, Record<string, string>, BodyInit, number][])(
  "a recording %s never reaches Groq",
  async (_, headers, body, status) => {
    expect((await send(headers, body)).status).toBe(status);
    expect(asked.some((call) => call.startsWith("whisper"))).toBe(false);
  },
);

test("the words come back, and the second model helps out when the first has no quota", async () => {
  let calls = 0;
  groq = () =>
    calls++ === 0 ? new Response("quota", { status: 429 }) : Response.json({ segments: [heard(" Ek masala dosa.")] });
  expect(await (await send(login)).json()).toEqual({ text: "Ek masala dosa." });
  expect(asked).toEqual(["/api/chat/recordings", "whisper-large-v3-turbo", "whisper-large-v3"]);
  groq = () => new Response("quota for secret-key", { status: 429 });
  const refused = await send(login);
  expect(refused.status).toBe(502);
  expect(await refused.text()).not.toContain("secret-key");
});

// --- Speaking -----------------------------------------------------------------
const answer = (tool: string, output: unknown, text: string): GenieMessage[] => [
  {
    id: "1",
    role: "assistant",
    parts: [
      { type: "dynamic-tool", toolName: tool, toolCallId: "a", state: "output-available", input: {}, output },
      { type: "text", text },
    ] as GenieMessage["parts"],
  },
];
const PREVIEW = {
  restaurant: { restaurant_id: "R001", name: "Sweet Corner 85" },
  items: [
    { dish_id: "D1", name: "Masala Dosa", quantity: 2, unit_price: 272 },
    { dish_id: "D2", name: "Medu Vada (Combo)", quantity: 1, unit_price: 272 },
  ],
  total: 816,
  eta_minutes: 17,
  delivery_address: "12 MG Road, Bengaluru",
  warnings: ["The dosa contains dairy."],
  confirmation_id: "c1",
};

test("the order is read from the preview, even if the model says something else", () => {
  const said = answerAloud(answer("preview_order", PREVIEW, "That is ₹10. Shall I order?"));
  for (const part of [
    "2 Masala Dosa and 1 Medu Vada, Combo",
    "Sweet Corner 85",
    "816 rupees in total",
    "17 minutes",
    "12 MG Road",
    "contains dairy",
    "Say yes to order",
  ])
    expect(said).toContain(part);
  // The model's own question would be the second one.
  expect(said).not.toContain("Shall I order");
  expect(
    answerAloud(answer("place_order", { status: "needs_second_confirmation", confirmation_id: "c2", total: 2500 }, "")),
  ).toContain("2500 rupees in total. Say yes once more");
  expect(answerAloud(answer("view_cart", { items: [] }, "Your cart is empty."))).toBe("Your cart is empty.");
});

test("signs are turned into words, and a rating is not cut in two", () => {
  expect(forTheEar("**Rasmalai (Large)** for ₹1,240 ★ 4.9 😋")).toBe("Rasmalai, Large, for 1,240 rupees rated 4.9");
  expect(pieces("It is rated 4.9. Shall I add it? Yes!", 20)).toEqual(["It is rated 4.9.", "Shall I add it? Yes!"]);
  expect(pieces("It is rated 4.9. Shall I add it? Yes!")).toHaveLength(1);
});

test("the microphone's file is where the page looks for it", () => {
  expect(readFileSync("public/voice/microphone.js", "utf8")).toContain('registerProcessor("microphone"');
  expect(readFileSync("src/ui/voice/use-voice.ts", "utf8")).toContain('addModule("/voice/microphone.js")');
});
