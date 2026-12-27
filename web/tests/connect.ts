import { Client, StreamableHTTPClientTransport, type FetchLike } from "@modelcontextprotocol/client";

type Era = "legacy" | "auto";
export type Answer = { refused: boolean; code?: string; data: any; text: string };

/** Connects a real MCP client, and turns each result into something easy to check. */
export async function connect(url: string, token: string, options: { era?: Era; fetch?: FetchLike } = {}) {
  const client = new Client(
    { name: "twiggy-tests", version: "1.0.0" },
    { versionNegotiation: { mode: options.era ?? "auto" } },
  );
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
      fetch: options.fetch,
    }),
  );
  async function call(name: string, args: Record<string, unknown> = {}): Promise<Answer> {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as { text: string }[]).map((part) => part.text).join("\n");
    let data: any = result.structuredContent;
    try {
      data ??= JSON.parse(text);
    } catch {
      // The SDK's own message about invalid input is plain text.
    }
    return { refused: result.isError === true, code: data?.error?.code, data, text };
  }
  return { client, call };
}
