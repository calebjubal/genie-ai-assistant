/**
 * Talking with Genie without the hands (bonus: voice): listen, write down, wait for the answer, say it, listen again.
 *
 * It goes on until the user presses Stop. A form, a click, a typed message, a long silence or one failed
 * recording only make it wait: somebody with their hands full cannot come back to press "Talk" again.
 *
 * Two ways to hear. The better one is a room on LiveKit (room.ts): Genie can be interrupted there, and
 * hears while it thinks. Until that is ready, and whenever it fails, the page hears by itself (ear.ts).
 * The microphone stays the same one, so nobody has to do anything.
 * Genie's answers come from Gemini Live either way, because it speaks while it thinks. When we let LiveKit
 * say the finished text instead, the first word came after 4 to 14 seconds and not after 2 or 3.
 *
 * It adds no way to order. What was said goes into the same outbox as what was typed (outbox.ts), and
 * from there past the same rules.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Ear, wav } from "./ear";
import { hold, hush, isRecorded, playedOut, playPiece, say } from "./aloud";
import { enterRoom, type VoiceRoom } from "./room";
import { saysAll } from "@/genie/spoken";

const NOT_ALLOWED = "Twiggy may not use your microphone. Allow it next to the address of this page, then try again.";
const NO_MICROPHONE = "No microphone was found. You can type instead.";
const NOT_HEARD = "Genie cannot hear you right now. You can type instead.";

/** Nobody has spoken for so long that the free minutes are better kept. The page goes on listening by itself. */
const IDLE_MS = 3 * 60_000;
/** How often LiveKit is tried until it hears something. A room that worked starts the count anew. */
const TRIES = 3;
/** The agent says "hearing" a moment after the first word. */
const LATE_MS = 700;
/** A cough is over by then. Longer, and Genie stops to listen. */
const COUGH_MS = 250;
/** A turn without words is reported after five seconds. After this, nothing comes any more. */
const WORDS_MS = 6_500;

export type Spoken = { text: string; startedAt: number };
type Props = {
  /** Genie is answering. Without LiveKit it does not listen then. */
  busy: boolean;
  /** A form with personal details is open. Nothing is heard then, and nothing leaves the page. */
  filling: boolean;
  /** An order summary is open. It is said to the end, because a yes needs all of it. */
  firm: boolean;
  /** What Genie says right now, to recognise it if the microphone brings it back. */
  answer: string;
  onHeard: (spoken: Spoken) => void;
  /** Somebody spoke, or may have, but it is not known what they said. */
  onUnclear: () => void;
};

async function writeDown(sound: Float32Array, rate: number): Promise<string> {
  const response = await fetch("/genie/voice", {
    method: "POST",
    headers: { "content-type": "audio/wav" },
    body: wav(sound, rate),
  });
  const answer = await response.json().catch(() => null);
  if (!response.ok) throw new Error(answer?.error?.message ?? NOT_HEARD);
  return answer.text;
}

