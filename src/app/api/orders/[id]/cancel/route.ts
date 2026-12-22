import { cancelOrder } from "@/domain/orders";
import { userRoute } from "@/http/route";

export const POST = userRoute({}, (ctx, _data, { id }) => cancelOrder(ctx, id!));
