import { test, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { Library } from "../src/library.ts";
import { from } from "./fakes.ts";
import { countMoves, openingName } from "../src/games.ts";
import { pace } from "../src/collector.ts";

const NOW = Date.UTC(2026, 11, 31, 21, 30) / 1000;
const HOUR = 3600;
let months: Record<string, unknown[]>;
let listed: string[];
let fail: Record<string, () => Response>;
let calls: { path: string; etag: string | null }[];
let library: Library;
let db: DatabaseSync;

const etagOf = (body: string) => `W/"${body.length}-${body.slice(-60).replace(/\W/g, "")}"`;
const later = (seconds: number) => mock.timers.setTime(Date.now() + seconds * 1000);

function game(n: number, end = NOW - HOUR, extra: Record<string, unknown> = {}) {
  return {
    uuid: `id-${n}`, url: `https://www.chess.com/game/live/${n}`, end_time: end, rated: true, rules: "chess",
    time_class: "rapid", time_control: "900+10",
    eco: "https://www.chess.com/openings/Caro-Kann-Defense-2.Nf3-d5-3.exd5-cxd5",
    white: { username: "Rival", rating: 1066, result: "resigned" }, black: { username: "Bob", rating: 1006, result: "win" },
    pgn: `[Event "Live Chess"]\n[ECO "B10"]\n[Link "https://www.chess.com/game/live/id-${n}"]\n\n1. e4 {[%clk 0:14:49.5]} 1... c6 {[%clk 0:15:08.9]} 2. Nf3 {[%clk 0:14:55.4]} 2... d5 {[%clk 0:15:16.1]} 3. exd5 {[%clk 0:15:03.8]} 0-1\n`,
    ...extra,
  };
}

let accounts: string[];
function open(users = "bob", secrets: Record<string, unknown> = {}) {
  accounts = users.split(/[, ]+/).filter(Boolean);
  const storage = {
    sql: {
      exec: (query: string, ...values: (string | number | null)[]) => {
        if (values.length === 0 && query.includes("CREATE")) { db.exec(query); return { toArray: () => [] }; }
        const rows = db.prepare(query).all(...values);
        return { toArray: () => rows };
      },
    },
    transactionSync: (work: () => void) => {
      db.exec("BEGIN");
      try { work(); db.exec("COMMIT"); } catch (err) { db.exec("ROLLBACK"); throw err; }
    },
  };
  return new Library({ storage } as unknown as DurableObjectState, secrets as unknown as ConstructorParameters<typeof Library>[1]);
}

const collect = () => library.fetch(from(new Request("https://library/collect", { method: "POST" }), { accounts }));
const count = () => (db.prepare("SELECT count(*) AS n FROM games").get() as { n: number }).n;
const account = (name = "bob") => db.prepare("SELECT * FROM accounts WHERE account = ?").get(name) as Record<string, number & string>;

const call = (request: Request) => library.fetch(from(request, { accounts }));
async function rpc(method: string, params: unknown) {
  const res = await call(new Request("https://library/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }));
  const body = await res.text();
  return JSON.parse(body.match(/^data: (.*)$/m)?.[1] ?? body);
}
async function tool(name: string, args: Record<string, unknown> = {}) {
  const { result } = await rpc("tools/call", { name, arguments: args });
  const text: string = result.content[0].text;
  return result.isError || name === "get_games" ? text : JSON.parse(text);
}

beforeEach(() => {
  mock.timers.reset();
  mock.timers.enable({ apis: ["Date"], now: NOW * 1000 });
  mock.method(console, "error", () => {});
  db = new DatabaseSync(":memory:");
  months = { "2026/12": [game(1)] }; listed = ["2026/12"]; fail = {}; calls = [];
  globalThis.fetch = async (input, init) => {
    const path = String(input).replace("https://api.chess.com/pub/player/", "");
    const etag = new Headers(init?.headers).get("if-none-match");
    calls.push({ path, etag });
    if (fail[path]) return fail[path]();
    const [user, , month] = path.match(/^(\w+)\/(games\/)(.*)$/)!.slice(1);
    if (month === "archives") return Response.json({ archives: listed.map((m) => `https://api.chess.com/pub/player/${user}/games/${m}`) });
    const body = JSON.stringify({ games: months[month!] ?? [] });
    if (etag === etagOf(body)) return new Response(null, { status: 304 });
    return new Response(body, { headers: { etag: etagOf(body) } });
  };
  library = open();
});

test("openings and move counts are read from chess.com's forms", () => {
  assert.equal(openingName("https://www.chess.com/openings/Caro-Kann-Defense-2.Nf3-d5"), "Caro Kann Defense");
  assert.equal(openingName("https://www.chess.com/openings/Sicilian-Defense-Open...3.d4-cxd4"), "Sicilian Defense Open");
  assert.equal(openingName("https://www.chess.com/openings/Queens-Gambit"), "Queens Gambit");
  assert.equal(openingName(undefined), null);
  assert.equal(countMoves(game(1).pgn), 3);
  assert.equal(countMoves("[Event \"x\"]\n\n1. e4 e5 2. Nf3 Nc6 1/2-1/2"), 2);
});

test("checks are frequent during play and slow down after it", () => {
  assert.equal(pace(0), 300);
  assert.equal(pace(HOUR), 600);
  assert.equal(pace(12 * HOUR), 2 * HOUR);
  assert.equal(pace(30 * 24 * HOUR), 6 * HOUR);
});

test("an account is checked only when it is due, each at its own pace", async () => {
  library = open("bob, idle");
  fail["idle/games/2026/12"] = () => Response.json({ games: [] });
  await collect();
  assert.equal(account().next_check, NOW + 600);
  assert.equal(account("idle").next_check, NOW + 6 * HOUR);
  calls = [];
  later(300); await collect();
  assert.equal(calls.length, 0);
  later(300); await collect();
  assert.deepEqual(calls.map((c) => c.path), ["bob/games/2026/12"]);
  assert.ok(calls[0]!.etag);
  assert.equal(count(), 1);
});

test("a new game is added once and speeds up the checks", async () => {
  months["2026/12"] = [game(1, NOW - 48 * HOUR)];
  await collect();
  assert.equal(account().next_check, NOW + 6 * HOUR);
  later(6 * HOUR);
  months["2026/12"] = [game(1, NOW - 48 * HOUR), game(2, Date.now() / 1000 - 60)];
  await collect();
  assert.equal(count(), 2);
  assert.equal(account().next_check, Date.now() / 1000 + 300);
});

test("a failed check keeps the games, marks nothing as collected, and backs off", async () => {
  listed = ["2026/11", "2026/12"];
  months["2026/11"] = [game(9, NOW - 40 * 24 * HOUR)];
  fail["bob/games/2026/11"] = () => new Response("", { status: 429, headers: { "retry-after": "900" } });
  await collect();
  assert.equal(count(), 1);
  assert.equal(account().next_check, NOW + 900);
  assert.equal(account().last_success, null);
  assert.match((await tool("find_games")).warnings.join(), /429.*older months/s);
  fail["bob/games/2026/11"] = () => { throw new TypeError("network"); };
  later(900); await collect();
  assert.equal(account().next_check, Date.now() / 1000 + 600);
  fail = {};
  later(600); await collect();
  assert.equal(count(), 2);
  assert.equal(account().failures, 0);
  assert.equal((await tool("find_games")).warnings, undefined);
});

test("a month with a game in an unexpected form is not half saved or marked", async () => {
  for (const bad of [{ ...game(2), uuid: undefined }, { ...game(2), black: { username: "other", result: "win" } }]) {
    months["2026/12"] = [game(1), bad];
    await collect();
    assert.equal(count(), 0);
    assert.ok(account().problem);
    later(24 * HOUR);
  }
  fail["bob/games/2026/12"] = () => new Response("<html>");
  fail["bob/games/2027/01"] = () => new Response("<html>");
  await collect();
  assert.equal(count(), 0);
  assert.ok(account().problem);
});

test("many months are collected over several runs, newest first, then left alone", async () => {
  listed = Array.from({ length: 20 }, (_, i) => `${2025 + Math.floor((i + 4) / 12)}/${String((i + 4) % 12 + 1).padStart(2, "0")}`);
  listed.forEach((m, i) => { months[m] = [game(i, NOW - (19 - i) * 30 * 24 * HOUR)]; });
  await collect();
  assert.equal(calls[1]!.path, "bob/games/2026/12");
  assert.equal(count(), 8);
  later(300); await collect();
  later(300); await collect();
  assert.equal(count(), 20);
  later(HOUR); calls = []; await collect();
  assert.deepEqual(calls.map((c) => c.path), ["bob/games/2026/12"]);
});

test("around New Year both months are checked, also before the list has the new one", async () => {
  await collect();
  later(8 * HOUR);
  months["2026/12"]!.push(game(2, Date.now() / 1000 - 60)); // still December in America
  months["2027/01"] = [game(3, Date.now() / 1000 - 30)];
  await collect();
  assert.equal(count(), 3);
  later(3 * 24 * HOUR); await collect();
  calls = []; later(24 * HOUR); await collect();
  assert.ok(!calls.some((c) => c.path === "bob/games/2026/12"));
});

test("an accuracy that comes later is added", async () => {
  await collect();
  later(HOUR);
  months["2026/12"] = [game(1, NOW - HOUR, { accuracies: { white: 72.2, black: 88.1 } })];
  await collect();
  const [row] = (await tool("find_games")).games;
  assert.equal(row.accuracy, 88.1);
  assert.equal(row.opponent_accuracy, 72.2);
});

test("an agent gets a game that just ended, without hammering chess.com", async () => {
  await collect();
  later(120);
  months["2026/12"]!.push(game(2, Date.now() / 1000 - 10));
  assert.equal((await tool("find_games")).games[0].id, "id-2");
  calls = [];
  await tool("find_games"); await tool("summarize_games");
  assert.equal(calls.length, 0);
});

test("the tools filter, page, count and read", async () => {
  months["2026/12"] = [
    game(1, NOW - 5 * HOUR),
    game(2, NOW - 4 * HOUR, { white: { username: "BOB", rating: 1010, result: "checkmated" }, black: { username: "a_b", rating: 1200, result: "win" }, eco: "https://www.chess.com/openings/Queens-Gambit-Declined-3.Nc3", pgn: '[ECO "D30"]\n\n1. d4 d5 0-1' }),
    game(3, NOW - 3 * HOUR, { white: { username: "Rival", rating: 900, result: "stalemate" }, black: { username: "bob", rating: 1000, result: "stalemate" } }),
    game(4, NOW - 60 * HOUR, { time_class: "blitz", rated: false }),
  ];
  const ids = async (f: Record<string, unknown>) => (await tool("find_games", f)).games.map((g: { id: string }) => g.id);
  assert.deepEqual(await ids({}), ["id-3", "id-2", "id-1", "id-4"]);
  assert.deepEqual(await ids({ result: "loss" }), ["id-2"]);
  assert.deepEqual(await ids({ color: "white" }), ["id-2"]);
  assert.deepEqual(await ids({ opening: "caro-kann" }), ["id-3", "id-1", "id-4"]);
  assert.deepEqual(await ids({ opening: "queen's gambit" }), ["id-2"]);
  assert.deepEqual(await ids({ opening: "D3" }), ["id-2"]);
  assert.deepEqual(await ids({ opponent: "a_" }), ["id-2"]);
  assert.deepEqual(await ids({ opponent: "%" }), []);
  assert.deepEqual(await ids({ rated: false }), ["id-4"]);
  assert.deepEqual(await ids({ max_opponent_rating: 1000 }), ["id-3"]);
  assert.deepEqual(await ids({ from: "2026-12-31" }), ["id-3", "id-2", "id-1"]);
  assert.deepEqual(await ids({ to: "2026-12-30" }), ["id-4"]);
  assert.deepEqual(await ids({ from: "2026-12", to: "2026-12", limit: 1, oldest_first: true }), ["id-4"]);
  assert.deepEqual(await ids({ from: "2026-12-31T12:30:00-05:00" }), ["id-3", "id-2"]);
  const page = await tool("find_games", { limit: 3 });
  assert.equal(page.total, 4);
  assert.equal(page.next_offset, 3);
  assert.equal((await tool("find_games", { limit: 3, offset: 3 })).next_offset, undefined);

  const { total, groups } = await tool("summarize_games", { group_by: "opening" });
  assert.deepEqual([total.games, total.wins, total.losses, total.draws, total.score_percent], [4, 2, 1, 1, 62.5]);
  assert.equal(groups[0].group, "Caro Kann Defense");
  assert.equal(groups.length, 2);
  assert.equal((await tool("summarize_games", { opponent: "nobody" })).total.games, 0);

  const read = await tool("get_games", { ids: ["id-1", "nope"] });
  assert.match(read, /1\. e4 c6 2\. Nf3 d5 3\. exd5 0-1/);
  assert.match(read, /Not found: nope/);
  assert.match(await tool("get_games", { ids: ["id-1"], clocks: true }), /%clk 0:14:49\.5/);
  assert.equal((await tool("collection_status")).accounts[0].games, 4);
});

const analysis = async (body?: unknown, query = "") => {
  const res = await call(new Request("https://library/analysis" + query, body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }));
  return { status: res.status, body: await res.json() as any };
};
const mistake = (ply: number, extra: Record<string, unknown> = {}) => ({
  ply, mine: true, severity: "blunder", phase: "opening", kind: "lost_material", piece: "knight",
  played: "2... Nf6", best: "2... d5", played_line: "2... Nf6 3. e5", best_line: "2... d5 3. exd5",
  score_before: "+0.10", score_after: "-3.00", win_drop: 24.1, clock: 100, spent: 3, fen: "fen", ...extra,
});
const result = (n: number, errors: unknown[] = [], extra: Record<string, unknown> = {}) => ({
  account: "bob", id: `id-${n}`, engine: "Stockfish", nodes: 1000, average_loss: 40, opponent_average_loss: 60,
  pgn: '[White "Rival"]\n\n1. e4 { [%clk 0:14:49.5] } { [%eval 0.3] } 1... c6 0-1', errors, ...extra,
});

test("games wait for analysis, newest first, until a result or a problem is stored", async () => {
  months["2026/12"] = [
    game(1, NOW - 5 * HOUR), game(2, NOW - 4 * HOUR), game(3, NOW - 3 * HOUR),
    game(4, NOW - 2 * HOUR, { rules: "chess960" }), game(5, NOW - HOUR, { pgn: undefined }),
  ];
  await collect();
  const { body } = await analysis();
  assert.equal(body.waiting, 3);
  assert.deepEqual(body.games.map((g: { id: string }) => g.id), ["id-3", "id-2", "id-1"]);
  assert.deepEqual(Object.keys(body.games[0]), ["account", "id", "color", "pgn"]);
  // They are now reserved. A game whose job never answers is handed out again.
  const again = (await analysis()).body;
  assert.deepEqual([again.waiting, again.games.length], [3, 0]);
  later(31 * 60);
  assert.deepEqual((await analysis(undefined, "?limit=1")).body.games.map((g: { id: string }) => g.id), ["id-3"]);
  assert.deepEqual((await analysis(undefined, "?limit=1")).body.games.map((g: { id: string }) => g.id), ["id-2"]);

  assert.equal((await analysis(result(3, [mistake(4)]))).status, 200);
  assert.equal((await analysis({ account: "bob", id: "id-2", problem: "unreadable" })).status, 200);
  assert.deepEqual((await analysis()).body.games.map((g: { id: string }) => g.id), ["id-1"]);
  const [status] = (await tool("collection_status")).accounts;
  assert.deepEqual([status.analyzed, status.waiting_for_analysis], [1, 1]);

  const read = async (args: Record<string, unknown>) => (await rpc("tools/call", { name: "get_analysis", arguments: args })).result.content[0].text;
  const text = await read({ ids: ["id-3", "id-2", "id-1", "nope"] });
  assert.match(text, /1\. e4 \{ \[%eval 0\.3\] \} 1\.\.\. c6/);
  assert.match(text, /id-2: could not be analyzed \(unreadable\)\n\n; id-1: not analyzed yet\n\n; Not found: nope/);
  assert.match(await read({ ids: ["id-3"], clocks: true }), /%clk/);
});

test("a puzzle is stored with its mistake, and a broken one is refused", async () => {
  months["2026/12"] = [game(1, NOW - HOUR)];
  await collect();
  const puzzle = { before: "4k3/8/8/8/8/8/8/4K2R b K - 3 2", last: "Kf8", line: ["h1h8"], san: ["Rh8+"], also_wins: null, mate_in: null, score: 5.2, rest: null };
  for (const bad of [{ san: ["Rh8+", "Kg7"] }, { rest: "a } b" }, { before: 'x"]' }]) assert.equal((await analysis(result(1, [mistake(4, { puzzle: { ...puzzle, ...bad } })]))).status, 400);
  assert.equal((await analysis(result(1, [mistake(4, { puzzle }), mistake(6, { puzzle: null }), mistake(8)]))).status, 200);
  assert.deepEqual(db.prepare("SELECT puzzle FROM mistakes ORDER BY ply").all().map((row) => JSON.parse(String(row.puzzle))), [puzzle, null, null]);
});

test("a game that never gets an answer is given up after five tries", async () => {
  await collect();
  // The table as it was before tries were counted.
  db.exec("DROP TABLE handed_out; CREATE TABLE handed_out (account TEXT NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (account, id))");
  library = open();
  for (let i = 0; i < 5; i++) {
    assert.equal((await analysis()).body.games.length, 1);
    assert.equal((await analysis()).body.games.length, 0);
    later(31 * 60);
  }
  assert.deepEqual((await analysis()).body, { waiting: 0, games: [] });
  const text = (await rpc("tools/call", { name: "get_analysis", arguments: { ids: ["id-1"] } })).result.content[0].text;
  assert.match(text, /could not be analyzed \(no answer after 5 tries\)/);
});

test("a wrong result is refused and stores nothing, and a second result replaces the first", async () => {
  await collect();
  assert.equal((await analysis({ account: "bob", id: "id-1" })).status, 400);
  assert.equal((await analysis(result(1, [mistake(2, { severity: "bad" })]))).status, 400);
  assert.equal((await analysis(result(9))).status, 404);
  assert.equal((await analysis()).body.waiting, 1);
  await analysis(result(1, [mistake(2), mistake(4)]));
  await analysis(result(1, [mistake(6)]));
  assert.equal((await tool("find_mistakes")).total, 1);
});

test("the analysis starts for a new game at once, for old ones every three hours, and never for nothing", async () => {
  const starts: { minutes: string; auth: string | null }[] = [];
  let status = 200;
  const chess = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    if (!String(input).startsWith("https://api.github.com/")) return chess(input, init);
    assert.equal(String(input), "https://api.github.com/repos/me/runner/actions/workflows/analyze.yml/dispatches");
    starts.push({ minutes: JSON.parse(String(init!.body)).inputs.minutes, auth: new Headers(init!.headers).get("authorization") });
    return new Response(null, { status });
  };
  const ran = async (seconds: number) => { later(seconds); starts.length = 0; await collect(); return starts.map((s) => s.minutes); };

  assert.deepEqual(await ran(0), []); // not set up
  library = open("bob", { RUNNER_REPO: "me/runner", RUNNER_TOKEN: " token\n" });
  assert.deepEqual(await ran(0), ["5"]);
  assert.equal(starts[0]!.auth, "Bearer token");
  assert.deepEqual(await ran(600), []);
  months["2026/12"]!.push(game(2, Date.now() / 1000));
  assert.deepEqual(await ran(900), ["2"]);
  assert.deepEqual(await ran(300), []);
  assert.deepEqual(await ran(3 * HOUR), ["5"]);

  status = 401;
  assert.deepEqual(await ran(3 * HOUR), ["5"]);
  assert.match((await tool("collection_status")).analysis_problem, /401.*expired/);
  months["2026/12"]!.push(game(3, Date.now() / 1000));
  assert.deepEqual(await ran(1500), []); // waits after a failure, also with a new game
  status = 200;
  assert.deepEqual(await ran(1.5 * HOUR), ["5"]);
  assert.equal((await tool("collection_status")).analysis_problem, undefined);

  for (const n of [1, 2, 3]) await analysis(result(n));
  assert.deepEqual(await ran(24 * HOUR), []);
});

test("the machines on Cloudflare start for a new game at once, and more of them for a backlog", async () => {
  const jobs: { key: string; machines: number; minutes: number }[] = [];
  let answer = async () => ({ started: 1, problem: null as string | null });
  const STOCKFISH = { start: (job: (typeof jobs)[number]) => { jobs.push(job); return answer(); } };
  const ran = async (seconds: number) => { later(seconds); jobs.length = 0; await collect(); return jobs.map((j) => j.machines); };
  // RUNNER decides, also when both are set up.
  library = open("bob", { RUNNER: "cloudflare", STOCKFISH, ANALYSIS_KEY: " key\n", RUNNER_REPO: "me/runner", RUNNER_TOKEN: "token" });
  assert.deepEqual(await ran(0), [1]);
  assert.deepEqual(jobs[0], { key: "key", machines: 1, minutes: 30 });
  assert.deepEqual(await ran(300), []);
  months["2026/12"]!.push(game(2, Date.now() / 1000));
  assert.deepEqual(await ran(300), [1]);

  // A job has both games now. They come back if it gives no answer.
  await analysis();
  assert.deepEqual(await ran(900), []);
  assert.deepEqual(await ran(1000), [1]);

  for (let n = 3; n <= 43; n++) months["2026/12"]!.push(game(n, Date.now() / 1000));
  assert.deepEqual(await ran(900), [3]);

  answer = async () => ({ started: 0, problem: "This month's limit is used up." });
  assert.deepEqual(await ran(900), [3]);
  assert.match((await tool("collection_status")).analysis_problem, /limit/);
  assert.deepEqual(await ran(900), []);
  answer = async () => { throw new Error("gone"); };
  assert.deepEqual(await ran(1000), [3]);
  assert.match((await tool("collection_status")).analysis_problem, /could not be started: gone/);
});

test("mistakes can be found and counted", async () => {
  months["2026/12"] = [
    game(1, NOW - 5 * HOUR), game(2, NOW - 4 * HOUR), game(3, NOW - 3 * HOUR),
    game(4, NOW - 2 * HOUR, { eco: "https://www.chess.com/openings/Queens-Gambit" }),
  ];
  await collect();
  await analysis(result(1, [mistake(2), mistake(4, { severity: "mistake", win_drop: 12, phase: "endgame", clock: 10, spent: 90 }), mistake(5, { mine: false })]));
  await analysis(result(2, [mistake(6, { severity: "inaccuracy", win_drop: 6 })], { average_loss: 20 }));
  await analysis(result(4, [mistake(8, { kind: "missed_mate", win_drop: 50, clock: null, spent: null })]));

  const plies = async (f: Record<string, unknown>) => (await tool("find_mistakes", f)).mistakes.map((m: { game: string; win_drop: number }) => `${m.game} ${m.win_drop}`);
  assert.deepEqual(await plies({}), ["id-4 50", "id-1 24.1", "id-1 12"]);
  assert.deepEqual(await plies({ min_severity: "inaccuracy", opening: "caro" }), ["id-2 6", "id-1 24.1", "id-1 12"]);
  assert.deepEqual(await plies({ phase: "endgame" }), ["id-1 12"]);
  assert.deepEqual(await plies({ kind: "missed_mate", piece: "knight" }), ["id-4 50"]);
  assert.equal((await tool("find_mistakes", { by: "opponent" })).total, 1);
  const page = await tool("find_mistakes", { limit: 1, worst_first: true });
  assert.deepEqual([page.total, page.next_offset, page.games_not_analyzed_yet, page.mistakes[0].win_drop], [3, 1, 1, 50]);

  const { total, groups } = await tool("summarize_mistakes", { group_by: "opening" });
  assert.deepEqual([total.games, total.moves_marked, total.blunders, total.mistakes, total.per_game], [3, 3, 2, 1, 1]);
  // The clean game still counts, or the rate per game would be too high.
  assert.deepEqual(groups.map((g: any) => [g.group, g.games, g.moves_marked, g.average_loss]), [["Caro Kann Defense", 2, 2, 30], ["Queens Gambit", 1, 1, 40]]);
  const by = async (group_by: string) => (await tool("summarize_mistakes", { group_by })).groups.map((g: any) => [g.group, g.games, g.moves_marked]);
  assert.deepEqual(await by("phase"), [["opening", 2, 2], ["endgame", 1, 1]]);
  assert.deepEqual(await by("time_left"), [["30 s to 2 min", 1, 1], ["under 30 s", 1, 1], ["unknown", 1, 1]]);
  assert.deepEqual(await by("time_spent"), [["over 60 s", 1, 1], ["under 5 s", 1, 1], ["unknown", 1, 1]]);
  assert.deepEqual(await by("move_number"), [[1, 1, 1], [2, 1, 1], [4, 1, 1]]);
  assert.equal((await tool("summarize_mistakes", { opponent: "nobody" })).total.games, 0);
});

test("wrong input gives an error the agent can act on", async () => {
  assert.match(await tool("find_games", { account: "someone" }), /Accounts: bob/);
  assert.match(await tool("find_games", { from: "yesterday" }), /2026-12-31/);
  assert.match(await tool("find_games", { from: "2026-12-31T99:00:00Z" }), /not a valid time/);
  library = open("");
  assert.match(await tool("find_games"), /No chess.com accounts are collected for Bob/);
});

test("every tool is marked as read-only, except those that save", async () => {
  const { result } = await rpc("tools/list", {});
  assert.equal(result.tools.length, 18);
  assert.deepEqual(result.tools.filter((t: { annotations: { readOnlyHint: boolean } }) => !t.annotations.readOnlyHint).map((t: { name: string }) => t.name), ["save_edition", "add_note", "pick_puzzles", "take_back"]);
});
