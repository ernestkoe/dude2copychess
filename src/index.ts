// Dude2CopyChess: a read-only proxy for chess.com's Published Data API.
// Any client may use it, if it sends the access key.
// Not affiliated with chess.com.

import { analyzesEveryone, withCaller } from "./caller.ts";
import { type Act, directory, emailOf, type Entry } from "./directory.ts";
import { people } from "./people.ts";
import { callUpstream, UPSTREAM, type AppEnv } from "./upstream.ts";
import { type Door, gate, newToken, respond } from "./web.ts";

export { Directory } from "./directory.ts";
export { Library } from "./library.ts";

// The Workers free plan allows 50 outgoing calls per request. Staying at 40
// months leaves room for the archive list and for retries.
const MAX_MONTHS = 40;
const MAX_RETRIES = 2;
// A Worker has 128 MB of memory, and a bulk file is held there until complete.
const MAX_BYTES = 50 * 1024 * 1024;
const PGN_TYPE = "text/plain; charset=utf-8";

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, HEAD, OPTIONS",
  // "*" does not cover authorization, so it is named here.
  "access-control-allow-headers": "authorization, *",
  "access-control-expose-headers": "etag, last-modified, retry-after, content-disposition",
};

const help = (origin: string): string => `Dude2CopyChess
A read-only proxy for chess.com's public API. Not affiliated with chess.com.

Every request below needs the owner's access key in this header:
  Authorization: Bearer {key}

All games as one PGN file:
  ${origin}/pgn/{username}
  ${origin}/pgn/{username}?from=2024-01&to=2024-12
  At most ${MAX_MONTHS} months that contain games per request.

For AI agents, an MCP server that finds and reads the collected games:
  ${origin}/mcp

The chess.com API, same paths as api.chess.com:
  ${origin}/pub/player/{username}
  ${origin}/pub/player/{username}/games/archives
  ${origin}/pub/player/{username}/games/{YYYY}/{MM}
  ${origin}/pub/player/{username}/games/{YYYY}/{MM}/pgn

chess.com can take up to 12 hours to refresh some data. Recent games usually show much sooner.
API reference: https://www.chess.com/news/view/published-data-api
`;

function text(body: string, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(body, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", ...CORS, ...headers },
  });
}

function json(value: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(value, null, 2) + "\n", {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...CORS, ...headers },
  });
}

async function callWithRetry(env: AppEnv, path: string): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const res = await callUpstream(env, path);
    if (res.status !== 429 || attempt >= MAX_RETRIES) return res;
    await res.body?.cancel();
    const wait = Number(res.headers.get("retry-after")) || 2 * (attempt + 1);
    await new Promise((r) => setTimeout(r, Math.min(wait, 10) * 1000));
  }
}

async function sha256(value: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
}

// Returns the refusal, or null if the request carries the right key.
async function refuse(request: Request, env: AppEnv, name: "ACCESS_KEY" | "ANALYSIS_KEY" = "ACCESS_KEY"): Promise<Response | null> {
  const key = env[name]?.trim();
  if (!key) return json({ error: `The owner has not set the ${name} secret yet.` }, 503);
  const sent = request.headers.get("authorization")?.match(/^Bearer +(\S+)$/i)?.[1] ?? "";
  // Comparing hashes keeps the response time from telling how much of a guess is right.
  const [a, b] = await Promise.all([sha256(sent), sha256(key)]);
  if (a.every((byte, i) => byte === b[i])) return null;
  return json(
    { error: `This needs the ${name === "ACCESS_KEY" ? "access" : "analysis"} key, in the header: Authorization: Bearer {key}` },
    401,
    { "www-authenticate": "Bearer" },
  );
}

// A library and what to tell it. Nothing here opens one without asking the directory first.
const door = (env: AppEnv, { library, caller }: Entry): Door => ({ name: library, library: env.LIBRARY.get(env.LIBRARY.idFromName(library)), caller });

const visit = (env: AppEnv, entry: Entry, request: Request): Promise<Response> => {
  const { library, caller } = door(env, entry);
  return library.fetch(withCaller(request, caller));
};

