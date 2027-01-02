// Collects new games from chess.com, at a pace of its own for each account.

import { saveGame, toRow, type ApiGame, type Sql } from "./games.ts";
import { UPSTREAM, userAgent, type AppEnv } from "./upstream.ts";

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
// chess.com blocks after a burst of month requests, and the free plan allows 50
// calls per run. The first run fills the library over several runs.
const MONTHS_PER_CHECK = 8;

// How long to wait after a check: a sixth of the time since the last game. That
// is 5 minutes during a session, 2 hours the next morning, and 6 hours after a
// day and a half without games.
export function pace(sinceLastGame: number): number {
  return Math.min(Math.max(sinceLastGame / 6, 5 * MINUTE), 6 * HOUR);
}

const monthOf = (at: number): string => new Date(at * 1000).toISOString().slice(0, 7);

// chess.com's months do not end at midnight UTC, and a game can show up late. Two
// days after the end, a month no longer changes.
function isFinished(month: string, at: number): boolean {
  const [year, number] = month.split("-").map(Number);
  return at > Date.UTC(year!, number!, 3) / 1000;
}

class CheckFailed extends Error {
  readonly wait: number;
  constructor(message: string, wait = 0) {
    super(message);
    this.wait = wait;
  }
}

export interface AccountStatus {
  account: string; next_check: number; last_success: number | null;
  months_listed_at: number; failures: number; problem: string | null;
}

export class Collector {
  accounts: string[] = [];
  private readonly sql: Sql;
  private readonly transaction: (work: () => void) => void;
  private readonly env: AppEnv;
  // A check in progress is shared, so the schedule and an agent never run two at once.
  private readonly running = new Map<string, Promise<void>>();

  constructor(sql: Sql, transaction: (work: () => void) => void, env: AppEnv) {
    this.sql = sql;
    this.transaction = transaction;
    this.env = env;
  }

  // The directory has the list, so it comes with each request.
  use(accounts: string[]): void {
    for (const account of accounts) {
      if (!this.accounts.includes(account)) this.sql.exec("INSERT OR IGNORE INTO accounts (account) VALUES (?)", account);
    }
    this.accounts = accounts;
  }

  // When the next check is due, or null if there is nothing to collect.
  next(): number | null {
    return this.accounts.length ? Math.min(...this.accounts.map((account) => this.status(account).next_check)) : null;
  }

  status(account: string): AccountStatus {
    return this.sql.exec("SELECT * FROM accounts WHERE account = ?", account).toArray()[0] as AccountStatus;
  }

  async collectDue(now = Date.now() / 1000): Promise<void> {
    for (const account of this.accounts) {
      // The schedule can be a few seconds early or late.
      if (this.status(account).next_check <= now + 30) await this.check(account);
    }
  }

