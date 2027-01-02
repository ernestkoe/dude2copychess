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
let erased: string[] = [];
let env: Parameters<typeof worker.fetch>[1], sql: Sql;
let ann: Person, cy: Person, dan: Person;

const libraryNamed = (name: string) => {
  let found = libraries.get(name);
  if (!found) {
    const { sql } = memory();
    found = { sql, visits: [], library: new Library({ storage: { sql, transactionSync: (work: () => void) => work(), deleteAll: async () => { erased.push(name); } } } as unknown as DurableObjectState, {} as ConstructorParameters<typeof Library>[1]) };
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
  insert(sql, "notes", { text: secret, by: player, at: 1 });
  insert(sql, "picks", { id: `9-${account}`, puzzle: JSON.stringify({ id: `9-${account}`, url: null, fen: "4k3/8/8/8/8/8/8/4K2R w K - 3 26", played: "1. a3" }), why: secret, by: player, at: 1, after: 0 });
  insert(sql, "progress", { player, puzzle: `of-${secret}`, gap: 1, due: 1, seen: 1, solved: 1, missed: 0 });
}

beforeEach(() => {
  mock.method(console, "error", () => {});
  globalThis.fetch = async () => { throw new TypeError("offline"); };
  libraries = new Map();
  erased = [];
  const made = directory({ OWNER, CHESS_USERS: "bob1" });
  sql = made.sql;
  env = {
    ACCESS_KEY: "key", ANALYSIS_KEY: "engine", RUNNER: "cloudflare", DIRECTORY: made.binding,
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
const PAGES = ["", "/1", "/notes", "/1/puzzles.pgn", "/analyses", "/puzzles", "/puzzles/solve", "/progress"];
const TOOLS = { find_games: {}, get_games: { ids: ["game-ann1", "game-bob1", "game-dan1"] }, get_analysis: { ids: ["game-ann1"] }, summarize_games: { group_by: "opponent" }, find_mistakes: {}, summarize_mistakes: {}, edition_numbers: {}, read_editions: { no: 1 }, read_puzzles: {}, read_notes: {}, collection_status: {} };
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

const act = (email: string | null, deed: string, form: Record<string, string> = {}, origin = ORIGIN) =>
  send(email, "/people", { method: "POST", headers: { origin }, body: new URLSearchParams({ do: deed, ...form }) });
const people = async (email: string) => (await send(email, "/people")).text();
const table = (name: string) => sql.exec(`SELECT * FROM ${name}`).toArray().map((row) => ({ ...row }));

test("on the page of people, a player names accounts and chooses coaches", async () => {
  assert.equal((await act("ann@example.com", "account add", { account: " Ann2 " })).status, 303);
  assert.match(await people("ann@example.com"), /ann2<\/b>, waits for Bob/);
  assert.equal(table("accounts").find((a) => a.account === "ann2")!.approved, 0);
  assert.equal((await act("bob@example.com", "person approve", { account: "ann2" })).status, 303);
  assert.equal(table("accounts").find((a) => a.account === "ann2")!.approved, 1);
  // The accounts of others stay theirs, and the owner's own need no approval.
  const taken = await act("ann@example.com", "account add", { account: "dan1" });
  assert.equal(taken.status, 400);
  assert.match(await taken.text(), /role="alert">This account already belongs/);
  await act("ann@example.com", "account drop", { account: "dan1" });
  assert.ok(table("accounts").some((a) => a.account === "dan1"));
  await act("bob@example.com", "account add", { account: "bob2" });
  assert.equal(table("accounts").find((a) => a.account === "bob2")!.approved, 1);

  assert.equal((await act("ann@example.com", "coach link", { name: "Dan" })).status, 400);
  assert.equal((await act("ann@example.com", "coach link", { name: "cy" })).status, 303);
  assert.equal((await send("cy@example.com", "/paper/Ann/1")).status, 200);
  assert.match(await people("cy@example.com"), /Players you coach[\s\S]*Ann/);
  // Someone else cannot end it. The player can, and so can the coach.
  await act("dan@example.com", "coach end", { name: "Cy" });
  assert.equal(table("links").length, 1);
  await act("ann@example.com", "coach end", { name: "Cy" });
  assert.equal((await send("cy@example.com", "/paper/Ann/1")).status, 404);
  await act("ann@example.com", "coach link", { name: "Cy" });
  await act("cy@example.com", "player leave", { name: "Ann" });
  assert.equal(table("links").length, 0);
});

test("only the owner lets people in, and sees who they are", async () => {
  const eve = { name: "Eve", email: "eve@example.com", consent: "yes" };
  const all = () => JSON.stringify(["people", "logins", "accounts", "links"].map(table));
  await act("ann@example.com", "account add", { account: "ann2" });
  const before = all();
  for (const [deed, form] of Object.entries<Record<string, string>>({ "person add": eve, "person approve": { account: "ann2" }, "person refuse": { account: "ann2" }, "person coach": { name: "Ann", coach: "yes" }, "person remove": { name: "Dan", sure: "Dan" } })) {
    assert.equal((await act("ann@example.com", deed, form)).status, 400, deed);
    for (const email of ["eve@example.com", null]) assert.equal((await act(email, deed, form)).status, 403, deed);
    assert.equal((await act("bob@example.com", deed, form, "https://evil.test")).status, 403, deed);
  }
  assert.equal(all(), before);
  for (const name of ["Dan", "dan1", "Cy", "@example.com"]) assert.ok(!(await people("ann@example.com")).includes(name), name);
  assert.ok((await people("bob@example.com")).includes("dan@example.com"));

  assert.match(await (await act("bob@example.com", "person add", { ...eve, consent: "" })).text(), /parent/);
  assert.equal((await send("eve@example.com", "/people")).status, 403);
  assert.equal((await act("bob@example.com", "person add", eve)).status, 303);
  assert.match(await people("eve@example.com"), /None yet/);
  // The owner sees the person in the list, and still not the games.
  assert.equal((await send("bob@example.com", "/paper/Ann/1")).status, 404);
  assert.match(await (await act("bob@example.com", "person add", { name: "<b>", email: "x@example.com", consent: "yes" })).text(), /A name has/);
});

test("someone who stops being a coach loses the links for good", async () => {
  linkCoach(sql, ann.id, "Cy");
  await act("bob@example.com", "person coach", { name: "Cy" });
  await act("bob@example.com", "person coach", { name: "Cy", coach: "yes" });
  assert.equal((await send("cy@example.com", "/paper/Ann/1")).status, 404);
});

test("removing a person closes the way in first, and then deletes what was theirs", async () => {
  linkCoach(sql, ann.id, "Cy");
  await post("ann@example.com", "/paper/Ann/1/share");
  const link = (await (await send("ann@example.com", "/paper/Ann/1")).text()).match(/\/s\/[A-Za-z0-9_-]{32}/)![0];
  assert.equal((await act("bob@example.com", "person remove", { name: "Ann", sure: "ann" })).status, 400);
  assert.equal((await act("bob@example.com", "person remove", { name: "Bob", sure: "Bob" })).status, 400);
  assert.equal((await send("ann@example.com", "/paper")).status, 200);
  // The library does not answer. Nobody can open it, and the owner can try again.
  const { library } = libraryNamed(ann.id), works = library.fetch;
  library.fetch = async () => { throw new Error("down"); };
  assert.equal((await act("bob@example.com", "person remove", { name: "Ann", sure: "Ann" })).status, 500);
  library.fetch = works;
  assert.deepEqual([(await send("ann@example.com", "/paper")).status, (await send("cy@example.com", "/paper/Ann/1")).status, (await send(null, link)).status], [403, 404, 404]);
  assert.match(await people("bob@example.com"), /not deleted yet/);
  assert.equal((await act("bob@example.com", "person remove", { name: "Ann", sure: "Ann" })).status, 303);
  assert.deepEqual(erased, [ann.id]);
  assert.ok(!(await people("bob@example.com")).includes("Ann"));
  assert.ok(!["people", "logins", "accounts", "links", "share_links"].some((name) => JSON.stringify(table(name)).includes(ann.id)));
});

test("a coach sees whose pages these are, and the trainer neither shows nor keeps the coach's results as the player's", async () => {
  linkCoach(sql, ann.id, "Cy");
  const page = async (email: string, path: string) => (await send(email, path)).text();
  const own = await page("cy@example.com", "/paper"), front = await page("cy@example.com", "/paper/Ann");
  assert.match(own, /No game analysis yet[^]*Players you coach:[^]*href="\/paper\/Ann"/);
  assert.match(front, /reading the pages of <b>Ann<\/b> as a coach[^]*href="\/paper">Back to Cy[^]*Puzzles from Ann’s games/);
  for (const html of [front, await page("cy@example.com", "/paper/Ann/1"), await page("cy@example.com", "/paper/Ann/puzzles")]) {
    assert.match(html, /<nav[^>]*><a href="\/paper\/Ann"/);
    assert.ok(!html.includes('href="/people"'));
  }
  const data = async (email: string) => JSON.parse((await page(email, "/paper/Ann/puzzles/solve")).match(/id="data">([^]*?)<\/script>/)![1]!);
  const seen = await data("cy@example.com"), hers = await data("ann@example.com");
  assert.deepEqual([seen.save, seen.name, seen.progress], [null, "Ann", {}]);
  assert.deepEqual([hers.save, hers.name, Object.keys(hers.progress)], ["/paper/Ann/progress", null, ["of-secret-of-ann1"]]);
  assert.ok(!(await page("ann@example.com", "/paper")).includes('class="switch"'));
});

test("player and coach write notes, and a coach deletes only their own", async () => {
  linkCoach(sql, ann.id, "Cy");
  const write = (email: string | null, form: Record<string, string>, origin = ORIGIN) => send(email, "/paper/Ann/notes", { method: "POST", headers: { origin }, body: new URLSearchParams(form) });
  const notes = () => libraryNamed(ann.id).sql.exec("SELECT id, by, text FROM notes ORDER BY id").toArray().map((n) => [n.id, n.by, n.text]);
  const first = notes();
  assert.equal((await write("dan@example.com", { text: "x" })).status, 404);
  assert.equal((await write("bob@example.com", { text: "x" })).status, 404);
  assert.equal((await write(null, { text: "x" })).status, 403);
  assert.equal((await write("cy@example.com", { text: "x" }, "https://evil.test")).status, 403);
  for (const text of ["", " ", "x".repeat(2001)]) assert.equal((await write("cy@example.com", { text })).status, 400);
  assert.equal((await write("cy@example.com", { delete: "1" })).status, 400);
  assert.deepEqual(notes(), first);
  assert.equal((await write("cy@example.com", { text: "Look at <b>the</b>\r\nknight." })).status, 303);
  assert.deepEqual(notes()[1], [2, "Cy", "Look at <b>the</b>\nknight."]);
  assert.match(await (await send("ann@example.com", "/paper")).text(), /<b>Cy<\/b>[^]*Look at &lt;b&gt;the/);
  await write("cy@example.com", { delete: "2" });
  await write("ann@example.com", { delete: "1" });
  assert.deepEqual(notes(), []);
});

test("through the tools, a coach notes and picks puzzles for the linked player only", async () => {
  linkCoach(sql, ann.id, "Cy");
  const { sql: hers } = libraryNamed(ann.id);
  const made = { before: "4k3/8/8/8/8/8/8/4K2R b K - 3 24", last: "Kh8", line: ["e1f1"], san: ["Kf1"], also_wins: null, mate_in: null, score: 4, rest: null };
  insert(hers, "mistakes", { account: "ann1", id: "game-ann1", ply: 48, mine: 1, severity: "blunder", phase: "endgame", kind: "other", piece: "king", played: "25. Ke2", best: "Kf1", played_line: "", best_line: "", score_before: "1", score_after: "0", win_drop: 30, fen: "4k3/8/8/8/8/8/8/4K2R w K - 3 25", puzzle: JSON.stringify(made) });
  const use = async (email: string, name: string, args: object) => (await rpc(email, "tools/call", { name, arguments: { player: "Ann", ...args } })).text as string;
  const pick = { puzzles: [{ game: "game-ann1", played: "25. Ke2", why: "Count the checks." }, { game: "game-ann1", played: "1. e4" }] };
  for (const [name, args] of Object.entries({ add_note: { text: "x" }, pick_puzzles: pick, take_back: { note: 1 } })) assert.match(await use("dan@example.com", name, args), /There is no player/);
  const answer = await use("cy@example.com", "pick_puzzles", pick);
  assert.match(answer, /\[\\"7-48\\"\]/);
  assert.match(answer, /gives no fair puzzle/);
  const html = await (await send("ann@example.com", "/paper/Ann/puzzles/solve")).text(), data = JSON.parse(html.match(/id="data">([^]*?)<\/script>/)![1]!);
  assert.deepEqual(data.puzzles.at(-1).picked, { by: "Cy", why: "Count the checks." });
  assert.match(await (await send("ann@example.com", "/paper/Ann/puzzles")).text(), /Picked by Cy/);
  for (const [about, which, ok] of [["analysis", "1", true], ["analysis", "9", false], ["game", "game-ann1", true], ["game", "game-dan1", false], ["puzzle", "7-48", true], ["puzzle", "no", false]] as const) {
    assert.equal(/saved/.test(await use("cy@example.com", "add_note", { text: "See this.", about, which })), ok, `${about} ${which}`);
  }
  assert.match(await use("ann@example.com", "read_notes", {}), /See this[^]*Count the checks/);
  assert.match(await use("cy@example.com", "take_back", { puzzle: "9-ann1" }), /nothing of yours/);
  assert.match(await use("cy@example.com", "take_back", { puzzle: "7-48" }), /deleted/);
  assert.match(await use("ann@example.com", "take_back", { puzzle: "9-ann1" }), /deleted/);
});

const moreGames = (name: string, account: string, kind: string, from: number, to: number) => {
  for (let n = from; n <= to; n++) insert(libraryNamed(name).sql, "games", { account, id: `${kind}-${account}-${n}`, month: "2026-12", ended_at: 1_798_000_000 + n, color: "white", result: "win", opponent: "x", rules: "chess", time_class: kind, moves: 9, pgn: "1. e4 *" });
};
const handOut = async (limit: number) => (await (await send(null, `/analysis?limit=${limit}`, { headers: { authorization: "Bearer engine" } })).json()) as { waiting: number; games: { account: string; id: string }[] };
const tally = (games: { account: string }[]) => ["ann1", "bob1", "dan1"].map((a) => games.filter((g) => g.account === a).length);

test("players take turns in the analysis, newest games first, and nothing is left unused", async () => {
  moreGames("main", "bob1", "rapid", 1, 60);
  moreGames(ann.id, "ann1", "rapid", 1, 60);
  const { waiting, games } = await handOut(21);
  // Dan has one game. The others share the rest.
  assert.deepEqual([waiting, games.length, tally(games)[2]], [123, 21, 1]);
  for (const n of tally(games).slice(0, 2)) assert.ok(n >= 7, String(tally(games)));
  assert.ok(games.some((g) => g.id === "rapid-ann1-60") && games.some((g) => g.id === "rapid-bob1-60"));
});

test("a new player starts with the newest 200 rapid games, and the owner has all", async () => {
  moreGames("main", "bob1", "blitz", 1, 5);
  moreGames(ann.id, "ann1", "rapid", 1, 230);
  moreGames(ann.id, "ann1", "blitz", 300, 305);
  const first = await handOut(50);
  assert.equal(first.waiting, 6 + 200 + 1);
  const { sql: hers } = libraryNamed(ann.id);
  const all: string[] = [];
  for (let n = 0; n < 6; n++) all.push(...(n ? await handOut(50) : first).games.filter((g) => g.account === "ann1").map((g) => g.id));
  assert.deepEqual([all.length, all.includes("rapid-ann1-31"), all.includes("rapid-ann1-30"), all.some((id) => id.startsWith("blitz"))], [200, true, false, false]);
  // A game played later is analyzed too. An account that was taken off is not.
  hers.exec("INSERT INTO analyses (account, id, analyzed_at) SELECT account, id, 1 FROM handed_out");
  hers.exec("DELETE FROM handed_out");
  moreGames(ann.id, "ann1", "rapid", 400, 400);
  assert.deepEqual((await handOut(50)).games.filter((g) => g.account === "ann1").map((g) => g.id), ["rapid-ann1-400"]);
  moreGames(ann.id, "ann1", "rapid", 401, 401);
  claimAccount(sql, ann.id, "ann2"); approveAccount(sql, "ann2");
  sql.exec("DELETE FROM accounts WHERE account = 'ann1'");
  assert.equal(tally((await handOut(50)).games)[0], 0);
});

test("without machines at Cloudflare, only the owner's games are handed out", async () => {
  (env as { RUNNER?: string }).RUNNER = "github";
  const { games } = await handOut(50);
  assert.deepEqual(tally(games), [0, 1, 0]);
});
