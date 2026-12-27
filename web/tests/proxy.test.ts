import { NextRequest } from "next/server";
import { afterEach, expect, test, vi } from "vitest";
import { proxy } from "@/proxy";

afterEach(() => vi.unstubAllEnvs());
/** Next.js carries the changed request headers on the response, under this prefix. */
const forwarded = (response: Response, name: string) => response.headers.get(`x-middleware-request-${name}`);

test("passes the path and query on to the Commerce API", () => {
  vi.stubEnv("COMMERCE_API_URL", "https://api.example");
  const response = proxy(new NextRequest("https://web.example/api/restaurants?query=dosa&limit=3"));
  expect(response.headers.get("x-middleware-rewrite")).toBe("https://api.example/api/restaurants?query=dosa&limit=3");
});

test("adds the visitor's address and replaces anything the visitor made up", () => {
  vi.stubEnv("PROXY_SECRET", "the-shared-secret");
  const response = proxy(
    new NextRequest("https://web.example/api/cart", {
      headers: {
        authorization: "Bearer t",
        "x-real-ip": "203.0.113.7",
        "x-twiggy-client-ip": "1.1.1.1",
        "x-twiggy-proxy-secret": "guess",
        "x-twiggy-channel": "genie",
      },
    }),
  );
  expect(forwarded(response, "authorization")).toBe("Bearer t");
  expect(forwarded(response, "x-twiggy-client-ip")).toBe("203.0.113.7");
  expect(forwarded(response, "x-twiggy-proxy-secret")).toBe("the-shared-secret");
  expect(forwarded(response, "x-twiggy-channel")).toBeNull();
});

test("a deployment without the API address fails instead of calling localhost", () => {
  vi.stubEnv("VERCEL", "1");
  vi.stubEnv("COMMERCE_API_URL", "");
  expect(() => proxy(new NextRequest("https://web.example/api/cart"))).toThrow("COMMERCE_API_URL");
});
