/**
 * How Genie is heard (bonus: voice).
 *
 * Three ways, all with the page still working if one is missing: the sound that Gemini Live sends with
 * its answer, a few recorded sentences in the same voice, and the browser's own voice for everything else.
 * On LiveKit the agent says that last part, again in the same voice (room.ts).
 */
import { experimental_decodeRealtimeAudio as decode } from "ai";
import { sentences } from "@/genie/spoken";

/** Sentences of the page itself. Recorded with Gemini Live (public/voice), so they need no quota and start at once. */
export const LINES = {
  hello: "Hi, I am Genie. What do you feel like eating?",
  again: "I could not answer that. Please say it again.",
  unsure: "I am not sure what you said, so nothing was ordered. To order, say yes again or press the button.",
  ordering: "Ordering now. Say wait to stop.",
  more: "Would you like to order anything else?",
  form: "Please fill in the form on your screen. You can also keep talking to me.",
  accepted: "The restaurant has accepted your order.",
  preparing: "Your food is being prepared.",
  rider: "A rider is on the way to pick up your food.",
  onway: "Your food is on its way to you.",
  near: "Your rider is almost there.",
  arrived: "Your order has reached your location. Enjoy your meal!",
};

/** The page plays these itself, also on LiveKit: they start at once and cost nothing. */
export const isRecorded = (text: string) => Object.values(LINES).includes(text);

/**
 * Chrome falls silent in the middle of a long text, and pauses for a second after each piece. So: a few pieces, none of
 * them long.
 */
export function pieces(text: string, longest = 160): string[] {
  const result: string[] = [];
  for (const sentence of sentences(text)) {
    const before = result.at(-1);
    if (before && before.length + sentence.length < longest) result[result.length - 1] = `${before} ${sentence}`;
    else result.push(sentence);
  }
  return result;
}

/** An Indian voice if there is one: it knows how to say "paneer". */
function voiceFor(text: string): { lang: string; voice?: SpeechSynthesisVoice } {
  const wanted = /[\u0900-\u097f]/.test(text) ? ["hi-IN", "hi"] : ["en-IN", "en-GB", "en"];
  const voices = speechSynthesis.getVoices();
  for (const lang of wanted) {
    const voice = voices.find((one) => one.lang.replace("_", "-").startsWith(lang));
    if (voice) return { lang: voice.lang, voice };
  }
  return { lang: wanted[0]! };
}

let turn = 0;
let speaker: AudioContext | undefined;
/** What is playing or about to, and when the last of it ends. */
const playing = new Set<AudioBufferSourceNode>();
let endsAt = 0;
let quiet: (() => void)[] = [];
let held = false;

/** Stops in the middle of a word when somebody speaks, and goes on there if it was nothing. */
export function hold(on: boolean) {
  held = on;
  if (speaker) void (on ? speaker.suspend() : speaker.resume());
}

export function hush() {
  turn += 1;
  hold(false);
  globalThis.speechSynthesis?.cancel();
  for (const piece of playing) {
    piece.onended = null;
    piece.stop();
  }
  playing.clear();
  endsAt = 0;
  quiet.splice(0).forEach((done) => done());
}

/** Puts sound behind what is already playing. */
function play(sound: AudioBuffer) {
  const audio = speaker!;
  const piece = audio.createBufferSource();
  piece.buffer = sound;
  piece.connect(audio.destination);
  // A little ahead, so a slow connection does not tear the first word apart.
  endsAt = Math.max(endsAt, audio.currentTime + 0.12);
  piece.start(endsAt);
  endsAt += sound.duration;
  playing.add(piece);
  piece.onended = () => {
    playing.delete(piece);
    if (playing.size === 0) quiet.splice(0).forEach((done) => done());
  };
}
const ready = () => {
  speaker ??= new AudioContext();
  if (!held) void speaker.resume();
  return speaker;
};

/** One piece of Genie's answer, as it comes from Gemini Live: 24,000 samples a second. */
export function playPiece(base64: string) {
  const samples = decode(base64);
  if (samples.length === 0) return;
  const sound = ready().createBuffer(1, samples.length, 24_000);
  sound.getChannelData(0).set(samples);
  play(sound);
}

/** Resolves when everything has been heard, or was interrupted. */
export const playedOut = () => (playing.size === 0 ? Promise.resolve() : new Promise<void>((done) => quiet.push(done)));

async function recorded(name: string): Promise<AudioBuffer | null> {
  try {
    const file = await fetch(`/voice/${name}.mp3`);
    return file.ok ? await ready().decodeAudioData(await file.arrayBuffer()) : null;
  } catch {
    return null;
  }
}

/**
 * Resolves when it is said, or was interrupted. Without a voice it is done at once, and the text is still on the page.
 */
export async function say(text: string): Promise<void> {
  hush();
  const mine = turn;
  const line = Object.entries(LINES).find(([, words]) => words === text)?.[0];
  const sound = line && (await recorded(line));
  if (mine !== turn) return;
  if (sound) {
    play(sound);
    return playedOut();
  }
  if (!("speechSynthesis" in globalThis)) return;
  for (const words of pieces(text)) {
    if (mine !== turn) return;
    const piece = new SpeechSynthesisUtterance(words);
    const { lang, voice } = voiceFor(words);
    piece.lang = lang;
    piece.rate = 1.15;
    piece.voice = voice ?? null;
    await new Promise<void>((done) => {
      // Some browsers never report the end. Then the microphone would stay off for good.
      const timer = setTimeout(done, 4_000 + words.length * 120);
      piece.onend = piece.onerror = () => {
        clearTimeout(timer);
        done();
      };
      speechSynthesis.speak(piece);
    });
  }
}
