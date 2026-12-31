import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.ts";

type Reply = () => Response;
let calls: { url: string; init: RequestInit & { headers: Record<string, string> } }[];
let routes: Record<string, Reply | Reply[]>;
let active: number, peak: number;
let env: { CONTACT?: string };

const get = (path: string, init?: RequestInit) => worker.fetch(
  new Request("https://proxy.test" + path, init) as Request<unknown, IncomingRequestCfProperties>, env);
const archives = (n: number) => JSON.stringify({ archives: Array.from({ length: n }, (_, i) =>
  `https://api.chess.com/pub/player/bob/games/${2020 + Math.floor(i / 12)}/${String(i % 12 + 1).padStart(2, "0")}`) });

beforeEach(() => {
  calls = []; routes = {}; env = {}; active = peak = 0;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    calls.push({ url, init: init as (typeof calls)[number]["init"] });
    peak = Math.max(peak, ++active);
    await new Promise((r) => setTimeout(r, 1));
    active--;
    const path = url.replace("https://api.chess.com", "");
    const r = routes[path];
    const make = Array.isArray(r) ? r.shift() : r;
    return make ? make() : new Response("{}", { status: 404 });
  };
});

test("any or no user agent works, and ours is sent upstream", async () => {
  routes["/pub/player/bob"] = () => new Response("{}", { headers: { etag: "x" } });
  const agents: Record<string, string>[] = [{}, { "user-agent": "curl/8" }, { "user-agent": "GPTBot" }];
  for (const headers of agents) {
    const res = await get("/pub/player/bob", { headers: { ...headers, cookie: "secret=1" } });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("etag"), "x");
    const sent = calls.at(-1)!.init.headers;
    assert.equal(sent["user-agent"], "Dude2CopyChess/1.0");
    assert.equal(sent.cookie, undefined);
  }
});

test("the contact address is sent upstream and never shown to clients", async () => {
  env = { CONTACT: "me@example.com" };
  routes["/pub/player/bob"] = () => new Response("{}");
  const res = await get("/pub/player/bob");
  assert.equal(calls[0]!.init.headers["user-agent"], "Dude2CopyChess/1.0 (contact: me@example.com)");
  const shown = JSON.stringify([...res.headers]) + await res.text() + await (await get("/")).text();
  assert.ok(!shown.includes("me@example.com"));
});

test("conditional requests and upstream statuses pass through", async () => {
  routes["/pub/player/bob"] = () => new Response(null, { status: 304 });
  const res = await get("/pub/player/bob", { headers: { "if-none-match": '"a"' } });
  assert.equal(res.status, 304);
  assert.equal(calls[0]!.init.headers["if-none-match"], '"a"');
  assert.equal((await get("/pub/player/nobody")).status, 404);
});

test("archive links point at the proxy", async () => {
  routes["/pub/player/bob/games/archives"] = () => new Response(archives(1));
  const body = await (await get("/pub/player/bob/games/archives")).json<{ archives: string[] }>();
  assert.deepEqual(body.archives, ["https://proxy.test/pub/player/bob/games/2020/01"]);
});

test("bulk PGN joins months in order, one call at a time, in range", async () => {
  routes["/pub/player/bob/games/archives"] = () => new Response(archives(5));
  for (let m = 1; m <= 5; m++) routes[`/pub/player/bob/games/2020/0${m}/pgn`] = () => new Response(`game${m}`);
  const res = await get("/pgn/Bob?from=2020-02&to=2020-04");
  assert.equal(await res.text(), "game2\n\ngame3\n\ngame4\n\n");
  assert.equal(peak, 1);
  assert.match(res.headers.get("content-type") ?? "", /^text\/plain/);
  const month = await get("/pub/player/bob/games/2020/01/pgn");
  assert.match(month.headers.get("content-type") ?? "", /^text\/plain/);
});

test("bulk PGN retries a 429", async () => {
  routes["/pub/player/bob/games/archives"] = () => new Response(archives(1));
  routes["/pub/player/bob/games/2020/01/pgn"] = [
    () => new Response("slow", { status: 429, headers: { "retry-after": "0.01" } }),
    () => new Response("game"),
  ];
  assert.equal(await (await get("/pgn/bob")).text(), "game\n\n");
});

test("bulk PGN reports a failed month and never a short file", async () => {
  routes["/pub/player/bob/games/archives"] = () => new Response(archives(2));
  routes["/pub/player/bob/games/2020/01/pgn"] = () => new Response("game");
  assert.equal((await get("/pgn/bob")).status, 502);
  routes["/pub/player/bob/games/2020/02/pgn"] =
    () => new Response("", { status: 429, headers: { "retry-after": "0.01" } });
  const res = await get("/pgn/bob");
  assert.equal(res.status, 429);
  assert.equal(res.headers.get("retry-after"), "60");
});

test("only finished months are cached for a day, and errors never", async () => {
  const now = new Date();
  await get("/pub/player/bob/games/2020/01/pgn");
  await get(`/pub/player/bob/games/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, "0")}`);
  await get("/pub/player/bob");
  assert.deepEqual(calls.map((c) => c.init.cf?.cacheTtlByStatus), [
    { "200-299": 86400, "400-599": -1 }, { "400-599": -1 }, { "400-599": -1 },
  ]);
});

test("too many months gives links that cover them all", async () => {
  routes["/pub/player/bob/games/archives"] = () => new Response(archives(50));
  const res = await get("/pgn/bob");
  assert.equal(res.status, 400);
  assert.deepEqual((await res.json<{ parts: string[] }>()).parts, [
    "https://proxy.test/pgn/bob?from=2020-01&to=2023-04",
    "https://proxy.test/pgn/bob?from=2023-05&to=2024-02",
  ]);
});

test("bad input", async () => {
  assert.equal((await get("/pgn/bob?from=2020-13")).status, 400);
  assert.equal((await get("/pgn/bob")).status, 404);
  assert.equal((await get("/other")).status, 404);
  assert.equal((await get("/pub/player/bob", { method: "POST" })).status, 405);
});
