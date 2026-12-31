import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sync } from "./sync.ts";

type Months = Record<string, string[] | (() => Response)>;
let dir: string, date: string;
let players: Record<string, Months>;
let calls: string[], keys: Set<string | null>;

const game = (id: string, end = "1-0") =>
  `[Event "Live Chess"]\n[Result "1-0"]\n[Link "https://www.chess.com/game/live/${id}"]\n\n1. e4 {[%clk 0:10:00]} ${end}`;
const run = (...users: string[]) =>
  sync({ server: "https://proxy.test/", key: "k1", users, dir, log: () => {}, sleep: async () => {} });
const pgnFiles = async (user: string) =>
  (await readdir(join(dir, user))).filter((n) => n.endsWith(".pgn")).sort();
const ids = async (user: string) => {
  const found: string[] = [];
  for (const n of await pgnFiles(user)) {
    found.push(...[...(await readFile(join(dir, user, n), "utf8")).matchAll(/live\/(\w+)"/g)].map((m) => m[1]!));
  }
  return found.sort();
};
const monthCalls = () => calls.filter((c) => c.endsWith("/pgn"));

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "sync-"));
  date = "Thu, 31 Dec 2026 12:00:00 GMT";
  players = {};
  calls = [];
  keys = new Set();
  globalThis.fetch = async (input, init) => {
    keys.add(new Headers(init?.headers).get("authorization"));
    const path = new URL(String(input)).pathname;
    calls.push(path);
    const m = path.match(/^\/pub\/player\/(\w+)\/games\/(?:archives|(\d{4})\/(\d{2})\/pgn)$/);
    const months = players[m?.[1] ?? ""];
    if (!m || !months) return new Response("{}", { status: 404 });
    if (!m[2]) {
      return Response.json({ archives: Object.keys(months).map((k) =>
        `https://proxy.test/pub/player/${m[1]}/games/${k.replace("-", "/")}`) }, { headers: { date } });
    }
    const month = months[`${m[2]}-${m[3]}`]!;
    return typeof month === "function" ? month() : new Response(month.join("\n\n\n"), { headers: { date } });
  };
});
afterEach(() => rm(dir, { recursive: true }));

test("a second run gets only the new game and skips finished months", async () => {
  players.bob = { "2026-10": [game("a"), game("b")], "2026-12": [game("c")] };
  assert.equal((await run("bob"))[0]!.added, 3);
  calls = [];
  assert.equal((await run("bob"))[0]!.added, 0);
  assert.deepEqual(monthCalls(), ["/pub/player/bob/games/2026/12/pgn"]);
  assert.equal((await pgnFiles("bob")).length, 1);

  players.bob["2026-12"] = [game("c"), game("d")];
  const [result] = await run("bob");
  assert.equal(result!.added, 1);
  assert.equal(await readFile(result!.file!, "utf8"), game("d") + "\n");
  assert.deepEqual(await ids("bob"), ["a", "b", "c", "d"]);
});

test("a game that arrives late in last month is found", async () => {
  players.bob = { "2026-12": [game("a")] };
  date = "Mon, 04 Jan 2027 23:00:00 GMT";
  await run("bob");
  players.bob["2026-12"] = [game("late"), game("a")];
  date = "Tue, 05 Jan 2027 01:00:00 GMT";
  assert.equal((await run("bob"))[0]!.added, 1);
  calls = [];
  await run("bob");
  assert.deepEqual(monthCalls(), []);
});

test("accounts never affect each other, even in a game they played together", async () => {
  players.bob = { "2026-10": [game("shared"), game("b")] };
  players.amy = { "2026-10": [game("shared"), game("a")] };
  await run("bob");
  assert.deepEqual((await run("Amy", "amy", "bob")).map((r) => [r.user, r.added]), [["amy", 2], ["bob", 0]]);
  assert.deepEqual(await ids("amy"), ["a", "shared"]);
  assert.deepEqual(await ids("bob"), ["b", "shared"]);
  assert.deepEqual((await readdir(dir)).sort(), ["amy", "bob"]);
});

