// The web pages: /paper for who has signed in, and /s/TOKEN for whoever has a share link.
// The Worker decides who may pass. The library, which has the editions, answers.

import { analysesPage, homePage, notesPage, puzzleCounts, puzzlesPage, type Shelf, solvePage } from "./app.ts";
import { type Caller, withCaller } from "./caller.ts";
import { CHESS_JS, TRAINER_JS } from "./assets.ts";
import type { Act } from "./directory.ts";
import { list, read, share, shareOf, sharedBy, unshare } from "./editions.ts";
import type { Sql } from "./games.ts";
import { addNote, notesOf, takeBack } from "./notes.ts";
import { editionPath, messagePage, paperPage, sectionPath, switcher } from "./paper.ts";
import { type Ideas, ideasOf } from "./ideas.ts";
import { clocksOf, keep, progressOf, sent } from "./progress.ts";
import { allPuzzles, type Puzzle, puzzlesPgn } from "./puzzles.ts";

// `open` paths need no sign-in.
type Route = { open: boolean } & (
  | { name: "missing" }
  | { name: "home" }
  | { name: "script"; file: "chess" | "trainer" }
  | { name: "front" | "analyses" | "all puzzles" | "solve" | "progress" | "notes"; player: string }
  | { name: "shared"; token: string }
  | { name: "edition" | "share" | "unshare" | "puzzles"; player: string; no: number }
);

export function routeOf(pathname: string): Route | null {
  if (pathname.startsWith("/s/")) {
    const token = pathname.match(/^\/s\/([A-Za-z0-9_-]{32})$/)?.[1];
    return token ? { open: true, name: "shared", token } : { open: true, name: "missing" };
  }
  if (!/^\/paper(\/|$)/.test(pathname)) return null;
  if (/^\/paper\/?$/.test(pathname)) return { open: false, name: "home" };
  const file = pathname.match(/^\/paper\/(chess|trainer)\.js$/)?.[1];
  if (file) return { open: false, name: "script", file: file as "chess" | "trainer" };
  const [, player, no, action] = pathname.match(/^\/paper\/([^/]+)\/([1-9]\d{0,8})(?:\/(share|unshare|puzzles\.pgn))?\/?$/) ?? [];
  const [, whose, part] = pathname.match(/^\/paper\/([^/]+)\/(analyses|puzzles|puzzles\/solve|progress|notes)\/?$/) ?? [];
  const only = pathname.match(/^\/paper\/([^/]+)\/?$/)?.[1];
  try {
    if (only) return { open: false, name: "front", player: decodeURIComponent(only) };
    if (whose) return { open: false, name: part === "puzzles" ? "all puzzles" : part === "puzzles/solve" ? "solve" : part as "analyses" | "progress" | "notes", player: decodeURIComponent(whose) };
    if (player) return { open: false, name: (action?.replace(".pgn", "") ?? "edition") as "edition" | "share" | "unshare" | "puzzles", player: decodeURIComponent(player), no: Number(no) };
  } catch {
    // Bad percent encoding names no player.
  }
  return { open: false, name: "missing" };
}

const random = (bytes: number): string => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(bytes))));

// Every answer of the web pages is built here, so that none can miss a header.
// `connects` is for the trainer, the only page whose script sends anything.
export function respond(request: Request, status: number, body: ((nonce: string) => string) | null, headers: Record<string, string> = {}, connects = false): Response {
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
      "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}';${connects ? " connect-src 'self';" : ""} style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
      ...headers,
    },
  });
}

// The token of a share link.
export const newToken = (): string => random(24).replaceAll("+", "-").replaceAll("/", "_");

const message = (request: Request, status: number, title: string, text: string, headers?: Record<string, string>): Response =>
  respond(request, status, () => messagePage(title, text), headers);

// The same for all that is not there, so that it tells nothing about what is.
const notFound = (request: Request): Response => message(request, 404, "Not found", "There is nothing to read here.");

