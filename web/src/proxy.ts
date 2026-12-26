/**
 * Passes every /api request on to the Commerce API.
 *
 * Why: the API is a separate deployment, but the test contract expects
 * /api/eval/token and /mcp under one address. It also keeps the login cookie on
 * our own domain, so the browser needs no cross-site permissions.
 */
import { NextResponse, type NextRequest } from "next/server";
import { commerceUrl, vouchFor } from "./commerce";

export function proxy(request: NextRequest): NextResponse {
  const headers = new Headers(request.headers);
  // All three of our own headers are always replaced, so a visitor cannot send them.
  for (const [name, value] of Object.entries(vouchFor(request))) headers.set(name, value);
  headers.delete("x-twiggy-channel");
  const { pathname, search } = request.nextUrl;
  return NextResponse.rewrite(commerceUrl(pathname + search), { request: { headers } });
}

export const config = { matcher: "/api/:path*" };
