import { ok, refuse } from "@/domain/result";
import { issueToken, revokeAssistants } from "@/domain/users";
import { userRoute } from "@/http/route";

export const POST = userRoute({}, async (ctx) => {
  // A token that could create tokens would outlive being revoked.
  if (ctx.via !== "web") return refuse("UNAUTHORIZED", "Tokens can only be created on the Twiggy website.");
  const { token, expiresAt } = await issueToken(ctx.db, ctx.userId, "mcp", ctx.now());
  return ok({ token, expires_at: expiresAt.toISOString() });
});

/** Disconnects every assistant at once. */
export const DELETE = userRoute({}, (ctx) => revokeAssistants(ctx));
