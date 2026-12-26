/**
 * Passes every /api request on to the Commerce API.
 *
 * Why: the API is a separate deployment, but the test contract expects
 * /api/eval/token and /mcp under one address. It also keeps the login cookie on
 * our own domain, so the browser needs no cross-site permissions.
 */
import { NextResponse, type NextRequest } from "next/server";
import { commerceUrl } from "./commerce";

export function proxy(request: NextRequest): NextResponse {
  const headers = new Headers(request.headers);
  // Why: behind this app, every visitor would seem to come from one address and
  // share one rate limit. The secret proves that these headers come from us. All
  // three are always overwritten, so a visitor cannot send their own.
  headers.set("x-twiggy-proxy-secret", process.env.PROXY_SECRET ?? "");
  headers.set("x-twiggy-client-ip", request.headers.get("x-real-ip") ?? "");
  headers.delete("x-twiggy-channel");
  const { pathname, search } = request.nextUrl;
  return NextResponse.rewrite(commerceUrl(pathname + search), { request: { headers } });
}

export const config = { matcher: "/api/:path*" };
