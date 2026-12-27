/** What a turn comes to, and what the agent accepts from a page. */
import { expect, test } from "vitest";
import { Ears } from "../src/ears.ts";
import { readFromPage } from "../src/protocol.ts";

const turn = (words: string, voice = true) => {
  const ears = new Ears();
  if (voice) ears.speaking();
  return ears.finished(words);
};

test("words with a voice are heard, in Latin letters and in others", () => {
  expect(turn(" Yes. ")).toEqual({ kind: "heard", text: "Yes." });
  expect(turn("हाँ")).toEqual({ kind: "heard", text: "हाँ" });
});

test("words without a voice are what a model makes of a fan, so they count for nothing", () => {
  expect(turn("Thank you for watching.", false)).toEqual({ kind: "nothing" });
});

test("the end of a sentence counts even if its words come after the turn is closed", () => {
  const ears = new Ears();
  ears.speaking();
  ears.silent(1_000);
  expect(ears.finished("Yes, place the order,", 1_600)).toEqual({ kind: "heard", text: "Yes, place the order," });
  expect(ears.finished("but no peanuts.", 2_400)).toEqual({ kind: "heard", text: "but no peanuts." });
  expect(ears.finished("...", 2_500)).toEqual({ kind: "nothing" });
  expect(ears.finished("Thank you for watching.", 7_000)).toEqual({ kind: "nothing" });
});

test('a voice without words is unclear: it may have been "wait"', () => {
  expect(turn("")).toEqual({ kind: "unclear" });
  expect(turn("...")).toEqual({ kind: "unclear" });
  const ears = new Ears();
  ears.speaking();
  expect(ears.lost()).toEqual({ kind: "unclear" });
  expect(ears.lost()).toEqual({ kind: "nothing" });
});

test("each turn starts anew, and none is endless", () => {
  const ears = new Ears();
  ears.speaking();
  ears.finished("a dosa");
  expect(ears.finished("a dosa")).toEqual({ kind: "nothing" });
  expect(turn("a".repeat(5_000))).toEqual({ kind: "heard", text: "a".repeat(1_000) });
});

const read = (message: unknown) =>
  readFromPage(new TextEncoder().encode(typeof message === "string" ? message : JSON.stringify(message)));

test("the page can have something said, or silence", () => {
  expect(read({ do: "say", id: 1, text: "Hello" })).toEqual({ do: "say", id: 1, text: "Hello", firm: false });
  expect(read({ do: "hush", more: 1 })).toEqual({ do: "hush" });
});

test.each([
  ["no JSON", "{"],
  ["null", "null"],
  ["an unknown wish", { do: "order" }],
  ["no id", { do: "say", text: "Hi" }],
  ["nothing to say", { do: "say", id: 1, text: " " }],
  ["a novel", { do: "say", id: 1, text: "a".repeat(5_000) }],
])("%s is ignored", (_, message) => {
  expect(read(message)).toBeNull();
});
