/**
 * When a written message is really sent (M4).
 *
 * Why wait at all: people write in pieces ("yes" … "but make it two"). Sent at once, the
 * first piece would be answered, or worse, ordered. So a message waits a moment, everything
 * written meanwhile joins it, and a yes waits longer, in plain sight, with a way back.
 *
 * This is comfort and not a safety rule: the API and consent.ts hold without it.
 */
import { isPlainYes } from "@/genie/consent";

export type Written = {
  text: string;
  at: number;
  /** Written while Genie was still answering, so before its answer could be read. */
  early?: boolean;
};

export const PAUSE_MS = 1_200;
/** How long to leave someone alone who is already writing the next piece. */
export const TYPING_MS = 3_000;
export const YES_MS = 5_000;
const LONGEST = 1_000;

type Decision =
  | { do: "wait"; until: number | null; ordering: boolean }
  | { do: "send"; text: string; count: number }
  | { do: "give back"; text: string };

/**
 * What a button sends: what was still waiting goes along, if one message can hold it all.
 * Otherwise that follows in the next one. It is "early" then, so a yes in it never orders what
 * the button is about to show.
 */
export function bundle(written: Written[], text: string): { text: string; rest: Written[] } {
  const all = [...written.map((piece) => piece.text), text].join("\n");
  return all.length <= LONGEST
    ? { text: all, rest: [] }
    : { text, rest: written.map((piece) => ({ ...piece, early: true })) };
}

/** `asked` is true while a summary is open, so that a plain yes would order it. */
export function decide(
  written: Written[],
  { draft, typedAt, asked, now }: { draft: string; typedAt: number; asked: boolean; now: number },
): Decision | null {
  if (written.length === 0) return null;
  // As many pieces as fit into one message. The rest follows in the next one.
  let text = written[0]!.text;
  let count = 1;
  while (count < written.length && text.length + 1 + written[count]!.text.length <= LONGEST)
    text += `\n${written[count++]!.text}`;

  // "Yes", and then something too long to fit: that is not a plain yes. Alone it would order, so it is left out.
  if (asked && count < written.length && isPlainYes(text)) text = written[count++]!.text;

  const ordering = asked && isPlainYes(text);
  // Nobody can agree to a summary they had not seen yet. It goes back into the box for them to decide.
  if (ordering && written.slice(0, count).some((piece) => piece.early)) return { do: "give back", text };

  const typing = draft.trim() !== "";
  // An order never goes out from under someone who is still writing.
  if (ordering && typing) return { do: "wait", until: null, ordering };
  const last = written[count - 1]!.at;
  const until = ordering ? last + YES_MS : typing ? Math.max(last + PAUSE_MS, typedAt + TYPING_MS) : last + PAUSE_MS;
  return now >= until ? { do: "send", text, count } : { do: "wait", until, ordering };
}
