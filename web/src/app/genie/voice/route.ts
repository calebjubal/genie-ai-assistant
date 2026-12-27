/**
 * Turns a recording into text (bonus: voice). It only writes down: the text goes back to the page,
 * where the user sees it, and then takes the same way as a typed message, with the same rules.
 * The recording is not kept.
 */
import { fromAnotherSite, loggedIn, refuse } from "@/genie/door";
import { hear } from "@/genie/hear";
import { callApi } from "@/mcp/api";

export const maxDuration = 30;

/** 30 seconds as the page sends them, 16,000 samples a second with two bytes each. The page stops earlier. */
const LARGEST = 30 * 16_000 * 2 + 44;

export async function POST(request: Request): Promise<Response> {
  if (fromAnotherSite(request)) return refuse(403, "UNAUTHORIZED", "This request came from another site.");
  const caller = loggedIn(request);
  if (!caller) return refuse(401, "UNAUTHORIZED", "Start a chat before you talk to Genie.");
  if (!process.env.GROQ_API_KEY)
    return refuse(503, "NO_MODEL", "Genie cannot hear yet: it has no Groq key. You can type instead.");
  if (Number(request.headers.get("content-length")) > LARGEST)
    return refuse(413, "INVALID_INPUT", "That was too long. Say it in shorter pieces.");
  const recording = await request.arrayBuffer();
  if (recording.byteLength > LARGEST || Buffer.from(recording.slice(0, 4)).toString("latin1") !== "RIFF")
    return refuse(422, "INVALID_INPUT", "Send a WAV recording of up to 30 seconds.");

  // Checks the login as well, so nobody uses up the speech service from outside.
  const counted = await callApi(caller, { method: "POST", path: "/api/chat/recordings" });
  if (!counted.ok)
    return refuse(
      { UNAUTHORIZED: 401, RATE_LIMITED: 429 }[counted.error.code] ?? 502,
      counted.error.code,
      counted.error.message,
    );
  try {
    return Response.json({ text: await hear(recording) }, { headers: { "cache-control": "no-store" } });
  } catch {
    return refuse(502, "NO_MODEL", "Genie cannot hear you right now. You can type instead.");
  }
}
