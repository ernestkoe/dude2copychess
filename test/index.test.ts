import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.ts";
import { directory, signedIn } from "./fakes.ts";

type Reply = () => Response;
let calls: { url: string; init: RequestInit & { headers: Record<string, string> } }[];
let routes: Record<string, Reply | Reply[]>;
let active: number, peak: number;
const KEY = "test-key";
let env: Parameters<typeof worker.fetch>[1];
let context: ExecutionContext;
let library: Request[];

const bare = (path: string, init?: RequestInit) => worker.fetch(
  new Request("https://proxy.test" + path, init) as Request<unknown, IncomingRequestCfProperties>, env, context);
const get = (path: string, init: RequestInit & { headers?: Record<string, string> } = {}) =>
  bare(path, { ...init, headers: { authorization: `Bearer ${KEY}`, ...init.headers } });
const archives = (n: number) => JSON.stringify({ archives: Array.from({ length: n }, (_, i) =>
  `https://api.chess.com/pub/player/bob/games/${2020 + Math.floor(i / 12)}/${String(i % 12 + 1).padStart(2, "0")}`) });

beforeEach(() => {
  calls = []; routes = {}; library = []; context = {} as ExecutionContext;
  env = {
    ACCESS_KEY: KEY,
    DIRECTORY: directory().binding,
    LIBRARY: {
      idFromName: (name: string) => name,
      get: () => ({ fetch: async (...args: [string | Request, RequestInit?]) => { library.push(new Request(...args)); return new Response(library.at(-1)!.url.endsWith("/collect") ? '{"next":0}' : "library"); } }),
    },
  } as unknown as typeof env;
  active = peak = 0;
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
    assert.equal(sent.authorization, undefined);
  }
});

test("without the right key nothing is served and chess.com is not called", async () => {
  routes["/pub/player/bob"] = () => new Response("{}");
  routes["/pub/player/bob/games/archives"] = () => new Response(archives(1));
  const wrong = [undefined, "", "Bearer", "Bearer ", "Bearer wrong", `Bearer ${KEY}x`, `Bearer ${KEY.slice(0, -1)}`, KEY, `Basic ${KEY}`];
  for (const authorization of wrong) {
    for (const path of ["/pub/player/bob", "/pgn/bob", "/other"]) {
      for (const method of ["GET", "HEAD"]) {
        const res = await bare(path, { method, headers: authorization === undefined ? {} : { authorization } });
        assert.equal(res.status, 401, `${method} ${path} ${authorization}`);
        assert.ok(!(await res.text()).includes(KEY));
      }
    }
  }
  assert.equal((await bare(`/pgn/bob?key=${KEY}`)).status, 401);
  assert.equal(calls.length, 0);
  assert.equal((await bare("/pub/player/bob", { headers: { authorization: `bearer ${KEY}` } })).status, 200);
});

test("the analysis path has a key of its own, and each key opens only its part", async () => {
  const send = (path: string, key: string, method = "GET") => bare(path, { method, headers: { authorization: `Bearer ${key}` } });
  assert.equal((await send("/analysis", KEY)).status, 503);
  env.ANALYSIS_KEY = "runner-key";
  for (const method of ["GET", "POST", "OPTIONS", "DELETE"]) {
    assert.equal((await send("/analysis", KEY, method)).status, 401);
    assert.equal((await bare("/analysis", { method })).status, 401);
  }
  for (const path of ["/pub/player/bob", "/pgn/bob", "/mcp", "/analysis/", "/other"]) assert.equal((await send(path, "runner-key")).status, 401, path);
  assert.equal(library.length, 0);
  assert.equal((await send("/analysis", "runner-key")).status, 200);
  assert.equal((await send("/analysis", "runner-key", "POST")).status, 400);
  assert.equal((await bare("/analysis", { method: "POST", headers: { authorization: "Bearer runner-key" }, body: '{"account":"bob"}' })).status, 200);
  assert.deepEqual(library.map((r) => r.method), ["GET", "POST"]);
});

test("if no key is set, everyone is refused", async () => {
  for (const unset of ["", " \n", undefined as unknown as string]) {
    env.ACCESS_KEY = unset;
    for (const authorization of ["", "Bearer", "Bearer ", "Bearer undefined"]) {
      assert.equal((await bare("/pub/player/bob", { headers: { authorization } })).status, 503);
    }
  }
  assert.equal(calls.length, 0);
});

