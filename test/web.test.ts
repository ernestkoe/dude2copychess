import { test, before } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.ts";
import { Library } from "../src/library.ts";
import { directory, signedIn as access } from "./fakes.ts";

// The Worker in front of a real library, with invented editions.
let db: DatabaseSync, library: Library;
const ORIGIN = "https://paper.test";

const edition = (player: string, no: number, head: string) => ({
  player, no, date: "2026-12-31", accounts: ["bob"], period: { from: "2026-07-01", to: "2026-12-31", time_class: "rapid" }, record: [50, 20, 5, 25],
  lead: { head, text: "Text.", confidence: "Firm." }, briefs: [], checks: [{ title: "Leads", verdict: "printed", first_half: 3, kept_aside: 2, older_games: null, note: "Lead." }],
  method: ["Half and half."], positions: [], openings: [], ratings: [],
});
const save = (player: string, no: number, head: string, at: number) =>
  db.prepare("INSERT INTO editions (player, no, date, headline, accounts, draft, body, saved_at) VALUES (?, ?, '2026-12-31', ?, '[]', '{}', ?, ?)")
    .run(player, no, head, JSON.stringify(edition(player, no, head)), at);
const rows = (table: string) => db.prepare(`SELECT * FROM ${table} ORDER BY player, no`).all();

before(() => {
  db = new DatabaseSync(":memory:");
  globalThis.fetch = async () => { throw new TypeError("offline"); };
  const exec = (query: string, ...values: (string | number | null)[]) => {
    if (values.length === 0 && query.includes("CREATE")) { db.exec(query); return { toArray: () => [] }; }
    const found = db.prepare(query).all(...values);
    return { toArray: () => found };
  };
  library = new Library({ storage: { sql: { exec }, transactionSync: (work: () => void) => work() } } as unknown as DurableObjectState,
    {} as ConstructorParameters<typeof Library>[1]);
});

const env = { DIRECTORY: directory().binding, LIBRARY: { idFromName: (name: string) => name, get: () => ({ fetch: (request: Request) => library.fetch(request) }) } } as unknown as Parameters<typeof worker.fetch>[1];
const send = (path: string, signedIn: boolean, init?: RequestInit) => worker.fetch(
  new Request(ORIGIN + path, init) as Request<unknown, IncomingRequestCfProperties>, env, signedIn ? access() : {} as ExecutionContext);
const owner = (path: string, init?: RequestInit) => send(path, true, init);
const stranger = (path: string, init?: RequestInit) => send(path, false, init);
const press = (path: string) => owner(path, { method: "POST", headers: { origin: ORIGIN } });
const linkOn = async (path: string) => (await (await owner(path)).text()).match(new RegExp(`${ORIGIN}(/s/[A-Za-z0-9_-]{32})(?![A-Za-z0-9_-])`))?.[1];
const noNonce = (html: string) => html.replace(/nonce="[^"]*"/g, "");

test("with no edition yet, the page says how to make one", async () => {
  const res = await owner("/paper");
  assert.equal(res.status, 200);
  assert.match(await res.text(), /analyze my last ten games/);
});

test("the owner reads the edition saved last, and any other by its address", async () => {
  save("Zed Smith", 1, "Headline of Zed.", 300);
  save("Bob", 1, "Headline of the first.", 100);
  save("Bob", 2, "Headline of the second.", 200);
  for (const path of ["/paper", "/paper/"]) assert.match(await (await owner(path)).text(), /<title>[^<]*Headline of Zed\./);
  for (const path of ["/paper/Bob/1", "/paper/Bob/1/"]) assert.match(await (await owner(path)).text(), /<title>[^<]*Headline of the first\./);
  assert.match(await (await owner("/paper/Zed%20Smith/1")).text(), /<title>[^<]*Headline of Zed\./);
  for (const path of ["/paper/Bob/9", "/paper/bob/1", "/paper/Nobody/1", "/paper/%E0%A4%A/1", "/paper/Bob/01"]) assert.equal((await owner(path)).status, 404, path);
  const head = await owner("/paper/Bob/1", { method: "HEAD" });
  assert.deepEqual([head.status, await head.text(), head.headers.get("content-type")], [200, "", "text/html; charset=utf-8"]);
});

