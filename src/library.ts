// A library: one Durable Object for each player. It collects their games from chess.com,
// keeps them in SQLite, and answers AI agents over MCP. It holds nobody else's games.

import { createMcpHandler } from "@modelcontextprotocol/server";
import { migrate, type Sql } from "./games.ts";
import { analyzesEveryone, callerOf } from "./caller.ts";
import { Analysis } from "./analysis.ts";
import { Collector } from "./collector.ts";
import { migrateEditions } from "./editions.ts";
import { mcpServer } from "./mcp.ts";
import { migrateNotes } from "./notes.ts";
import { migrateProgress } from "./progress.ts";
import { Runner } from "./runner.ts";
import { type AppEnv } from "./upstream.ts";
import { routeOf, serve } from "./web.ts";

const LONGEST_WAIT = 30 * 60;

export class Library implements DurableObject {
  private readonly sql: Sql;
  private readonly storage: DurableObjectStorage;
  private readonly env: AppEnv;
  private readonly collector: Collector;
  private readonly analysis: Analysis;
  private readonly runner: Runner;
  private readonly mcp: ReturnType<typeof createMcpHandler>;

  constructor(state: DurableObjectState, env: AppEnv) {
    this.storage = state.storage;
    this.env = env;
    const sql: Sql = (this.sql = state.storage.sql);
    migrate(sql);
    migrateEditions(sql);
    migrateProgress(sql);
    migrateNotes(sql);
    const transaction = (work: () => void) => state.storage.transactionSync(work);
    this.collector = new Collector(sql, transaction, env);
    this.analysis = new Analysis(sql, transaction);
    this.runner = new Runner(sql, env);
    // The address that the agent used is where the editions' pages are too.
    this.mcp = createMcpHandler(({ requestInfo }) => mcpServer(sql, this.collector, this.runner, new URL(requestInfo!.url).origin, callerOf(requestInfo!)), {
      onerror: (err) => console.error(JSON.stringify({ message: "mcp error", error: String(err) })),
    });
  }

  // Only the Worker can reach this, and it has checked the caller already.
  async fetch(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url), caller = callerOf(request);
    // The player was removed. The tables go too, so work that is still running cannot save anything.
    if (pathname === "/erase") {
      await this.storage.deleteAll();
      return Response.json({ erased: true });
    }
    this.collector.use(caller.accounts);
    this.analysis.use(caller.accounts, caller.newest);
    if (pathname === "/mcp") return this.mcp.fetch(request);
    if (pathname === "/analysis") return this.analysis.fetch(request);
    const route = routeOf(pathname);
    if (route) return serve(this.sql, request, route, caller);
    await this.collector.collectDue();
    if (caller.newest === null || analyzesEveryone(this.env)) await this.runner.startIfNeeded();
    // An agent can find a new game between two visits, so the wait is never long.
    const now = Date.now() / 1000;
    return Response.json({ next: Math.round(Math.min(this.collector.next() ?? Infinity, now + LONGEST_WAIT)) });
  }
}
