// Several invented people in front of the real Worker, directory and libraries. What one
// person may not see must not reach them by any page, tool or link.
import { test, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.ts";
import { addPerson, approveAccount, claimAccount, endLink, linkCoach, type Person } from "../src/directory.ts";
import type { Sql } from "../src/games.ts";
import { Library } from "../src/library.ts";
import { directory, memory, OWNER, signedIn } from "./fakes.ts";

const ORIGIN = "https://app.test";
let libraries: Map<string, { library: Library; sql: Sql; visits: string[] }>;
let env: Parameters<typeof worker.fetch>[1], sql: Sql;
let ann: Person, cy: Person, dan: Person;

const libraryNamed = (name: string) => {
  let found = libraries.get(name);
  if (!found) {
    const { sql } = memory();
    found = { sql, visits: [], library: new Library({ storage: { sql, transactionSync: (work: () => void) => work() } } as unknown as DurableObjectState, {} as ConstructorParameters<typeof Library>[1]) };
    libraries.set(name, found);
  }
  return found;
};
const insert = (to: Sql, table: string, row: Record<string, string | number>) =>
  to.exec(`INSERT INTO ${table} (${Object.keys(row)}) VALUES (${Object.keys(row).map(() => "?")})`, ...Object.values(row));

// One game and one analysis, both with a word that only this player has.
function fill(name: string, player: string, account: string) {
  const { sql } = libraryNamed(name), secret = `secret-of-${account}`;
  insert(sql, "games", { account, id: `game-${account}`, url: "https://www.chess.com/game/live/7", month: "2026-12", ended_at: 1_798_000_000, color: "white", result: "win", ending: "resigned", opponent: secret, rules: "chess", time_class: "rapid", moves: 9, pgn: `1. e4 { ${secret} } *` });
  insert(sql, "editions", { player, no: 1, date: "2026-12-31", headline: secret, accounts: "[]", draft: "{}", saved_at: 1, body: JSON.stringify({
    player, no: 1, date: "2026-12-31", lead: { head: secret, text: "Text.", confidence: "Firm." }, briefs: [], checks: [], method: [], positions: [],
    puzzles: [{ id: `game-${account}-5`, game: `game-${account}`, url: "https://www.chess.com/game/live/7", played: "3. Ng5", fen: "4k3/8/8/8/8/8/8/4K2R w K - 3 26", before: "4k3/8/8/8/8/8/8/4K2R b K - 3 24", last: "Kh8", line: [], san: ["Kf8"], also_wins: null, mate_in: null, score: 4.4, rest: null, why: secret }],
  }) });
  insert(sql, "progress", { player, puzzle: `of-${secret}`, gap: 1, due: 1, seen: 1, solved: 1, missed: 0 });
}

beforeEach(() => {
  mock.method(console, "error", () => {});
  globalThis.fetch = async () => { throw new TypeError("offline"); };
  libraries = new Map();
  const made = directory({ OWNER, CHESS_USERS: "bob1" });
  sql = made.sql;
  env = {
    ACCESS_KEY: "key", ANALYSIS_KEY: "engine", DIRECTORY: made.binding,
    LIBRARY: { idFromName: (name: string) => name, get: (name: string) => ({ fetch: async (request: Request) => { const l = libraryNamed(name); l.visits.push(new URL(request.url).pathname); return l.library.fetch(request); } }) },
  } as unknown as typeof env;
  ann = addPerson(sql, "Ann", "ann@example.com", false);
  cy = addPerson(sql, "Cy", "cy@example.com", true);
  dan = addPerson(sql, "Dan", "dan@example.com", false);
  for (const [who, account] of [[ann, "ann1"], [dan, "dan1"]] as const) { claimAccount(sql, who.id, account); approveAccount(sql, account); }
  fill("main", "Bob", "bob1"); fill(ann.id, "Ann", "ann1"); fill(dan.id, "Dan", "dan1");
});

const send = (email: string | null, path: string, init?: RequestInit) => worker.fetch(
  new Request(ORIGIN + path, init) as Request<unknown, IncomingRequestCfProperties>, env, email ? signedIn(email) : {} as ExecutionContext);
const post = (email: string | null, path: string, body?: string) => send(email, path, { method: "POST", headers: { origin: ORIGIN }, ...(body && { body }) });
async function rpc(email: string, method: string, params: object) {
  const res = await send(email, "/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const body = await res.text();
  return { status: res.status, text: body, ...JSON.parse(body.match(/^data: (.*)$/m)?.[1] ?? body) };
}
const PAGES = ["", "/1", "/1/puzzles.pgn", "/analyses", "/puzzles", "/puzzles/solve", "/progress"];
const TOOLS = { find_games: {}, get_games: { ids: ["game-ann1", "game-bob1", "game-dan1"] }, get_analysis: { ids: ["game-ann1"] }, summarize_games: { group_by: "opponent" }, find_mistakes: {}, summarize_mistakes: {}, edition_numbers: {}, read_editions: { no: 1 }, read_puzzles: {}, collection_status: {} };
const others = (text: string, mine: string[]) => ["bob1", "ann1", "dan1"].filter((a) => !mine.includes(a) && text.includes(`secret-of-${a}`));

test("each person reads their own pages, and nobody else's", async () => {
  const home = { "bob@example.com": ["Bob", "bob1"], "ann@example.com": ["Ann", "ann1"], "dan@example.com": ["Dan", "dan1"] } as const;
  for (const [email, [name, account]] of Object.entries(home)) {
    assert.match(await (await send(email, "/paper")).text(), new RegExp(`secret-of-${account}`));
    for (const player of ["Bob", "Ann", "Dan", "Cy", "ann", "Nobody"]) {
      for (const page of PAGES.slice(1)) {
        const res = await send(email, `/paper/${player}${page}`), text = await res.text();
        assert.equal(res.status, player === name ? 200 : 404, `${email} ${player}${page}`);
        assert.deepEqual(others(text, [account]), []);
      }
    }
  }
  // Not let in, or not signed in.
  for (const email of ["eve@example.com", null]) for (const page of PAGES) assert.equal((await send(email, `/paper/Ann${page}`)).status, 403);
});

test("a coach reads a linked player's pages until the link ends, and changes nothing", async () => {
  const see = async () => Promise.all(PAGES.slice(1).map(async (page) => (await send("cy@example.com", `/paper/Ann${page}`)).status));
  assert.deepEqual(new Set(await see()), new Set([404]));
  linkCoach(sql, ann.id, "Cy");
  assert.deepEqual(new Set(await see()), new Set([200]));
  assert.ok(!(await (await send("cy@example.com", "/paper/Ann/1")).text()).includes('id="sharing"'));
  assert.ok((await (await send("ann@example.com", "/paper/Ann/1")).text()).includes('id="sharing"'));
  const before = libraryNamed(ann.id).sql.exec("SELECT * FROM progress").toArray();
  const record = JSON.stringify({ records: [{ puzzle: "x-1", gap: 1, due: 2, seen: 3, solved: 1, missed: 0 }] });
  for (const [path, body] of [["/paper/Ann/1/share"], ["/paper/Ann/1/unshare"], ["/paper/Ann/progress", record]] as const) assert.equal((await post("cy@example.com", path, body)).status, 404);
  assert.deepEqual(libraryNamed(ann.id).sql.exec("SELECT * FROM progress").toArray(), before);
  assert.equal((await post("ann@example.com", "/paper/Ann/progress", record)).status, 200);
  for (const player of ["Bob", "Dan"]) assert.equal((await send("cy@example.com", `/paper/${player}/1`)).status, 404);
  endLink(sql, ann.id, cy.id);
  assert.deepEqual(new Set(await see()), new Set([404]));
});

test("the tools give each person their own games, and a coach those of the linked player", async () => {
  linkCoach(sql, ann.id, "Cy");
  const people = { "bob@example.com": ["bob1"], "ann@example.com": ["ann1"], "dan@example.com": ["dan1"], "cy@example.com": [] as string[] };
  for (const [email, mine] of Object.entries(people)) {
    for (const [name, args] of Object.entries(TOOLS)) {
      const own = await rpc(email, "tools/call", { name, arguments: args });
      assert.deepEqual(others(own.text, mine), [], `${email} ${name}`);
      for (const player of ["Bob", "Ann", "Dan", "Nobody"]) {
        const res = await rpc(email, "tools/call", { name, arguments: { ...args, player } });
        const allowed = email === "cy@example.com" && player === "Ann" ? ["ann1"] : mine;
        assert.deepEqual(others(res.text, allowed), [], `${email} ${name} ${player}`);
        assert.equal(/There is no player/.test(res.text), !(email.startsWith(player.toLowerCase()) || allowed.includes("ann1") && player === "Ann"), `${email} ${name} ${player}`);
      }
    }
  }
  assert.match((await rpc("cy@example.com", "tools/call", { name: "find_games", arguments: { player: "ann" } })).text, /secret-of-ann1/);
  assert.match((await rpc("cy@example.com", "tools/call", { name: "find_games", arguments: { player: "Dan" } })).text, /You can ask about: Cy, Ann\./);
  // Only someone with players to choose from is told about the choice.
  const schema = async (email: string) => (await rpc(email, "tools/list", {})).result.tools.map((t: any) => t.inputSchema.properties?.player?.description);
  assert.deepEqual(new Set((await schema("ann@example.com"))), new Set([undefined]));
  assert.ok((await schema("cy@example.com")).every((text: string) => text.includes("Cy, Ann")));
  assert.equal((await rpc("eve@example.com", "tools/list", {})).status, 403);
  // Two players in one request, and a forged note to the library.
  const two = ["Ann", "Cy"].map((player, id) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "find_games", arguments: { player } } }));
  assert.equal((await send("cy@example.com", "/mcp", { method: "POST", body: JSON.stringify(two) })).status, 400);
  const forged = { "x-ack-caller": encodeURIComponent(JSON.stringify({ player: "Ann", accounts: ["ann1"], own: true, by: "Ann", players: ["Ann"] })) };
  assert.equal((await send("dan@example.com", "/paper/Ann/1", { headers: forged })).status, 404);
  assert.match(await (await send("dan@example.com", "/paper", { headers: forged })).text(), /secret-of-dan1/);
});

