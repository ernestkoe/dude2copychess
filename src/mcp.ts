// The tools that AI agents use to find and read games. All of them only read.

import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Collector } from "./collector.ts";
import type { Sql, Value } from "./games.ts";

const INSTRUCTIONS = `Chess games that the owner played on chess.com, collected automatically.
Start with summarize_games or find_games, then read chosen games with get_games.
"win", "loss", "color" and "rating" are always from the side of the owner's account.
All times are UTC. For a day in the owner's time zone, pass times with an offset.`;

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

const TIME = /^\d{4}-\d{2}(-\d{2}(T\d{2}:\d{2}(:\d{2})?(Z|[+-]\d{2}:\d{2}))?)?$/;
const time = z.string().regex(TIME, "Use 2026-12, 2026-12-31 or 2026-12-31T00:00:00-05:00");

const filters = {
  account: z.string().optional().describe("One of the owner's chess.com usernames. Leave out for all."),
  from: time.optional().describe("Games that ended at or after this: 2026-12, 2026-12-31, or 2026-12-31T00:00:00-05:00"),
  to: time.optional().describe("Games that ended up to this. A month or a day is included in full."),
  opponent: z.string().optional().describe("Opponent's username, or part of it"),
  result: z.enum(["win", "loss", "draw", "aborted"]).optional(),
  color: z.enum(["white", "black"]).optional().describe("The owner's color"),
  opening: z.string().optional().describe('Part of the name, such as "caro kann", or an ECO code, such as B12 or B1'),
  time_class: z.enum(["bullet", "blitz", "rapid", "daily"]).optional(),
  rated: z.boolean().optional(),
  min_opponent_rating: z.number().int().optional(),
  max_opponent_rating: z.number().int().optional(),
};
type Filters = { [K in keyof typeof filters]?: z.infer<(typeof filters)[K]> };

// The first second of a month, a day or a time. With `after`, the second after it.
function seconds(value: string, after = false): number {
  const [, year, month, day, clock] = value.match(/^(\d{4})-(\d{2})(?:-(\d{2}))?(T.*)?$/)!;
  const at = clock ? Date.parse(value) + (after ? 1000 : 0)
    : day ? Date.UTC(+year!, +month! - 1, +day + (after ? 1 : 0))
    : Date.UTC(+year!, +month! - 1 + (after ? 1 : 0));
  if (Number.isNaN(at)) throw new Error(`"${value}" is not a valid time.`);
  return at / 1000;
}

const like = (text: string): string => `%${text.replace(/[\\%_]/g, "\\$&")}%`;

