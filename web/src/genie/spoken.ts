/**
 * The words for the ear (bonus: voice).
 *
 * Why the summary is put together here and not by the model: somebody who only listens agrees to
 * what they heard. So the dishes, the total and the address come from the preview itself (M3, M5).
 */
import { shownConfirmation } from "./consent";
import { textOf, toolCalls, type GenieMessage, type Order, type Preview, type ToolCall } from "./types";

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

const list = (parts: string[]) =>
  parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;

function summary(preview: Preview): string {
  const dishes = list(preview.items.map((item) => `${item.quantity} ${item.name}`));
  return [
    `${preview.restaurant?.name}: ${dishes}. ₹${preview.total} in total, about ${preview.eta_minutes} minutes, to ${preview.delivery_address}.`,
    ...preview.warnings,
    "Say yes to order, or tell me what to change.",
  ].join(" ");
}

/** What has to be heard before somebody may say yes to this call's order, word for word. */
export function orderAloud({ tool, output }: Pick<ToolCall, "tool" | "output">): string {
  if (tool === "preview_order") return forTheEar(summary(output as unknown as Preview));
  return forTheEar(
    `This is a large order, ₹${(output as unknown as Order).total} in total. Say yes once more to order it.`,
  );
}

const bare = (text: string) =>
  forTheEar(text)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
/** Whether these words were said, all of them. Commas and spaces do not count, since they are written by ear. */
export const saysAll = (said: string, words: string) => bare(said).includes(bare(words));

/** The call whose order a yes would place now. */
export function openOrder(messages: GenieMessage[]): ToolCall | undefined {
  const last = messages.at(-1);
  const open = shownConfirmation(messages);
  return last && open !== null ? toolCalls(last).findLast((call) => call.output?.confirmation_id === open) : undefined;
}

/** Everything to say about Genie's newest message. */
export function answerAloud(messages: GenieMessage[]): string {
  const last = messages.at(-1);
  if (last?.role !== "assistant") return "";
  const asked = openOrder(messages);
  // The summary ends with the question. Heard twice, "shall I order?" only makes people wait.
  if (!asked) return forTheEar(textOf(last));
  return `${forTheEar(
    sentences(textOf(last))
      .filter((part) => !part.endsWith("?"))
      .join(" "),
  )} ${orderAloud(asked)}`.trim();
}

export const sentences = (text: string) =>
  text
    .split(/(?<=[.!?।])\s+|\n+/)
    .map((part) => part.trim())
    .filter(Boolean);