// The same request, after its body was read.
const again = ({ url, method, headers }: Request, body: string): Request => new Request(url, { method, headers, body });

// Where the person who asks may go. A directory that fails lets nobody in.
async function find(request: Request, env: AppEnv, ctx: ExecutionContext, player: string | null, act: Act) {
  try {
    const email = await emailOf(request, ctx.access);
    return email ? await directory(env, "enter", email, player, act) : null;
  } catch (err) {
    console.error(JSON.stringify({ message: "could not tell who signed in", error: String(err) }));
    return null;
  }
}

// A tool can name the player whose games it is about. All else goes to the person's own library.
function playerIn(body: string): string | null {
  let sent: unknown;
  try { sent = JSON.parse(body); } catch { return null; }
  const names = new Set((Array.isArray(sent) ? sent : [sent]).map((message) => {
    const name = message?.method === "tools/call" ? message.params?.arguments?.player : undefined;
    return typeof name === "string" ? name.trim() : null;
  }));
  if (names.size > 1) throw new Error("Ask about one player at a time.");
  return [...names][0] ?? null;
}

async function mcp(request: Request, env: AppEnv, ctx: ExecutionContext): Promise<Response> {
  // Cloudflare sets ctx.access only after Cloudflare Access has let the person in.
  // Without Access, the key is the only way in, and it is the owner's.
  if (!ctx.access) {
    const refusal = await refuse(request, env);
    if (refusal) return refusal;
    const owner = await directory(env, "owner");
    return owner ? visit(env, owner, request) : json({ error: "The owner has not set the OWNER secret yet." }, 503);
  }
  const body = request.method === "POST" ? await request.text() : null;
  let player: string | null;
  try { player = body === null ? null : playerIn(body); } catch (err) { return json({ error: (err as Error).message }, 400); }
  const found = await find(request, env, ctx, player, "add");
  if (!found) return json({ error: "You are signed in, but the owner has not added you." }, 403);
  if (!found.entry) {
    // An answer that the agent can read and act on, and not a failed connection.
    const text = `There is no player "${player}" for you. You can ask about: ${found.players.join(", ")}.`;
    return json({ jsonrpc: "2.0", id: JSON.parse(body!).id ?? null, result: { content: [{ type: "text", text }], isError: true } });
  }
  return visit(env, found.entry, body === null ? request : again(request, body));
}

// The analysis job works for every player. They take turns, so that nobody's old games hold
// up the game that someone else just played. Each result goes back to the library that has the account.
async function analysis(request: Request, env: AppEnv, url: URL): Promise<Response> {
  if (request.method === "POST") {
    const body = await request.text();
    let account: unknown;
    try { account = JSON.parse(body)?.account; } catch { /* Refused below. */ }
    if (typeof account !== "string") return json({ error: "The result needs an account." }, 400);
    const entry = await directory(env, "libraryOf", account);
    return entry ? visit(env, entry, again(request, body)) : json({ error: "There is no such account." }, 404);
  }
  const entries = (await directory(env, "libraries")).filter(({ caller }) => caller.newest === null || analyzesEveryone(env));
  if (request.method !== "GET" || entries.length === 1) return entries[0] ? visit(env, entries[0], request) : json({ waiting: 0, games: [] });
  // A different player comes first each time. Each gives their newest games, up to an equal
  // share. What is left over goes to those who have more.
  const start = Math.floor(Math.random() * entries.length), asked = Number(url.searchParams.get("limit") ?? 20);
  let left = Number.isInteger(asked) ? Math.min(Math.max(asked, 1), 50) : 20, waiting = 0;
  const games: unknown[] = [];
  let turn = [...entries.slice(start), ...entries.slice(0, start)];
  for (const first of [true, false]) {
    const more: Entry[] = [];
    for (const [i, entry] of turn.entries()) {
      if (left === 0) break;
      const share = Math.ceil(left / (turn.length - i));
      const res = await visit(env, entry, new Request(`${url.origin}/analysis?limit=${share}`));
      if (!res.ok) { console.error(JSON.stringify({ message: "a library gave no games", status: res.status })); continue; }
      const part = await res.json<{ waiting: number; games: unknown[] }>();
      if (first) waiting += part.waiting;
      games.push(...part.games);
      left -= part.games.length;
      if (part.games.length === share) more.push(entry);
    }
    turn = more;
  }
  return json({ waiting, games });
}

