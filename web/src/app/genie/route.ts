/**
 * Genie's chat endpoint. Why not under /api: everything there is passed on to the Commerce API.
 *
 * The browser sends only the new message. The conversation comes from the database, because the
 * decision whether an order may be placed depends on what Genie really showed before.
 */
import { consumeStream, createUIMessageStreamResponse, toUIMessageStream } from "ai";
import { after } from "next/server";
import { z } from "zod";
import { vouchFor } from "@/commerce";
import { runTurn } from "@/genie/agent";
import { choices, modelsFor } from "@/genie/models";
import type { GenieMessage } from "@/genie/types";
import { callApi, type Caller } from "@/mcp/api";

export const maxDuration = 120;

const SESSION = "twiggy_session";
const Body = z.object({ conversation_id: z.uuid(), text: z.string().trim().min(1).max(1000), provider: z.string().max(20).optional() });
const STATUS: Record<string, number> = { UNAUTHORIZED: 401, RATE_LIMITED: 429, INVALID_INPUT: 422 };

const refuse = (status: number, code: string, message: string) =>
  Response.json({ error: { code, message } }, { status, headers: { "cache-control": "no-store" } });

function loggedIn(request: Request): Caller | null {
  const session = /(?:^|;\s*)twiggy_session=([\w-]+)/.exec(request.headers.get("cookie") ?? "")?.[1];
  if (!session) return null;
  // Only our own cookie is passed on. The channel makes the audit log say "genie".
  return { headers: { cookie: `${SESSION}=${session}`, ...vouchFor(request), "x-twiggy-channel": "genie" } };
}

/** Which models can answer, for the menu in the chat. */
export function GET(): Response {
  return Response.json({ models: choices() }, { headers: { "cache-control": "no-store" } });
}

export async function POST(request: Request): Promise<Response> {
  // Why (M1): browsers attach the login cookie to requests that other sites start.
  const origin = request.headers.get("origin");
  const host = request.headers.get("host");
  if (origin && origin !== `https://${host}` && origin !== `http://${host}`) return refuse(403, "UNAUTHORIZED", "This request came from another site.");
  const caller = loggedIn(request);
  if (!caller) return refuse(401, "UNAUTHORIZED", "Log in to talk to Genie.");
  const body = Body.safeParse(await request.json().catch(() => null));
  if (!body.success) return refuse(422, "INVALID_INPUT", "Send a message of up to 1,000 characters.");
  const { conversation_id, text, provider } = body.data;
  const models = modelsFor(provider);
  if (models.length === 0) return refuse(503, "NO_MODEL", "Genie has no LLM key yet. Add one to web/.env, as described in the README.");

  // Saved first. This also limits how often a user can write, and notes any allergy they mention.
  const saved = await callApi(caller, { method: "POST", path: "/api/chat/messages", body: { conversation_id, text } });
  if (!saved.ok) return refuse(STATUS[saved.error.code] ?? 502, saved.error.code, saved.error.message);

  try {
    const history = saved.data.history as GenieMessage[];
    const { result, facts, model, close } = await runTurn({ caller, history, text, models });
    let toolCalls = 0;
    const stream = toUIMessageStream<never, GenieMessage>({
      stream: result.stream as never,
      sendReasoning: false,
      onError: () => "Genie's model is not answering right now. Nothing was ordered without your yes. Try again in a minute, or pick another model.",
      messageMetadata: ({ part }) => {
        if (part.type === "tool-call") toolCalls += 1;
        return part.type === "finish" ? facts(part.totalUsage, toolCalls) : undefined;
      },
      // The response ends only after this, so a quick "yes" always finds the preview it answers.
      onEnd: async ({ responseMessage }) => {
        await close();
        if (responseMessage.parts.length === 0) return;
        const reply = { conversation_id, model: model(), parts: responseMessage.parts };
        const kept = await callApi(caller, { method: "POST", path: "/api/chat/replies", body: reply });
        if (!kept.ok) console.error("Genie's reply was not saved:", kept.error.message);
      },
    });
    return createUIMessageStreamResponse({
      stream,
      headers: { "cache-control": "no-store" },
      // Why: if the user closes the page, the answer is still finished and saved.
      consumeSseStream: ({ stream: copy }) => after(consumeStream({ stream: copy })),
    });
  } catch (error) {
    console.error("Genie could not start:", error);
    return refuse(502, "INTERNAL", "Genie could not reach Twiggy. Try again in a moment.");
  }
}
