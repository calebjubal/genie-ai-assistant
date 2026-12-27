/**
 * Opens a room on LiveKit where the page and Genie's voice agent meet (bonus: voice).
 *
 * The page gets a pass for one new room and for a microphone, and nothing else. It says nothing about
 * who the user is: the agent only hears and speaks, and the order goes through /genie as always (M1, M3).
 */
import { AccessToken, RoomAgentDispatch, RoomConfiguration, TrackSource } from "livekit-server-sdk";
import { fromAnotherSite, loggedIn, refuse } from "@/genie/door";
import { callApi } from "@/mcp/api";

/** Two names, so that the agent on a laptop never answers the visitors of the live site. */
const agentName = () =>
  process.env.LIVEKIT_AGENT_NAME || (process.env.NODE_ENV === "production" ? "genie-voice" : "genie-voice-dev");

export async function POST(request: Request): Promise<Response> {
  if (fromAnotherSite(request)) return refuse(403, "UNAUTHORIZED", "This request came from another site.");
  const caller = loggedIn(request);
  if (!caller) return refuse(401, "UNAUTHORIZED", "Start a chat before you talk to Genie.");
  const { LIVEKIT_URL: url, LIVEKIT_API_KEY: key, LIVEKIT_API_SECRET: secret } = process.env;
  // Not an error for the user: the page then hears and speaks without LiveKit.
  if (!url || !key || !secret) return refuse(503, "NO_MODEL", "LiveKit is not set up.");

  // Checks the login as well, and limits how many rooms one user can open.
  const counted = await callApi(caller, { method: "POST", path: "/api/chat/recordings" });
  if (!counted.ok)
    return refuse(
      { UNAUTHORIZED: 401, RATE_LIMITED: 429 }[counted.error.code] ?? 502,
      counted.error.code,
      counted.error.message,
    );

  const room = `genie-${crypto.randomUUID()}`;
  // The pass is only for coming in. Whoever is inside stays when it runs out.
  const pass = new AccessToken(key, secret, { identity: `guest-${crypto.randomUUID()}`, ttl: "2m" });
  pass.addGrant({
    roomJoin: true,
    room,
    canPublish: true,
    canPublishSources: [TrackSource.MICROPHONE],
    canPublishData: true,
    canSubscribe: true,
  });
  pass.roomConfig = new RoomConfiguration({
    emptyTimeout: 30,
    departureTimeout: 5,
    maxParticipants: 2,
    agents: [new RoomAgentDispatch({ agentName: agentName() })],
  });
  return Response.json({ url, token: await pass.toJwt() }, { headers: { "cache-control": "no-store" } });
}
