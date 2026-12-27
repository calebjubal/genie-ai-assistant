/** Which LLM answers, and what happens when it cannot. The rules are in AGENT.md, "Models". */
import { createGoogle } from "@ai-sdk/google";
import { createGroq } from "@ai-sdk/groq";
import { APICallError } from "ai";
import type {
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4StreamPart,
  LanguageModelV4StreamResult,
} from "@ai-sdk/provider";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";

const PROVIDERS = {
  google: {
    key: () => process.env.GOOGLE_GENERATIVE_AI_API_KEY,
    model: () => process.env.GOOGLE_MODEL || "gemini-3.5-flash-lite,gemini-3.1-flash-lite",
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
type ProviderName = keyof typeof PROVIDERS;
/**
 * `ready` is waited for before each request, outside the model's own time limit. The evals keep to a free quota with
 * it.
 */
export type NamedModel = { name: string; model: LanguageModelV4; ready?: () => Promise<void> };
const isProvider = (name: string): name is ProviderName => Object.hasOwn(PROVIDERS, name);
/**
 * Why several models for one provider: a new model is often overloaded while its neighbours are not, and one key covers
 * all.
 */
const modelIds = (name: ProviderName) =>
  PROVIDERS[name]
    .model()
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
const label = (name: ProviderName, id = modelIds(name)[0]) => `${name}/${id}`;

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
  const models = names.flatMap((name) =>
    modelIds(name).map((id) => ({ name: label(name, id), model: PROVIDERS[name].create(PROVIDERS[name].key()!, id) })),
  );
  return only ? models.slice(0, 1) : models;
}

const REST_MS = 5 * 60_000;
const LONGEST_REST_MS = 24 * 60 * 60_000;
/**
 * Until when each failed model is left alone. Why: without it, every step of every message would
 * first wait for the same overloaded model. It is only a hint, so it need not be shared between servers.
 */
const restsUntil = new Map<string, number>();
const isResting = ({ name }: NamedModel) => Date.now() < (restsUntil.get(name) ?? 0);

/**
 * How long to leave a model alone after this error.
 * Why the provider's own time counts: with its daily quota used up, Google says "try again in 11
 * hours". Genie asked again after five minutes, and a message could wait ten seconds for nothing.
 */
export function restAfter(error: unknown): number {
  if (!APICallError.isInstance(error)) return REST_MS;
  // Groq sends a header, Google a field in the body: "retryDelay": "38325s".
  const seconds = Number(
    error.responseHeaders?.["retry-after"] ?? error.responseBody?.match(/"retryDelay":\s*"([\d.]+)s"/)?.[1],
  );
  return Math.min(Math.max(seconds * 1000 || 0, REST_MS), LONGEST_REST_MS);
}

/** How long a model may take to begin. Shorter while another one is waiting to take over. */
const PATIENCE_MS = { withBackup: 10_000, last: 30_000 };
const CARRIES_NOTHING = ["stream-start", "response-metadata", "raw", "ping"];

/** Starts an answer and waits until it really begins, because many providers report a full quota only then. */
async function start(
  model: LanguageModelV4,
  options: LanguageModelV4CallOptions,
  patience: number,
): Promise<LanguageModelV4StreamResult> {
  const slow = new AbortController();
  const timer = setTimeout(() => slow.abort(new Error("The model did not start to answer in time")), patience);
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
export function modelChain(wanted: NamedModel[]) {
  // Resting models go last, the one that is ready soonest first. They are not dropped: if all
  // of them failed, trying again is all we can do.
  const resting = wanted.filter(isResting).sort((a, b) => restsUntil.get(a.name)! - restsUntil.get(b.name)!);
  const models = [...wanted.filter((model) => !isResting(model)), ...resting];
  let current = 0;
  const now = () => models[current]!;
  function moveOn(reason: unknown): boolean {
    console.warn(`${now().name} failed:`, reason instanceof Error ? reason.message : reason);
    restsUntil.set(now().name, Date.now() + restAfter(reason));
    if (current >= models.length - 1) return false;
    current += 1;
    return true;
  }
  async function attempt<T>(run: (model: LanguageModelV4) => PromiseLike<T>, signal?: AbortSignal): Promise<T> {
    for (;;) {
      try {
        await now().ready?.();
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
    doStream: (options) =>
      attempt(
        (next) => start(next, options, current < models.length - 1 ? PATIENCE_MS.withBackup : PATIENCE_MS.last),
        options.abortSignal,
      ),
    doGenerate: (options) => attempt((next) => next.doGenerate(options), options.abortSignal),
  };
  return { model, moveOn, answeredBy: () => now().name, switched: () => now() !== wanted[0] };
}
