/** The message box and its menus, as they are drawn. How they feel was tried in Chrome. */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, test } from "vitest";
import { Composer } from "@/ui/composer";
import { modelChoices, modelName } from "@/ui/models";
import { Picker } from "@/ui/picker";

const nothing = () => {};
const draw = (props: Partial<Parameters<typeof Composer>[0]>) =>
  renderToStaticMarkup(
    createElement(Composer, {
      draft: "",
      onDraft: nothing,
      onSend: nothing,
      onTalk: nothing,
      placeholder: "Spicy dosa",
      ...props,
    }),
  );

describe("the round button", () => {
  it("is Talk while the box is empty, and Send once there is something in it", () => {
    expect(draw({})).toContain("Talk to Genie");
    expect(draw({})).not.toContain('aria-label="Send"');
    expect(draw({ draft: "  " })).toContain("Talk to Genie");
    expect(draw({ draft: "dosa" })).toContain('aria-label="Send"');
    expect(draw({ draft: "dosa" })).not.toContain("Talk to Genie");
  });
  it("cannot send nothing while the microphone is on", () =>
    expect(draw({ onTalk: undefined })).toMatch(/aria-label="Send"[^>]*disabled/));
});

test("the end of a long message is announced before it comes", () => {
  expect(draw({ draft: "a".repeat(899) })).not.toContain("characters left");
  expect(draw({ draft: "a".repeat(940) })).toContain("60 characters left");
});

test("a menu is a real one, so a form and a keyboard know it, and it shows the name without the note", () => {
  const choices = modelChoices([
    { provider: "google", label: "google/gemini-3.5-flash-lite" },
    { provider: "groq", label: "groq/openai/gpt-oss-120b" },
  ]);
  const html = renderToStaticMarkup(
    createElement(Picker, { choices, value: "groq", onChoose: nothing, name: "model", label: "Model that answers" }),
  );
  expect(html).toMatch(/^<select[^>]*name="model"/);
  expect(html).toMatch(/<option value="groq" selected="">/);
  expect(html.match(/<button[^>]*>(.*?)<\/button>/)![1]!.replace(/<[^>]+>/g, "")).toBe("GPT OSS 120B");
});

test.each([
  ["google/gemini-3.5-flash-lite", "Gemini 3.5 Flash Lite"],
  ["groq/qwen/qwen3.8-27b", "Qwen3.8 27B"],
  ["google/live", "Live"],
])("%s is called %s", (label, name) => expect(modelName(label)).toBe(name));
