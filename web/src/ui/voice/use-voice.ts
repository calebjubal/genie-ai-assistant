/**
 * Talking with Genie without the hands (bonus: voice): listen, write down, wait for the answer, say it, listen again.
 *
 * It adds no way to order. What was said goes into the same outbox as what was typed (outbox.ts), and
 * from there past the same rules.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Ear, wav } from "./ear";
import { hush, playedOut, playPiece, say } from "./aloud";

/** After this long without a word the microphone goes off. Nobody should wonder whether it is still on. */
const FORGOTTEN_MS = 45_000;
const NOT_ALLOWED = "Twiggy may not use your microphone. Allow it next to the address of this page, then try again.";
const NO_MICROPHONE = "No microphone was found. You can type instead.";

export type Spoken = { text: string; startedAt: number };
type Props = {
  /** True while Genie must not listen: it is answering, or a form with personal details is open. */
  deaf: boolean;
  onHeard: (spoken: Spoken) => void;
  /** Somebody spoke, or may have, but it is not known what they said. */
  onUnclear: () => void;
};

async function writeDown(sound: Float32Array, rate: number): Promise<string> {
  const response = await fetch("/genie/voice", { method: "POST", headers: { "content-type": "audio/wav" }, body: wav(sound, rate) });
  const answer = await response.json().catch(() => null);
  if (!response.ok) throw new Error(answer?.error?.message ?? "Genie cannot hear you right now. You can type instead.");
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
  const lastWord = useRef(0);
  const saying = useRef(0);
  const skipped = useRef(false);
  // Read in the audio callback, where a state would be out of date.
  const closed = useRef(false);
  closed.current = props.deaf || talking;

  const stop = useCallback((why = "") => {
    if (!stopRef.current) return;
    stopRef.current();
    stopRef.current = null;
    // Whatever was being said is lost now. It may have been "wait".
    latest.current.onUnclear();
    hush();
    setOn(false);
    setHearing(false);
    setTalking(false);
    setProblem(why);
  }, []);

  const start = useCallback(async () => {
    if (stopRef.current) return;
    setProblem("");
    let given = false;
    let stream: MediaStream | undefined;
    let audio: AudioContext | undefined;
    const release = () => {
      given = true;
      stream?.getTracks().forEach((track) => track.stop());
      void audio?.close();
    };
    // Set at once, so a second press cannot open the microphone twice.
    stopRef.current = release;
    try {
      if (!navigator.mediaDevices) throw new Error(NO_MICROPHONE);
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      if (given) return release();
      audio = new AudioContext();
      await audio.audioWorklet.addModule("/voice/microphone.js");
      if (given) return;
      await audio.resume();
      const { sampleRate } = audio;
      const ear = new Ear(sampleRate);
      const microphone = new AudioWorkletNode(audio, "microphone", { numberOfOutputs: 0 });
      let startedAt = 0;
      // One after the other, so two quick sentences keep their order.
      let queue = Promise.resolve();
      microphone.port.onmessage = ({ data }: MessageEvent<Float32Array>) => {
        if (given) return;
        if (closed.current) {
          ear.reset();
          startedAt = 0;
          lastWord.current = Date.now();
          return setHearing(false);
        }
        const { speaking, said } = ear.hear(data);
        setHearing(speaking);
        if (speaking) {
          startedAt ||= Date.now();
          lastWord.current = Date.now();
        } else if (Date.now() - lastWord.current > FORGOTTEN_MS) return stop("I heard nothing for a while, so the microphone is off.");
        if (!said) return;
        const spokenAt = startedAt || Date.now();
        startedAt = 0;
        setWriting((count) => count + 1);
        queue = queue.then(async () => {
          try {
            const text = await writeDown(said, sampleRate);
            if (given) return;
            setProblem(text ? "" : "I did not catch that. Please say it again.");
            if (text) latest.current.onHeard({ text, startedAt: spokenAt });
            else latest.current.onUnclear();
          } catch (error) {
            if (given) return;
            stop(error instanceof Error ? error.message : NO_MICROPHONE);
          } finally {
            setWriting((count) => count - 1);
          }
        });
      };
      audio.createMediaStreamSource(stream).connect(microphone);
      // A headset that is pulled out ends the recording without a word.
      stream.getAudioTracks()[0]!.onended = () => { if (!given) stop("The microphone was disconnected."); };
      lastWord.current = Date.now();
      setOn(true);
    } catch (error) {
      if (given) return;
      const name = error instanceof Error ? error.name : "";
      stop(name === "NotAllowedError" ? NOT_ALLOWED : NO_MICROPHONE);
    }
  }, [stop]);

  /** Genie speaks, and does not listen to itself meanwhile. Waits for the rest of an answer that is still being heard. */
  const speak = useCallback(async (text: string) => {
    const mine = ++saying.current;
    closed.current = true;
    setTalking(true);
    await playedOut();
    if (text && mine === saying.current) await say(text);
    if (mine === saying.current) setTalking(false);
  }, []);
  /** A piece of the answer that is being given now. The rest of a skipped one stays silent. */
  const hear = useCallback((sound: string) => {
    if (!stopRef.current || skipped.current) return;
    playPiece(sound);
    setTalking(true);
  }, []);
  const skip = useCallback(() => { skipped.current = true; saying.current += 1; hush(); setTalking(false); }, []);
  /** A new answer comes: silence for the old one, open ears for the next. */
  const next = useCallback(() => { skip(); skipped.current = false; }, [skip]);

  useEffect(() => {
    // A page nobody looks at must not listen.
    const leave = () => { if (document.hidden && stopRef.current) stop("The microphone went off when you left this page."); };
    document.addEventListener("visibilitychange", leave);
    return () => {
      document.removeEventListener("visibilitychange", leave);
      stopRef.current?.();
      stopRef.current = null;
      hush();
    };
  }, [stop]);

  return { on, hearing, writing: writing > 0, talking, problem, start, stop, speak, hear, skip, next, wasSkipped: () => skipped.current };
}
