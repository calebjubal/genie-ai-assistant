/** LiveKit: who gets a pass, what the pass allows, and that the page never depends on it (bonus: voice). */
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { POST } from "@/app/genie/voice/room/route";
import { enterRoom, type Told } from "@/ui/voice/room";

// --- The pass ----------------------------------------------------------------
const ask = (headers: Record<string, string> = {}) =>
  POST(
    new Request("http://localhost:3000/genie/voice/room", {
      method: "POST",
      headers: { host: "localhost:3000", cookie: "twiggy_session=abc", ...headers },
    }),
  );
const api = vi.fn(async () => Response.json({}));
beforeEach(() => {
  vi.stubEnv("LIVEKIT_URL", "wss://example.livekit.cloud");
  vi.stubEnv("LIVEKIT_API_KEY", "key");
  vi.stubEnv("LIVEKIT_API_SECRET", "a-secret-that-is-only-for-this-test");
  vi.stubGlobal("fetch", api);
  api.mockReset().mockImplementation(async () => Response.json({}));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test("the pass is for one new room, a microphone and two minutes, and says nothing about the user", async () => {
  const [one, two] = await Promise.all([ask(), ask()].map(async (answer) => (await answer).json()));
  const read = (token: string) => JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString());
  const pass = read(one.token);
  expect(pass.video).toMatchObject({ roomJoin: true, canPublishSources: ["microphone"] });
  expect(pass.video.roomAdmin ?? pass.video.roomCreate ?? pass.video.roomList).toBeUndefined();
  expect(pass.video.room).not.toBe(read(two.token).video.room);
  expect(pass.exp - pass.nbf).toBeLessThanOrEqual(120);
  expect(JSON.stringify(pass)).not.toContain("abc");
  expect(pass.roomConfig.agents[0].agentName).toBe("genie-voice-dev");
});

test("the live site and a laptop call different agents", async () => {
  vi.stubEnv("NODE_ENV", "production");
  const { token } = await (await ask()).json();
  expect(Buffer.from(token.split(".")[1]!, "base64url").toString()).toContain('"genie-voice"');
});

test.each([
  ["another site", { origin: "https://evil.example" }, 403],
  ["nobody who has not started a chat", { cookie: "" }, 401],
])("%s gets no pass", async (_, headers, status) => {
  expect((await ask(headers)).status).toBe(status);
  expect(api).not.toHaveBeenCalled();
});

test("without keys there is no pass, and the limit for recordings counts here too", async () => {
  api.mockImplementation(async () =>
    Response.json({ error: { code: "RATE_LIMITED", message: "Too many." } }, { status: 429 }),
  );
  expect((await ask()).status).toBe(429);
  vi.stubEnv("LIVEKIT_API_SECRET", "");
  expect((await ask()).status).toBe(503);
});

// --- The page's side ---------------------------------------------------------
type Handler = (...args: unknown[]) => void;
const world = vi.hoisted(() => ({
  rooms: [] as { on: Map<string, Handler>; sent: string[]; muted: boolean; left: boolean }[],
  broken: false,
}));
vi.mock("livekit-client", () => ({
  setLogLevel: () => {},
  Track: { Kind: { Audio: "audio" }, Source: { Microphone: "microphone" } },
  RoomEvent: { TrackSubscribed: "track", DataReceived: "data", Disconnected: "gone", ParticipantDisconnected: "left" },
  Room: class {
    on = (name: string, handler: Handler) => void this.me.on.set(name, handler);
    me = { on: new Map<string, Handler>(), sent: [] as string[], muted: false, left: false };
    constructor() {
      world.rooms.push(this.me);
    }
    async connect() {
      if (world.broken) throw new Error("no way through");
    }
    async disconnect() {
      this.me.left = true;
    }
    localParticipant = {
      publishTrack: async () => ({
        mute: async () => void (this.me.muted = true),
        unmute: async () => void (this.me.muted = false),
      }),
      publishData: async (data: Uint8Array) => void this.me.sent.push(new TextDecoder().decode(data)),
    };
  },
}));
const stopped = vi.fn();
const microphone = { clone: () => ({ stop: stopped }) } as unknown as MediaStreamTrack;
const told = () => ({ onHearing: vi.fn(), onHeard: vi.fn(), onUnclear: vi.fn(), onLost: vi.fn() }) satisfies Told;
const agentSays = (message: object, isAgent = true) =>
  world.rooms.at(-1)!.on.get("data")!(new TextEncoder().encode(JSON.stringify(message)), { isAgent }, 0, "genie");

async function enter(ears = told(), left = new AbortController()) {
  api.mockImplementation(async () => Response.json({ url: "wss://x", token: "t" }));
  const before = world.rooms.length;
  const entering = enterRoom(microphone, ears, left.signal);
  // It may fail before the test looks at it.
  entering.catch(() => {});
  await vi.waitFor(() => expect(world.rooms[before]?.on.has("data")).toBe(true));
  return { entering, ears, left, room: world.rooms.at(-1)! };
}
beforeEach(() => {
  world.rooms.length = 0;
  world.broken = false;
  stopped.mockClear();
});

test("it is ready only once the agent says so, and the microphone stays closed until the page opens it", async () => {
  const { entering, room, ears } = await enter();
  let inside = false;
  void entering.then(() => (inside = true));
  await vi.waitFor(() => expect(room.muted).toBe(true));
  expect(inside).toBe(false);
  agentSays({ is: "ready" });
  const voice = await entering;
  voice.mute(false);
  expect(room.muted).toBe(false);
  agentSays({ is: "heard", text: "Yes." });
  agentSays({ is: "heard", text: "I am not the agent" }, false);
  expect(ears.onHeard.mock.calls).toEqual([["Yes."]]);
});

test("a sentence ends as it really ended", async () => {
  const { entering, room } = await enter();
  agentSays({ is: "ready" });
  const voice = await entering;
  const said = [voice.say("One.", true), voice.say("Two.", false), voice.say("Three.", false)];
  agentSays({ is: "said", id: 1, cut: false, failed: false });
  agentSays({ is: "said", id: 2, cut: true, failed: false });
  room.on.get("left")!();
  expect(await Promise.all(said)).toEqual(["whole", "cut", "failed"]);
  expect(JSON.parse(room.sent[0]!)).toEqual({ do: "say", id: 1, text: "One.", firm: true });
});

test("a room that is lost is reported once, and one that was left on purpose is not", async () => {
  const lost = await enter();
  agentSays({ is: "ready" });
  await lost.entering;
  lost.room.on.get("left")!();
  lost.room.on.get("gone")!();
  expect(lost.ears.onLost).toHaveBeenCalledOnce();
  const quit = await enter();
  agentSays({ is: "ready" });
  (await quit.entering).leave();
  quit.room.on.get("gone")!();
  expect(quit.ears.onLost).not.toHaveBeenCalled();
  expect(stopped).toHaveBeenCalled();
});

test("no agent, no connection or no pass: the attempt fails, and the copy of the microphone is closed", async () => {
  const stop = await enter();
  stop.left.abort();
  await expect(stop.entering).rejects.toThrow("Not needed");
  expect(stop.room.left).toBe(true);
  expect(stopped).toHaveBeenCalled();
  world.broken = true;
  await expect((await enter()).entering).rejects.toThrow("no way through");
  api.mockImplementation(async () => new Response(null, { status: 503 }));
  await expect(enterRoom(microphone, told(), new AbortController().signal)).rejects.toThrow("503");
});
