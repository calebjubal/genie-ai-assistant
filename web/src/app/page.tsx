import { commerceUrl } from "@/commerce";

// The API address is read when the page is opened, not when it is built.
export const dynamic = "force-dynamic";

/** Placeholder. The Genie chat replaces this page in the next stage. */
export default function Home() {
  return (
    <main>
      <h1>Twiggy Genie</h1>
      <p>The chat and the MCP server are not built yet. The Commerce API is.</p>
      <p><a href={commerceUrl("/docs").href}>Try the Commerce API</a></p>
    </main>
  );
}
