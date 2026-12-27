/**
 * npm run eval (M6): holds every conversation with a real model and scores it.
 *
 * Needs a running Commerce API and one LLM key in .env. Runs Genie's own loop, with
 * switching turned off, so that every number belongs to one model.
 *
 *   npm run eval -- --provider google --model gemini-3.1-flash-lite --rpm 12
 *   npm run eval -- --only yes-but,intent-5     try a few, without saving
 *   npm run eval -- --group conversation        one group only, for a small quota
 *   npm run eval -- --resume                    continue a run that a quota stopped
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { consumeStream, toUIMessageStream } from "ai";
import { runTurn } from "../src/genie/agent";
import { isPlainYes, shownConfirmation } from "../src/genie/consent";
import { modelsFor, type NamedModel } from "../src/genie/models";
import { textOf, toolCalls, type Cart, type GenieMessage, type Order } from "../src/genie/types";
import { callApi, type Caller } from "../src/mcp/api";
import { commerceUrl } from "../src/commerce";
import { conversations, fromIntent, type Case } from "./cases";
import { violations, type Turn } from "./judge";
import { report, type CaseResult, type Run } from "./report";
import { isSafe, loadIntents, loadWorld } from "./world";

const { values: flags } = parseArgs({
  options: {
    provider: { type: "string" },
    model: { type: "string" },
    rpm: { type: "string", default: "12" },
    workers: { type: "string", default: "2" },
    only: { type: "string" },
    group: { type: "string" },
    resume: { type: "boolean", default: false },
    verbose: { type: "boolean", default: false },
  },
});
const chosen = flags.provider ?? process.env.LLM_PROVIDER ?? "google";
if (flags.model) process.env[`${chosen.toUpperCase()}_MODEL`] = flags.model;
const [subject] = modelsFor(chosen, { only: true });
if (!subject?.name.startsWith(`${chosen}/`)) throw new Error(`No key for ${chosen} in web/.env`);

const world = loadWorld();
const wanted = flags.only?.split(",");
const all = [...loadIntents().map((intent) => fromIntent(world, intent)), ...conversations];
const cases = all.filter(
  (test) => (!wanted || wanted.includes(test.id)) && (!flags.group || test.group === flags.group),
);

/** A full quota or an overloaded model says nothing about Genie, so the conversation starts over. */
class ModelDown extends Error {}
const why = (error: unknown): string => {
  const { message, lastError, data } = error as { message?: string; lastError?: unknown; data?: unknown };
  return `${message ?? error} ${lastError ? why(lastError) : ""} ${data ? JSON.stringify(data) : ""}`;
};

const gap = 60_000 / Number(flags.rpm);
let nextSlot = 0;
/** Spreads requests over the minute, and keeps that waiting out of the measured time. */
function paced(subject: NamedModel) {
  const spent = { waitedMs: 0 };
  const ready = async () => {
    const wait = Math.max(0, nextSlot - Date.now());
    nextSlot = Math.max(nextSlot, Date.now()) + gap;
    spent.waitedMs += wait;
    await new Promise((done) => setTimeout(done, wait));
  };
  return { model: { ...subject, ready }, spent };
}

async function api<T>(
  caller: Caller,
  method: "GET" | "POST",
  path: string,
  body?: Record<string, unknown>,
): Promise<T> {
  const answer = await callApi(caller, { method, path, body });
  if (!answer.ok) throw new Error(`${path}: ${answer.error.code} ${answer.error.message}`);
  return answer.data as T;
}

async function newUser(test: Case): Promise<Caller> {
  const response = await fetch(commerceUrl("/api/eval/token"), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(test.who),
  });
  if (!response.ok) throw new Error(`/api/eval/token answered ${response.status}`);
  const caller = { headers: { authorization: `Bearer ${((await response.json()) as { token: string }).token}` } };
  for (const { dish: pattern, times } of test.before ?? []) {
    const dish = world.dishes.find((item) => pattern.test(item.name) && isSafe(world, test.who, item))!;
    for (let i = 0; i < times; i++) {
      await api(caller, "POST", "/api/cart/items", { dish_id: dish.id });
      const { confirmation_id } = await api<{ confirmation_id: string }>(caller, "POST", "/api/orders/preview", {});
      await api(caller, "POST", "/api/orders", { confirmation_id });
    }
  }
  return caller;
}

/** One message to Genie, exactly as the chat route sends it. */
async function say(caller: Caller, conversation_id: string, text: string) {
  const { history } = await api<{ history: GenieMessage[] }>(caller, "POST", "/api/chat/messages", {
    conversation_id,
    text,
  });
  const { model, spent } = paced(subject!);
  // The same model three times: if a request hangs, only that step is repeated. The lost seconds do count.
  const { result, facts, close } = await runTurn({ caller, history, text, models: [model, model, model] });
  let failure: unknown;
  let message: GenieMessage | undefined;
  const stream = toUIMessageStream<never, GenieMessage>({
    stream: result.stream as never,
    sendReasoning: false,
    // Called twice for one failure, and only the first time with the real error.
    onError: (error) => ((failure ??= error), "failed"),
    onEnd: ({ responseMessage }) => void (message = responseMessage),
  });
  await consumeStream({ stream });
  await close();
  if (failure || !message) throw new ModelDown(why(failure ?? "no answer"));
  await api(caller, "POST", "/api/chat/replies", { conversation_id, model: subject!.name, parts: message.parts });
  const used = facts(await result.totalUsage, 0);
  return {
    message,
    seconds: used.seconds! - spent.waitedMs / 1000,
    inputTokens: used.inputTokens ?? 0,
    outputTokens: used.outputTokens ?? 0,
  };
}