function where(f: Filters, accounts: string[]): { clause: string; values: Value[] } {
  const parts = [`account IN (${accounts.map(() => "?")})`];
  const values: Value[] = [...accounts];
  const add = (part: string, value: Value | undefined) => {
    if (value === undefined) return;
    parts.push(part);
    values.push(value);
  };
  add("ended_at >= ?", f.from && seconds(f.from));
  add("ended_at < ?", f.to && seconds(f.to, true));
  add("opponent LIKE ? ESCAPE '\\'", f.opponent && like(f.opponent));
  add("result = ?", f.result);
  add("color = ?", f.color);
  add("time_class = ?", f.time_class);
  add("rated = ?", f.rated === undefined ? undefined : Number(f.rated));
  add("opponent_rating >= ?", f.min_opponent_rating);
  add("opponent_rating <= ?", f.max_opponent_rating);
  if (f.opening && /^[a-e]\d{1,2}$/i.test(f.opening)) add("eco LIKE ?", `${f.opening}%`);
  // chess.com's names have no apostrophes, and hyphens are stored as spaces.
  else add("opening LIKE ? ESCAPE '\\'", f.opening && like(f.opening.replace(/['’]/g, "").replace(/[-\s]+/g, " ")));
  return { clause: `WHERE ${parts.join(" AND ")}`, values };
}

const iso = (at: number | null): string | null => (at ? new Date(at * 1000).toISOString().replace(".000", "") : null);

const LIST = `id, account, ended_at, color, result, ending, opponent, rating, opponent_rating,
  time_class, time_control, rated, rules, eco, opening, moves, accuracy, opponent_accuracy, url`;

const GROUPS = {
  account: "account", opening: "opening", eco: "eco", color: "color", time_class: "time_class",
  opponent: "opponent", ending: "result || ' by ' || ending", month: "strftime('%Y-%m', ended_at, 'unixepoch')",
};

const answer = (value: unknown) => ({ content: [{ type: "text" as const, text: typeof value === "string" ? value : JSON.stringify(value) }] });

export function mcpServer(sql: Sql, collector: Collector): McpServer {
  const server = new McpServer({ name: "dude2copychess", version: "1.0.0" }, { instructions: INSTRUCTIONS });

  // Picks the accounts and looks for new games, so an agent sees a game that just ended.
  const ready = async (account: string | undefined): Promise<string[]> => {
    if (collector.accounts.length === 0) throw new Error("The owner has not set CHESS_USERS, so no games are collected.");
    if (account && !collector.accounts.includes(account.toLowerCase())) {
      throw new Error(`No games are collected for "${account}". Accounts: ${collector.accounts.join(", ")}.`);
    }
    const accounts = account ? [account.toLowerCase()] : collector.accounts;
    await collector.refresh(accounts);
    return accounts;
  };

  // Says when the answer may be out of date or incomplete. Silence means it is not.
  const warnings = (accounts: string[]) => {
    const notes = accounts.flatMap((account) => {
      const { problem, last_success } = collector.status(account);
      const left = sql.exec("SELECT count(*) AS n FROM months WHERE account = ? AND checked_at = 0", account).toArray()[0]!.n;
      return [
        ...(problem ? [`${account}: the last check failed (${problem}). Newest complete check: ${iso(last_success) ?? "none yet"}.`] : []),
        ...(left > 0 ? [`${account}: ${left} older months are not collected yet.`] : !last_success && !problem ? [`${account}: the first check is still running.`] : []),
      ];
    });
    return notes.length > 0 ? { warnings: notes } : {};
  };

  server.registerTool("find_games", {
    title: "Find games",
    description: "Lists games that match, newest first, without the moves. Returns the total and one page. Read the moves with get_games.",
    inputSchema: z.object({
      ...filters,
      oldest_first: z.boolean().default(false),
      limit: z.number().int().min(1).max(50).default(20),
      offset: z.number().int().min(0).default(0).describe("Use next_offset from the last answer to get the next page"),
    }),
    annotations: READ_ONLY,
  }, async ({ limit, offset, oldest_first, ...f }) => {
    const accounts = await ready(f.account);
    const { clause, values } = where(f, accounts);
    const total: number = sql.exec(`SELECT count(*) AS n FROM games ${clause}`, ...values).toArray()[0]!.n;
    const order = oldest_first ? "ASC" : "DESC";
    const games = sql.exec(
      `SELECT ${LIST} FROM games ${clause} ORDER BY ended_at ${order}, id ${order} LIMIT ? OFFSET ?`, ...values, limit, offset,
    ).toArray().map(({ ended_at, rated, ...game }) => Object.fromEntries(
      Object.entries({ ...game, ended_at: iso(ended_at), rated: rated === 1 }).filter(([, value]) => value !== null)));
    const next = offset + games.length;
    return answer({ total, ...(games.length > 0 && next < total && { next_offset: next }), ...warnings(accounts), games });
  });

  server.registerTool("get_games", {
    title: "Read games",
    description: "Returns the full PGN of up to 10 games, by the ids from find_games.",
    inputSchema: z.object({
      ids: z.array(z.string()).min(1).max(10),
      clocks: z.boolean().default(false).describe("Keep the clock time after each move. This makes the answer about three times as long."),
    }),
    annotations: READ_ONLY,
  }, async ({ ids, clocks }) => {
    // Two of the owner's accounts can have played each other, so an id can have two rows.
    const rows = sql.exec(`SELECT id, pgn FROM games WHERE id IN (${ids.map(() => "?")}) GROUP BY id`, ...ids).toArray();
    const missing = ids.filter((id) => !rows.some((row) => row.id === id));
    const games = rows.map(({ id, pgn }) => (pgn ? (clocks ? pgn : withoutClocks(pgn)).trim() : `; ${id}: chess.com gives no moves for this game`));
    return answer([...games, ...(missing.length > 0 ? [`; Not found: ${missing.join(", ")}`] : [])].join("\n\n"));
  });

  server.registerTool("summarize_games", {
    title: "Summarize games",
    description: "Counts wins, losses and draws of the games that match, in total or per group. Use this for questions about results, openings, opponents or trends.",
    inputSchema: z.object({
      ...filters,
      group_by: z.enum(Object.keys(GROUPS) as [keyof typeof GROUPS]).optional(),
      min_games: z.number().int().min(1).default(1).describe("Leave out groups with fewer games"),
      limit: z.number().int().min(1).max(100).default(30),
    }),
    annotations: READ_ONLY,
  }, async ({ group_by, min_games, limit, ...f }) => {
    const accounts = await ready(f.account);
    const { clause, values } = where(f, accounts);
    // A draw scores half. Aborted games do not count toward the score.
    const counts = `count(*) AS games, sum(result = 'win') AS wins, sum(result = 'loss') AS losses, sum(result = 'draw') AS draws,
      round(100.0 * sum((result = 'win') + 0.5 * (result = 'draw')) / nullif(sum(result <> 'aborted'), 0), 1) AS score_percent,
      round(avg(opponent_rating)) AS average_opponent_rating, round(avg(accuracy), 1) AS average_accuracy, count(accuracy) AS games_with_accuracy,
      min(ended_at) AS first, max(ended_at) AS last`;
    const tidy = ({ first, last, ...row }: Record<string, any>) => ({ ...row, first: iso(first), last: iso(last) });
    const total = tidy(sql.exec(`SELECT ${counts} FROM games ${clause}`, ...values).toArray()[0]!);
    if (!group_by) return answer({ ...warnings(accounts), total });
    const groups = sql.exec(
      `SELECT coalesce(${GROUPS[group_by]}, 'unknown') AS "group", ${counts} FROM games ${clause}
       GROUP BY 1 HAVING count(*) >= ? ORDER BY ${group_by === "month" ? "1 DESC" : "count(*) DESC, 1"} LIMIT ?`,
      ...values, min_games, limit + 1,
    ).toArray().map(tidy);
    return answer({ ...warnings(accounts), total, ...(groups.length > limit && { more_groups: true }), groups: groups.slice(0, limit) });
  });

  server.registerTool("collection_status", {
    title: "Collection status",
    description: "Shows the owner's accounts, how many games are stored, and when chess.com was last and will next be checked.",
    inputSchema: z.object({}),
    annotations: READ_ONLY,
  }, async () => answer({
    now: iso(Math.floor(Date.now() / 1000)),
    accounts: collector.accounts.map((account) => {
      const { last_success, next_check, problem, failures } = collector.status(account);
      const { n, first, last } = sql.exec("SELECT count(*) AS n, min(ended_at) AS first, max(ended_at) AS last FROM games WHERE account = ?", account).toArray()[0]!;
      return { account, games: n, first_game: iso(first), last_game: iso(last), last_check: iso(last_success), next_check: iso(next_check), ...(problem && { problem, failed_checks: failures }) };
    }),
    ...(collector.accounts.length > 0 ? warnings(collector.accounts) : { warnings: ["The owner has not set CHESS_USERS, so no games are collected."] }),
  }));

  return server;
}

// chess.com repeats the move number before Black's move when a clock stands between.
function withoutClocks(pgn: string): string {
  const start = pgn.lastIndexOf("]\n\n") + 1;
  return pgn.slice(0, start) + pgn.slice(start)
    .replace(/\s*\{\[%clk [^}]*\]\}/g, "")
    .replace(/(\d+\. \S+) \d+\.\.\. /g, "$1 ");
}
