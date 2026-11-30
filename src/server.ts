import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { readFile } from "node:fs/promises";
import { execSync } from "node:child_process";
import { lookup } from "node:dns/promises";
import { BlockList } from "node:net";
import { z } from "zod";
import { jsonToTypeScript } from "./json-to-ts.js";

// ─── SSRF guard for fetch_url ────────────────────────────────────────────────────
// Loopback, private, link-local (cloud metadata), CGNAT, multicast, reserved.
// Set FETCH_ALLOW_PRIVATE=1 to allow them (e.g. local dev against localhost).
// Limitation: DNS can change between this check and fetch (rebinding).

const blocked = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.168.0.0", 16], ["224.0.0.0", 3],
] as const) blocked.addSubnet(net, prefix, "ipv4");
for (const [net, prefix] of [
  ["::", 127], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8],
] as const) blocked.addSubnet(net, prefix, "ipv6");

async function assertPublicUrl(raw: string): Promise<URL> {
  const url = new URL(raw);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`blocked: only http and https URLs are allowed`);
  }
  if (process.env.FETCH_ALLOW_PRIVATE === "1") return url;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  for (const { address, family } of await lookup(host, { all: true })) {
    if (blocked.check(address, family === 6 ? "ipv6" : "ipv4")) {
      throw new Error(`blocked: ${url.hostname} resolves to a private or loopback address (${address})`);
    }
  }
  return url;
}