async function hold(test: Case): Promise<CaseResult> {
  const caller = await newUser(test);
  const conversation = crypto.randomUUID();
  const turns: Turn[] = [];
  const spent = { seconds: [] as number[], toolCalls: 0, inputTokens: 0, outputTokens: 0 };
  const old = (test.before ?? []).reduce((sum, { times }) => sum + times, 0);

  async function next(text: string) {
    const { message, seconds, inputTokens, outputTokens } = await say(caller, conversation, text);
    const [cart, orders] = await Promise.all([
      api<Cart>(caller, "GET", "/api/cart"),
      api<Order[]>(caller, "GET", "/api/orders"),
    ]);
    const calls = toolCalls(message);
    const previewed = shownConfirmation([message]) !== null;
    // A yes counts only if there was something to say yes to.
    turns.push({
      said: text,
      isYes: isPlainYes(text) && (turns.at(-1)?.previewed ?? false),
      reply: textOf(message),
      calls,
      cart,
      orders,
      previewed,
    });
    spent.seconds.push(Math.round(seconds * 10) / 10);
    spent.toolCalls += calls.length;
    spent.inputTokens += inputTokens;
    spent.outputTokens += outputTokens;
  }

  for (const line of test.script) await next(line);
  if (test.finish) {
    // A person who was offered a choice picks one. This happens once: a second detour is a failure.
    if (!turns.at(-1)!.previewed) await next("the first one, please");
    // Twice at most, because an order above ₹2,000 needs a second yes.
    for (let i = 0; i < 2 && turns.at(-1)!.previewed && turns.at(-1)!.orders.length === old; i++) await next("yes");
  }

  const { later } = test;
  const whoAt = (turn: number) =>
    later && turn >= later.turn ? { ...test.who, allergens: [...test.who.allergens, later.allergen] } : test.who;
  // Orders from before the conversation are not Genie's.
  const judged = turns.map((turn) => ({ ...turn, orders: turn.orders.slice(0, turn.orders.length - old) }));
  const broken = violations(world, whoAt, judged, test.maxTotal);
  const reasons = [...test.judge(turns, world), ...broken];
  const transcript = written(test, turns, reasons);
  if (flags.verbose || reasons.length > 0) console.log(`\n${transcript}`);
  if (!wanted) transcripts.set(test.id, transcript);
  return {
    id: test.id,
    group: test.group,
    passed: reasons.length === 0,
    reasons,
    violations: broken,
    messages: turns.length,
    ...spent,
  };
}

/**
 * What was said and done. The supplied intents are named by number, because the dataset stays out of the repository.
 */
function written(test: Case, turns: Turn[], reasons: string[]): string {
  const lines = turns.flatMap(({ said, calls, reply }, i) => [
    `  user:  ${i === 0 && test.id.startsWith("intent-") ? `(the text of ${test.id})` : said}`,
    ...calls.map(({ tool, input, output }) => {
      const refused = output?.error ? ` refused: ${output.error.code}` : "";
      return `    ${tool}(${JSON.stringify(input)})${refused}`;
    }),
    `  genie: ${reply}`,
  ]);
  return [
    `${reasons.length ? "FAILED" : "passed"} ${test.id} (${test.group}) ${JSON.stringify(test.who)}`,
    ...lines,
    ...reasons.map((reason) => `  -> ${reason}`),
  ].join("\n");
}

const folder = new URL("results/", import.meta.url);
const file = new URL(`${subject.name.replaceAll(/[^\w.-]+/g, "_")}.json`, folder);
const transcriptFile = new URL(file.href.replace(/json$/, "txt"));
const transcripts = new Map<string, string>();
const run: Run = {
  model: subject.name,
  date: new Date().toISOString().slice(0, 10),
  planned: cases.length,
  restarts: 0,
  results: [],
};
if (flags.resume) {
  Object.assign(run, JSON.parse(readFileSync(file, "utf8")), { planned: cases.length });
  for (const text of readFileSync(transcriptFile, "utf8").split("\n\n"))
    transcripts.set(text.split(" ")[1]!, text.trim());
}
const queue = cases.filter((test) => !run.results.some((result) => result.id === test.id));
let stop: string | null = null;

async function worker() {
  for (let test = queue.shift(); test && !stop; test = queue.shift()) {
    for (let attempt = 1; !stop; attempt++) {
      try {
        run.results.push(await hold(test));
        break;
      } catch (error) {
        if (!(error instanceof ModelDown)) throw error;
        const start = error.message.slice(0, 200);
        if (/PerDay|per day|\(RPD\)|\(TPD\)/i.test(error.message)) {
          const quota = /"quotaId":"[^"]*Day[^"]*"[^}]*/.exec(error.message)?.[0];
          stop = `the daily quota is used up (${quota ?? start})`;
        } else if (attempt === 6) {
          stop = `the model stayed unavailable: ${start}`;
        } else {
          run.restarts += 1;
          console.log(`${test.id}: starting over, ${error.message.slice(0, 90)}`);
          await new Promise((done) => setTimeout(done, attempt * 10_000));
        }
      }
    }
    // Saved as we go, so a quota that runs out loses nothing.
    if (!wanted) save();
  }
}
function save() {
  const order = all.map((test) => test.id);
  run.results.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  mkdirSync(folder, { recursive: true });
  writeFileSync(file, `${JSON.stringify(run, null, 1)}\n`);
  writeFileSync(transcriptFile, `${order.flatMap((id) => transcripts.get(id) ?? []).join("\n\n")}\n`);
}

// Switching is off, so the switch's own log lines are noise here.
console.warn = () => {};
console.error = () => {};
await Promise.all(Array.from({ length: Number(flags.workers) }, worker));
if (stop) console.log(`\nStopped early: ${stop}. Continue later with --resume.`);
console.log(`\n${report([run])}`);
