import { searchRestaurants } from "@/domain/catalogue";
import { searchInput } from "@/domain/inputs";
import { userRoute } from "@/http/route";

export const GET = userRoute({ input: searchInput }, (ctx, filters) => searchRestaurants(ctx, filters));
