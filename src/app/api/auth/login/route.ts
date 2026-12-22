import { loginInput } from "@/domain/inputs";
import { withinLimit } from "@/domain/ratelimit";
import { refuse } from "@/domain/result";
import { issueToken, logIn } from "@/domain/users";
import { publicRoute, respond, sessionCookie } from "@/http/route";

export const POST = publicRoute({ input: loginInput, perMinute: { name: "login", limit: 20 } }, async (db, { email, password }) => {
  // Why: also limited per account, so guessing from many addresses does not help.
  if (!(await withinLimit(db, `login-email:${email}`, 10, new Date()))) {
    return respond(refuse("RATE_LIMITED", "Too many attempts for this account.", "Wait a minute and try again."));
  }
  const result = await logIn(db, email, password);
  if (!result.ok) return respond(result);
  const { token, expiresAt } = await issueToken(db, result.data.userId, "web", new Date());
  return Response.json({ ok: true }, { headers: { "Set-Cookie": sessionCookie(token, expiresAt) } });
});