async function passThrough(request: Request, env: AppEnv, url: URL): Promise<Response> {
  const forwarded: Record<string, string> = {};
  for (const name of ["accept", "if-none-match", "if-modified-since"]) {
    const value = request.headers.get(name);
    if (value) forwarded[name] = value;
  }
  const res = await callUpstream(env, url.pathname + url.search, {
    method: request.method,
    headers: forwarded,
  });

  const headers = new Headers(CORS);
  for (const name of [
    "content-type", "content-disposition", "cache-control",
    "etag", "last-modified", "retry-after",
  ]) {
    const value = res.headers.get(name);
    if (value) headers.set(name, value);
  }

  // Some AI tools treat chess.com's PGN type as binary and refuse to read it.
  if (res.ok && url.pathname.endsWith("/pgn")) headers.set("content-type", PGN_TYPE);

  // The archive list holds links to api.chess.com. Point them here, or a client
  // that chess.com refuses would be refused at the next step.
  if (res.status === 200 && request.method === "GET" && url.pathname.endsWith("/games/archives")) {
    const body = (await res.text()).replaceAll(`${UPSTREAM}/pub/`, `${url.origin}/pub/`);
    headers.delete("etag"); // the body differs from the one this tag names
    return new Response(body, { status: 200, headers });
  }
  return new Response(res.body, { status: res.status, headers });
}

