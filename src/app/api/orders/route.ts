import { placeOrder } from "@/domain/checkout";
import { placeInput } from "@/domain/inputs";
import { listOrders } from "@/domain/orders";
import { userRoute } from "@/http/route";

export const GET = userRoute({}, (ctx) => listOrders(ctx));
export const POST = userRoute({ input: placeInput }, (ctx, { confirmation_id }) => placeOrder(ctx, confirmation_id));
