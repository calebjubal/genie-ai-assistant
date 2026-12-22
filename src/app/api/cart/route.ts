import { clearCart, viewCart } from "@/domain/cart";
import { userRoute } from "@/http/route";

export const GET = userRoute({}, (ctx) => viewCart(ctx));
export const DELETE = userRoute({}, (ctx) => clearCart(ctx));
