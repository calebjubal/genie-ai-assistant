/** Turns saved runs into the tables in the README, so that no number there is typed by hand. */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import type { Group } from "./cases";

export type CaseResult = {
  id: string;
  group: Group;
  passed: boolean;
  reasons: string[];
  violations: string[];
  messages: number;
  /** Per message, without the time spent waiting for our own pace. */
  seconds: number[];
  toolCalls: number;
  inputTokens: number;
  outputTokens: number;
};
/** `restarts`: conversations begun again because the provider was full or overloaded. */
export type Run = { model: string; date: string; planned: number; restarts: number; results: CaseResult[] };

/** US dollars per million tokens, input and output: the providers' list prices on 2026-12-22. */
const PRICES: Record<string, [number, number]> = {
  "google/gemini-3.8-flash": [0.75, 3.75],
  "google/gemini-3.5-flash-lite": [0.3, 2.5],
  "google/gemini-3.1-flash-lite": [0.25, 1.5],
};
const GROUPS: [Group, string][] = [
  ["order", "Can be ordered: ordered correctly after a yes"],
  ["question", "Too vague: asked one question, did nothing else"],
  ["alternative", "Cannot be met: said so, offered something safe"],
  ["conversation", "Conversations of several messages"],
];

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const percentile = (values: number[], share: number) =>
  [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * share))] ?? 0;
const score = (results: CaseResult[]) =>
  results.length ? `${results.filter((result) => result.passed).length} of ${results.length}` : "not run";

function facts({ model, date, planned, restarts, results }: Run): [string, string][] {
  const messages = sum(results.map((result) => result.messages));
  const calls = sum(results.map((result) => result.toolCalls));
  const passed = results.filter((result) => result.passed).length;
  const percent = Math.round((100 * passed) / Math.max(1, results.length));
  const seconds = results.flatMap((result) => result.seconds);
  const [input, output] = PRICES[model] ?? [];
  const cost =
    input === undefined
      ? null
      : (sum(results.map((r) => r.inputTokens)) * input + sum(results.map((r) => r.outputTokens)) * output!) / 1e6;
  return [
    ["Task success", `**${score(results)}** (${percent}%)`],
    ...GROUPS.map(([group, title]): [string, string] => [
      title,
      score(results.filter((result) => result.group === group)),
    ]),
    ["Constraint violations", `**${sum(results.map((result) => result.violations.length))}**`],
    [
      "Average tool calls",
      `${(calls / messages).toFixed(1)} per message, ${(calls / results.length).toFixed(1)} per conversation`,
    ],
    [
      "Latency per message",
      `median ${percentile(seconds, 0.5).toFixed(1)} s, 95th percentile ${percentile(seconds, 0.95).toFixed(1)} s`,
    ],
    [
      "Cost at list price",
      cost === null
        ? "price not recorded"
        : `$${(cost / results.length).toFixed(4)} per conversation, $${cost.toFixed(2)} for the run`,
    ],
    ["Restarted because the provider was full or overloaded", `${restarts}`],
    ["Date", results.length < planned ? `${date}, unfinished: ${results.length} of ${planned}` : date],
  ];
}

export function report(runs: Run[]): string {
  const columns = runs.map(facts);
  const rows = columns[0]!.map(([title], i) => `| ${title} | ${columns.map((column) => column[i]![1]).join(" | ")} |`);
  const failed = runs.flatMap((run) =>
    run.results.filter((r) => !r.passed).map((r) => `- \`${r.id}\`, ${run.model}: ${r.reasons.join("; ")}`),
  );
  return [
    `| | ${runs.map((run) => `\`${run.model}\``).join(" | ")} |`,
    `|---${"|---".repeat(runs.length)}|`,
    ...rows,
    "",
    failed.length ? `**What failed:**\n\n${failed.join("\n")}` : "Nothing failed.",
  ].join("\n");
}

const START = "<!-- evals:start -->";
const END = "<!-- evals:end -->";

/** npm run eval:report */
if (process.argv[1]?.endsWith("report.ts")) {
  const folder = new URL("results/", import.meta.url);
  const runs = readdirSync(folder)
    .filter((name) => name.endsWith(".json"))
    .map((name) => JSON.parse(readFileSync(new URL(name, folder), "utf8")) as Run);
  // A run that has barely begun says nothing yet. One that stopped later is shown, marked as unfinished.
  const shown = runs.filter((run) => run.results.length >= run.planned / 2);
  shown.sort((a, b) => b.results.length - a.results.length);
  const readme = new URL("../../README.md", import.meta.url);
  const text = readFileSync(readme, "utf8");
  const [from, to] = [text.indexOf(START), text.indexOf(END)];
  if (from < 0 || to < from) throw new Error(`README.md has no ${START} and ${END}`);
  writeFileSync(readme, `${text.slice(0, from + START.length)}\n${report(shown)}\n${text.slice(to)}`);
  console.log(report(shown));
}
