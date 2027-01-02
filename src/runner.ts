// Starts the analysis when there are games for it, so that it never runs for nothing.
// It runs on machines in Cloudflare Containers, or in a job on GitHub.

import { free } from "./analysis.ts";
import type { Sql } from "./games.ts";
import type { AppEnv } from "./upstream.ts";

const MINUTE = 60;
const HOUR = 60 * MINUTE;
// A private repository has 2,000 free minutes a month, and a minute is the least a
// run costs. Older games are therefore analyzed in a few longer runs a day. That is
// 8 runs of about 6 minutes, or 1,500 minutes a month.
const BACKLOG = { every: 3 * HOUR, minutes: 5 };
const NEW_GAMES = { minutes: 2 };
const AFTER_FAILURE = 30 * MINUTE;
// Cloudflare bills by the second and a machine stops when no game waits, so there the
// backlog is looked at often, and gets more machines if it is long.
const CONTAINERS = { every: 10 * MINUTE, minutes: 30, games_per_machine: 20, machines: 10 };

// The Worker that owns the machines. It counts those at work and keeps a monthly limit,
// and then answers with the problem.
interface Stockfish {
  start(job: { key: string; machines: number; minutes: number }): Promise<{ started: number; problem: string | null }>;
}

export class Runner {
  private readonly sql: Sql;
  private readonly env: AppEnv;

  constructor(sql: Sql, env: AppEnv) {
    this.sql = sql;
    this.env = env;
    sql.exec(`
      CREATE TABLE IF NOT EXISTS runner (
        one INTEGER PRIMARY KEY CHECK (one = 1), newest_game INTEGER NOT NULL DEFAULT 0,
        started_at INTEGER, next_start INTEGER NOT NULL DEFAULT 0, problem TEXT
      );
    `);
    sql.exec("INSERT OR IGNORE INTO runner (one) VALUES (1)");
  }

  status(): { newest_game: number; started_at: number | null; next_start: number; problem: string | null } {
    return this.sql.exec("SELECT * FROM runner").toArray()[0] as ReturnType<Runner["status"]>;
  }

  // Call this after games are collected. A game that is newer than all before it
  // starts a run at once. Otherwise games that still wait get one from time to time.
  async startIfNeeded(now = Date.now() / 1000): Promise<void> {
    const { RUNNER_REPO: repo, RUNNER_TOKEN: token, ANALYSIS_KEY: key } = this.env;
    const stockfish = this.env.RUNNER === "cloudflare" ? this.env.STOCKFISH as unknown as Stockfish | undefined : undefined;
    if (stockfish ? !key?.trim() : !repo?.trim() || !token?.trim()) return;
    const { newest_game, next_start, problem } = this.status();
    const { games, newest } = free(this.sql, now);
    if (newest === null) return;
    const isNew = newest > newest_game;
    if (next_start > now && (problem || !isNew)) return;

    let failure: string | null;
    if (stockfish) {
      failure = await this.startMachines(stockfish, key!.trim(), Math.min(Math.ceil(games / CONTAINERS.games_per_machine), CONTAINERS.machines));
    } else {
      // A new game between two longer runs gets a short one of its own.
      failure = await this.start(repo!.trim(), token!.trim(), isNew && next_start > now ? NEW_GAMES.minutes : BACKLOG.minutes);
    }
    if (failure) console.error(JSON.stringify({ message: "could not start the analysis", error: failure }));
    const every = stockfish ? CONTAINERS.every : BACKLOG.every;
    this.sql.exec(
      "UPDATE runner SET newest_game = ?, started_at = coalesce(?, started_at), next_start = ?, problem = ?",
      failure ? newest_game : Math.max(newest, newest_game), failure ? null : Math.round(now),
      Math.round(now + (failure ? AFTER_FAILURE : every)), failure,
    );
  }

  private async startMachines(stockfish: Stockfish, key: string, machines: number): Promise<string | null> {
    try {
      return (await stockfish.start({ key, machines, minutes: CONTAINERS.minutes })).problem;
    } catch (err) {
      return `The Stockfish machines could not be started: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  private async start(repo: string, token: string, minutes: number): Promise<string | null> {
    try {
      const res = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/analyze.yml/dispatches`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "content-type": "application/json", "user-agent": "Dude2CopyChess/1.0" },
        body: JSON.stringify({ ref: "main", inputs: { minutes: String(minutes) } }),
        signal: AbortSignal.timeout(20_000),
      });
      await res.body?.cancel();
      if (res.ok) return null;
      return `GitHub answered ${res.status}${res.status === 401 ? ", so the token has expired or was revoked" : ""}`;
    } catch (err) {
      return `GitHub could not be reached: ${err instanceof Error ? err.message : String(err)}`;
    }
  }
}
