import { addToCart, updateCartItem } from "@/domain/cart";
import { addInput, updateInput } from "@/domain/inputs";
import { userRoute } from "@/http/route";

export const POST = userRoute({ input: addInput }, (ctx, item) => addToCart(ctx, item));
export const PATCH = userRoute({ input: updateInput }, (ctx, item) => updateCartItem(ctx, item));
