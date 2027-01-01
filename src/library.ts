// The library: one Durable Object that collects games from chess.com by itself,
// keeps them in SQLite, and answers AI agents over MCP.

import { createMcpHandler } from "@modelcontextprotocol/server";
import { migrate, type Sql } from "./games.ts";
import { Analysis } from "./analysis.ts";
import { Collector } from "./collector.ts";
import { migrateEditions } from "./editions.ts";
import { mcpServer } from "./mcp.ts";
import { Runner } from "./runner.ts";
import { type AppEnv } from "./upstream.ts";

export class Library implements DurableObject {
  private readonly collector: Collector;
  private readonly analysis: Analysis;
  private readonly runner: Runner;
  private readonly mcp: ReturnType<typeof createMcpHandler>;

  constructor(state: DurableObjectState, env: AppEnv) {
    const sql: Sql = state.storage.sql;
    migrate(sql);
    migrateEditions(sql);
    const transaction = (work: () => void) => state.storage.transactionSync(work);
    this.collector = new Collector(sql, transaction, env);
    this.analysis = new Analysis(sql, transaction);
    this.runner = new Runner(sql, env);
    this.mcp = createMcpHandler(() => mcpServer(sql, this.collector, this.runner), {
      onerror: (err) => console.error(JSON.stringify({ message: "mcp error", error: String(err) })),
    });
  }

  // Only the Worker can reach this, and it has checked the caller already.
  async fetch(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === "/mcp") return this.mcp.fetch(request);
    if (pathname === "/analysis") return this.analysis.fetch(request);
    await this.collector.collectDue();
    await this.runner.startIfNeeded();
    return new Response("ok");
  }
}