test("a problem with one account does not stop the other", async () => {
  players.bob = { "2026-10": [game("b")] };
  const [bad, good] = await run("nobody", "bob");
  assert.equal(bad!.problems.length, 1);
  assert.deepEqual([good!.added, good!.problems], [1, []]);
  assert.deepEqual(await readdir(dir), ["bob"]);
});

test("deleted games come back, and files put there by hand count", async () => {
  players.bob = { "2026-09": [game("a")], "2026-10": [game("b")] };
  await mkdir(join(dir, "bob"));
  await writeFile(join(dir, "bob", "old.PGN"), game("a").replaceAll("\n", "\r\n"));
  assert.equal((await run("bob"))[0]!.added, 1);
  await rm(join(dir, "bob", "old.PGN"));
  assert.equal((await run("bob"))[0]!.added, 1);
  assert.deepEqual(await ids("bob"), ["a", "b"]);
});

test("a cut-off local game does not count as downloaded", async () => {
  players.bob = { "2026-10": [game("a"), game("b")] };
  await mkdir(join(dir, "bob"));
  await writeFile(join(dir, "bob", "part.pgn"), `${game("a")}\n\n${game("b", "")}`);
  const [result] = await run("bob");
  assert.equal(await readFile(result!.file!, "utf8"), game("b") + "\n");
});

test("a failed month is reported, the rest is kept, and the next run completes it", async () => {
  for (const bad of [
    () => new Response("no", { status: 502 }),
    () => new Response("<html>"),
    () => new Response(`${game("x")}\n\n${game("y", "")}`),
    () => { throw new TypeError("terminated"); },
  ]) {
    players.bob = { "2026-08": [game("a")], "2026-09": bad, "2026-10": [game("c")] };
    const [first] = await run("bob");
    assert.equal(first!.added, 2);
    assert.match(first!.problems.join(), /^2026-09: /);
    players.bob["2026-09"] = [game("x"), game("y")];
    const [second] = await run("bob");
    assert.deepEqual([second!.added, second!.problems], [2, []]);
    await rm(join(dir, "bob"), { recursive: true });
  }
});

test("a rate limit is waited out, or stops the run and keeps what arrived", async () => {
  let refusals = 2;
  const limited = () => refusals-- > 0
    ? new Response("", { status: 429, headers: { "retry-after": "60" } })
    : new Response(game("b"), { headers: { date } });
  players.bob = { "2026-09": [game("a")], "2026-10": limited, "2026-11": [game("c")] };
  players.amy = { "2026-10": [game("z")] };
  assert.deepEqual((await run("bob"))[0]!.problems, []);

  await rm(join(dir, "bob"), { recursive: true });
  refusals = Infinity;
  const [bob, amy] = await run("bob", "amy");
  assert.equal(bob!.added, 1);
  assert.equal(bob!.problems.length, 1);
  assert.deepEqual(amy!.problems, ["not checked"]);
  refusals = 0;
  assert.deepEqual((await run("bob", "amy")).map((r) => r.added), [2, 1]);
});

test("an empty month and a damaged list of months are checked again", async () => {
  players.bob = { "2026-09": [], "2026-10": [game("a")] };
  await run("bob");
  await writeFile(join(dir, "bob", ".finished-months.json"), "{broken");
  players.bob["2026-09"] = [game("b")];
  assert.equal((await run("bob"))[0]!.added, 1);
  assert.deepEqual(await ids("bob"), ["a", "b"]);
});

test("every request carries the key, and only over https", async () => {
  players.bob = { "2026-10": [game("a")] };
  await run("bob");
  assert.deepEqual([...keys], ["Bearer k1"]);
  calls = [];
  await assert.rejects(sync({ server: "http://proxy.test", key: "k1", users: ["bob"], dir }), /https/);
  assert.deepEqual(calls, []);
});

test("a refused key stops the run at once", async () => {
  globalThis.fetch = async (input) => { calls.push(String(input)); return new Response("", { status: 401 }); };
  const results = await run("bob", "amy");
  assert.match(results[0]!.problems.join(), /refused the access key/);
  assert.deepEqual(results[1]!.problems, ["not checked"]);
  assert.equal(calls.length, 1);
});

test("a username cannot leave its folder", async () => {
  await assert.rejects(run("../bob"), /not a chess.com username/);
  assert.deepEqual(calls, []);
});
