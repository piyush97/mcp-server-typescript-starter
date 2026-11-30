import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer } from "./server.js";

async function main() {
  await createServer().connect(new StdioServerTransport());

  // stderr is for logs; stdout is the JSON-RPC channel
  console.error("✅ 3 tools, 2 resources, 1 prompt ready");
  console.error("   stdio transport — wire into Claude Desktop or Cursor");
}

main().catch((err) => {
  console.error("Server failed to start:", err);
  process.exit(1);
});
