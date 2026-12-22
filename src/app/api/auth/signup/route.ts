import { signupInput } from "@/domain/inputs";
import { issueToken, signUp } from "@/domain/users";
import { publicRoute, respond, sessionCookie } from "@/http/route";

export const POST = publicRoute({ input: signupInput, perMinute: { name: "signup", limit: 10 } }, async (db, data) => {
  const result = await signUp(db, data);
  if (!result.ok) return respond(result);
  const { token, expiresAt } = await issueToken(db, result.data.userId, "web", new Date());
  return Response.json({ ok: true }, { status: 201, headers: { "Set-Cookie": sessionCookie(token, expiresAt) } });
});
