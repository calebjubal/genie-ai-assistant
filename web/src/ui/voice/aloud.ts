/**
 * What Genie says, and how (bonus: voice).
 *
 * Why the summary is put together here and not by the model: somebody who only listens agrees to
 * what they heard. So the dishes, the total and the address come from the preview itself (M3, M5).
 */
import { shownConfirmation } from "@/genie/consent";
import { textOf, toolCalls, type GenieMessage, type Order, type Preview } from "@/genie/types";

/** "₹272" is read as a sign or not at all, depending on the voice. */
export const forTheEar = (text: string) =>
  text
    .replace(/₹\s?([\d,]*\d(?:\.\d+)?)/g, "$1 rupees")
    .replace(/[*_#`]|\p{Extended_Pictographic}/gu, "")
    .replace(/\s*\((\w+)\)/g, ", $1,")
    .replace(/\s*★\s*/g, " rated ")
    .replace(/,(?=[,.!?])/g, "")
    .replace(/[ \t]+/g, " ")
    .trim();

const list = (parts: string[]) => (parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`);

function summary(preview: Preview): string {
  const dishes = list(preview.items.map((item) => `${item.quantity} ${item.name}`));
  return [
    `${preview.restaurant?.name}: ${dishes}. ₹${preview.total} in total, about ${preview.eta_minutes} minutes, to ${preview.delivery_address}.`,
    ...preview.warnings,
    "Say yes to order, or tell me what to change.",
  ].join(" ");
}

/** Everything to say about Genie's newest message. */
export function answerAloud(messages: GenieMessage[]): string {
  const last = messages.at(-1);
  if (last?.role !== "assistant") return "";
  const open = shownConfirmation(messages);
  const asked = open === null ? undefined : toolCalls(last).findLast((call) => call.output?.confirmation_id === open);
  // The summary ends with the question. Heard twice, "shall I order?" only makes people wait.
  const parts = [asked ? sentences(textOf(last)).filter((part) => !part.endsWith("?")).join(" ") : textOf(last)];
  if (asked?.tool === "preview_order") parts.push(summary(asked.output as unknown as Preview));
  else if (asked) parts.push(`This is a large order, ₹${(asked.output as unknown as Order).total} in total. Say yes once more to order it.`);
  return forTheEar(parts.filter(Boolean).join(" "));
}

const sentences = (text: string) => text.split(/(?<=[.!?।])\s+|\n+/).map((part) => part.trim()).filter(Boolean);

/** Chrome falls silent in the middle of a long text, and pauses for a second after each piece. So: a few pieces, none of them long. */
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
export function hush() {
  turn += 1;
  globalThis.speechSynthesis?.cancel();
}

/** Resolves when it is said, or was interrupted. Without a voice it is done at once, and the text is still on the page. */
export async function say(text: string): Promise<void> {
  if (!("speechSynthesis" in globalThis)) return;
  hush();
  const mine = turn;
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
      piece.onend = piece.onerror = () => { clearTimeout(timer); done(); };
      speechSynthesis.speak(piece);
    });
  }
}
