/** The MCP server's address, for every assistant from outside (M3). The server itself is in src/mcp. */
import { handleMcp } from "@/mcp/server";

export const maxDuration = 60;
export { handleMcp as GET, handleMcp as POST, handleMcp as DELETE };
