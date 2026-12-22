import { revokeToken } from "@/domain/users";
import { publicRoute, sessionCookie, sessionToken } from "@/http/route";

export const POST = publicRoute({}, async (db, _data, request) => {
  // Revoked on the server too, so a copied cookie stops working.
  const token = sessionToken(request);
  if (token) await revokeToken(db, token, new Date());
  return Response.json({ ok: true }, { headers: { "Set-Cookie": sessionCookie("", new Date(0)) } });
});
