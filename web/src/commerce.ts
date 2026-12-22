/** Where the Commerce API runs. The web app holds no data and no rules of its own. */
export function commerceUrl(path: string): URL {
  const base = process.env.COMMERCE_API_URL;
  if (!base && process.env.VERCEL) {
    throw new Error("COMMERCE_API_URL is not set. It is the address of the commerce-api deployment.");
  }
  return new URL(path, base || "http://localhost:8000");
}

/**
 * What this app may tell the Commerce API about a request.
 *
 * Why: behind this app, every visitor would seem to come from one address and
 * share one rate limit. The secret proves that these headers come from us. It
 * grants nothing else: who the user is depends only on their own token.
 */
export function vouchFor(request: Request): Record<string, string> {
  return {
    "x-twiggy-proxy-secret": process.env.PROXY_SECRET ?? "",
    "x-twiggy-client-ip": request.headers.get("x-real-ip") ?? "",
  };
}