test("help and browser preflight work without a key and do not show it", async () => {
  const res = await bare("/");
  assert.equal(res.status, 200);
  assert.ok(!(await res.text()).includes(KEY));
  const preflight = await bare("/pub/player/bob", { method: "OPTIONS" });
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get("access-control-allow-headers") ?? "", /authorization/);
});

test("the contact address is sent upstream and never shown to clients", async () => {
  env.CONTACT = "me@example.com";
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

test("the MCP server needs the key or a Cloudflare Access sign-in", async () => {
  const forged = { "cf-access-jwt-assertion": "x", "cf-access-authenticated-user-email": "me@example.com", cookie: "CF_Authorization=x" };
  for (const method of ["GET", "POST", "DELETE", "HEAD"]) {
    assert.equal((await bare("/mcp", { method, headers: forged })).status, 401);
  }
  assert.equal(library.length, 0);
  assert.equal(await (await get("/mcp", { method: "POST" })).text(), "library");
  context = signedIn();
  assert.equal(await (await bare("/mcp", { method: "POST" })).text(), "library");
  // A sign-in opens only the MCP server.
  assert.equal((await bare("/pub/player/bob")).status, 401);
  assert.equal(library.length, 2);
});

test("signed in is not enough: the owner must have let the person in, and a broken directory lets nobody in", async () => {
  const closed = async () => {
    const answers = [await bare("/mcp", { method: "POST" }), await get("/mcp", { method: "POST" }), ...await Promise.all(OWNER_PATHS.map((path) => bare(path)))];
    assert.deepEqual([...new Set(answers.map((res) => res.status))], [403]);
    assert.equal((await bare("/")).headers.get("location"), null);
    assert.equal(library.length, 0);
  };
  context = signedIn("eve@example.com");
  await closed();
  context = signedIn();
  env = { ...env, DIRECTORY: { idFromName: () => "", get: () => ({ fetch: async () => { throw new Error("down"); } }) } } as unknown as typeof env;
  await closed();
});

test("strangers cannot start a collection", async () => {
  assert.equal((await bare("/collect", { method: "POST" })).status, 405);
  assert.equal((await get("/collect")).status, 404);
  assert.equal(library.length, 0);
  await worker.scheduled({} as ScheduledController, env);
  assert.equal(new URL(library[0]!.url).pathname, "/collect");
});

const forged = { "cf-access-jwt-assertion": "x", "cf-access-authenticated-user-email": "me@example.com", cookie: "CF_Authorization=x" };
const signIn = () => { context = signedIn(); };
const TOKEN = "Ab3_-".repeat(6) + "xy";
const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];
const OWNER_PATHS = ["/paper", "/paper/", "/paper/Bob/1", "/paper/Bob/1/", "/paper/Bob/1/share", "/paper/Bob/1/unshare", "/paper/%zz/1", "/paper/other"];

// What every answer of the web pages must have.
function assertPageHeaders(res: Response, what: string): string {
  const h = (name: string) => res.headers.get(name);
  assert.equal(h("content-type"), "text/html; charset=utf-8", what);
  assert.equal(h("cache-control"), "private, no-store", what);
  assert.equal(h("x-robots-tag"), "noindex, nofollow, noarchive", what);
  assert.equal(h("referrer-policy"), "same-origin", what);
  assert.equal(h("x-content-type-options"), "nosniff", what);
  assert.ok(![...res.headers.keys()].some((name) => name.startsWith("access-control-")), what);
  const nonce = h("content-security-policy")!.match(/script-src 'nonce-([^']+)'/)![1]!;
  assert.equal(h("content-security-policy"), `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`, what);
  return nonce;
}

test("without a Cloudflare Access sign-in no owner page opens, whatever is sent", async () => {
  const tries: Record<string, string>[] = [{}, forged, { authorization: `Bearer ${KEY}`, origin: "https://proxy.test" }];
  for (const headers of tries) {
    for (const path of OWNER_PATHS) {
      for (const method of METHODS) {
        const res = await bare(path, { method, headers });
        assert.equal(res.status, 403, `${method} ${path}`);
        assertPageHeaders(res, path);
        assert.equal((await res.text()) === "", method === "HEAD");
      }
    }
  }
  assert.equal(library.length, 0);
});

