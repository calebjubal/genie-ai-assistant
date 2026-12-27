/**
 * Genie's loop (M4): read the message, call Twiggy's MCP tools, answer.
 *
 * Why a real MCP client, although the tools live in this app: Genie then gets exactly what
 * any outside assistant gets. It has no private way around a rule.
 */
import { createMCPClient } from "@ai-sdk/mcp";
import { convertToModelMessages, dynamicTool, isStepCount, streamText, type ToolSet } from "ai";
import { callApi, type Caller, type Refusal } from "../mcp/api";
import { serveMcp } from "../mcp/server";
import {
  allowedConfirmation,
  alreadyAsked,
  isPlainYes,
  justOffered,
  justPlaced,
  mayReplaceCart,
  ORDER_CART,
  saysNothing,
} from "./consent";
import { modelChain, type NamedModel } from "./models";
import { instructionsFor } from "./prompt";
import { saidBy, SIGN_UP, SIGNED_UP, signUpInput, signUpTool, startSignUp } from "./signup";
import type { AnswerFacts, Cart, GenieMessage, Order, Profile } from "./types";

const MAX_STEPS = 10;
type McpResult = { isError?: boolean; structuredContent?: unknown; content?: { text?: string }[] };

/** Turns an MCP result into plain data. Why: it holds everything twice, and the model would pay for both. */
function plain(result: McpResult): { output: unknown; malformed: boolean } {
  const text = result.content?.map((part) => part.text ?? "").join("\n") ?? "";
  if (!result.isError) return { output: result.structuredContent ?? { text }, malformed: false };
  try {
    return { output: JSON.parse(text), malformed: false };
  } catch {
    // Only the MCP server's own input check answers in plain text.
    return { output: { error: { code: "INVALID_INPUT", message: text } }, malformed: true };
  }
}

async function read<T>(caller: Caller, path: string): Promise<T> {
  const answer = await callApi(caller, { method: "GET", path });
  if (!answer.ok) throw new Error(`${path}: ${answer.error.message}`);
  return answer.data as T;
}

type Guards = {
  /** The confirmation id of the preview that the user has just said yes to, if there is one. */
  confirmation: string | null;
  /** The user agreed to lose the current cart. */
  mayReplace: boolean;
  /** Collects the calls whose inputs were not valid. */
  malformed: Set<string>;
};

const refusal = (code: string, message: string, next_step: string) => ({ error: { code, message, next_step } });

/**
 * The MCP tools, as Genie may use them for one message.
 *
 * What food is safe and what an order needs is checked by the API. The guards here need the
 * conversation, which the API cannot judge: did the user say yes, and did they agree to a new cart?
 */