export interface Door { name: string; library: DurableObjectStub; caller: Caller }
// Finds the library for a page. "stranger" is someone that the owner has not let in, and
// null is a player who is not there or whom this person may not open.
export interface Finder {
  player(name: string | null, act: Act): Promise<Door | "stranger" | null>;
  shared(token: string): Promise<Door | null>;
  // Makes a token for a new link, and remembers which library it leads to.
  token(door: Door): Promise<string>;
}

// For the Worker: refuses, or hands the request to the right library. Null if the path is not a web page.
export async function gate(request: Request, find: Finder): Promise<Response | null> {
  const url = new URL(request.url);
  const route = routeOf(url.pathname);
  if (!route) return null;
  // Every request that changes something. Progress and notes can be read at the same address.
  const both = route.name === "progress" || route.name === "notes", saves = both && request.method === "POST";
  const writes = saves || route.name === "share" || route.name === "unshare";
  // The one check for every page. What changes something is for the player alone, except that a coach writes notes.
  const door = route.open ? null : await find.player("player" in route ? route.player : null, !writes ? "read" : route.name === "notes" ? "add" : "own");
  if (door === "stranger") return message(request, 403, "Sign in needed", "Only people that the owner has let in can open this page, after signing in with Cloudflare Access.");
  if (writes ? request.method !== "POST" : request.method !== "GET" && request.method !== "HEAD") {
    return message(request, 405, "Not allowed", "This page cannot be used that way.", { allow: both ? "GET, HEAD, POST" : writes ? "POST" : "GET, HEAD" });
  }
  // A browser names the site that a form is on, so other sites cannot send these.
  if (writes && request.headers.get("origin") !== url.origin) {
    return message(request, 403, "Not allowed", "Use the buttons on the pages.");
  }
  if (route.name === "missing") return notFound(request);
  try {
    const to = route.name === "shared" ? await find.shared(route.token) : door;
    if (!to) return notFound(request);
    const caller = route.name === "share" ? { ...to.caller, token: await find.token(to) } : to.caller;
    return await to.library.fetch(withCaller(request, caller));
  } catch (err) {
    console.error(JSON.stringify({ message: "page failed", error: String(err) }));
    return message(request, 500, "Something went wrong", "Try again in a minute.");
  }
}

// All that the pages around the analyses show of one player.
function shelf(sql: Sql, { player, own, players, by }: Caller): Shelf {
  return { player, viewer: { own, players }, by, notes: notesOf(sql), issues: list(sql, player), ...allPuzzles(sql, player), ideas: ideasOf(sql, player), progress: progressOf(sql, player), clocks: clocksOf(sql, player), now: Date.now() };
}

// A year of results in one go is far below this.
const MOST_SENT = 200_000;
async function saveProgress(sql: Sql, request: Request, player: string): Promise<Response> {
  const answer = (status: number, value: unknown) => respond(request, status, () => JSON.stringify(value), { "content-type": "application/json" });
  const body = await request.text();
  let parsed: ReturnType<typeof sent.safeParse> | null = null;
  try { if (body.length <= MOST_SENT) parsed = sent.safeParse(JSON.parse(body)); } catch { /* Not JSON, so refused below. */ }
  if (!parsed?.success) return answer(400, { error: "These results are not in the expected form." });
  keep(sql, player, parsed.data);
  return answer(200, { saved: parsed.data.records.length });
}

async function changeNotes(sql: Sql, request: Request, caller: Caller): Promise<Response> {
  const sent = new URLSearchParams(await request.text()), gone = sent.get("delete");
  try {
    if (gone !== null) takeBack(sql, caller, "notes", Number(gone));
    // Forms send a line end as two signs, and the limit counts one.
    else addNote(sql, caller, (sent.get("text") ?? "").replaceAll("\r\n", "\n"));
  } catch (err) {
    return respond(request, 400, () => notesPage(shelf(sql, caller), (err as Error).message));
  }
  return respond(request, 303, null, { location: sectionPath(caller.player, "notes") });
}

