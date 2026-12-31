// The library: one Durable Object that collects games from chess.com by itself,
// keeps them in SQLite, and answers AI agents over MCP.

import { createMcpHandler } from "@modelcontextprotocol/server";
import { migrate, type Sql } from "./games.ts";
import { Collector } from "./collector.ts";
import { mcpServer } from "./mcp.ts";
import { type AppEnv } from "./upstream.ts";

export class Library implements DurableObject {
  private readonly collector: Collector;
  private readonly mcp: ReturnType<typeof createMcpHandler>;

  constructor(state: DurableObjectState, env: AppEnv) {
    const sql: Sql = state.storage.sql;
    migrate(sql);
    this.collector = new Collector(sql, (work) => state.storage.transactionSync(work), env);
    this.mcp = createMcpHandler(() => mcpServer(sql, this.collector), {
      onerror: (err) => console.error(JSON.stringify({ message: "mcp error", error: String(err) })),
    });
  }

  // Only the Worker can reach this, and it has checked the caller already.
  async fetch(request: Request): Promise<Response> {
    if (new URL(request.url).pathname === "/mcp") return this.mcp.fetch(request);
    await this.collector.collectDue();
    return new Response("ok");
  }
}
