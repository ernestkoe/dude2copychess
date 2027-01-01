// The tools that AI agents use to find and read games. All of them only read.

import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { KINDS, PHASES, SEVERITIES, waiting } from "./analysis.ts";
import type { Collector } from "./collector.ts";
import type { Sql, Value } from "./games.ts";
import type { Runner } from "./runner.ts";

const INSTRUCTIONS = `Chess games that the owner played on chess.com, collected automatically.
Start with summarize_games or find_games, then read chosen games with get_games.
Stockfish analyzes each game soon after it ends, and older games a few at a time. To find habits worth fixing, start with
summarize_mistakes, look at examples with find_mistakes, and read whole games with get_analysis.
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

// What a marked move can be grouped by, next to what its game can be grouped by.
const MOVE_GROUPS = {
  phase: "phase", kind: "kind", severity: "severity", piece: "piece", move_number: "(ply + 1) / 2",
  time_left: "CASE WHEN clock < 30 THEN 'under 30 s' WHEN clock < 120 THEN '30 s to 2 min' WHEN clock < 300 THEN '2 to 5 min' WHEN clock >= 300 THEN 'over 5 min' END",
  time_spent: "CASE WHEN spent < 5 THEN 'under 5 s' WHEN spent < 15 THEN '5 to 15 s' WHEN spent < 60 THEN '15 to 60 s' WHEN spent >= 60 THEN 'over 60 s' END",
};

const mistakeFilters = {
  min_severity: z.enum(SEVERITIES).default("mistake").describe("The chance to win fell by at least 5 (inaccuracy), 10 (mistake) or 15 (blunder) percentage points"),
  by: z.enum(["owner", "opponent"]).default("owner").describe("Who made the move"),
  phase: z.enum(PHASES).optional(),
  kind: z.enum(KINDS).optional().describe("What the engine's lines show. lost_material: the move loses at least 2 points. missed_material: a better move won at least 2."),
  piece: z.enum(["pawn", "knight", "bishop", "rook", "queen", "king"]).optional().describe("The piece that moved"),
};
type MistakeFilters = { [K in keyof typeof mistakeFilters]: z.infer<(typeof mistakeFilters)[K]> };

function whereMistake(f: Omit<MistakeFilters, "phase" | "kind" | "piece"> & Partial<MistakeFilters>): { clause: string; values: Value[] } {
  const severities = SEVERITIES.slice(SEVERITIES.indexOf(f.min_severity));
  const exact = Object.entries({ phase: f.phase, kind: f.kind, piece: f.piece }).filter(([, value]) => value !== undefined) as [string, string][];
  return {
    clause: [`m.mine = ${f.by === "owner" ? 1 : 0}`, `m.severity IN (${severities.map(() => "?")})`, ...exact.map(([name]) => `m.${name} = ?`)].join(" AND "),
    values: [...severities, ...exact.map(([, value]) => value)],
  };
}

const answer = (value: unknown) => ({ content: [{ type: "text" as const, text: typeof value === "string" ? value : JSON.stringify(value) }] });

export function mcpServer(sql: Sql, collector: Collector, runner: Runner): McpServer {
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

  // A count over half-analyzed games misleads, so the answer says so.
  const backlog = (accounts: string[]) => {
    const games = accounts.reduce((sum, account) => sum + waiting(sql, account), 0);
    const { problem } = runner.status();
    return games > 0 ? { games_not_analyzed_yet: games, ...(problem && { analysis_problem: `The analysis could not be started. ${problem}.` }) } : {};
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

  server.registerTool("get_analysis", {
    title: "Read analyzed games",
    description: `Returns up to 5 games as PGN with Stockfish's analysis, by the ids from find_games. [%eval] is the score after each move in pawns, where plus is good for White and #3 is mate in 3. Inaccuracies ($6), mistakes ($2) and blunders ($4) of both players have the better line in brackets.`,
    inputSchema: z.object({
      ids: z.array(z.string()).min(1).max(5),
      clocks: z.boolean().default(false).describe("Keep the clock time after each move"),
    }),
    annotations: READ_ONLY,
  }, async ({ ids, clocks }) => {
    const rows = sql.exec(
      `SELECT g.id, a.pgn, a.problem, a.analyzed_at FROM games g LEFT JOIN analyses a ON a.account = g.account AND a.id = g.id
       WHERE g.id IN (${ids.map(() => "?")}) GROUP BY g.id`, ...ids,
    ).toArray();
    return answer(ids.map((id) => {
      const row = rows.find((r) => r.id === id);
      if (!row) return `; Not found: ${id}`;
      if (!row.pgn) return `; ${id}: ${row.problem ? `could not be analyzed (${row.problem})` : "not analyzed yet"}`;
      return (clocks ? row.pgn : row.pgn.replace(/\{ \[%clk [^}]*\} ?/g, "")).trim();
    }).join("\n\n"));
  });

  server.registerTool("find_mistakes", {
    title: "Find mistakes",
    description: `Lists single moves that Stockfish marked, from the games that match, with the better line. Scores are in pawns from the side of the player who moved. win_drop is how many percentage points the chance to win fell. played_line shows how the move is punished. clock and spent are seconds.`,
    inputSchema: z.object({
      ...filters, ...mistakeFilters,
      worst_first: z.boolean().default(false).describe("Biggest win_drop first. Otherwise the newest games come first."),
      limit: z.number().int().min(1).max(50).default(20),
      offset: z.number().int().min(0).default(0).describe("Use next_offset from the last answer to get the next page"),
    }),
    annotations: READ_ONLY,
  }, async ({ min_severity, by, phase, kind, piece, worst_first, limit, offset, ...f }) => {
    const accounts = await ready(f.account);
    const games = where(f, accounts);
    const m = whereMistake({ min_severity, by, phase, kind, piece });
    const from = `FROM mistakes m JOIN (SELECT * FROM games ${games.clause}) g ON g.account = m.account AND g.id = m.id WHERE ${m.clause}`;
    const values = [...games.values, ...m.values];
    const total: number = sql.exec(`SELECT count(*) AS n ${from}`, ...values).toArray()[0]!.n;
    const mistakes = sql.exec(
      `SELECT g.id AS game, g.account, g.ended_at, g.color, g.opening, g.time_class, m.played, m.best, m.severity, m.phase, m.kind, m.piece,
         m.score_before, m.score_after, m.win_drop, m.played_line, m.best_line, m.clock, m.spent, m.fen
       ${from} ORDER BY ${worst_first ? "m.win_drop DESC," : ""} g.ended_at DESC, g.id, m.ply LIMIT ? OFFSET ?`, ...values, limit, offset,
    ).toArray().map(({ ended_at, ...row }) => Object.fromEntries(
      Object.entries({ ...row, ended_at: iso(ended_at) }).filter(([, value]) => value !== null)));
    const next = offset + mistakes.length;
    return answer({ total, ...(mistakes.length > 0 && next < total && { next_offset: next }), ...warnings(accounts), ...backlog(accounts), mistakes });
  });

  server.registerTool("summarize_mistakes", {
    title: "Summarize mistakes",
    description: `Counts the moves that Stockfish marked, in total or per group. Use this to find habits. When grouped by something about the game, such as opening, "games" counts all analyzed games in the group. When grouped by something about the move, such as phase or kind, it counts only the games with such a move. average_loss is in hundredths of a pawn per move, for all moves of the owner.`,
    inputSchema: z.object({
      ...filters, ...mistakeFilters,
      group_by: z.enum([...Object.keys(GROUPS), ...Object.keys(MOVE_GROUPS)] as [keyof typeof GROUPS, ...(keyof typeof MOVE_GROUPS)[]]).optional(),
      min_games: z.number().int().min(1).default(1).describe("Leave out groups with fewer games"),
      limit: z.number().int().min(1).max(100).default(30),
    }),
    annotations: READ_ONLY,
  }, async ({ min_severity, by, phase, kind, piece, group_by, min_games, limit, ...f }) => {
    const accounts = await ready(f.account);
    const games = where(f, accounts);
    const m = whereMistake({ min_severity, by, phase, kind, piece });
    const values = [...games.values, ...m.values];
    const tables = `WITH g AS (SELECT * FROM games ${games.clause}),
      done AS (SELECT g.*, a.average_loss FROM g JOIN analyses a ON a.account = g.account AND a.id = g.id WHERE a.problem IS NULL),
      found AS (SELECT m.* FROM mistakes m JOIN g ON g.account = m.account AND g.id = m.id WHERE ${m.clause})`;
    const sums = SEVERITIES.map((s) => `coalesce(sum(severity = '${s}'), 0) AS ${s === "inaccuracy" ? "inaccuracies" : `${s}s`}`).join(", ");
    const perGame = `${tables}, counted AS (SELECT account, id, count(*) AS n, ${sums} FROM found GROUP BY account, id)
      SELECT {group} count(*) AS games, round(avg(average_loss), 1) AS average_loss, coalesce(sum(n), 0) AS moves_marked,
        round(1.0 * coalesce(sum(n), 0) / count(*), 2) AS per_game, coalesce(sum(blunders), 0) AS blunders,
        coalesce(sum(mistakes), 0) AS mistakes, coalesce(sum(inaccuracies), 0) AS inaccuracies
      FROM done LEFT JOIN counted USING (account, id)`;
    const total = sql.exec(perGame.replace("{group}", ""), ...values).toArray()[0]!;
    const notes = { ...warnings(accounts), ...backlog(accounts) };
    if (!group_by) return answer({ ...notes, total });
    const grouping = `GROUP BY 1 HAVING count(DISTINCT account || ' ' || id) >= ? ORDER BY ${group_by === "month" ? "1 DESC" : "moves_marked DESC, 1"} LIMIT ?`;
    const query = group_by in MOVE_GROUPS
      ? `${tables} SELECT coalesce(${MOVE_GROUPS[group_by as keyof typeof MOVE_GROUPS]}, 'unknown') AS "group",
           count(DISTINCT account || ' ' || id) AS games, count(*) AS moves_marked, ${sums} FROM found ${grouping}`
      : `${perGame.replace("{group}", `coalesce(${GROUPS[group_by as keyof typeof GROUPS]}, 'unknown') AS "group",`)} ${grouping}`;
    const groups = sql.exec(query, ...values, min_games, limit + 1).toArray();
    return answer({ ...notes, total, ...(groups.length > limit && { more_groups: true }), groups: groups.slice(0, limit) });
  });

  server.registerTool("collection_status", {
    title: "Collection status",
    description: "Shows the owner's accounts, how many games are stored and analyzed, and when chess.com was last and will next be checked.",
    inputSchema: z.object({}),
    annotations: READ_ONLY,
  }, async () => answer({
    now: iso(Math.floor(Date.now() / 1000)),
    accounts: collector.accounts.map((account) => {
      const { last_success, next_check, problem, failures } = collector.status(account);
      const { n, first, last } = sql.exec("SELECT count(*) AS n, min(ended_at) AS first, max(ended_at) AS last FROM games WHERE account = ?", account).toArray()[0]!;
      const analyzed: number = sql.exec("SELECT count(*) AS n FROM analyses WHERE account = ? AND problem IS NULL", account).toArray()[0]!.n;
      return { account, games: n, analyzed, waiting_for_analysis: waiting(sql, account), first_game: iso(first), last_game: iso(last), last_check: iso(last_success), next_check: iso(next_check), ...(problem && { problem, failed_checks: failures }) };
    }),
    last_analysis_started: iso(runner.status().started_at),
    ...(runner.status().problem && { analysis_problem: runner.status().problem }),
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