test("a coach's analysis is saved with the player, under the coach's name", async () => {
  linkCoach(sql, ann.id, "Cy");
  const edition = { lead: { head: "Keep it up.", text: "You won.", confidence: "One game." }, games: [{ game: "game-ann1", text: "A win." }], method: ["Read the game."] };
  const save = (email: string, player?: string) => rpc(email, "tools/call", { name: "save_edition", arguments: { edition, date: "2027-01-01", ...(player && { player }) } });
  assert.match((await save("cy@example.com", "Ann")).text, /paper\/Ann\/2/);
  assert.match((await save("dan@example.com", "Ann")).text, /There is no player/);
  const body = (id: string, no: number) => JSON.parse(libraryNamed(id).sql.exec("SELECT body FROM editions WHERE no = ?", no).toArray()[0]?.body ?? "null");
  assert.deepEqual([body(ann.id, 2).player, body(ann.id, 2).by, body(dan.id, 2), body(cy.id, 1)], ["Ann", "Cy", null, null]);
  assert.match(await (await send("ann@example.com", "/paper/Ann/2")).text(), /By Cy, coach/);
});

test("a share link opens its own analysis, also the links from before there were other people", async () => {
  insert(libraryNamed("main").sql, "shares", { token: "o".repeat(32), player: "Bob", no: 1, created_at: 1 });
  assert.match(await (await send(null, `/s/${"o".repeat(32)}`)).text(), /secret-of-bob1/);
  assert.equal((await post("ann@example.com", "/paper/Ann/1/share")).status, 303);
  const link = (await (await send("ann@example.com", "/paper/Ann/1")).text()).match(/\/s\/[A-Za-z0-9_-]{32}/)![0];
  const text = await (await send(null, link)).text();
  assert.match(text, /secret-of-ann1/);
  assert.deepEqual(others(text, ["ann1"]), []);
  await post("ann@example.com", "/paper/Ann/1/unshare");
  assert.equal((await send(null, link)).status, 404);
});