async function allGames(request: Request, env: AppEnv, url: URL, username: string): Promise<Response> {
  const user = username.toLowerCase();
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");
  for (const [name, value] of [["from", from], ["to", to]] as const) {
    if (value !== null && !/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) {
      return json({ error: `"${name}" must look like 2024-01.` }, 400);
    }
  }

  const list = await callWithRetry(env, `/pub/player/${user}/games/archives`);
  if (!list.ok) {
    await list.body?.cancel();
    const known = list.status === 404 || list.status === 429;
    return json(
      { error: `chess.com answered ${list.status} for player "${user}".` },
      known ? list.status : 502,
    );
  }
  const { archives } = await list.json<{ archives: string[] }>();
  const months = archives
    .map((link) => link.match(/\/games\/(\d{4})\/(\d{2})$/))
    .filter((m) => m !== null)
    .map((m) => `${m[1]}-${m[2]}`)
    .filter((m) => (!from || m >= from) && (!to || m <= to))
    .sort();

  if (months.length === 0) return json({ error: "No games in that range." }, 404);
  if (months.length > MAX_MONTHS) {
    // Refuse rather than hand back a file that is silently short.
    const parts: string[] = [];
    for (let i = 0; i < months.length; i += MAX_MONTHS) {
      const part = months.slice(i, i + MAX_MONTHS);
      parts.push(`${url.origin}/pgn/${user}?from=${part[0]}&to=${part.at(-1)}`);
    }
    return json({
      error: `${months.length} months of games is over the limit of ${MAX_MONTHS} per request. Fetch these links one at a time.`,
      parts,
    }, 400);
  }

  const headers = {
    ...CORS,
    "content-type": PGN_TYPE,
    "content-disposition": `attachment; filename="${user}_${months[0]}_${months.at(-1)}.pgn"`,
    "x-months": String(months.length),
  };
  if (request.method === "HEAD") return new Response(null, { headers });

  // Fetch everything before answering, so a failure is a clear error and never a
  // short file. One month at a time: chess.com limits parallel calls.
  const newline = new TextEncoder().encode("\n\n");
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for (const month of months) {
    const res = await callWithRetry(env, `/pub/player/${user}/games/${month.replace("-", "/")}/pgn`);
    if (!res.ok) {
      await res.body?.cancel();
      if (res.status !== 429) {
        return json({ error: `chess.com answered ${res.status} for ${month}.` }, 502);
      }
      return json(
        { error: "chess.com is limiting requests. Try again in a minute; finished months already fetched are kept." },
        429,
        { "retry-after": "60" },
      );
    }
    const chunk = new Uint8Array(await res.arrayBuffer());
    bytes += chunk.byteLength;
    if (bytes > MAX_BYTES) {
      return json({ error: `Too much data for one file. Ask for fewer months; ${months[0]} to ${month} was too many.` }, 413);
    }
    chunks.push(chunk, newline);
  }

  const body = new ReadableStream({
    pull(controller) {
      const chunk = chunks.shift();
      if (chunk) controller.enqueue(chunk);
      else controller.close();
    },
  });
  return new Response(body, { headers });
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/mcp" && request.method !== "OPTIONS") return mcp(request, env, ctx);
    // The analysis runner has a key of its own, which opens nothing else.
    if (url.pathname === "/analysis") return (await refuse(request, env, "ANALYSIS_KEY")) ?? analysis(request, env, url);
    if (url.pathname === "/people") {
      return people(request, {
        email: () => emailOf(request, ctx.access),
        roster: (email) => directory(env, "roster", email),
        change: (email, deed, form) => directory(env, "change", email, deed, form),
        async erase(library) {
          const nobody = { player: "", accounts: [], own: true, by: "", players: [], newest: null };
          const res = await visit(env, { library, caller: nobody }, new Request("https://library/erase", { method: "POST" }));
          if (!res.ok) throw new Error(`The library answered ${res.status}.`);
          await directory(env, "forget", library);
        },
      });
    }
    // The pages need a sign-in or a share link. The key does not open them.
    const page = await gate(request, {
      player: async (player, act) => {
        const found = await find(request, env, ctx, player, act);
        return found ? found.entry && door(env, found.entry) : "stranger";
      },
      shared: async (token) => {
        const entry = await directory(env, "shared", token);
        return entry && door(env, entry);
      },
      token: async ({ name }) => {
        const token = newToken();
        await directory(env, "addShare", token, name);
        return token;
      },
    });
    if (page) return page;
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    if (request.method !== "GET" && request.method !== "HEAD") {
      return text("Read-only: use GET.\n", 405, { allow: "GET, HEAD, OPTIONS" });
    }
    if (url.pathname === "/") return (await find(request, env, ctx, null, "read")) ? respond(request, 302, null, { location: "/paper" }) : text(help(url.origin));
    const refusal = await refuse(request, env);
    if (refusal) return refusal;
    try {
      if (url.pathname.startsWith("/pub/")) return await passThrough(request, env, url);
      const bulk = url.pathname.match(/^\/pgn\/([A-Za-z0-9_-]+)\/?$/);
      if (bulk) return await allGames(request, env, url, bulk[1]!);
    } catch (err) {
      console.error(JSON.stringify({ message: "request failed", path: url.pathname, error: String(err) }));
      return json({ error: "Could not reach chess.com." }, 502);
    }
    return text(`Not found.\n\n${help(url.origin)}`, 404);
  },

  // Runs every five minutes. It visits only the libraries that are due, one at a time,
  // because chess.com limits parallel calls. Each says when it wants the next visit.
  async scheduled(_controller, env): Promise<void> {
    const now = Math.round(Date.now() / 1000), failed: string[] = [];
    // The schedule can be a few seconds early or late.
    for (const entry of await directory(env, "libraries", now + 30)) {
      try {
        const res = await visit(env, entry, new Request("https://library/collect", { method: "POST" }));
        if (!res.ok) throw new Error(`The library answered ${res.status}.`);
        await directory(env, "visitAt", entry.library, (await res.json<{ next: number }>()).next);
      } catch (err) {
        // One player's trouble does not stop the others. This one is tried again next time.
        failed.push(String(err));
      }
    }
    if (failed.length) throw new Error(failed.join(" "));
  },
} satisfies ExportedHandler<AppEnv>;
