/**
 * The page's side of LiveKit (bonus: voice): the microphone goes out, Genie's voice comes in.
 *
 * It is an improvement and not a condition. Whatever fails here (no keys, no free minutes, no agent),
 * the page goes on with its own ears and voice, and the user notices a different sound at most.
 */
import type { RemoteTrack, Room } from "livekit-client";

/** The same as in voice-agent/src/protocol.ts. The two are deployed apart, so neither can import from the other. */
const TOPIC = "genie";
type FromPage = { do: "say"; id: number; text: string; firm: boolean } | { do: "hush" };
type FromAgent =
  | { is: "ready" }
  | { is: "hearing"; on: boolean }
  | { is: "heard"; text: string }
  | { is: "unclear" }
  | { is: "said"; id: number; cut: boolean; failed: boolean };

/** LiveKit starts an agent that has slept in 10 to 20 seconds. The page listens by itself meanwhile. */
const READY_MS = 40_000;
/** Longer than any answer takes. Then the agent has lost it, and the microphone must not stay closed. */
const SAYING_MS = 90_000;

export type Told = {
  onHearing: (on: boolean) => void;
  onHeard: (text: string) => void;
  onUnclear: () => void;
  /** The connection is gone, for whatever reason. Never called after leave(). */
  onLost: () => void;
};
/** How a sentence ended. "failed": nobody heard it. */
export type Said = "whole" | "cut" | "failed";

export type VoiceRoom = {
  say: (text: string, firm: boolean) => Promise<Said>;
  hush: () => void;
  mute: (on: boolean) => void;
  leave: () => void;
};

/** Resolves once the agent listens. Rejects if that does not work. `left` ends the attempt. */
export async function enterRoom(microphone: MediaStreamTrack, told: Told, left: AbortSignal): Promise<VoiceRoom> {
  const response = await fetch("/genie/voice/room", { method: "POST", signal: left });
  if (!response.ok) throw new Error(`No room: ${response.status}`);
  const { url, token } = (await response.json()) as { url: string; token: string };
  // Loaded only now, because most people never talk.
  const { Room, RoomEvent, setLogLevel, Track } = await import("livekit-client");
  setLogLevel("warn");
  left.throwIfAborted();

  const room: Room = new Room();
  const players = new Set<HTMLMediaElement>();
  const waiting = new Map<number, (said: Said) => void>();
  // A copy, so that silence for the agent is not silence for the page's own ears.
  const sound = microphone.clone();
  let open = true;
  const close = () => {
    open = false;
    sound.stop();
    for (const done of [...waiting.values()]) done("failed");
    for (const player of players) player.remove();
    players.clear();
    void room.disconnect();
  };
  let ready = () => {};
  let lost = (_: Error) => {};
  const answered = new Promise<void>((resolve, reject) => {
    ready = resolve;
    lost = reject;
  });

  room.on(RoomEvent.TrackSubscribed, (track: RemoteTrack) => {
    if (track.kind !== Track.Kind.Audio) return;
    const player = track.attach();
    player.hidden = true;
    document.body.append(player);
    players.add(player);
  });
  room.on(RoomEvent.DataReceived, (data, from, _kind, topic) => {
    if (!open || topic !== TOPIC || !from?.isAgent) return;
    const message = JSON.parse(new TextDecoder().decode(data)) as FromAgent;
    if (message.is === "ready") ready();
    else if (message.is === "hearing") told.onHearing(message.on);
    else if (message.is === "heard") told.onHeard(message.text);
    else if (message.is === "unclear") told.onUnclear();
    else waiting.get(message.id)?.(message.failed ? "failed" : message.cut ? "cut" : "whole");
  });
  const gone = () => {
    if (!open) return;
    lost(new Error("The room was closed."));
    close();
    told.onLost();
  };
  room.on(RoomEvent.Disconnected, gone);
  room.on(RoomEvent.ParticipantDisconnected, gone);
  const stopped = () => {
    lost(new Error("Not needed any more."));
    close();
  };
  left.addEventListener("abort", stopped, { once: true });

  const timer = setTimeout(() => lost(new Error("No agent came.")), READY_MS);
  let published;
  try {
    // Before the first wait, so that a failure from now on is always caught here.
    await Promise.race([answered, room.connect(url, token)]);
    published = await room.localParticipant.publishTrack(sound, { source: Track.Source.Microphone });
    // The page's own ears may be in the middle of a sentence. It decides when the agent takes over.
    await published.mute();
    await answered;
  } catch (error) {
    close();
    throw error;
  } finally {
    clearTimeout(timer);
  }

  const tell = (message: FromPage) => {
    if (open)
      void room.localParticipant
        .publishData(new TextEncoder().encode(JSON.stringify(message)), { reliable: true, topic: TOPIC })
        .catch(gone);
  };
  let last = 0;
  return {
    say: (text, firm) =>
      new Promise((resolve) => {
        if (!open) return resolve("failed");
        const id = ++last;
        const done = (said: Said) => {
          clearTimeout(late);
          waiting.delete(id);
          resolve(said);
        };
        const late = setTimeout(() => done("failed"), SAYING_MS);
        waiting.set(id, done);
        tell({ do: "say", id, text, firm });
      }),
    hush: () => {
      if (waiting.size > 0) tell({ do: "hush" });
    },
    mute: (on) => void (on ? published.mute() : published.unmute()),
    leave: () => {
      left.removeEventListener("abort", stopped);
      close();
    },
  };
}
