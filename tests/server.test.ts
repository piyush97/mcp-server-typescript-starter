import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createServer } from "../src/server.js";
import { app } from "../src/http.js";

async function connect() {
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0.0.0" });
  await Promise.all([createServer().connect(serverT), client.connect(clientT)]);
  return client;
}

const text = (r: any) => r.content[0].text as string;

describe("createServer (stdio + http share this)", () => {
  it("exposes 3 tools, 2 resources, 1 prompt", async () => {
    const c = await connect();
    expect((await c.listTools()).tools.map((t) => t.name).sort()).toEqual([
      "fetch_url",
      "json_to_interface",
      "query_sqlite",
    ]);
    expect((await c.listResources()).resources).toHaveLength(2);
    expect((await c.listPrompts()).prompts.map((p) => p.name)).toEqual(["review-pr"]);
  });

  it("every listed resource can be read by its URI", async () => {
    const c = await connect();
    for (const { uri } of (await c.listResources()).resources) {
      const r = await c.readResource({ uri });
      expect(r.contents[0].text, uri).toBeTruthy();
    }
  });

  it("json_to_interface returns types and rejects bad JSON", async () => {
    const c = await connect();
    const ok = await c.callTool({ name: "json_to_interface", arguments: { json: '{"a":1}' } });
    expect(text(ok)).toContain("interface Root");
    const bad = await c.callTool({ name: "json_to_interface", arguments: { json: "{" } });
    expect(bad.isError).toBe(true);
  });

  it("query_sqlite keeps semicolons inside seed string literals", async () => {
    const c = await connect();
    const r = await c.callTool({
      name: "query_sqlite",
      arguments: {
        seedData: "CREATE TABLE t(v TEXT); INSERT INTO t VALUES ('a;b');",
        query: "SELECT v FROM t",
      },
    });
    expect(r.isError).toBeFalsy();
    expect(JSON.parse(text(r))).toEqual([{ v: "a;b" }]);
  });

  it("query_sqlite reports SQL errors", async () => {
    const c = await connect();
    const r = await c.callTool({ name: "query_sqlite", arguments: { query: "SELECT * FROM nope" } });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("SQL error");
  });

  it("query_sqlite sends progress notifications when a progress token is given", async () => {
    const c = await connect();
    const seen: number[] = [];
    await c.callTool({ name: "query_sqlite", arguments: { query: "SELECT 1 AS x" } }, undefined, {
      onprogress: (p) => seen.push(p.progress),
    });
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.at(-1)).toBe(1);
  });

  it("fetch_url refuses private and loopback addresses", async () => {
    const c = await connect();
    for (const url of ["http://127.0.0.1/", "http://localhost:1/", "http://169.254.169.254/", "http://[::1]/", "http://[::ffff:127.0.0.1]/"]) {
      const r = await c.callTool({ name: "fetch_url", arguments: { url } });
      expect(r.isError, url).toBe(true);
      expect(text(r), url).toMatch(/private|loopback|blocked/i);
    }
  });

  it("fetch_url rejects non-http schemes", async () => {
    const c = await connect();
    const r = await c.callTool({ name: "fetch_url", arguments: { url: "file:///etc/passwd" } });
    expect(r.isError).toBe(true);
  });
});

describe("HTTP transport", () => {
  let server: Server;
  let url: URL;

  beforeAll(async () => {
    server = app.listen(0);
    await new Promise((r) => server.once("listening", r));
    url = new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`);
  });
  afterAll(() => new Promise((r) => server.close(r)));

  it("serves more than one request per client", async () => {
    const client = new Client({ name: "http-test", version: "0.0.0" });
    await client.connect(new StreamableHTTPClientTransport(url));
    expect((await client.listTools()).tools).toHaveLength(3);
    expect((await client.listPrompts()).prompts).toHaveLength(1);
    await client.close();
  });

  it("GET /health is ok", async () => {
    const r = await fetch(new URL("/health", url));
    expect((await r.json()).status).toBe("ok");
  });
});
