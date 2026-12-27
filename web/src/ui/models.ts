/** The models as people read them. The API of a provider writes "google/gemini-3.5-flash-lite". */
import type { Choice } from "./picker";

export type Model = { provider: string; label: string };

const COMPANIES: Record<string, string> = { google: "Google", groq: "Groq", openrouter: "OpenRouter" };

/** "google/gemini-3.5-flash-lite" is "Gemini 3.5 Flash Lite". */
export const modelName = (label: string) =>
  label
    .split("/")
    .at(-1)!
    .split(/[-_]/)
    .map((word) => (/^(gpt|oss|\d+b)$/i.test(word) ? word.toUpperCase() : word.charAt(0).toUpperCase() + word.slice(1)))
    .join(" ");

export const modelChoices = (models: Model[]): Choice[] =>
  models.map(({ provider, label }, index) => ({
    value: provider,
    words: modelName(label),
    note: `from ${COMPANIES[provider] ?? provider}${index === 0 ? ", the usual one" : ""}`,
  }));
