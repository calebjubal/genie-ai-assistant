import { getMenu } from "@/domain/catalogue";
import { userRoute } from "@/http/route";

export const GET = userRoute({}, (ctx, _data, { id }) => getMenu(ctx, id!));
