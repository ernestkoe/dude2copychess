// Hands out games that have no Stockfish analysis yet, and stores the results. The
// engine needs far more CPU time than a Worker has, so it runs somewhere else.

import { z } from "zod";
import type { Sql } from "./games.ts";
import { puzzle } from "./puzzles.ts";

export const SEVERITIES = ["inaccuracy", "mistake", "blunder"] as const;
export const PHASES = ["opening", "middlegame", "endgame"] as const;
export const KINDS = ["missed_mate", "allowed_mate", "lost_material", "missed_material", "other"] as const;

export function migrateAnalysis(sql: Sql): void {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS analyses (
      account TEXT NOT NULL, id TEXT NOT NULL, analyzed_at INTEGER NOT NULL,
      engine TEXT, nodes INTEGER, average_loss REAL, opponent_average_loss REAL,
      pgn TEXT, problem TEXT,
      PRIMARY KEY (account, id)
    );
    CREATE TABLE IF NOT EXISTS mistakes (
      account TEXT NOT NULL, id TEXT NOT NULL, ply INTEGER NOT NULL, mine INTEGER NOT NULL,
      severity TEXT NOT NULL, phase TEXT NOT NULL, kind TEXT NOT NULL, piece TEXT NOT NULL,
      played TEXT NOT NULL, best TEXT NOT NULL, played_line TEXT NOT NULL, best_line TEXT NOT NULL,
      score_before TEXT NOT NULL, score_after TEXT NOT NULL, win_drop REAL NOT NULL,
      clock INTEGER, spent INTEGER, fen TEXT NOT NULL,
      PRIMARY KEY (account, id, ply)
    );
    CREATE TABLE IF NOT EXISTS handed_out (
      account TEXT NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL,
      PRIMARY KEY (account, id)
    );
    CREATE TABLE IF NOT EXISTS wanted (one INTEGER PRIMARY KEY CHECK (one = 1), accounts TEXT NOT NULL, newest INTEGER);
  `);
  // Null if the move makes no fair puzzle, or was analyzed before puzzles were checked.
  if (!sql.exec("SELECT name FROM pragma_table_info('mistakes')").toArray().some(({ name }) => name === "puzzle")) {
    sql.exec("ALTER TABLE mistakes ADD COLUMN puzzle TEXT");
  }
  if (!sql.exec("SELECT name FROM pragma_table_info('handed_out')").toArray().some(({ name }) => name === "tries")) {
    sql.exec("ALTER TABLE handed_out ADD COLUMN tries INTEGER NOT NULL DEFAULT 1");
  }
}

// A game that was handed out is not given to another job for this many seconds. If
// its job stops early, the game is free again after that.
const RESERVED = 30 * 60;
// A game that stops its job this many times is given up, and not tried forever.
const MAX_TRIES = 5;

const text = z.string().max(500);
const mistake = z.object({
  ply: z.number().int().min(1), mine: z.boolean(),
  severity: z.enum(SEVERITIES), phase: z.enum(PHASES), kind: z.enum(KINDS), piece: text,
  played: text, best: text, played_line: text, best_line: text,
  score_before: text, score_after: text, win_drop: z.number(),
  clock: z.number().int().nullable(), spent: z.number().int().nullable(), fen: text,
  puzzle: puzzle.nullish(),
});
const key = { account: z.string(), id: z.string() };
const result = z.union([
  z.object({ ...key, problem: text.min(1) }),
  z.object({
    ...key, engine: text, nodes: z.number().int(), pgn: z.string().min(1).max(200_000),
    average_loss: z.number().nullable(), opponent_average_loss: z.number().nullable(),
    errors: z.array(mistake).max(1000),
  }),
]);

// Other rules, such as Chess960 and bughouse, are left out. So are accounts that the player
// took off, and for a new player all but the newest rapid games.
const WAITING = `FROM games g WHERE rules = 'chess' AND moves > 0
  AND NOT EXISTS (SELECT 1 FROM analyses a WHERE a.account = g.account AND a.id = g.id)
  AND account IN (SELECT value FROM json_each((SELECT accounts FROM wanted)))
  AND ((SELECT newest FROM wanted) IS NULL OR (account, id) IN (
    SELECT account, id FROM games WHERE rules = 'chess' AND moves > 0 AND time_class = 'rapid'
      AND account IN (SELECT value FROM json_each((SELECT accounts FROM wanted)))
    ORDER BY ended_at DESC LIMIT coalesce((SELECT newest FROM wanted), 0)))`;

export function waiting(sql: Sql, account?: string): number {
  return account === undefined ? sql.exec(`SELECT count(*) AS n ${WAITING}`).toArray()[0]!.n
    : sql.exec(`SELECT count(*) AS n ${WAITING} AND account = ?`, account).toArray()[0]!.n;
}

// Games that a job has now are left out.
const FREE = `${WAITING}
  AND NOT EXISTS (SELECT 1 FROM handed_out h WHERE h.account = g.account AND h.id = g.id AND h.at > ?)`;

// How many games no job has yet, and when the newest of them ended.
export function free(sql: Sql, now: number): { games: number; newest: number | null } {
  return sql.exec(`SELECT count(*) AS games, max(ended_at) AS newest ${FREE}`, Math.round(now) - RESERVED).toArray()[0] as ReturnType<typeof free>;
}

export class Analysis {
  private readonly sql: Sql;
  private readonly transaction: (work: () => void) => void;

  constructor(sql: Sql, transaction: (work: () => void) => void) {
    this.sql = sql;
    this.transaction = transaction;
    migrateAnalysis(sql);
  }

  // Says which games to analyze.
  use(accounts: string[], newest: number | null): void {
    const kept = this.sql.exec("SELECT accounts, newest FROM wanted").toArray()[0], now = JSON.stringify(accounts);
    if (kept && kept.accounts === now && kept.newest === newest) return;
    this.sql.exec("INSERT OR REPLACE INTO wanted (one, accounts, newest) VALUES (1, ?, ?)", now, newest);
  }

  async fetch(request: Request): Promise<Response> {
    if (request.method === "GET") {
      const asked = Number(new URL(request.url).searchParams.get("limit") ?? 20);
      const limit = Number.isInteger(asked) ? Math.min(Math.max(asked, 1), 50) : 20;
      // The newest games come first, so the backlog never holds up a game just played.
      const now = Math.round(Date.now() / 1000);
      this.giveUp(now);
      const games = this.sql.exec(
        `SELECT account, id, color, pgn FROM games
         WHERE (account, id) IN (SELECT account, id ${FREE} ORDER BY ended_at DESC LIMIT ?) ORDER BY ended_at DESC`, now - RESERVED, limit,
      ).toArray();
      for (const { account, id } of games) {
        this.sql.exec(
          "INSERT INTO handed_out (account, id, at) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET at = excluded.at, tries = tries + 1",
          account, id, now,
        );
      }
      return Response.json({ waiting: waiting(this.sql), games });
    }
    if (request.method !== "POST") return Response.json({ error: "Use GET or POST." }, { status: 405, headers: { allow: "GET, POST" } });

    const parsed = result.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return Response.json({ error: z.prettifyError(parsed.error) }, { status: 400 });
    const r = parsed.data;
    if (this.sql.exec("SELECT 1 FROM games WHERE account = ? AND id = ?", r.account, r.id).toArray().length === 0) {
      return Response.json({ error: "There is no such game." }, { status: 404 });
    }
    // A second result for a game replaces the first one.
    this.transaction(() => {
      this.sql.exec("DELETE FROM handed_out WHERE account = ? AND id = ?", r.account, r.id);
      this.sql.exec("DELETE FROM mistakes WHERE account = ? AND id = ?", r.account, r.id);
      const { errors, ...row } = "errors" in r ? r : { ...r, errors: [] };
      this.insert("analyses", { ...row, analyzed_at: Math.round(Date.now() / 1000) });
      for (const error of errors) {
        this.insert("mistakes", { account: r.account, id: r.id, ...error, mine: error.mine ? 1 : 0, puzzle: error.puzzle ? JSON.stringify(error.puzzle) : null });
      }
    });
    return Response.json({ saved: true });
  }

  private giveUp(now: number): void {
    const stuck = this.sql.exec("SELECT account, id FROM handed_out WHERE tries >= ? AND at <= ?", MAX_TRIES, now - RESERVED).toArray();
    for (const { account, id } of stuck) {
      this.transaction(() => {
        this.insert("analyses", { account, id, analyzed_at: now, problem: `no answer after ${MAX_TRIES} tries` });
        this.sql.exec("DELETE FROM handed_out WHERE account = ? AND id = ?", account, id);
      });
    }
  }

  private insert(table: string, row: Record<string, string | number | null>): void {
    const names = Object.keys(row);
    this.sql.exec(`INSERT OR REPLACE INTO ${table} (${names}) VALUES (${names.map(() => "?")})`, ...Object.values(row));
  }
}