// For the library: the Worker has checked the caller and the method already.
export function serve(sql: Sql, request: Request, route: Route, caller: Caller): Response | Promise<Response> {
  const { origin, searchParams } = new URL(request.url);
  if (route.name === "missing") return notFound(request);
  if (route.name === "shared") {
    const found = sharedBy(sql, route.token);
    const edition = found && read(sql, found.player, found.no);
    if (!edition) return notFound(request);
    return respond(request, 200, (nonce) => paperPage({ edition, issues: null, share: null, nonce }));
  }
  if (route.name === "script") return respond(request, 200, () => (route.file === "chess" ? CHESS_JS : TRAINER_JS), { "content-type": "text/javascript; charset=utf-8", "cache-control": "private, no-cache" });
  // The bare address is the front page of this library's player. All others name one.
  const { player, own } = caller;
  if ("player" in route && route.player !== player) return notFound(request);
  if (!("no" in route)) {
    if (route.name === "progress") {
      if (request.method === "POST") return saveProgress(sql, request, player);
      return respond(request, 200, () => JSON.stringify({ progress: progressOf(sql, player) }), { "content-type": "application/json" });
    }
    if (route.name === "notes" && request.method === "POST") return changeNotes(sql, request, caller);
    const all = shelf(sql, caller), analysis = Number(searchParams.get("analysis"));
    if (route.name === "notes") return respond(request, 200, () => notesPage(all));
    if (route.name === "home" || route.name === "front") {
      if (all.issues.length || all.puzzles.length || all.notes.length) return respond(request, 200, (nonce) => homePage(all, nonce));
      return respond(request, 200, () => messagePage("No game analysis yet", `Ask an agent that is connected to the MCP server to "analyze ${own ? "my" : `${player}'s`} last ten games".`,
        switcher(player, caller) + (own ? '<p><a class="tap" href="/people">Accounts and coaches</a></p>' : `<p><a class="tap" href="${encodeURI(sectionPath(player, "notes"))}">Notes</a></p>`)));
    }
    if (!all.issues.length && !all.puzzles.length) return notFound(request);
    if (route.name === "analyses") return respond(request, 200, () => analysesPage(all));
    if (route.name === "all puzzles") return respond(request, 200, (nonce) => puzzlesPage(all, searchParams.get("by") === "analysis" ? "analysis" : "idea", nonce));
    const pick = { ...(analysis > 0 && { analysis }), idea: searchParams.get("idea") ?? "", puzzle: searchParams.get("puzzle") ?? undefined };
    return respond(request, 200, (nonce) => solvePage(all, pick, nonce), {}, true);
  }
  const { no } = route;
  const back = () => respond(request, 303, null, { location: `${editionPath(player, no)}#sharing` });
  if (route.name === "unshare") {
    unshare(sql, player, no);
    return back();
  }
  const edition = read(sql, player, no);
  if (!edition) return notFound(request);
  if (route.name === "share") {
    share(sql, player, no, caller.token!);
    return back();
  }
  if (route.name === "puzzles") {
    const puzzles = Array.isArray(edition.puzzles) ? edition.puzzles as Puzzle[] : [];
    if (!puzzles.length) return notFound(request);
    return respond(request, 200, () => puzzlesPgn(puzzles, (edition.ideas ?? {}) as Ideas), { "content-type": "application/x-chess-pgn; charset=utf-8", "content-disposition": `attachment; filename="ack-puzzles-${no}.pgn"` });
  }
  // Only the player shares, so a coach does not see the link either.
  const token = caller.own ? shareOf(sql, player, no) : null;
  return respond(request, 200, (nonce) => paperPage({ edition, issues: list(sql, player), share: caller.own ? { url: token && `${origin}/s/${token}` } : null, puzzles: puzzleCounts(shelf(sql, caller), no), viewer: caller, nonce }));
}
