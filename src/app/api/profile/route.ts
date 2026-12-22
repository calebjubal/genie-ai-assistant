import { profilePatchInput } from "@/domain/inputs";
import { refuse } from "@/domain/result";
import { getProfile, updateProfile } from "@/domain/users";
import { userRoute } from "@/http/route";

export const GET = userRoute({}, (ctx) => getProfile(ctx));

export const PATCH = userRoute({ input: profilePatchInput }, async (ctx, patch) =>
  // Why (M5): an assistant's token must not be able to switch off its own guardrails.
  ctx.via === "web" ? updateProfile(ctx, patch) : refuse("UNAUTHORIZED", "The profile can only be changed on the Twiggy website."));
