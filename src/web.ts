// The web pages: /paper for the owner, and /s/TOKEN for whoever has a share link.
// The Worker decides who may pass. The library, which has the editions, answers.

import { latestEdition, list, read, share, shareOf, sharedBy, unshare } from "./editions.ts";
import type { Sql } from "./games.ts";
import { editionPath, messagePage, paperPage } from "./paper.ts";
import type { Ideas } from "./ideas.ts";
import { type Puzzle, puzzlesPgn } from "./puzzles.ts";

// `open` paths need no sign-in.
type Route = { open: boolean } & (
  | { name: "missing" }
  | { name: "latest" }
  | { name: "shared"; token: string }
  | { name: "edition" | "share" | "unshare" | "puzzles"; player: string; no: number }
);

export function routeOf(pathname: string): Route | null {
  if (pathname.startsWith("/s/")) {
    const token = pathname.match(/^\/s\/([A-Za-z0-9_-]{32})$/)?.[1];
    return token ? { open: true, name: "shared", token } : { open: true, name: "missing" };
  }
  if (!/^\/paper(\/|$)/.test(pathname)) return null;
  if (/^\/paper\/?$/.test(pathname)) return { open: false, name: "latest" };
  const [, player, no, action] = pathname.match(/^\/paper\/([^/]+)\/([1-9]\d{0,8})(?:\/(share|unshare|puzzles\.pgn))?\/?$/) ?? [];
  try {
    if (player) return { open: false, name: (action?.replace(".pgn", "") ?? "edition") as "edition" | "share" | "unshare" | "puzzles", player: decodeURIComponent(player), no: Number(no) };
  } catch {
    // Bad percent encoding names no player.
  }
  return { open: false, name: "missing" };
}

const random = (bytes: number): string => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(bytes))));

// Every answer of the web pages is built here, so that none can miss a header.
export function respond(request: Request, status: number, body: ((nonce: string) => string) | null, headers: Record<string, string> = {}): Response {
  const nonce = random(16);
  return new Response(request.method === "HEAD" || !body ? null : body(nonce), {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "private, no-store",
      "x-robots-tag": "noindex, nofollow, noarchive",
      // With no-referrer, the browser would send "Origin: null" with the forms.
      "referrer-policy": "same-origin",
      "x-content-type-options": "nosniff",
      "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
      ...headers,
    },
  });
}

const message = (request: Request, status: number, title: string, text: string, headers?: Record<string, string>): Response =>
  respond(request, status, () => messagePage(title, text), headers);

// The same for all that is not there, so that it tells nothing about what is.
const notFound = (request: Request): Response => message(request, 404, "Not found", "There is nothing to read here.");

// For the Worker: refuses, or hands the request to the library. Null if the path is not a web page.
export async function gate(request: Request, signedIn: boolean, library: () => DurableObjectStub): Promise<Response | null> {
  const url = new URL(request.url);
  const route = routeOf(url.pathname);
  if (!route) return null;
  if (!route.open && !signedIn) return message(request, 403, "Sign in needed", "Only the owner can open this page, after signing in with Cloudflare Access.");
  const writes = route.name === "share" || route.name === "unshare";
  if (writes ? request.method !== "POST" : request.method !== "GET" && request.method !== "HEAD") {
    return message(request, 405, "Not allowed", "This page cannot be used that way.", { allow: writes ? "POST" : "GET, HEAD" });
  }
  // A browser names the site that a form is on, so other sites cannot send these.
  if (writes && request.headers.get("origin") !== url.origin) {
    return message(request, 403, "Not allowed", "Use the button on the page of the analysis.");
  }
  if (route.name === "missing") return notFound(request);
  try {
    return await library().fetch(request);
  } catch (err) {
    console.error(JSON.stringify({ message: "page failed", error: String(err) }));
    return message(request, 500, "Something went wrong", "Try again in a minute.");
  }
}

// For the library: the Worker has checked the caller and the method already.
export function serve(sql: Sql, request: Request, route: Route): Response {
  const { origin } = new URL(request.url);
  if (route.name === "missing") return notFound(request);
  if (route.name === "shared") {
    const found = sharedBy(sql, route.token);
    const edition = found && read(sql, found.player, found.no);
    if (!edition) return notFound(request);
    return respond(request, 200, (nonce) => paperPage({ edition, issues: null, share: null, nonce }));
  }
  const which = route.name === "latest" ? latestEdition(sql) : route;
  if (!which) return message(request, 200, "No game analysis yet", 'Ask an agent that is connected to the MCP server to "analyze my last ten games".');
  const { player, no } = which;
  const back = () => respond(request, 303, null, { location: `${editionPath(player, no)}#sharing` });
  if (route.name === "unshare") {
    unshare(sql, player, no);
    return back();
  }
  const edition = read(sql, player, no);
  if (!edition) return notFound(request);
  if (route.name === "share") {
    share(sql, player, no, random(24).replaceAll("+", "-").replaceAll("/", "_"));
    return back();
  }
  if (route.name === "puzzles") {
    const puzzles = Array.isArray(edition.puzzles) ? edition.puzzles as Puzzle[] : [];
    if (!puzzles.length) return notFound(request);
    return respond(request, 200, () => puzzlesPgn(puzzles, (edition.ideas ?? {}) as Ideas), { "content-type": "application/x-chess-pgn; charset=utf-8", "content-disposition": `attachment; filename="ack-puzzles-${no}.pgn"` });
  }
  const token = shareOf(sql, player, no);
  return respond(request, 200, (nonce) => paperPage({ edition, issues: list(sql), share: { url: token && `${origin}/s/${token}` }, nonce }));
}