test("the puzzles of an analysis are a file that only the owner gets", async () => {
  assert.equal((await owner("/paper/Bob/1/puzzles.pgn")).status, 404);
  assert.ok(!(await (await owner("/paper/Bob/1")).text()).includes("Save for Chessable"));
  const made = { id: "g-50", game: "g", url: "https://www.chess.com/game/live/7", played: "26... Qb2", fen: "f", before: "4k3/8/8/8/8/8/8/4K2R w K - 3 26", last: "Kd2", line: [], san: ["Kf8"], also_wins: null, mate_in: null, score: 4.4, rest: null };
  save("Bob", 3, "With puzzles.", 50);
  db.prepare("UPDATE editions SET body = ? WHERE no = 3").run(JSON.stringify({ ...edition("Bob", 3, "With puzzles."), ideas: { king: { name: "Watch the king", ask: "Where can it go?" } }, puzzles: [{ ...made, idea: "king", why: "The king steps away." }, { ...made, before: "4k3/8/8/8/8/8/8/4K2R b K - 3 24", last: "Kh8", played: "25. Be5+", san: ["Rf8+", "Rxf8", "Be5+"], also_wins: "Kh1", mate_in: 4, rest: "26... Rf6 27. Bxf6#" }] }));
  assert.match(await (await owner("/paper/Bob/3")).text(), /2 mistakes in these games make good puzzles[^]*href="\/paper\/Bob\/3\/puzzles\.pgn"/);
  const res = await owner("/paper/Bob/3/puzzles.pgn"), text = await res.text();
  assert.deepEqual([res.status, res.headers.get("content-disposition")], [200, 'attachment; filename="ack-puzzles-3.pgn"']);
  assert.ok(text.includes("\n26. Kd2 { Black to move. In the game you played 26... Qb2. Find a better move. } 26... Kf8 { Black is ahead by about 4 pawns after this move. The idea: Watch the king. Where can it go? The king steps away. } *\n"), text);
  assert.ok(text.includes("\n24... Kh8 { White to move. In the game you played 25. Be5+. Find a better move. } 25. Rf8+ { This forces checkmate in 4. 25. Kh1 also wins, but it takes longer. } 25... Rxf8 26. Be5+ { Checkmate follows. The main line is 26... Rf6 27. Bxf6#. } *\n"), text);
  for (const path of ["/paper/Bob/3/puzzles", "/paper/Bob/3/share.pgn"]) assert.equal((await owner(path)).status, 404);
  assert.equal((await stranger("/paper/Bob/3/puzzles.pgn")).status, 403);
  await press("/paper/Bob/3/share");
  const link = (await linkOn("/paper/Bob/3"))!;
  assert.ok(!(await (await stranger(link)).text()).includes("puzzles.pgn"));
  await press("/paper/Bob/3/unshare");
  db.exec("DELETE FROM editions WHERE no = 3");
});

test("a share link opens one edition, the same for everyone, until it is switched off", async () => {
  const before = rows("editions");
  assert.equal(await linkOn("/paper/Bob/1"), undefined);
  const res = await press("/paper/Bob/1/share");
  assert.deepEqual([res.status, res.headers.get("location"), res.headers.get("cache-control")], [303, "/paper/Bob/1#sharing", "private, no-store"]);
  const link = (await linkOn("/paper/Bob/1"))!;
  assert.match(link, /^\/s\/[A-Za-z0-9_-]{32}$/);
  await press("/paper/Bob/1/share");
  assert.equal(await linkOn("/paper/Bob/1"), link);
  assert.equal(rows("shares").length, 1);

  const page = await stranger(link);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /Headline of the first\./);
  for (const hidden of ["/paper", "Headline of the second.", "Headline of Zed.", "<form", "/share", "/unshare", link]) assert.ok(!html.includes(hidden), hidden);
  assert.equal(noNonce(await (await owner(link)).text()), noNonce(html));
  const head = await stranger(link, { method: "HEAD" });
  assert.deepEqual([head.status, await head.text()], [200, ""]);
  // The link opens nothing else.
  for (const path of ["/paper", "/paper/Bob/2", `${link}/../../paper/Bob/2`]) assert.equal((await stranger(path)).status, 403, path);

  const unknown = await stranger(`/s/${"a".repeat(32)}`);
  const gone = await (async () => { await press("/paper/Bob/1/unshare"); return stranger(link); })();
  const malformed = await stranger("/s/nothing");
  assert.deepEqual([unknown.status, gone.status, malformed.status], [404, 404, 404]);
  const text = await unknown.text();
  assert.deepEqual([await gone.text(), await malformed.text()], [text, text]);
  assert.ok(!/Bob|Zed|Headline/.test(text));
  assert.deepEqual(rows("shares"), []);

  assert.equal((await press("/paper/Bob/1/unshare")).status, 303);
  await press("/paper/Bob/1/share");
  assert.notEqual(await linkOn("/paper/Bob/1"), link);
  assert.equal((await stranger(link)).status, 404);
  assert.deepEqual(rows("editions"), before);
});

test("nothing is shared by a stranger, another site, or for an edition that is not there", async () => {
  const shares = rows("shares");
  for (const path of ["/paper/Bob/2/share", "/paper/Bob/1/unshare"]) {
    assert.equal((await stranger(path, { method: "POST", headers: { origin: ORIGIN } })).status, 403);
    assert.equal((await owner(path, { method: "POST", headers: { origin: "https://evil.test" } })).status, 403);
    assert.equal((await owner(path)).status, 405);
  }
  assert.equal((await press("/paper/Bob/9/share")).status, 404);
  assert.deepEqual(rows("shares"), shares);
});

test("no MCP tool shows a share link, and the lists give each edition's address", async () => {
  const token = (rows("shares")[0] as { token: string }).token;
  const rpc = async (method: string, params: unknown) => (await library.fetch(new Request(`${ORIGIN}/mcp`, {
    method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }))).text();
  const list = await rpc("tools/call", { name: "read_editions", arguments: {} });
  assert.ok(list.includes(`${ORIGIN}/paper/Zed%20Smith/1`) && list.includes(`${ORIGIN}/paper/Bob/2`), list);
  const all = [list, await rpc("tools/list", {}), await rpc("tools/call", { name: "read_editions", arguments: { no: 1, player: "Bob" } })];
  for (const answer of all) assert.ok(!answer.includes(token) && !answer.includes("/s/"));
});

test("a path that is not a page still starts a collection", async () => {
  assert.equal(await (await library.fetch(new Request("https://library/collect", { method: "POST" }))).text(), "ok");
});
