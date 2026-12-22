/** Which LLM answers, and what happens when it cannot. The rules are in ARCHITECTURE.md, "Switching LLM provider". */
import { createGoogle } from "@ai-sdk/google";
import { createGroq } from "@ai-sdk/groq";
import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4StreamPart, LanguageModelV4StreamResult } from "@ai-sdk/provider";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";

const PROVIDERS = {
  google: {
    key: () => process.env.GOOGLE_GENERATIVE_AI_API_KEY,
    model: () => process.env.GOOGLE_MODEL || "gemini-3.8-flash",
    create: (apiKey: string, model: string): LanguageModelV4 => createGoogle({ apiKey })(model),
  },
  groq: {
    key: () => process.env.GROQ_API_KEY,
    model: () => process.env.GROQ_MODEL || "qwen/qwen3.8-27b",
    create: (apiKey: string, model: string): LanguageModelV4 => createGroq({ apiKey })(model),
  },
  openrouter: {
    key: () => process.env.OPENROUTER_API_KEY,
    model: () => process.env.OPENROUTER_MODEL || "z-ai/glm-5.3:free",
    create: (apiKey: string, model: string): LanguageModelV4 => createOpenRouter({ apiKey }).chat(model),
  },
};
export type ProviderName = keyof typeof PROVIDERS;
export type NamedModel = { name: string; model: LanguageModelV4 };
const isProvider = (name: string): name is ProviderName => Object.hasOwn(PROVIDERS, name);
const label = (name: ProviderName) => `${name}/${PROVIDERS[name].model()}`;

function order(): ProviderName[] {
  const wanted = [process.env.LLM_PROVIDER || "google", ...(process.env.LLM_FALLBACKS ?? "").split(",")];
  return [...new Set(wanted.map((name) => name.trim().toLowerCase()).filter(isProvider))];
}

/** Providers that have a key, the default first. Safe to send to the browser: it holds no key. */
export function choices(): { provider: ProviderName; label: string }[] {
  const all = [...new Set([...order(), ...(Object.keys(PROVIDERS) as ProviderName[])])];
  return all.filter((name) => PROVIDERS[name].key()).map((provider) => ({ provider, label: label(provider) }));
}

/** The models to try, in order. `only` turns switching off, so an eval result belongs to one model. */
export function modelsFor(chosen?: string, { only = false } = {}): NamedModel[] {
  const first = chosen && isProvider(chosen) ? [chosen] : [];
  const names = [...new Set([...first, ...order()])].filter((name) => PROVIDERS[name].key());
  return (only ? names.slice(0, 1) : names).map((name) => ({
    name: label(name),
    model: PROVIDERS[name].create(PROVIDERS[name].key()!, PROVIDERS[name].model()),
  }));
}

const FIRST_WORD_MS = 25_000;
const CARRIES_NOTHING = ["stream-start", "response-metadata", "raw", "ping"];

/** Starts an answer and waits until it really begins, because many providers report a full quota only then. */
async function start(model: LanguageModelV4, options: LanguageModelV4CallOptions): Promise<LanguageModelV4StreamResult> {
  const slow = new AbortController();
  const timer = setTimeout(() => slow.abort(new Error("The model did not start to answer in time")), FIRST_WORD_MS);
  try {
    const abortSignal = AbortSignal.any([slow.signal, ...(options.abortSignal ? [options.abortSignal] : [])]);
    const result = await model.doStream({ ...options, abortSignal });
    const reader = result.stream.getReader();
    const waiting: LanguageModelV4StreamPart[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) throw new Error("The model sent an empty answer");
      if (value.type === "error") throw value.error;
      waiting.push(value);
      if (!CARRIES_NOTHING.includes(value.type)) break;
    }
    const stream = new ReadableStream<LanguageModelV4StreamPart>({
      async pull(controller) {
        const next = waiting.shift();
        if (next) return controller.enqueue(next);
        const { done, value } = await reader.read();
        if (done) controller.close();
        else controller.enqueue(value);
      },
      cancel: (reason) => reader.cancel(reason),
    });
    return { ...result, stream };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * One model made of several. If one fails, the next continues the same step.
 *
 * Why inside the model and not around the conversation: each step already contains every
 * tool result so far. Continuing there cannot add a dish twice, and starting over could.
 */
export function modelChain(models: NamedModel[]) {
  let current = 0;
  const now = () => models[current]!;
  function moveOn(reason: unknown): boolean {
    console.warn(`${now().name} failed:`, reason instanceof Error ? reason.message : reason);
    if (current >= models.length - 1) return false;
    current += 1;
    return true;
  }
  async function attempt<T>(run: (model: LanguageModelV4) => PromiseLike<T>, signal?: AbortSignal): Promise<T> {
    for (;;) {
      try {
        return await run(now().model);
      } catch (error) {
        if (signal?.aborted || !moveOn(error)) throw error;
      }
    }
  }
  const model: LanguageModelV4 = {
    specificationVersion: "v4",
    provider: "genie",
    modelId: "chain",
    supportedUrls: {},
    doStream: (options) => attempt((next) => start(next, options), options.abortSignal),
    doGenerate: (options) => attempt((next) => next.doGenerate(options), options.abortSignal),
  };
  return { model, moveOn, answeredBy: () => now().name, switched: () => current > 0 };
}
