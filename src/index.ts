// Dude2CopyChess: a read-only proxy for chess.com's Published Data API.
// Any client may use it, if it sends the access key.
// Not affiliated with chess.com.

import { personOf } from "./directory.ts";
import { callUpstream, UPSTREAM, type AppEnv } from "./upstream.ts";
import { gate, respond, routeOf } from "./web.ts";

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

// One object holds every account's games. It is named, so that a later version can
// give another group its own.
function library(env: AppEnv): DurableObjectStub {
  return env.LIBRARY.get(env.LIBRARY.idFromName("main"));
}

// Every game so far is the owner's, so for now a signed-in person must be the owner.
// A directory that fails lets nobody in.
async function isOwner(request: Request, env: AppEnv, ctx: ExecutionContext): Promise<boolean> {
  try {
    return (await personOf(request, env, ctx.access))?.owner === true;
  } catch (err) {
    console.error(JSON.stringify({ message: "could not tell who signed in", error: String(err) }));
    return false;
  }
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
    if (url.pathname === "/mcp" && request.method !== "OPTIONS") {
      // Cloudflare sets ctx.access only after Cloudflare Access has let the person in.
      // Without Access, the key is the only way in.
      if (ctx.access && !(await isOwner(request, env, ctx))) return json({ error: "You are signed in, but the owner has not added you." }, 403);
      const refusal = ctx.access ? null : await refuse(request, env);
      return refusal ?? library(env).fetch(request);
    }
    // The analysis runner has a key of its own, which opens nothing else.
    if (url.pathname === "/analysis") return (await refuse(request, env, "ANALYSIS_KEY")) ?? library(env).fetch(request);
    // The pages need the owner's sign-in or a share link. The key does not open them.
    const owner = !!routeOf(url.pathname) || url.pathname === "/" ? await isOwner(request, env, ctx) : false;
    const page = await gate(request, owner, () => library(env));
    if (page) return page;
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    if (request.method !== "GET" && request.method !== "HEAD") {
      return text("Read-only: use GET.\n", 405, { allow: "GET, HEAD, OPTIONS" });
    }
    if (url.pathname === "/") return owner ? respond(request, 302, null, { location: "/paper" }) : text(help(url.origin));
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

  // Runs every five minutes. The library decides which accounts are due.
  async scheduled(_controller, env): Promise<void> {
    const res = await library(env).fetch("https://library/collect", { method: "POST" });
    if (!res.ok) throw new Error(`The library answered ${res.status}.`);
  },
} satisfies ExportedHandler<AppEnv>;
