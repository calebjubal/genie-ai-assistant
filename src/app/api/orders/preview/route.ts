import { previewOrder } from "@/domain/checkout";
import { previewInput } from "@/domain/inputs";
import { userRoute } from "@/http/route";

export const POST = userRoute({ input: previewInput }, (ctx, options) => previewOrder(ctx, options));