export function useVoice(props: Props) {
  const [on, setOn] = useState(false);
  const [hearing, setHearing] = useState(false);
  const [writing, setWriting] = useState(0);
  const [talking, setTalking] = useState(false);
  const [problem, setProblem] = useState("");
  const latest = useRef(props);
  latest.current = props;
  const stopRef = useRef<(() => void) | null>(null);
  const saying = useRef(0);
  /** The last sentence that is over. While it is not the newest one, Genie is speaking. */
  const finished = useRef(0);
  const quietAt = useRef(0);
  const skipped = useRef(false);
  // Read in the audio callback, where a state would be out of date.
  const closed = useRef(false);
  closed.current = props.busy || props.filling || talking;

  /** The room in use, and one that is ready to take over as soon as nobody is in the middle of a sentence. */
  const room = useRef<VoiceRoom | null>(null);
  const [inRoom, setInRoom] = useState(false);
  const leaveRoom = useRef<() => void>(() => {});
  const joinRoom = useRef<() => void>(() => {});
  /** The page says a sentence of its own. The agent would take it for the user. */
  const own = useRef(false);
  /** Somebody is speaking, according to the agent. */
  const speaking = useRef(false);
  /**
   * What the agent hears was said after this moment. So a quick yes is not taken for one from before the end of the
   * summary.
   */
  const shutUntil = useRef(0);
  const begun = () => Math.max(Date.now() - LATE_MS, Math.min(shutUntil.current, Date.now()));
  const tune = useCallback(() => {
    const { filling, firm } = latest.current;
    // Whoever has begun a sentence may finish it. Cut in two, "no peanuts" could lose its "no".
    const wait = !speaking.current && (own.current || (firm && saying.current !== finished.current));
    const shut = filling || document.hidden || wait;
    if (shut) shutUntil.current = Infinity;
    else if (shutUntil.current === Infinity) shutUntil.current = Date.now();
    room.current?.mute(shut);
  }, []);
  useEffect(tune);

  const stop = useCallback((why = "") => {
    if (!stopRef.current) return;
    stopRef.current();
    stopRef.current = null;
    leaveRoom.current();
    // Whatever was being said is lost now. It may have been "wait".
    latest.current.onUnclear();
    hush();
    setOn(false);
    setHearing(false);
    setTalking(false);
    setProblem(why);
  }, []);

  const again = useRef<() => Promise<void>>(async () => {});
  const start = useCallback(async () => {
    if (stopRef.current) return;
    setProblem("");
    let given = false;
    let stream: MediaStream | undefined;
    let audio: AudioContext | undefined;
    const looks = () => {
      tune();
      if (!document.hidden) return void audio?.resume();
      // Nobody can say "wait" to a page that does not listen, so a yes from before does not count any more.
      latest.current.onUnclear();
    };
    const release = () => {
      given = true;
      document.removeEventListener("visibilitychange", looks);
      stream?.getTracks().forEach((track) => track.stop());
      void audio?.close();
    };
    // Set at once, so a second press cannot open the microphone twice.
    stopRef.current = release;
    try {
      if (!navigator.mediaDevices) throw new Error(NO_MICROPHONE);
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      if (given) return release();
      audio = new AudioContext();
      await audio.audioWorklet.addModule("/voice/microphone.js");
      if (given) return;
      await audio.resume();
      const { sampleRate } = audio;
      const ear = new Ear(sampleRate);
      const microphone = new AudioWorkletNode(audio, "microphone", { numberOfOutputs: 0 });
      let startedAt = 0;
      const join = enter(stream.getAudioTracks()[0]!);
      // One after the other, so two quick sentences keep their order.
      let queue = Promise.resolve();
      microphone.port.onmessage = ({ data }: MessageEvent<Float32Array>) => {
        if (given) return;
        if (!startedAt && !writingHere.current && !closed.current) join.takeOver();
        const inside = room.current;
        // In another tab people talk to others. The conversation goes on when they come back.
        if (closed.current || document.hidden) {
          ear.reset();
          startedAt = 0;
          return inside ? undefined : setHearing(false);
        }
        const { speaking: now, said } = ear.hear(data);
        if (!inside) setHearing(now);
        if (now) startedAt ||= Date.now();
        if (!said) return;
        const spokenAt = startedAt || Date.now();
        startedAt = 0;
        // The page keeps listening behind the agent's back. An agent that has died says nothing, not even that.
        if (inside && join.noticed(spokenAt)) return;
        setWriting((count) => count + 1);
        writingHere.current += 1;
        // Somebody is talking again, so it is worth another room.
        if (!inside) joinRoom.current();
        queue = queue.then(async () => {
          try {
            const text = await writeDown(said, sampleRate);
            if (given) return;
            if (inside) {
              // The agent heard nothing, and it was right: only a noise. Or it was words, and then it is deaf.
              if (!text || join.noticed(spokenAt)) return;
              join.leave();
            }
            setProblem(text ? "" : "I did not catch that. Please say it again.");
            if (text) latest.current.onHeard({ text, startedAt: spokenAt });
            else latest.current.onUnclear();
          } catch (error) {
            if (given) return;
            // The next sentence may work again. What was lost may have been "wait".
            setProblem(error instanceof Error ? error.message : NOT_HEARD);
            latest.current.onUnclear();
          } finally {
            setWriting((count) => count - 1);
            writingHere.current -= 1;
          }
        });
      };
      audio.createMediaStreamSource(stream).connect(microphone);
      const openedAt = Date.now();
      // A headset was pulled out, or a call took the microphone: go on with the one that is there now.
      stream.getAudioTracks()[0]!.onended = () => {
        if (given) return;
        if (Date.now() - openedAt < 2_000) return stop("The microphone was disconnected.");
        release();
        leaveRoom.current();
        stopRef.current = null;
        setHearing(false);
        latest.current.onUnclear();
        void again.current();
      };
      document.addEventListener("visibilitychange", looks);
      setOn(true);
      joinRoom.current();
    } catch (error) {
      if (given) return;
      const name = error instanceof Error ? error.name : "";
      stop(name === "NotAllowedError" ? NOT_ALLOWED : NO_MICROPHONE);
    }
  }, [stop, tune]);
  again.current = start;

  const aloud = useRef("");
  const writingHere = useRef(0);
  function enter(microphone: MediaStreamTrack) {
    let attempt: AbortController | null = null;
    let ready: VoiceRoom | null = null;
    let tries = 0;
    let spokenAt = 0;
    let lastVoice = Date.now();
    let words: ReturnType<typeof setTimeout> | undefined;
    let cough: ReturnType<typeof setTimeout> | undefined;
    const written = () => {
      clearTimeout(words);
      words = undefined;
      setWriting(writingHere.current);
    };
    /** The turn is over, with or without words. Genie goes on where it stopped, unless it is told to be quiet. */
    const settle = () => {
      spokenAt = 0;
      speaking.current = false;
      clearTimeout(cough);
      hold(false);
      setHearing(false);
      written();
      tune();
    };
    const leave = () => {
      attempt?.abort();
      attempt = null;
      (room.current ?? ready)?.leave();
      if (room.current) settle();
      room.current = ready = null;
      setInRoom(false);
    };
    const onLost = () => {
      const heardSomething = spokenAt > 0;
      attempt = null;
      if (room.current) settle();
      room.current = ready = null;
      setInRoom(false);
      // Half a sentence is lost with it. It may have been "wait".
      if (heardSomething) latest.current.onUnclear();
      // Mostly the network was away for a moment. Back at once, so that the next sentence can interrupt again.
      if (!document.hidden) join();
    };
    const join = () => {
      if (attempt || tries >= TRIES) return;
      tries += 1;
      lastVoice = Date.now();
      const mine = (attempt = new AbortController());
      enterRoom(
        microphone,
        {
          onHearing: (now) => {
            if (!room.current) return;
            lastVoice = Date.now();
            setHearing(now);
            clearTimeout(cough);
            if (now) {
              speaking.current = true;
              spokenAt ||= begun();
              cough = setTimeout(() => hold(true), COUGH_MS);
              return written();
            }
            clearTimeout(words);
            words = setTimeout(settle, WORDS_MS);
            setWriting(1);
          },
          onHeard: (text) => {
            const startedAt = spokenAt || begun();
            const talks = saying.current !== finished.current;
            tries = 0;
            settle();
            // Without headphones the microphone may hear Genie. A word or two is no proof: people do repeat those.
            if (talks && text.split(/\s+/).length > 2 && saysAll(`${latest.current.answer} ${aloud.current}`, text))
              return;
            // They have something to say. What Genie still wanted to say can wait, but not a summary they may say yes
            // to.
            if (talks && !latest.current.firm) skipRef.current();
            setProblem("");
            latest.current.onHeard({ text, startedAt });
          },
          onUnclear: () => {
            settle();
            setProblem("I did not catch that. Please say it again.");
            latest.current.onUnclear();
          },
          onLost,
        },
        mine.signal,
      ).then(
        (entered) => {
          if (mine.signal.aborted) entered.leave();
          else ready = entered;
        },
        (error) => {
          if (attempt === mine) attempt = null;
          if (!mine.signal.aborted)
            console.info("Genie goes on without LiveKit:", error instanceof Error ? error.message : error);
        },
      );
    };
    const idle = setInterval(() => {
      if (!room.current || Date.now() - lastVoice < IDLE_MS || saying.current !== finished.current) return;
      // Leaving on purpose is no failure.
      tries = 0;
      attempt = null;
      room.current.leave();
      room.current = null;
      setInRoom(false);
      settle();
    }, 10_000);
    leaveRoom.current = () => {
      clearInterval(idle);
      leave();
    };
    joinRoom.current = join;
    return {
      noticed: (since: number) => speaking.current || lastVoice >= since - 1_000,
      leave,
      takeOver: () => {
        if (!ready || room.current) return;
        room.current = ready;
        ready = null;
        setInRoom(true);
        tune();
      },
    };
  }

  /**
   * Genie speaks, and does not listen to itself meanwhile. Waits for the rest of an answer that is still being heard.
   */
  const speak = useCallback(
    async (text: string) => {
      const mine = ++saying.current;
      closed.current = true;
      setTalking(true);
      tune();
      await playedOut();
      let said = !text;
      if (!said && room.current && !isRecorded(text) && mine === saying.current) {
        aloud.current = text;
        said = (await room.current.say(text, latest.current.firm)) !== "failed";
        if (mine === saying.current) aloud.current = "";
      }
      if (!said && mine === saying.current) {
        own.current = true;
        tune();
        await say(text);
      }
      if (mine !== saying.current) return;
      finished.current = mine;
      quietAt.current = Date.now();
      own.current = false;
      setTalking(false);
      tune();
    },
    [tune],
  );
  /** A piece of the answer that is being given now. The rest of a skipped one stays silent. */
  const hear = useCallback((sound: string) => {
    if (!stopRef.current || skipped.current) return;
    // One sentence for all pieces. speak() ends it, once the answer is complete and has been heard.
    if (saying.current === finished.current) saying.current += 1;
    playPiece(sound);
    setTalking(true);
  }, []);
  const skip = useCallback(() => {
    skipped.current = true;
    finished.current = saying.current += 1;
    quietAt.current = Date.now();
    hush();
    room.current?.hush();
    aloud.current = "";
    own.current = false;
    setTalking(false);
    tune();
  }, [tune]);
  const skipRef = useRef(skip);
  /** A new answer comes: silence for the old one, open ears for the next. */
  const next = useCallback(() => {
    skip();
    skipped.current = false;
  }, [skip]);

  useEffect(
    () => () => {
      stopRef.current?.();
      stopRef.current = null;
      leaveRoom.current();
      hush();
    },
    [],
  );

  return {
    on,
    inRoom,
    hearing,
    writing: writing > 0,
    talking,
    problem,
    start,
    stop,
    speak,
    hear,
    skip,
    next,
    quietSince: () => quietAt.current,
    wasSkipped: () => skipped.current,
  };
}