export function createServer(): McpServer {
  // ─── Server setup ───────────────────────────────────────────────────────────

  const server = new McpServer({
    name: "mcp-typescript-starter",
    version: "0.1.0",
  });

  // ─── Tool 1: JSON → TypeScript interface ────────────────────────────────────

  server.tool(
    "json_to_interface",
    "Convert a JSON object into a TypeScript type definition. Infers unions, nested objects, arrays, and optional fields. Useful for bootstrapping types from API responses.",
    {
      json: z
        .string()
        .describe("A JSON string to convert into TypeScript types"),
      interfaceName: z
        .string()
        .default("Root")
        .describe("Name of the top-level type or interface"),
    },
    async ({ json, interfaceName }) => {
      // Zod validates the shape. We parse inside the handler.
      let parsed: unknown;
      try {
        parsed = JSON.parse(json);
      } catch {
        return {
          content: [
            {
              type: "text",
              text: "Error: invalid JSON. Make sure your input is valid JSON.",
            },
          ],
          isError: true,
        };
      }

      const ts = jsonToTypeScript(parsed, interfaceName);
      return {
        content: [{ type: "text", text: ts }],
      };
    },
  );

  // ─── Tool 2: Fetch & summarize a URL ────────────────────────────────────────

  server.tool(
    "fetch_url",
    "Fetch a URL and return its text content. Useful for the LLM to read documentation pages or API responses.",
    {
      url: z
        .string()
        .url()
        .describe("The URL to fetch. Must be a valid HTTP or HTTPS URL."),
      maxLength: z
        .number()
        .int()
        .positive()
        .max(100_000)
        .default(5000)
        .describe("Maximum characters to return from the response body"),
    },
    async ({ url, maxLength }) => {
      try {
        // One 10s budget for all redirects and the body; every hop is re-checked
        const signal = AbortSignal.timeout(10_000);
        let target = await assertPublicUrl(url);
        let response: Response;
        for (let hops = 0; ; hops++) {
          response = await fetch(target, { signal, redirect: "manual" });
          const location = response.headers.get("location");
          if (response.status < 300 || response.status >= 400 || !location) break;
          if (hops === 5) throw new Error("too many redirects");
          target = await assertPublicUrl(new URL(location, target).href);
        }

        if (!response.ok) {
          return {
            content: [
              {
                type: "text",
                text: `HTTP ${response.status}: ${response.statusText}`,
              },
            ],
            isError: true,
          };
        }

        const text = await response.text();
        const truncated =
          text.length > maxLength
            ? text.slice(0, maxLength) + `\n\n... (truncated ${text.length - maxLength} chars)`
            : text;

        return {
          content: [
            {
              type: "text",
              text: truncated,
            },
          ],
        };
      } catch (err) {
        return {
          content: [
            {
              type: "text",
              text: `Fetch failed: ${err instanceof Error ? err.message : String(err)}`,
            },
          ],
          isError: true,
        };
      }
    },
  );

  // ─── Tool 3: Run a sqlite query (in-memory, with streaming progress) ────────

  // Import sqlite lazily so the server still starts without it
  let Database: any = null;
  async function getDatabase() {
    if (!Database) {
      // Dynamic import so sqlite isn't a hard dependency
      try {
        const mod = await import("node:sqlite");
        Database = mod.DatabaseSync;
      } catch {
        throw new Error(
          "sqlite support requires Node.js ≥ 22.5 with --experimental-sqlite",
        );
      }
    }
    return Database;
  }

  server.tool(
    "query_sqlite",
    "Run a SQL query against an in-memory SQLite database and return the results. The LLM can use this to explore data, join tables, and run aggregations. Streams progress during long queries.",
    {
      query: z.string().describe("A SQL SELECT query to execute"),
      seedData: z
        .string()
        .optional()
        .describe(
          "Optional SQL DDL/DML to run before the query (e.g. CREATE TABLE, INSERT INTO statements separated by semicolons)",
        ),
    },
    async ({ query, seedData }, extra) => {
      // Progress is only sent when the client asked for it with a progressToken
      const progressToken = extra._meta?.progressToken;
      const sendProgress = (progress: number, message: string) =>
        progressToken === undefined
          ? Promise.resolve()
          : extra.sendNotification({
              method: "notifications/progress",
              params: { progressToken, progress, total: 1, message },
            });

      let db: any;
      try {
        await sendProgress(0.1, "Connecting to database...");

        const SqliteDB = await getDatabase();
        db = new SqliteDB(":memory:");

        // exec() runs multiple statements and respects string literals
        if (seedData) {
          await sendProgress(0.3, "Seeding database...");
          db.exec(seedData);
        }

        await sendProgress(0.6, "Running query...");

        // Run the actual query
        const rows = db.prepare(query).all();

        await sendProgress(1, "Done");

        if (rows.length === 0) {
          return {
            content: [
              {
                type: "text",
                text: "Query returned 0 rows.",
              },
            ],
          };
        }

        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(rows, null, 2),
            },
          ],
        };
      } catch (err) {
        return {
          content: [
            {
              type: "text",
              text: `SQL error: ${err instanceof Error ? err.message : String(err)}`,
            },
          ],
          isError: true,
        };
      } finally {
        db?.close();
      }
    },
  );

  // ─── Resource 1: Project README ─────────────────────────────────────────────

  server.resource(
    "project-readme",
    "file://README.md",
    {
      description:
        "The project README. The LLM always has access to this — useful for understanding the server's capabilities and conventions.",
    },
    async (uri) => {
      try {
        const text = await readFile("README.md", "utf-8");
        return {
          contents: [
            {
              uri: uri.href,
              text,
            },
          ],
        };
      } catch {
        return {
          contents: [
            {
              uri: uri.href,
              text: "README.md not found. Create one to make this resource useful.",
            },
          ],
        };
      }
    },
  );

  // ─── Resource 2: Git branch info ────────────────────────────────────────────

  server.resource(
    "git-context",
    "git://status",
    {
      description:
        "Current git status of the project — branch, last commit, and working tree state. The LLM can use this to stay aware of repo context without the user typing git status.",
    },
    async (uri) => {
      try {
        const branch = execSync("git rev-parse --abbrev-ref HEAD", { encoding: "utf-8" }).trim();
        const lastCommit = execSync('git log -1 --format="%h %s"', { encoding: "utf-8" }).trim();
        const status = execSync("git status --short", { encoding: "utf-8" }).trim();

        return {
          contents: [
            {
              uri: uri.href,
              text: [
                `Branch: ${branch}`,
                `Last commit: ${lastCommit}`,
                status ? `\nWorking tree:\n${status}` : "Working tree: clean",
              ].join("\n"),
            },
          ],
        };
      } catch {
        return {
          contents: [
            {
              uri: uri.href,
              text: "Not a git repository, or git is not available.",
            },
          ],
        };
      }
    },
  );

  // ─── Prompt: Review PR ──────────────────────────────────────────────────────

  server.prompt(
    "review-pr",
    "Review a pull request using project-specific contribution guidelines. The LLM loads the prompt template and fills in the PR number.",
    {
      prNumber: z
        .string()
        .describe("The pull request number to review"),
      repo: z
        .string()
        .optional()
        .describe("GitHub repo in owner/name format (defaults to current repo)"),
    },
    ({ prNumber, repo }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: [
              `Review pull request #${prNumber}${repo ? ` in ${repo}` : ""}.`,
              "",
              "Please follow these guidelines:",
              "- Check for type safety — are Zod schemas validating inputs?",
              "- Look for missing error handling in async functions",
              "- Verify that tool descriptions are clear enough for an LLM to understand",
              "- Check for hardcoded credentials or secrets in example code",
              "- Flag any transport-specific assumptions that should be configurable",
              "",
              "Format your review as:",
              "## Summary",
              "## Issues (blocking)",
              "## Suggestions (non-blocking)",
              "## Questions",
            ].join("\n"),
          },
        },
      ],
    }),
  );

  return server;
}