test("the owner reads the pages, and writes only with the right method and origin", async () => {
  signIn();
  for (const path of ["/paper", "/paper/", "/paper/Bob", "/paper/Bob/1", "/paper/Bob/1/"]) {
    for (const method of ["GET", "HEAD"]) assert.equal(await (await bare(path, { method })).text(), "library");
    for (const method of ["POST", "PUT", "DELETE", "OPTIONS"]) {
      const res = await bare(path, { method, headers: { origin: "https://proxy.test" } });
      assert.deepEqual([res.status, res.headers.get("allow")], [405, "GET, HEAD"], `${method} ${path}`);
      assertPageHeaders(res, path);
    }
  }
  library = [];
  for (const path of ["/paper/Bob/1/share", "/paper/Bob/1/unshare/"]) {
    for (const method of ["GET", "HEAD", "PUT", "DELETE", "OPTIONS"]) {
      const res = await bare(path, { method, headers: { origin: "https://proxy.test" } });
      assert.deepEqual([res.status, res.headers.get("allow")], [405, "POST"], `${method} ${path}`);
    }
    for (const origin of [undefined, "null", "https://evil.test", "http://proxy.test", "https://proxy.test.evil.test"]) {
      const res = await bare(path, { method: "POST", headers: origin === undefined ? {} : { origin } });
      assert.equal(res.status, 403, `${path} ${origin}`);
      assertPageHeaders(res, path);
    }
  }
  assert.equal(library.length, 0);
  assert.equal(await (await bare("/paper/Bob/1/share", { method: "POST", headers: { origin: "https://proxy.test" } })).text(), "library");
  for (const path of ["/paper/%zz/1", "/paper/Bob/0", "/paper/Bob/x", "/paper/Bob/x/notes", "/paper/Bob/1/other"]) {
    const res = await bare(path);
    assert.equal(res.status, 404, path);
    assertPageHeaders(res, path);
  }
  assert.equal(library.length, 1);
});

test("a share link needs no sign-in, and only a whole token reaches the library", async () => {
  for (const signedIn of [false, true]) {
    if (signedIn) signIn();
    library = [];
    const bad = ["/s/", "/s/short", `/s/${TOKEN}x`, `/s/${TOKEN.slice(1)}`, `/s/${TOKEN}/`, `/s/${TOKEN}/share`, `/s/${TOKEN.slice(3)}%2F`, `/s/${TOKEN.slice(1)}.`];
    const bodies = new Set<string>();
    for (const path of bad) {
      const res = await bare(path, { headers: forged });
      assert.equal(res.status, 404, path);
      assertPageHeaders(res, path);
      bodies.add(await res.text());
    }
    assert.equal(bodies.size, 1);
    for (const path of [`/s/${TOKEN}`, "/s/short"]) {
      for (const method of METHODS.filter((m) => m !== "GET" && m !== "HEAD")) {
        const res = await bare(path, { method, headers: { origin: "https://proxy.test" } });
        assert.deepEqual([res.status, res.headers.get("allow")], [405, "GET, HEAD"], `${method} ${path}`);
        assertPageHeaders(res, path);
      }
    }
    assert.equal(library.length, 0);
    for (const method of ["GET", "HEAD"]) assert.equal((await bare(`/s/${TOKEN}`, { method })).status, 200);
    assert.equal(library.length, 2);
  }
});

test("other spellings of the paths open nothing", async () => {
  // The URL resolves these to /paper or /mcp, which need a sign-in or the key.
  for (const [path, status] of [["/s/%2e%2e/paper", 403], ["/s/../paper", 403], ["//paper", 401], ["/PAPER", 401], [`/s/${TOKEN}/../../mcp`, 401], [`/s/${TOKEN}/../../paper/Bob/1`, 403]] as const) {
    assert.equal((await bare(path)).status, status, path);
  }
  assert.equal(library.length, 0);
});

test("the home page sends a signed-in owner to the paper", async () => {
  assert.match(await (await bare("/", { headers: forged })).text(), /^Dude2CopyChess/);
  signIn();
  for (const method of ["GET", "HEAD"]) {
    const res = await bare("/", { method });
    assert.deepEqual([res.status, res.headers.get("location")], [302, "/paper"]);
    assertPageHeaders(res, method);
  }
  assert.equal((await bare("/", { method: "POST" })).status, 405);
});

test("a failing library still answers with a page, and each answer has a new nonce", async () => {
  env.LIBRARY.get = () => ({ fetch: async () => { throw new Error("down"); } }) as unknown as DurableObjectStub;
  const log = console.error;
  console.error = () => {};
  try {
    const first = await bare(`/s/${TOKEN}`), second = await bare(`/s/${TOKEN}`);
    assert.equal(first.status, 500);
    assert.notEqual(assertPageHeaders(first, "first"), assertPageHeaders(second, "second"));
  } finally {
    console.error = log;
  }
});