function guardedTools(mcpTools: ToolSet, { confirmation, mayReplace, malformed }: Guards): ToolSet {
  /**
   * The dishes added for this message. "maybe": the answer was lost, so nobody knows whether the dish is in the cart.
   */
  const added = new Map<unknown, "yes" | "maybe">();

  // Why one after another: a model may ask for "add", "preview" and "suggest" in the same breath.
  // Run together, the later ones would look at the cart before the dish is in it.
  let before: Promise<unknown> = Promise.resolve();
  const inOrder = <T>(call: () => Promise<T>): Promise<T> => {
    const mine = before.then(call);
    before = mine.catch(() => {});
    return mine;
  };

  /** The reason why a call does not even reach the API, or null. */
  function refusedHere(name: string, input: Record<string, unknown>) {
    // Checked here as well as withheld from the model, so one that guesses the name gets nowhere.
    // Only the id the user saw counts: a new preview made in this turn was never shown to them.
    if (name === "place_order" && (!confirmation || input.confirmation_id !== confirmation)) {
      return refusal(
        "NOT_CONFIRMED",
        "The user has not said yes to this exact order.",
        "Call preview_order, show the user the result and ask. Place the order only after they answer.",
      );
    }
    // Why: real models repeat a call now and then, and a second add silently doubles the food.
    const earlier = name === "add_to_cart" ? added.get(input.dish_id) : undefined;
    if (earlier === "maybe") {
      return refusal(
        "MAYBE_ADDED",
        "Twiggy did not answer the first time, so this dish may be in the cart already. It was not added again.",
        "Call view_cart. If the dish is missing there, add it again.",
      );
    }
    if (earlier === "yes") {
      return refusal(
        "ALREADY_ADDED",
        "This dish was already added for this message, so it was not added again.",
        "If the quantity is wrong, set it with update_cart_item.",
      );
    }
    return null;
  }

  /** Corrects `added` once the API has answered. */
  function remember(name: string, input: Record<string, unknown>, output: unknown) {
    const refused = (output as { error?: Refusal }).error;
    if (name === "add_to_cart" && refused) {
      // A refused add may be tried again, for example with replace_cart after the user agreed.
      // Only its own refusal counts, and a lost answer is no refusal.
      if (refused.code === "INTERNAL") added.set(input.dish_id, "maybe");
      else added.delete(input.dish_id);
    }
    if (name === "view_cart" && !refused) {
      const inCart = new Set<unknown>((output as Cart).items.map((item) => item.dish_id));
      for (const [dish, state] of added) {
        if (state !== "maybe") continue;
        if (inCart.has(dish)) added.set(dish, "yes");
        else added.delete(dish);
      }
    }
  }

  const guard = (name: string, tool: ToolSet[string]) =>
    dynamicTool({
      description: tool.description as string | undefined,
      inputSchema: tool.inputSchema,
      execute: async (args, options) => {
        const input = args as Record<string, unknown>;
        const refused = refusedHere(name, input);
        if (refused) return refused;
        // Marked before the call, because a model can also send both at the same moment.
        if (name === "add_to_cart") added.set(input.dish_id, "yes");
        const allowedInput = input.replace_cart && !mayReplace ? { ...input, replace_cart: false } : input;
        const result = await inOrder(async () => tool.execute!(allowedInput, options));
        const { output, malformed: bad } = plain(result as McpResult);
        if (bad) malformed.add(options.toolCallId);
        remember(name, input, output);
        // The API's advice is to ask and call again. Here "again" has to wait for the user's answer.
        const { error } = output as { error?: Refusal };
        if (error?.code === "DIFFERENT_RESTAURANT" && !mayReplace) {
          error.next_step =
            "The user has not agreed to lose the current cart. Do not call add_to_cart again now. Ask in one " +
            "sentence whether to start a new cart or keep the current one; the page shows both as buttons.";
        }
        return output;
      },
    });
  return Object.fromEntries(Object.entries(mcpTools).map(([name, tool]) => [name, guard(name, tool)]));
}

type Asked = {
  caller: Caller;
  history: GenieMessage[];
  text: string;
  /** The answer is read aloud. */
  spoken?: boolean;
  /** The API found an allergy in the message, but no food. */
  unclearAllergy?: boolean;
};
export type Turn = Asked & { models: NamedModel[] };

/**
 * Everything a turn is allowed to do, before any model is asked.
 * Why apart from the model: the one that writes (below) and the one that speaks (live.ts) get the
 * same tools, limits and instructions, so there is no second way to an order.
 */
