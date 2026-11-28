// Streamable HTTP for hosted agents, including initialize-era clients.
// No server-side MCP session or standalone SSE stream is allocated.

import { handleMcpRequest } from "@/lib/mcp/streamable-http";

export const dynamic = "force-dynamic";

export {
  handleMcpRequest as GET,
  handleMcpRequest as POST,
  handleMcpRequest as DELETE,
};
