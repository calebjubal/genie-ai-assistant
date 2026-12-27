/**
 * Genie's chat endpoint. Why not under /api: everything there is passed on to the Commerce API.
 *
 * The browser sends only the new message. The conversation comes from the database, because the
 * decision whether an order may be placed depends on what Genie really showed before.
 */
import { consumeStream, createUIMessageStream, createUIMessageStreamResponse, toUIMessageStream } from "ai";
import { after } from "next/server";
import { z } from "zod";
import { prepareTurn, runTurn } from "@/genie/agent";
import { fromAnotherSite, loggedIn, refuse } from "@/genie/door";
import { canSpeak, speakTurn, type Sound } from "@/genie/live";
import { choices, modelsFor } from "@/genie/models";
import type { AnswerFacts, GenieMessage } from "@/genie/types";
import { callApi } from "@/mcp/api";

export const maxDuration = 120;

const Body = z.object({
  conversation_id: z.uuid(),
  text: z.string().trim().min(1).max(1000),
  provider: z.string().max(20).optional(),
  spoken: z.boolean().optional(),
});
const STATUS: Record<string, number> = { UNAUTHORIZED: 401, RATE_LIMITED: 429, INVALID_INPUT: 422 };

const NOT_ANSWERING =
  "Genie's model is not answering right now. Nothing was ordered without your yes. Try again in a minute, or pick " +
  "another model.";

/** Which models can answer, for the menu in the chat. */
export function GET(): Response {
  return Response.json({ models: choices() }, { headers: { "cache-control": "no-store" } });
}

export async function POST(request: Request): Promise<Response> {
  if (fromAnotherSite(request)) return refuse(403, "UNAUTHORIZED", "This request came from another site.");
  const caller = loggedIn(request);
  if (!caller) return refuse(401, "UNAUTHORIZED", "Log in to talk to Genie.");
  const body = Body.safeParse(await request.json().catch(() => null));
  if (!body.success) return refuse(422, "INVALID_INPUT", "Send a message of up to 1,000 characters.");
  const { conversation_id, text, provider, spoken } = body.data;
  const models = modelsFor(provider);
  if (models.length === 0)
    return refuse(503, "NO_MODEL", "Genie has no LLM key yet. Add one to web/.env, as described in the README.");

  // Saved first. This also limits how often a user can write, and notes any allergy they mention.
  const saved = await callApi(caller, { method: "POST", path: "/api/chat/messages", body: { conversation_id, text } });
  if (!saved.ok) return refuse(STATUS[saved.error.code] ?? 502, saved.error.code, saved.error.message);

  try {
    const history = saved.data.history as GenieMessage[];
    const turn = { caller, history, text, models, spoken, unclearAllergy: saved.data.unclear_allergy === true };
    const prepared = await prepareTurn(turn);
    let answeredBy = "";
    const stream = createUIMessageStream<GenieMessage & { parts: { type: "data-voice"; data: Sound }[] }>({
      execute: async ({ writer }) => {
        if (spoken && canSpeak(provider)) {
          let begun = false;
          try {
            await speakTurn({
              history,
              text,
              turn: prepared,
              write: (chunk) => {
                begun = true;
                writer.write(chunk as never);
              },
            });
            answeredBy = "google/live";
            return;
          } catch (error) {
            console.warn("Genie's voice failed:", error instanceof Error ? error.message : error);
            // Once a tool has run, starting over could add a dish twice.
            if (begun) throw error;
          }
        }
        const { result, facts, model } = await runTurn(turn, prepared);
        let toolCalls = 0;
        writer.merge(
          toUIMessageStream<never, GenieMessage>({
            stream: result.stream as never,
            sendReasoning: false,
            onError: () => NOT_ANSWERING,
            messageMetadata: ({ part }) => {
              if (part.type === "tool-call") toolCalls += 1;
              answeredBy = model();
              return part.type === "finish" ? facts(part.totalUsage, toolCalls) : undefined;
            },
          }) as never,
        );
      },
      onError: () => NOT_ANSWERING,
      // The response ends only after this, so a quick "yes" always finds the preview it answers.
      onEnd: async ({ responseMessage }) => {
        await prepared.close();
        if (responseMessage.parts.length === 0) return;
        const reply = {
          conversation_id,
          model: (responseMessage.metadata as AnswerFacts | undefined)?.model ?? answeredBy,
          parts: responseMessage.parts,
        };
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
