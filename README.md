# MCP Server TypeScript Starter

[![CI](https://github.com/piyush97/mcp-server-typescript-starter/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/piyush97/mcp-server-typescript-starter/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)](tsconfig.json)
[![MCP](https://img.shields.io/badge/MCP-Server-6366f1)](https://modelcontextprotocol.io)

A production-grade [Model Context Protocol](https://modelcontextprotocol.io) server starter in TypeScript. Three tools, two resources, one prompt, streaming progress, Zod validation, and dual transport (stdio + HTTP).

**Write-up:** [Building an MCP Server in TypeScript: From Zero to Tool-Calling Agent in 90 Minutes](https://piyushmehta.com/blog/building-mcp-server-typescript)

## Quick start

```bash
# Clone
git clone https://github.com/piyush97/mcp-server-typescript-starter
cd mcp-server-typescript-starter

# Install dependencies
bun install

# Run (stdio — for Claude Desktop, Cursor, OpenCode)
bun run dev

# Or run HTTP (for hosted/sharable deployment)
bun run dev:http

# Node.js only (no Bun): npm install && npm run dev:node
# Production: npm run build && npm start   (or npm run start:http)
```

Requires Node.js 22.13+ (for the built-in `node:sqlite` used by `query_sqlite`).

## What you get

### 3 Tools

| Tool | What it does | LLM decides to call it? |
|------|-------------|------------------------|
| `json_to_interface` | Convert JSON → TypeScript types | Yes — based on user intent |
| `fetch_url` | Fetch and return page text (public hosts only) | Yes — when the LLM needs docs |
| `query_sqlite` | Run SQL against in-memory DB | Yes — for data exploration |

### 2 Resources

| Resource | URI | LLM always has access? |
|----------|-----|----------------------|
| project-readme | `project://readme` | Yes |
| git-context | `git://status` | Yes |

### 1 Prompt

| Prompt | Trigger | What happens |
|--------|---------|-------------|
| `review-pr` | User types `/review-pr` | Structured PR review with guidelines |

### Streaming progress

The `query_sqlite` tool sends `notifications/progress` back to the host whenever the request carries a `progressToken`, so hosts can show progress instead of a spinner.

### `fetch_url` safety

`fetch_url` refuses non-HTTP(S) URLs and any host that resolves to a loopback, private, link-local (cloud metadata), CGNAT, or multicast address. Redirects are re-checked at every hop, and the whole request has a 10 s budget. Set `FETCH_ALLOW_PRIVATE=1` to allow internal hosts on purpose, for example when developing against `localhost`.

## Wire it into your host

### Claude Desktop

Add to `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "typescript-starter": {
      "command": "bun",
      "args": ["run", "dev"],
      "cwd": "/absolute/path/to/mcp-server-typescript-starter"
    }
  }
}
```

### Cursor

Add to Cursor → Settings → MCP:

```json
{
  "mcpServers": {
    "typescript-starter": {
      "command": "bun",
      "args": ["/absolute/path/to/mcp-server-typescript-starter/src/index.ts"]
    }
  }
}
```

### OpenCode

```bash
opencode mcp add typescript-starter -- bun run dev
```

## Docker

The image runs the HTTP transport on port 3000 with a built-in health check.

```bash
docker build -t mcp-server-typescript-starter .
docker run --rm -p 3000:3000 mcp-server-typescript-starter
curl localhost:3000/health
```

The `git://status` resource reports "Not a git repository" inside the container, since the image has no git and no `.git`.

## Transport decision

| Transport | When | Tradeoff |
|-----------|------|----------|
| **stdio** (`bun run dev`) | Local dev, one user | Zero network, zero auth, zero ops |
| **HTTP** (`bun run dev:http`) | Hosted, multi-tenant | Auth needed, but shareable |

The HTTP transport runs in stateless mode: every `POST /mcp` gets a fresh server, so you can run several instances behind a load balancer. It has no auth built in; put it behind a reverse proxy that adds auth and rate limiting before exposing it.

Start with stdio. Move to HTTP the day someone other than you needs to install the server.

## Project structure

```
src/
  server.ts        — createServer(): 3 tools, 2 resources, 1 prompt
  index.ts         — stdio entry point
  http.ts          — HTTP entry point (stateless streamable HTTP, express)
  json-to-ts.ts    — JSON → TypeScript type inference engine
Dockerfile         — multi-stage image for the HTTP transport
tests/
  server.test.ts   — end-to-end tests with a real MCP client, both transports
  json-to-ts.test.ts — type inference, output is type-checked with tsc
```

## Dependencies

- `@modelcontextprotocol/sdk` — MCP protocol + transport
- `zod` — Runtime validation (your security boundary)
- `express` — HTTP transport only (not needed for stdio)
- `bun` — Optional dev runtime (`npm run dev:node` uses `tsx` on Node.js instead)

## Why this exists

Every MCP server I've shipped has the same bones: tools, resources, prompts, Zod schemas, and a transport decision. This repo is the template I wish I had when I started. Clone it, swap the tools for your own, and ship in 90 minutes.

---

Built by [Piyush Mehta](https://piyushmehta.com) · [@piyush97](https://github.com/piyush97)
