/**
 * Test contract from the brief: a fresh user for a given profile.
 * The path, the field names and the {"token"} reply must not change.
 */
import { evalProfileInput } from "@/domain/inputs";
import { createUser, issueToken } from "@/domain/users";
import { publicRoute } from "@/http/route";

// Why: this route needs no login, so on a public site it needs a limit.
const limit = Number(process.env.EVAL_TOKENS_PER_MINUTE) || 60;

export const POST = publicRoute({ input: evalProfileInput, perMinute: { name: "eval-token", limit } }, async (db, profile) => {
  // Always a new user. It can never return a token for an existing account.
  const userId = await createUser(db, { ...profile, name: "Eval user" });
  const { token } = await issueToken(db, userId!, "eval", new Date());
  return Response.json({ token });
});
