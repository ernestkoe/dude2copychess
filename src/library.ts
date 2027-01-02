// The library: one Durable Object that collects games from chess.com by itself,
// keeps them in SQLite, and answers AI agents over MCP.

import { createMcpHandler } from "@modelcontextprotocol/server";
import { migrate, type Sql } from "./games.ts";
import { Analysis } from "./analysis.ts";
import { Collector } from "./collector.ts";
import { migrateEditions } from "./editions.ts";
import { mcpServer } from "./mcp.ts";
import { migrateProgress } from "./progress.ts";
import { Runner } from "./runner.ts";
import { type AppEnv } from "./upstream.ts";
import { routeOf, serve } from "./web.ts";

export class Library implements DurableObject {
  private readonly sql: Sql;
  private readonly collector: Collector;
  private readonly analysis: Analysis;
  private readonly runner: Runner;
  private readonly mcp: ReturnType<typeof createMcpHandler>;

  constructor(state: DurableObjectState, env: AppEnv) {
    const sql: Sql = (this.sql = state.storage.sql);
    migrate(sql);
    migrateEditions(sql);
    migrateProgress(sql);
    const transaction = (work: () => void) => state.storage.transactionSync(work);
    this.collector = new Collector(sql, transaction, env);
    this.analysis = new Analysis(sql, transaction);
    this.runner = new Runner(sql, env);
    // The address that the agent used is where the editions' pages are too.
    this.mcp = createMcpHandler(({ requestInfo }) => mcpServer(sql, this.collector, this.runner, new URL(requestInfo!.url).origin), {
      onerror: (err) => console.error(JSON.stringify({ message: "mcp error", error: String(err) })),
    });
  }

  // Only the Worker can reach this, and it has checked the caller already.
  async fetch(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === "/mcp") return this.mcp.fetch(request);
    if (pathname === "/analysis") return this.analysis.fetch(request);
    const route = routeOf(pathname);
    if (route) return serve(this.sql, request, route);
    await this.collector.collectDue();
    await this.runner.startIfNeeded();
    return new Response("ok");
  }
}