  // For an agent that asks now: looks for new games first, unless that was just
  // done or chess.com is refusing. Never waits long, and never fails.
  async refresh(accounts: string[], now = Date.now() / 1000): Promise<void> {
    const stale = accounts.filter((account) => {
      const { last_success, failures, next_check } = this.status(account);
      return failures > 0 ? next_check <= now : (last_success ?? 0) < now - MINUTE;
    });
    if (stale.length === 0) return;
    // One account at a time: chess.com limits parallel calls.
    const checks = (async () => {
      for (const account of stale) await this.check(account);
    })();
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 8000);
      void checks.finally(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  private check(account: string): Promise<void> {
    let check = this.running.get(account);
    if (!check) {
      check = this.runCheck(account).finally(() => this.running.delete(account));
      this.running.set(account, check);
    }
    return check;
  }

  private async runCheck(account: string): Promise<void> {
    try {
      const more = await this.collect(account);
      const now = Date.now() / 1000;
      const last = this.sql.exec("SELECT max(ended_at) AS at FROM games WHERE account = ?", account).toArray()[0]!.at ?? 0;
      this.sql.exec(
        "UPDATE accounts SET next_check = ?, last_success = ?, failures = 0, problem = NULL WHERE account = ?",
        Math.round(more ? now : now + pace(now - last)), Math.round(now), account,
      );
    } catch (err) {
      const now = Date.now() / 1000;
      const failures = this.status(account).failures + 1;
      const backoff = Math.min(5 * MINUTE * 2 ** (failures - 1), 6 * HOUR);
      const wait = Math.max(backoff, err instanceof CheckFailed ? Math.min(err.wait, DAY) : 0);
      const problem = err instanceof Error ? err.message : String(err);
      this.sql.exec(
        "UPDATE accounts SET next_check = ?, failures = ?, problem = ? WHERE account = ?",
        Math.round(now + wait), failures, problem, account,
      );
      console.error(JSON.stringify({ message: "check failed", account, failures, error: problem }));
    }
  }

  // Returns true if months are left for the next run.
  private async collect(account: string): Promise<boolean> {
    const now = Date.now() / 1000;
    if (this.status(account).months_listed_at < now - DAY) {
      const { archives } = await (await this.get(`/pub/player/${account}/games/archives`)).json<{ archives: string[] }>();
      const months = archives.map((link) => {
        const m = link.match(/\/games\/(\d{4})\/(\d{2})$/);
        if (!m) throw new Error("the list of months is not in the expected form");
        return `${m[1]}-${m[2]}`;
      });
      for (const month of months) this.addMonth(account, month);
      this.sql.exec("UPDATE accounts SET months_listed_at = ? WHERE account = ?", Math.round(now), account);
    }
    // The list can be hours old, so a new month is not left to it.
    this.addMonth(account, monthOf(now));

    // An empty answer for a listed month proves little, so it is asked again weekly.
    const due = this.sql.exec(
      `SELECT month, etag FROM months WHERE account = ?
         AND (finished = 0 OR (games = 0 AND checked_at < ?)) ORDER BY month DESC`,
      account, Math.round(now - 7 * DAY),
    ).toArray();
    for (const { month, etag } of due.slice(0, MONTHS_PER_CHECK)) await this.collectMonth(account, month, etag);
    return due.length > MONTHS_PER_CHECK;
  }

  private addMonth(account: string, month: string): void {
    this.sql.exec("INSERT OR IGNORE INTO months (account, month) VALUES (?, ?)", account, month);
  }

  private async collectMonth(account: string, month: string, etag: string | null): Promise<void> {
    const asked = Date.now() / 1000;
    const finished = isFinished(month, asked) ? 1 : 0;
    const res = await this.get(`/pub/player/${account}/games/${month.replace("-", "/")}`, etag);
    if (res.status === 304) {
      this.sql.exec(
        "UPDATE months SET checked_at = ?, finished = ? WHERE account = ? AND month = ?",
        Math.round(asked), finished, account, month,
      );
      return;
    }
    const { games } = await res.json<{ games: ApiGame[] }>();
    if (!Array.isArray(games)) throw new Error(`the answer for ${month} is not in the expected form`);
    const rows = games.map((game) => toRow(account, month, game));
    // All or nothing: the month counts as collected only together with its games.
    this.transaction(() => {
      for (const row of rows) saveGame(this.sql, row);
      this.sql.exec(
        "UPDATE months SET etag = ?, checked_at = ?, games = ?, finished = ? WHERE account = ? AND month = ?",
        res.headers.get("etag"), Math.round(asked), rows.length, finished, account, month,
      );
    });
  }

  private async get(path: string, etag: string | null = null): Promise<Response> {
    const res = await fetch(UPSTREAM + path, {
      headers: { "user-agent": userAgent(this.env), ...(etag && { "if-none-match": etag }) },
      signal: AbortSignal.timeout(20_000),
    });
    if (res.ok || (res.status === 304 && etag)) return res;
    await res.body?.cancel();
    throw new CheckFailed(`chess.com answered ${res.status} for ${path}`, Number(res.headers.get("retry-after")) || 0);
  }
}
