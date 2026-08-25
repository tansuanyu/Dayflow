import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { createDayflowMcpServer } from "../server/mcp/server";

const handle = serveStdio(() => createDayflowMcpServer());

async function shutdown() {
  await handle.close();
  process.exit(0);
}

process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());
console.error("Dayflow MCP 已通过 stdio 启动");