test("the analysis job gets games of all players, and each result goes home", async () => {
  const job = (init: RequestInit = {}, query = "") => send(null, `/analysis${query}`, { ...init, headers: { authorization: "Bearer engine" } });
  const given = await (await job({}, "?limit=2")).json() as { waiting: number; games: { account: string }[] };
  assert.equal(given.games.length, 2);
  const rest = await (await job({}, "?limit=50")).json() as typeof given;
  assert.equal(rest.waiting, 3);
  assert.deepEqual([...given.games, ...rest.games].map((g) => g.account).sort(), ["ann1", "bob1", "dan1"]);
  const result = (account: string) => job({ method: "POST", body: JSON.stringify({ account, id: "game-ann1", problem: "test" }) });
  assert.deepEqual([(await result("ann1")).status, (await result("dan1")).status, (await result("nobody")).status], [200, 404, 404]);
  const done = (name: string) => libraryNamed(name).sql.exec("SELECT id FROM analyses").toArray().length;
  assert.deepEqual(["main", ann.id, dan.id].map(done), [0, 1, 0]);
});

test("the schedule visits only libraries that are due, and trouble in one does not stop the rest", async () => {
  const tick = () => worker.scheduled({} as ScheduledController, env);
  const visited = () => [...libraries].filter(([, l]) => l.visits.splice(0).includes("/collect")).map(([name]) => name).sort();
  const all = ["main", ann.id, dan.id].sort();
  await tick();
  assert.deepEqual(visited(), all); // and not Cy, who has no account
  assert.deepEqual(libraryNamed(ann.id).sql.exec("SELECT account FROM accounts").toArray().map((r) => r.account), ["ann1"]);
  await tick();
  assert.deepEqual(visited(), []);
  sql.exec("UPDATE people SET next_visit = 0");
  libraryNamed("main").library.fetch = async () => { throw new Error("down"); };
  await assert.rejects(tick(), /down/);
  assert.deepEqual(visited(), all);
  await assert.rejects(tick(), /down/);
  assert.deepEqual(visited(), ["main"]);
});
