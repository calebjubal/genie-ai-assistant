import { readAudit } from "@/domain/audit";
import { ok } from "@/domain/result";
import { userRoute } from "@/http/route";

/** The user's own trail of allowed and refused actions, and whether it is intact. */
export const GET = userRoute({}, async (ctx) => ok(await readAudit(ctx.db, ctx.userId)));
