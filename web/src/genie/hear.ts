/**
 * Writes down what somebody said (bonus: voice).
 *
 * Why Groq's Whisper and not the browser's own recognition: that one is missing in Firefox and
 * works differently everywhere else. This is the same in every browser and understands Hinglish.
 */
const ADDRESS = "https://api.groq.com/openai/v1/audio/transcriptions";
const TIMEOUT_MS = 12_000;
/** Two models, because each has its own daily limit on the free plan. The first is the faster one. */
const models = () =>
  (process.env.GROQ_SPEECH_MODELS || "whisper-large-v3-turbo,whisper-large-v3")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);

/**
 * Whisper goes on in the style of this text. Without it, Hinglish came back in Hindi letters and
 * "masala dosa" misspelled. The letters matter: the API reads allergies in both, but the names of dishes only in Latin ones.
 */
const DISHES = "Paneer tikka, idli, biryani, gulab jamun, moongphali.";
export const STYLE = `Mujhe ek masala dosa chahiye, 300 ke andar. Cart mein add karo, order karo. ${DISHES}`;

/**
 * Whisper learned from films with subtitles. In noise it writes their last lines, and is sure of them. Nobody orders
 * food like this.
 */
const CREDITS = /altyaz|amara\.org|subtitles? by|for watching|subscribe/i;

type Segment = { text: string; avg_logprob: number; no_speech_prob: number };

const words = (text: string) => (text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? []).join(" ");

/**
 * What was said, or "" if any part of it is doubtful.
 *
 * Why at all: Whisper always writes something, also for a fan or a cough, and an invented "okay"
 * could answer an open order summary. The browser already sends no silence.
 * Why all or nothing: without its unclear half, "yes, but no onions" would be a plain yes.
 */
export function believable(segments: Segment[]): string {
  const spoken = segments.filter(({ text }) => words(text) !== "");
  const doubtful = spoken.some(
    ({ text, avg_logprob, no_speech_prob }) =>
      CREDITS.test(text) ||
      // In noise it likes to repeat the beginning of the style text.
      avg_logprob < -1 ||
      no_speech_prob > 0.6 ||
      (avg_logprob < -0.7 && words(STYLE).startsWith(words(text))),
  );
  return doubtful || repeatsDishes(spoken.map(({ text }) => text).join(" "))
    ? ""
    : spoken
        .map(({ text }) => text.trim())
        .join(" ")
        .slice(0, 1000);
}

/**
 * In noise Whisper also reads out the dishes of the style text, and is sure of them. Four words of that list in its
 * order are no order.
 */
const repeatsDishes = (text: string) => words(text).split(" ").length >= 4 && words(DISHES).includes(words(text));

/** What was said, or "" if there were no clear words. Throws if no model answers. */
export async function hear(recording: ArrayBuffer): Promise<string> {
  let failure: unknown;
  for (const model of models()) {
    const form = new FormData();
    form.set("file", new Blob([recording], { type: "audio/wav" }), "speech.wav");
    form.set("model", model);
    form.set("prompt", STYLE);
    form.set("temperature", "0");
    form.set("response_format", "verbose_json");
    try {
      const response = await fetch(ADDRESS, {
        method: "POST",
        headers: { authorization: `Bearer ${process.env.GROQ_API_KEY}` },
        body: form,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`${response.status} ${(await response.text()).slice(0, 200)}`);
      const { segments } = (await response.json()) as { segments?: Segment[] };
      return believable(segments ?? []);
    } catch (error) {
      failure = error;
      console.warn(`${model} failed:`, error instanceof Error ? error.message : error);
    }
  }
  throw failure;
}
