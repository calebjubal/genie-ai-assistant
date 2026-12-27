/** When a written message goes out: patient with people who write in pieces, and more so before an order. */
import { expect, test } from "vitest";
import { bundle, decide, PAUSE_MS, TYPING_MS, YES_MS, type Written } from "@/ui/outbox";

const at = (now: number, more: Partial<Parameters<typeof decide>[1]> = {}) => ({
  draft: "",
  typedAt: 0,
  asked: false,
  now,
  ...more,
});
const said = (...texts: (string | Written)[]): Written[] =>
  texts.map((text, i) => (typeof text === "string" ? { text, at: i * 100 } : text));

test("a message waits a moment, then goes", () => {
  expect(decide([], at(0))).toBeNull();
  expect(decide(said("a dosa"), at(PAUSE_MS - 1))).toMatchObject({ do: "wait", ordering: false });
  expect(decide(said("a dosa"), at(PAUSE_MS))).toEqual({ do: "send", text: "a dosa", count: 1 });
});

test("pieces written close together become one message", () => {
  expect(decide(said("a dosa", "no peanuts"), at(PAUSE_MS))).toMatchObject({ do: "wait" });
  expect(decide(said("a dosa", "no peanuts"), at(PAUSE_MS + 100))).toEqual({
    do: "send",
    text: "a dosa\nno peanuts",
    count: 2,
  });
});

test("someone still writing gets more time, but not forever", () => {
  expect(decide(said("a dosa"), at(2_500, { draft: "and", typedAt: 1_000 }))).toMatchObject({ do: "wait" });
  expect(decide(said("a dosa"), at(1_000 + TYPING_MS, { draft: "and", typedAt: 1_000 }))).toMatchObject({
    do: "send",
    text: "a dosa",
  });
});

test("a yes to an open summary waits longer, and as long as something is being written", () => {
  const asked = true;
  expect(decide(said("yes"), at(YES_MS - 1, { asked }))).toEqual({ do: "wait", until: YES_MS, ordering: true });
  expect(decide(said("yes"), at(YES_MS, { asked }))).toMatchObject({ do: "send", text: "yes" });
  expect(decide(said("yes"), at(YES_MS * 100, { asked, draft: "but" }))).toEqual({
    do: "wait",
    until: null,
    ordering: true,
  });
  // Nothing is open, so this yes answers an ordinary question.
  expect(decide(said("yes"), at(PAUSE_MS))).toMatchObject({ do: "send" });
});

test("a change of mind joins the yes, which is then no order any more", () => {
  expect(decide(said("yes", "make it two"), at(PAUSE_MS + 100, { asked: true }))).toEqual({
    do: "send",
    text: "yes\nmake it two",
    count: 2,
  });
});

test("a yes written before the summary could be read is handed back", () => {
  const early = { text: "yes", at: 0, early: true };
  expect(decide([early], at(60_000, { asked: true }))).toEqual({ do: "give back", text: "yes" });
  expect(decide([{ ...early, text: "a salad too" }], at(60_000, { asked: true }))).toMatchObject({ do: "send" });
});

test("what does not fit into one message follows in the next", () => {
  expect(decide(said("a".repeat(900), "b".repeat(200)), at(10_000))).toMatchObject({ do: "send", count: 1 });
});

test("a yes is no order while a longer message still waits behind it", () => {
  const long = "b".repeat(1_000);
  expect(decide(said("yes", long), at(PAUSE_MS + 100, { asked: true }))).toEqual({ do: "send", text: long, count: 2 });
});

test("a button takes along what was waiting, if it fits", () => {
  expect(bundle(said("a dosa", "no peanuts"), "Order this")).toEqual({
    text: "a dosa\nno peanuts\nOrder this",
    rest: [],
  });
  // The API refuses more than 1,000 characters, and the whole message was lost.
  const [long] = said("a".repeat(995));
  expect(bundle([long!], "Order this")).toEqual({ text: "Order this", rest: [{ ...long, early: true }] });
});
