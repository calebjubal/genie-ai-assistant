/**
 * The Twiggy MCP server (M3), built on the official TypeScript SDK.
 *
 * Why nothing is kept between requests: Vercel may answer each request on another
 * machine. The user is in the token, and the cart and confirmations are in the database.
 */
import {
  createMcpHandler,
  fromJsonSchema,
  McpServer,
  type CallToolResult,
  type JsonSchemaType,
} from "@modelcontextprotocol/server";
import { callApi, callerOf, isRejected, type Caller, type Refusal } from "./api";
import schemas from "./schemas.json";
import { instructions, sortInputs, tools, type ToolName } from "./tools";

const toolNames = Object.keys(tools) as ToolName[];
const typed = Object.fromEntries(
  toolNames.map((name) => [
    name,
    {
      inputSchema: fromJsonSchema<Record<string, unknown>>(schemas[name].input as JsonSchemaType),
      outputSchema: fromJsonSchema<Record<string, unknown>>(schemas[name].output as JsonSchemaType),
    },
  ]),
);

/**
 * Why `isError`: it is how MCP tells a model that the tool did not do it, while the text
 * says why and what to do next. Older clients check structured content against the
 * success schema even then, so a refusal is sent as text only.
 */
function refused(error: Refusal): CallToolResult {
  return { isError: true, content: [{ type: "text", text: JSON.stringify({ error }) }] };
}

async function run(caller: Caller, name: ToolName, args: Record<string, unknown>): Promise<CallToolResult> {
  const { known, unsafe } = sortInputs(name, args);
  if (unsafe.length > 0) {
    return refused({
      code: "INVALID_INPUT",
      message: `${name} has no input called ${unsafe.join(" or ")}. Nothing was done, so that no safety wish is lost.`,
      next_step:
        "The user's own diet and allergens always apply. Pass allergies mentioned in chat as avoid_allergens to " +
        "search_restaurants or add_to_cart.",
    });
  }
  const answer = await callApi(caller, tools[name].call(known));
  if (!answer.ok) return refused(answer.error);
  return { content: [{ type: "text", text: JSON.stringify(answer.data) }], structuredContent: answer.data };
}

function buildServer(caller: Caller): McpServer {
  const server = new McpServer({ name: "twiggy", title: "Twiggy food delivery", version: "1.0.0" }, { instructions });
  for (const name of toolNames) {
    const { title, description, hints } = tools[name];
    const annotations = { title, ...hints, openWorldHint: false };
    server.registerTool(name, { title, description, annotations, ...typed[name]! }, (args) => run(caller, name, args));
  }
  return server;
}

function unauthorized(message: string): Response {
  return Response.json(
    { jsonrpc: "2.0", id: null, error: { code: -32001, message } },
    { status: 401, headers: { "www-authenticate": 'Bearer realm="twiggy"', "cache-control": "no-store" } },
  );
}

/**
 * Answers one MCP request for a caller who is already known.
 *
 * Why it is separate: Genie runs in this same app and calls it directly, as a real MCP
 * client but without the network. The caller is an argument and never a header, so
 * nobody outside can claim to be Genie.
 */
export function serveMcp(request: Request, caller: Caller): Promise<Response> {
  return createMcpHandler(() => buildServer(caller)).fetch(request);
}

export async function handleMcp(request: Request): Promise<Response> {
  const caller = callerOf(request);
  if (!caller) {
    return unauthorized(
      "Send an Authorization header with your token: Bearer <token>. POST /api/eval/token creates one for testing.",
    );
  }
  // Why both at once: checking first would make every call slower. It is safe, because the
  // API checks the token again for each tool and does nothing for one that is not valid.
  const [rejected, response] = await Promise.all([isRejected(caller), serveMcp(request, caller)]);
  return rejected ? unauthorized("This token is not valid. It may have expired or been disconnected.") : response;
}
