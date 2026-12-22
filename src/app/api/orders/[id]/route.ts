import { trackOrder } from "@/domain/orders";
import { userRoute } from "@/http/route";

export const GET = userRoute({}, (ctx, _data, { id }) => trackOrder(ctx, id!));