export async function prepareTurn({ caller, history, text, spoken = false, unclearAllergy = false }: Asked) {
  const client = await createMCPClient({
    transport: {
      type: "http",
      url: "http://genie.internal/mcp",
      fetch: (url, init) => serveMcp(new Request(url, init), caller),
    },
  });
  const [mcpTools, profile, cart, orders] = await Promise.all([
    client.tools(),
    read<Profile>(caller, "/api/profile"),
    read<Cart>(caller, "/api/cart"),
    read<Order[]>(caller, "/api/orders"),
  ]);

  // Ask or act (M4). Genie asks at most once in a row, and then it gets no tools for that message.
  const asked = alreadyAsked(history);
  const placed = justPlaced(history);
  const askAllergy = !asked && unclearAllergy;
  // "Something nice" names nothing to search for. "Please" after an offer means one of the dishes offered.
  const tooVague = saysNothing(text) && !justOffered(history);
  // "Yes" to "anything else?" names no dish either.
  const yesToMore = placed && isPlainYes(text);
  // With a filled cart, "order please" does mean something.
  const mustAsk = askAllergy || (!asked && cart.items.length === 0 && (tooVague || yesToMore));

  const confirmation = allowedConfirmation(history, text);
  const malformed = new Set<string>();
  const tools = guardedTools(mcpTools, { confirmation, mayReplace: mayReplaceCart(history, text), malformed });
  // Not an MCP tool, so an outside assistant never gets it: nothing it is given may touch an account (M5).
  if (profile.is_guest) {
    tools[SIGN_UP] = dynamicTool({
      description: signUpTool,
      inputSchema: signUpInput,
      execute: async (input) => startSignUp(signUpInput.parse(input), saidBy(history, text)),
    });
  }

  return {
    tools,
    /** The tools the model is told about. place_order is one of them only after a yes (M3, M5). */
    allowed: Object.keys(tools).filter((name) => name !== "place_order" || confirmation),
    instructions: instructionsFor({
      profile,
      cart,
      orders,
      mayPlace: confirmation !== null,
      alreadyAsked: asked,
      justPlaced: placed,
      mustAsk,
      askAllergy,
      spoken,
    }),
    mustAsk,
    malformed,
    /** A button asked for the summary, so there is nothing to decide. */
    wantsSummary: [ORDER_CART, SIGNED_UP].includes(text.trim()),
    close: () => client.close(),
  };
}
export type PreparedTurn = Awaited<ReturnType<typeof prepareTurn>>;

/** Lets a model write the answer, and moves on to the next model if one fails. */
export async function runTurn(turn: Turn, prepared?: PreparedTurn) {
  const startedAt = Date.now();
  const { history, text, models } = turn;
  const { tools, allowed, instructions, mustAsk, malformed, wantsSummary, close } =
    prepared ?? (await prepareTurn(turn));
  const chain = modelChain(models);
  const messages = await convertToModelMessages(
    [...history, { id: "now", role: "user" as const, parts: [{ type: "text" as const, text }] }],
    { tools, ignoreIncompleteToolCalls: true },
  );
  let checkedUpTo = 0;
  const result = streamText({
    model: chain.model,
    instructions,
    messages,
    tools,
    activeTools: allowed,
    stopWhen: isStepCount(MAX_STEPS),
    prepareStep: ({ steps }) => {
      // Check the cart as it is now, instead of repeating an older summary.
      if (steps.length === 0 && wantsSummary)
        return { toolChoice: { type: "tool" as const, toolName: "preview_order" } };
      if (mustAsk) return { toolChoice: "none" as const };
      const lastTwo = steps.slice(checkedUpTo).slice(-2);
      const bad = lastTwo.filter((step) =>
        step.toolCalls.some((call) => call.invalid || malformed.has(call.toolCallId)),
      );
      if (bad.length === 2) {
        chain.moveOn("two malformed tool calls in a row");
        checkedUpTo = steps.length;
      }
      // The last step must be an answer, or the user would see tool calls and then silence.
      return steps.length === MAX_STEPS - 1 ? { toolChoice: "none" as const } : {};
    },
    onError: ({ error }) => console.error("Genie:", error),
  });

  const facts = (usage: { inputTokens?: number; outputTokens?: number }, toolCallCount: number): AnswerFacts => ({
    model: chain.answeredBy(),
    switched: chain.switched(),
    seconds: Math.round((Date.now() - startedAt) / 100) / 10,
    toolCalls: toolCallCount,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
  });
  return { result, facts, model: chain.answeredBy, close };
}
