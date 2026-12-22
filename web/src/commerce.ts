/** Where the Commerce API runs. The web app holds no data and no rules of its own. */
export function commerceUrl(path: string): URL {
  const base = process.env.COMMERCE_API_URL;
  if (!base && process.env.VERCEL) {
    throw new Error("COMMERCE_API_URL is not set. It is the address of the commerce-api deployment.");
  }
  return new URL(path, base || "http://localhost:8000");
}
