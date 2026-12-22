import { commerceUrl } from "@/commerce";

// The API address is read when the page is opened, not when it is built.
export const dynamic = "force-dynamic";

/** Placeholder. The Genie chat replaces this page in the next stage. */
export default function Home() {
  return (
    <main>
      <h1>Twiggy Genie</h1>
      <p>Order food from any AI assistant. Connect it to <code>/mcp</code> on this address, with a token as the bearer token.</p>
      <p>The chat on this page is not built yet.</p>
      <p><a href={commerceUrl("/docs").href}>Get a token and try the Commerce API</a></p>
    </main>
  );
}
