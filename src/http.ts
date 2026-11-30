/**
 * HTTP (StreamableHTTPServerTransport) entry point.
 *
 * Run with: npm run dev:http
 *
 * Starts an express server on port 3000 (or process.env.PORT).
 * POST /mcp is the MCP endpoint, wire it into any host that supports
 * streamable HTTP transports (Claude Desktop, Cursor, OpenCode).
 *
 * GET /health returns a basic liveness check.
 *
 * Stateless mode: every POST gets a fresh server + transport, so requests
 * can hit any instance behind a load balancer. Put nginx in front, add
 * auth and rate limiting before exposing it publicly.
 */
import express from "express";
import { pathToFileURL } from "node:url";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createServer } from "./server.js";

export const app = express();
app.use(express.json({ limit: "1mb" }));

// ─── MCP endpoint ───────────────────────────────────────────────────────────

app.post("/mcp", async (req, res) => {
  const server = createServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on("close", () => {
    transport.close();
    server.close();
  });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (err) {
    console.error("MCP request failed:", err);
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: "2.0",
        error: { code: -32603, message: "Internal server error" },
        id: null,
      });
    }
  }
});

// Stateless mode has no server-initiated stream or session to delete.
app.all("/mcp", (_req, res) => {
  res.status(405).set("Allow", "POST").json({
    jsonrpc: "2.0",
    error: { code: -32000, message: "Method not allowed." },
    id: null,
  });
});

// ─── Health check ───────────────────────────────────────────────────────────

app.get("/health", (_req, res) => {
  res.json({
    status: "ok",
    name: "mcp-typescript-starter",
    version: "0.1.0",
    transport: "streamable-http",
  });
});

// ─── Start (only when run directly, so tests can import `app`) ──────────────

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const PORT = parseInt(process.env.PORT ?? "3000", 10);
  app.listen(PORT, () => {
    console.error(`✅ MCP server listening on http://localhost:${PORT}`);
    console.error(`   POST /mcp — MCP streamable HTTP transport`);
    console.error(`   GET  /health — health check`);
  });
}
