// A saved edition as a newspaper page. The look is applied when it is shown, so saved data never changes.
// Everything that comes from an edition goes through esc().

import type { Caller } from "./caller.ts";
import { moveSquares } from "./habits.ts";
import { PIECES } from "./pieces.ts";

// The only place in src/ with the name of the product.
export const PAPER = "Agentic Chess Kit";
export const SHORT = "ACK";

export interface View {
  edition: Record<string, any>; // the saved body, parsed
  issues: { player: string; no: number; date: string; headline: string }[] | null; // null on a shared page
  share: { url: string | null } | null; // null on a shared page; url null = not shared
  puzzles?: { all: number; due: number; dueEverywhere: number } | null; // those of this edition, and how many wait in all
  viewer?: Viewer; // who reads it; not on a shared page
  nonce: string; // for the one <script>
}

export const editionPath = (player: string, no: number): string => `/paper/${encodeURIComponent(player)}/${no}`;

export const sectionPath = (player: string, page: "analyses" | "puzzles" | "puzzles/solve" | "progress" | "notes"): string => `/paper/${encodeURIComponent(player)}/${page}`;

export type Viewer = Pick<Caller, "own" | "players">;
const MINE: Viewer = { own: true, players: [] };
export const homePath = (player: string, { own }: Viewer): string => (own ? "/paper" : `/paper/${encodeURIComponent(player)}`);

// For a coach: whose pages these are, and the way to the other players.
export const switcher = (player: string, { own, players }: Viewer): string => {
  const [me, ...coached] = players;
  if (!coached.length) return "";
  const links = coached.filter((p) => p !== player).map((p) => `<a class="tap" href="${esc(homePath(p, { own: false, players }))}">${esc(p)}</a>`);
  return `<div class="switch"><span>${own ? "Players you coach:" : `You are reading the pages of <b>${esc(player)}</b> as a coach. Solving puzzles here changes nothing for ${esc(player)}.`}</span>${own ? "" : `<a class="tap" href="/paper">Back to ${esc(me)}</a>`}${links.join("")}</div>`;
};

// The way around the app. It is on every page of a player, and on no shared page.
export const nav = (player: string, here: "home" | "analyses" | "puzzles" | "", due: number, viewer = MINE): string => {
  const link = (key: string, href: string, text: string, more = "") => `<a href="${esc(href)}"${key === here ? ' aria-current="page"' : ""}><span>${text}</span>${more}</a>`;
  return `<nav aria-label="Main">${link("home", homePath(player, viewer), "Front page")}${link("analyses", sectionPath(player, "analyses"), "Analyses")}${link("puzzles", sectionPath(player, "puzzles"), "Puzzles", due ? `<b class="due" aria-label="${due} to solve today">${due}</b>` : "")}</nav>`;
};

const INK = "#161616", RED = "#9E3B31", BLUE = "#35546E";
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const esc = (value: unknown): string => String(value ?? "").replace(/[&<>"']/g, (c) => ESCAPES[c]!);
export const list = (value: unknown): any[] => (Array.isArray(value) ? value.filter((v) => v != null) : []);
export const map = <T>(items: T[], html: (item: T, i: number) => string): string => items.map(html).join("\n");
// Only writes the part if there is something to put in it.
const when = (value: unknown, html: (v: string) => string): string => (value === undefined || value === null || value === "" ? "" : html(esc(value)));

const count = (n: number): string => n.toLocaleString("en-US");
export const plural = (n: number, word: string): string => `${count(n)} ${word}${n === 1 ? "" : "s"}`;
// [games, won, drawn, lost]
const isRecord = (r: unknown): r is [number, number, number, number] => Array.isArray(r) && r.length === 4 && r.every((v) => Number.isFinite(v));
const score = ([n, won, drawn]: number[]): number => (n! > 0 ? (100 * (won! + drawn! / 2)) / n! : 0);
const percent = (r: number[]): string => (r[0]! > 0 ? `${Math.round(score(r))}%` : "–");

// Dates are read and written in UTC, so the machine's time zone makes no difference.
function day(value: unknown): { y: number; m: number; d: number } | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}(-\d{2}(T[\d:.]+(Z|[+-]\d{2}:\d{2}))?)?$/.test(value)) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : { y: date.getUTCFullYear(), m: date.getUTCMonth(), d: date.getUTCDate() };
}
export const longDate = (value: unknown): string => { const t = day(value); return t ? `${MONTHS[t.m]} ${t.d}, ${t.y}` : ""; };
function periodText(period: any): string {
  const a = day(period?.from), b = day(period?.to);
  if (!a || !b) return "";
  // Whole months are named. Other periods get their days.
  const whole = a.d === 1 && new Date(Date.UTC(b.y, b.m + 1, 0)).getUTCDate() === b.d;
  if (!whole) {
    if (a.y !== b.y) return `${longDate(period.from)} to ${longDate(period.to)}`;
    if (a.m !== b.m) return `${MONTHS[a.m]} ${a.d} to ${longDate(period.to)}`;
    return a.d === b.d ? longDate(period.to) : `${MONTHS[a.m]} ${a.d} to ${b.d}, ${b.y}`;
  }
  if (a.y !== b.y) return `${MONTHS[a.m]} ${a.y} to ${MONTHS[b.m]} ${b.y}`;
  return a.m === b.m ? `${MONTHS[b.m]} ${b.y}` : `${MONTHS[a.m]} to ${MONTHS[b.m]} ${b.y}`;
}

// A link to a game, only if it really goes to chess.com.
function gameLink(url: unknown): string {
  try {
    const { href } = new URL(String(url));
    return href.startsWith("https://www.chess.com/") ? ` <a href="${esc(href)}" target="_blank" rel="noopener noreferrer">Open the game</a>` : "";
  } catch { return ""; }
}

function bar(label: unknown, r: unknown): string {
  if (!isRecord(r)) return "";
  const [n, won, drawn, lost] = r, width = (v: number) => (n > 0 ? (100 * v) / n : 0);
  return `<div class="stack g5" title="${esc(label)}: ${won} won, ${drawn} drawn, ${lost} lost">
<div class="row"><span>${esc(label)} <span class="small">${plural(n, "game")}</span></span><b>${percent(r)}</b></div>
<div class="track"><span class="won" style="width:${width(won)}%"></span><span class="drawn" style="width:${width(drawn)}%"></span><span class="lost" style="width:${width(lost)}%"></span></div>
</div>`;
}

const example = (ex: any): string => {
  const date = longDate(ex.ended_at);
  return `<b>One of your games${date && `: ${date}`}.</b> ${esc(ex.text)}${gameLink(ex.url)}`;
};
const advice = (text: unknown, cls: string): string => when(text, (t) => `<p class="${cls}"><b>Try this. </b><i>${t}</i></p>`);
const numbered = (items: unknown[]): string => map(items, (text, i) => `<div class="step"><b>${i + 1}</b><span>${esc(text)}</span></div>`);

// --- The board. The owner has locked this look.

function arrow(move: { from: number; to: number } | null, flip: boolean, color: string, cls: string): string {
  if (!move) return "";
  const centre = (i: number) => [(flip ? 7 - (i & 7) : i & 7) * 50 + 25, (flip ? 7 - (i >> 3) : i >> 3) * 50 + 25] as const;
  const [x1, y1] = centre(move.from), [x2, y2] = centre(move.to);
  const d = Math.hypot(x2 - x1, y2 - y1), ux = (x2 - x1) / d, uy = (y2 - y1) / d, hx = x2 - ux * 16, hy = y2 - uy * 16;
  const line = `x1="${x1 + ux * 20}" y1="${y1 + uy * 20}" x2="${hx}" y2="${hy}"`;
  return `<g class="${cls}"><line ${line} stroke="#FFFFFF" stroke-width="10"/><line ${line} stroke="${color}" stroke-width="6"/><polygon points="${x2},${y2} ${hx - uy * 11},${hy + ux * 11} ${hx + uy * 11},${hy - ux * 11}" fill="${color}" stroke="#FFFFFF" stroke-width="2" paint-order="stroke"/></g>`;
}

function board(fen: string, flip: boolean, label: string, arrows: string): string {
  let squares = "", pieces = "";
  for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) squares += `<rect x="${f * 50}" y="${r * 50}" width="50" height="50" fill="${(r + f) % 2 ? "#CFCFCC" : "#FFFFFF"}"/>`;
  fen.split(" ")[0]!.split("/").slice(0, 8).forEach((row, r) => {
    let f = 0;
    for (const ch of row) {
      if (/[1-8]/.test(ch)) { f += Number(ch); continue; }
      if (f < 8 && Object.hasOwn(PIECES, ch)) {
        const [back, ink] = PIECES[ch]!;
        pieces += `<g transform="translate(${(flip ? 7 - f : f) * 50 + 1.5} ${(flip ? 7 - r : r) * 50 + 10.9}) scale(.94)"><path d="${back}" fill="#FFFFFF" stroke="#FFFFFF" stroke-width="1.5" stroke-linejoin="round"/><path d="${ink}" fill="${INK}"/></g>`;
      }
      f++;
    }
  });
  return `<svg class="board" viewBox="-3 -3 406 406" role="img" aria-label="${label}">${squares}<rect x="-1.5" y="-1.5" width="403" height="403" fill="none" stroke="${INK}" stroke-width="3"/>${pieces}${arrows}</svg>`;
}

// Scores are from the mover's side: "+1.25" is in pawns, "#5" mates, "#-3" is mated.
function standing(value: unknown): { kind: "mate" | "mated" | "ahead" | "level" | "behind"; n: string } | null {
  const text = String(value ?? ""), mate = text.match(/^#(-?)(\d+)$/);
  if (mate) return { kind: mate[1] ? "mated" : "mate", n: plural(Number(mate[2]), "move") };
  const pawns = Number(text);
  if (!text || !Number.isFinite(pawns)) return null;
  return { kind: Math.abs(pawns) < 0.5 ? "level" : pawns > 0 ? "ahead" : "behind", n: plural(Number(Math.abs(pawns).toFixed(1)), "pawn") };
}

// The words about the better move come from Stockfish's numbers.
function why(p: any, black: boolean): string {
  const before = standing(p.score_before), after = standing(p.score_after);
  const kept = before && {
    mate: `You can still force checkmate in ${before.n}.`, ahead: `You stay ${before.n} ahead.`, level: "The game stays even.",
    behind: `You are still ${before.n} behind.`, mated: `Even this move does not stop checkmate in ${before.n}.`,
  }[before.kind];
  const reply = String(p.played_line ?? "").split(/\s+/).filter((t) => t && !/^\d+\.+$/.test(t))[1];
  const no = parseInt(String(p.played), 10);
  const named = reply && `${Number.isNaN(no) ? "" : black ? `${no + 1}. ` : `${no}... `}${reply}`;
  let then = "";
  if (reply?.endsWith("#")) then = "is checkmate";
  else if (after && reply) then = {
    mate: `still lets you force checkmate in ${after.n}`, ahead: `leaves you ${after.n} ahead`, level: "makes the game even",
    behind: `leaves you ${after.n} behind`, mated: `forces checkmate in ${after.n}`,
  }[after.kind];
  else if (after) then = {
    mate: `you can still force checkmate in ${after.n}`, ahead: `you are ${after.n} ahead`, level: "the game is even",
    behind: `you are ${after.n} behind`, mated: `your opponent can force checkmate in ${after.n}`,
  }[after.kind];
  const last = then && when(p.played, (played) => (named ? `After ${played}, the reply ${esc(named)} ${then}.` : `After ${played}, ${then}.`));
  return [kept, last].filter(Boolean).join(" ");
}

function position(p: any, i: number, total: number): string {
  const fen = String(p.fen ?? ""), black = fen.split(" ")[1] === "b", side = black ? "Black" : "White";
  const squares = (move: unknown) => moveSquares(fen, String(move ?? "").trim().split(/\s+/).at(-1)!);
  const before = standing(p.score_before), winning = before?.kind === "mate" || Number(p.score_before) >= 3;
  const spent = Number.isFinite(p.spent) ? ` after ${plural(p.spent, "second")}` : "";
  const label = `Chess position, ${side} to move.${when(p.played, (m) => ` You played ${m}.`)}`;
  return `<div class="pos stack g14${i ? "" : " on"}">
<div class="row base"><h3 class="h26">${side} to move${winning ? ", and winning" : ""}</h3><span class="count nowrap s14">${i + 1} of ${total}</span></div>
${board(fen, black, label, arrow(squares(p.played), black, RED, "played") + arrow(squares(p.best), black, BLUE, "better"))}
${when(p.played, (m) => `<div>You played <b class="red">${m}</b>${spent}. What was better?</div>`)}
<div class="buttons"><details><summary class="btn dark">Show the better move</summary><div class="answer" tabindex="-1">${when(p.best, (m) => `<b class="blue">${m}</b>. `)}${why(p, black)}${gameLink(p.url)}</div></details>
${total > 1 ? '<button type="button" class="btn next js-only">Next position</button>' : ""}</div>
</div>`;
}

// --- The checks, openings and ratings

const VERDICTS: Record<string, [title: string, intro: string]> = {
  printed: ["Confirmed", "We saw these clearly in the games used to check."],
  watching: ["Watching", "These may be real, but our check could not confirm them. We will look again in the next analysis."],
  "left out": ["Ruled out", "These looked like habits at first. They were luck, or had another cause."],
};

const strength = (z: unknown): string => (typeof z !== "number" || !Number.isFinite(z) ? '<span class="no">–</span>'
  : z >= 1.65 ? "<b>Clear</b>" : z >= 1 ? "<span>Faint</span>" : '<span class="no">No</span>');

function checkGroup(checks: any[], verdict: string): string {
  const rows = checks.filter((c) => c.verdict === verdict);
  if (!rows.length) return "";
  const [title, intro] = VERDICTS[verdict]!;
  return `<div class="stack">
<div class="check head"><h3 class="h24">${title}</h3><span>Games we searched</span><span>Games used to check</span><span>Older games</span></div>
<div class="small intro">${intro}</div>
${map(rows, (c) => `<div class="check line"><span class="semi">${esc(c.title)}</span>${strength(c.first_half)}${strength(c.kept_aside)}${strength(c.older_games)}<span class="small wide">${esc(c.note)}</span></div>`)}
</div>`;
}

const tidy = (name: string): string => name.replace("Queens Pawn", "Queen’s Pawn").replace("Kings Pawn", "King’s Pawn").replace("Petrovs", "Petrov’s")
  .replace("Caro Kann", "Caro-Kann").replace("Botvinnik Carls", "Botvinnik-Carls").replace(/Opening (Accelerated|Chigorin|Zukertort|Horwitz)/, "Opening, $1").replace("with 1 d4", "with 1. d4");

function openings(all: any[]): string {
  const colors = [["white", "As White"], ["black", "As Black"]] as const;
  return `<div class="stack g16"><h2 class="h34">Openings</h2>
<div class="toggle js-only" role="group" aria-label="Color">${map([...colors], ([key, text], i) => `<button type="button" data-pick="${key}" aria-pressed="${!i}">${text}</button>`)}</div>
${map([...colors], ([key, text]) => {
    const rows = all.filter((o) => o.color === key && isRecord(o.record));
    return `<div class="stack g16" data-col="${key}"><h3 class="h24 nojs-only">${text}</h3>
${rows.length ? map(rows, (o) => `<div class="stack g6"><div class="row wide-gap"><span class="semi">${esc(tidy(String(o.opening ?? "")))}</span><span class="nowrap"><span class="small">${plural(o.record[0], "game")}</span> &nbsp;<b>${percent(o.record)}</b></span></div>
<div class="scale"><div style="width:${score(o.record)}%;background:${o.record[0] >= 30 ? INK : "#9A9A9A"}"></div><i></i></div></div>`) : '<div class="small">No openings to list.</div>'}
</div>`;
  })}
<div class="small">The percentage is your share of the points. The upright line marks half of the points. A gray bar means fewer than 30 games, which is too few to be sure.</div></div>`;
}

function ratings(all: any[], period: any): string {
  // Months are counted from year 0, so that gaps are easy to see.
  const accounts = all.map((a) => ({
    account: a.account,
    games: list(a.months).reduce((sum, m) => sum + (Number(m.games) || 0), 0),
    months: list(a.months).flatMap((m) => { const t = day(m.month); return t && Number.isFinite(m.rating) ? [{ at: t.y * 12 + t.m, rating: m.rating as number }] : []; }),
  })).filter((a) => a.months.length);
  if (!accounts.length) return "";
  const every = accounts.flatMap((a) => a.months), values = every.map((m) => m.rating), times = every.map((m) => m.at);
  const month = (value: unknown, otherwise: number) => { const t = day(value); return t ? t.y * 12 + t.m : otherwise; };
  const first = month(period?.from, Math.min(...times)), last = month(period?.to, Math.max(...times));
  const low = Math.floor(Math.min(...values) / 100) * 100, step = Math.max(1, Math.ceil((Math.max(...values) - low) / 300)) * 100;
  const y = (v: number) => 150 - ((v - low) / (step * 3)) * 130, x = (t: number) => 40 + ((t - first) / Math.max(1, last - first)) * 400;
  const name = (t: number) => `${MONTHS[t % 12]!.slice(0, 3)} ${Math.floor(t / 12)}`;
  const timeClass = String(period?.time_class ?? ""), title = timeClass ? `${timeClass[0]!.toUpperCase()}${timeClass.slice(1)} rating` : "Rating";
  return `<div class="stack g22"><h2 class="h34">${esc(title)}</h2>
${map(accounts, ({ account, games, months }) => {
    const now = months.at(-1)!.rating;
    const segments: (typeof months)[] = [];
    months.forEach((m, i) => { if (i && m.at - months[i - 1]!.at <= 3) segments.at(-1)!.push(m); else segments.push([m]); });
    return `<div class="stack g8 ruled"><div class="row base"><span><b>${esc(account)}</b> <span class="small">chess.com, ${plural(games, "game")}</span></span><span class="now">${esc(now)}</span></div>
<svg class="chart" viewBox="0 0 460 180" role="img" aria-label="${esc(account)} ${esc(title.toLowerCase())} by month, ending at ${esc(now)}">
${map([0, 1, 2, 3], (i) => { const v = low + step * i; return `<line x1="40" x2="450" y1="${y(v)}" y2="${y(v)}" stroke="#CFCFCF"/><text x="33" y="${y(v) + 4}" text-anchor="end" fill="#4A4A4A">${v}</text>`; })}
${map(segments, (s) => `<polyline points="${s.map((m) => `${x(m.at)},${y(m.rating)}`).join(" ")}" fill="none" stroke="${INK}" stroke-width="2.5"/>`)}
${map(months, (m) => `<g><title>${name(m.at)}: ${esc(m.rating)}</title><circle cx="${x(m.at)}" cy="${y(m.rating)}" r="12" fill="transparent"/><circle cx="${x(m.at)}" cy="${y(m.rating)}" r="4" fill="${INK}" stroke="#F2F2F1" stroke-width="1.5"/></g>`)}
<text x="40" y="174" fill="#4A4A4A">${name(first)}</text><text x="450" y="174" text-anchor="end" fill="#4A4A4A">${name(last)}</text>
</svg></div>`;
  })}
<div class="small">Each account has its own line, because ratings on different accounts and sites don't compare.</div></div>`;
}

// --- The games one by one, and the ways to go further back

const time = (s: unknown): string => (typeof s === "number" && Number.isFinite(s) ? `${Math.floor(s / 60)}:${String(Math.floor(s) % 60).padStart(2, "0")}` : "");
const RESULTS: Record<string, string> = { win: '<b class="blue">Won</b>', loss: '<b class="red">Lost</b>', draw: "<b>Drew</b>" };

function gamesList(all: any[]): string {
  if (!all.length) return "";
  return `<section class="section stack g14"><h2 class="h34">The games</h2>
<div>${map(all, (g) => {
    const facts = [g.color === "white" ? "You had White" : g.color === "black" ? "You had Black" : "", when(g.opening, () => esc(tidy(String(g.opening)))),
      when(time(g.least_time_left), (t) => `Least time left: ${t}`), when(g.rating, (r) => `Your rating after: ${r}`)].filter(Boolean);
    return `<div class="game"><div class="row base"><span>${RESULTS[g.result] ?? ""} <span class="semi">against ${esc(g.opponent)}</span></span><span class="small nowrap">${longDate(g.ended_at).replace(/, \d+$/, "")}</span></div>
<div>${esc(g.text)}</div><div class="small">${facts.join(". ")}.${gameLink(g.url)}</div></div>`;
  })}</div></section>`;
}

// Which questions of the player's own checklist could have caught each mistake.
const FEW = 5;
function checklistPart(c: any, games: any[]): string {
  const questions = list(c?.questions), mistakes = list(c?.mistakes), n = mistakes.length;
  if (!questions.length || !n) return "";
  const line = (m: any) => {
    const g = games.find((game) => game.game === m.game);
    return `<div class="game"><div class="row base"><span>${when(m.played, (v) => `You played <b class="red">${v}</b>. `)}${when(m.best, (v) => `Better was <b class="blue">${v}</b>.`)}</span><span class="small nowrap">${Number.isFinite(m.win_drop) ? `Cost ${Math.round(m.win_drop)}` : ""}</span></div>
<div>${esc(m.text)}</div>${g ? `<div class="small">Against ${esc(g.opponent)}, ${longDate(g.ended_at).replace(/, \d+$/, "")}.${gameLink(g.url)}</div>` : ""}</div>`;
  };
  const row = (name: string, ask: string, found: any[]) => `<div class="stack g6 ruled"><div class="row base"><h3 class="h24">${name}</h3><b class="nowrap">${found.length} of ${n}</b></div>
${ask && `<p>${ask}</p>`}<div class="track"><span class="ink" style="width:${(100 * found.length) / n}%"></span></div>
${found.length && found.length < FEW && ask ? '<div class="small">Too few to say more about this question.</div>' : ""}
${found.length ? `<details class="more"><summary class="tap">Show ${found.length === 1 ? "this mistake" : `these ${found.length} mistakes`}</summary>${map(found, line)}</details>` : ""}</div>`;
  const none = mistakes.filter((m) => !list(m.letters).length);
  return `<section class="section stack g14" id="checklist"><h2 class="h34">Your checklist</h2>
<p class="serif s20">You made ${plural(n, "mistake")} that we checked. For each one, we looked at which of your questions could have caught it. One mistake can count for more than one question.</p>
<div class="choices">${map(questions, (q) => row(`${esc(q.letter)}. ${esc(q.name)}`, esc(q.ask), mistakes.filter((m) => list(m.letters).includes(q.letter))))}
${none.length ? row("None of them", "", none) : ""}</div>
<p class="small">A mistake is a move that lowered your chance to win by 10 points or more out of 100. “Cost” is how many points. The first four moves and positions that were already lost do not count. Claude chose the questions for each mistake, so look at the moves and judge for yourself. A few games are not many, so small differences between the questions mean nothing.</p></section>`;
}

// What the owner can ask for next. The steps for each are in skill.ts.
const DEEPER: [title: string, text: string, ask: string][] = [
  ["A longer stretch", "See your results, openings and rating over a month or more. It shows where you win and lose points. It does not tell you why.", "Analyze my games from the last three months."],
  ["Your habits", "Find out what you do again and again. We check each habit in games that we had not looked at yet, so that luck does not fool you. This needs at least 40 games. It takes longer, and there is more to read.", "Look for habits in my last six months."],
  ["Old or new", "See if a habit is new, or if you have had it for years. This is the longest one.", "Look for habits in my last six months, and compare them with my older games."],
  ["One question", "Ask about one thing, such as an opening, a color or the clock. You get a short answer, and nothing is saved.", "How do I do with Black against 1. e4?"],
];
// Chessable has no way to receive puzzles from another site, so the player imports the file.
const puzzlesPart = (n: number, path: string, solve: string): string => `<section class="section stack g14" id="puzzles"><h2 class="h34">Your puzzles</h2>
<p>${n === 1 ? "One mistake in these games makes a good puzzle" : `${count(n)} mistakes in these games make good puzzles`}. In each one, a single move is clearly best. It starts with your opponent’s last move, and then it is your turn.</p>
<div class="buttons"><a class="btn dark" href="${esc(solve)}">Solve them here</a><a class="btn" href="${esc(path)}/puzzles.pgn" download>Save for Chessable</a></div>
<p class="small">“Save for Chessable” gives you a PGN file. On the Chessable website, make a course of the type Tactics. Then choose Tools, Import PGN. Turn off “Import all sub-variations as their own item”.</p></section>`;

const deeper = (): string => `<section class="section stack g14" id="deeper"><h2 class="h34">Go deeper</h2>
<p class="serif s20">A few games show what happened. Only many games can show a habit. To go further back, ask Claude one of these.</p>
<div class="choices">${map(DEEPER, ([title, text, ask]) => `<div class="stack g8 ruled"><h3 class="h24">${title}</h3><p>${text}</p><p><b>Ask: </b><i>${ask}</i></p></div>`)}</div></section>`;

// --- The page

const STYLE = `
body{margin:0;background:#F2F2F1;color:${INK};font:16px/1.5 'Libre Franklin',Helvetica,Arial,sans-serif;font-variant-numeric:tabular-nums lining-nums;overflow-wrap:anywhere}
a{color:${INK};text-underline-offset:3px}a:hover{color:${RED}}
h1,h2,h3,p{margin:0}h1,h2,h3{font-weight:600}b{font-weight:700}
h1,h2,h3,.masthead,.story,.serif,.now,.headline{font-family:Newsreader,Georgia,serif}
button,input{font:inherit}button,summary{cursor:pointer}
button:focus-visible,a:focus-visible,summary:focus-visible,input:focus-visible{outline:3px solid ${INK};outline-offset:3px}
[hidden]{display:none!important}
.page{max-width:1200px;margin:0 auto;padding:24px clamp(16px,4vw,40px) 64px;box-sizing:border-box;display:flex;flex-direction:column;gap:32px}
.masthead{text-align:center;font-weight:600;font-size:clamp(28px,5.2vw,60px);line-height:1.1;letter-spacing:-.015em;padding-bottom:12px}
nav{display:flex;flex-wrap:wrap;gap:0 26px;border-top:1px solid ${INK}}.masthead+nav{justify-content:center}
.switch{display:flex;flex-wrap:wrap;align-items:center;gap:0 18px;min-height:44px;font-size:14px}
nav a{display:inline-flex;align-items:center;gap:7px;min-height:44px;font-weight:600;text-decoration:none}nav a[aria-current] span{text-decoration:underline;text-decoration-thickness:2px;text-underline-offset:6px}
.due{font-size:13px;line-height:20px;min-width:20px;box-sizing:border-box;padding:0 6px;border-radius:10px;background:${BLUE};color:#FFFFFF;text-align:center}
.masthead a{color:inherit;text-decoration:none}
.dateline{border-top:1px solid ${INK};border-bottom:4px double ${INK};padding:8px 0;display:flex;flex-wrap:wrap;justify-content:space-between;gap:2px 24px;font-size:14px}
.who{display:flex;flex-wrap:wrap;gap:12px 32px;align-items:center;justify-content:space-between;padding:18px 0;border-bottom:1px solid ${INK}}
.name{display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 14px}
h1{font-size:28px;line-height:1.1;letter-spacing:-.01em}
.cols{display:grid;grid-template-columns:minmax(0,1fr);gap:36px 0}.cols>*{min-width:0}
@media (min-width:860px){
.lead{grid-template-columns:minmax(0,1.25fr) minmax(0,1fr)}.cost{grid-template-columns:minmax(0,1.15fr) minmax(0,1fr)}
.pair{grid-template-columns:minmax(0,1fr) minmax(0,1fr)}.back{grid-template-columns:minmax(0,1.35fr) minmax(0,1fr)}
.cols>*+*{border-left:1px solid ${INK};padding-left:32px}.cols>*:first-child:not(:only-child){padding-right:32px}
.briefs>*:nth-child(odd):not(:only-child){border-left:0;padding:0 32px 0 0}
}
.section{border-top:4px double ${INK};padding-top:24px}
.stack{display:flex;flex-direction:column}.g5{gap:5px}.g6{gap:6px}.g8{gap:8px}.g10{gap:10px}.g14{gap:14px}.g16{gap:16px}.g20{gap:20px}.g22{gap:22px}.g26{gap:26px}
.row{display:flex;justify-content:space-between;gap:12px}.base{align-items:baseline}.wide-gap{gap:16px}.row>*{min-width:0}.nowrap{white-space:nowrap}.row>.nowrap{flex:none}
.ruled{border-top:1px solid ${INK};padding-top:12px}
.big{font-size:clamp(30px,4.2vw,50px);line-height:1.08;letter-spacing:-.015em;text-wrap:balance}
.h34{font-size:26px;line-height:1.15;letter-spacing:-.01em}
.h38{font-size:29px;line-height:1.12;letter-spacing:-.01em;text-wrap:balance}
.h26{font-size:22px;line-height:1.2}.h24{font-size:21px;line-height:1.2}.h21{font-size:19px;line-height:1.25}
.story{font-size:20px;line-height:1.4;max-width:30em}.s20{font-size:19px;line-height:1.45}.s19{font-size:19px;line-height:1.45}
.try{border-top:1px solid ${INK};padding-top:16px}
.small{font-size:14px;color:#4A4A4A}.semi{font-weight:600}.red{color:${RED}}.blue{color:${BLUE}}.s14{font-size:14px}
.track{display:flex;height:18px;border:1px solid ${INK};background:#FFFFFF}
.won{background:${BLUE}}.drawn{background:#A8A8A8}.lost{background:repeating-linear-gradient(135deg,${RED} 0 1.5px,#FFFFFF 1.5px 6px)}
.ink{background:${INK}}
.legend{display:flex;flex-wrap:wrap;gap:6px 18px}.legend i{display:inline-block;width:12px;height:12px;border:1px solid ${INK};box-sizing:border-box}
.step{display:flex;gap:12px}.step b{flex:none;width:14px}
.board{width:100%;max-width:440px;display:block}
.better{display:none}.pos:has(details[open]) .better{display:inline}
.js .pos:not(.on){display:none}html:not(.js) .js-only,.js .nojs-only{display:none}
.buttons{display:flex;flex-wrap:wrap;gap:10px}
details[open]{flex-basis:100%}details[open] summary{display:none}.more[open] summary{display:inline-flex}.choices>:has(.more[open]){grid-column:1/-1}.game b{white-space:nowrap}.more summary{text-decoration:underline;text-underline-offset:3px}
.btn{display:inline-flex;align-items:center;box-sizing:border-box;min-height:44px;padding:0 18px;border:1px solid ${INK};background:transparent;color:${INK};font-weight:600;list-style:none;text-decoration:none}
.btn::-webkit-details-marker{display:none}
.dark{background:${INK};color:#FFFFFF}
.tap{display:inline-flex;align-items:center;min-height:44px}
.check{display:grid;grid-template-columns:minmax(0,1fr) 64px 64px 64px;gap:2px 8px}
.check.head{align-items:end;padding-bottom:8px}.head span{font-size:13px;line-height:1.25;color:#4A4A4A}
.check.line{border-top:1px solid ${INK};padding:10px 0}.wide{grid-column:1/-1}.no{color:#5E5E5E}.intro{padding-bottom:10px}
.toggle{display:flex;align-self:flex-start;border:1px solid ${INK}}
.toggle button{border:0;min-height:44px;padding:0 16px;font-weight:600;font-size:15px;background:transparent;color:${INK}}
.toggle button[aria-pressed=true]{background:${INK};color:#FFFFFF}
.scale{position:relative;height:9px;border-bottom:1px solid #8A8A8A}.scale div{height:9px}
.scale i{position:absolute;left:calc(50% - 2px);top:-4px;width:2px;height:17px;background:${INK};border:solid #F2F2F1;border-width:0 1px}
.game{border-top:1px solid ${INK};padding:12px 0;display:flex;flex-direction:column;gap:4px}.game a{white-space:nowrap}
.choices{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,320px),1fr));gap:24px 32px}
.now{flex:none;font-weight:700;font-size:30px;line-height:1}
.chart{width:100%;display:block;overflow:visible;font-size:14px}
.issue{display:flex;flex-wrap:wrap;gap:2px 20px;align-items:baseline;border-top:1px solid ${INK};padding:14px 12px;text-decoration:none}
.issue[aria-current]{background:#E4E4E2}.headline{flex:1 1 260px;font-size:20px;line-height:1.3}.issue u{text-underline-offset:3px}
.link{flex:1 1 260px;min-width:0;min-height:44px;box-sizing:border-box;padding:0 10px;border:1px solid ${INK};background:#FFFFFF;color:${INK}}
`;

// No data goes in here. Everything works without it, only longer.
const SCRIPT = `
const all = (s) => [...document.querySelectorAll(s)];
document.documentElement.classList.add("js");
const positions = all(".pos");
positions.forEach((pos, i) => {
  const details = pos.querySelector("details");
  details.addEventListener("toggle", () => { if (details.open) details.querySelector(".answer").focus({ preventScroll: true }); });
  pos.querySelector(".next")?.addEventListener("click", () => {
    const next = positions[(i + 1) % positions.length];
    details.open = false;
    pos.classList.remove("on");
    next.classList.add("on");
    next.querySelector(".next").focus({ preventScroll: true });
  });
});
const show = (color) => {
  all("[data-pick]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.pick === color));
  all("[data-col]").forEach((list) => { list.hidden = list.dataset.col !== color; });
};
all("[data-pick]").forEach((b) => b.addEventListener("click", () => show(b.dataset.pick)));
show("white");
all("[data-copy]").forEach((b) => b.addEventListener("click", () => {
  const link = document.getElementById("link");
  const byHand = () => { link.select(); };
  if (!navigator.clipboard) return byHand();
  navigator.clipboard.writeText(link.value).then(() => { b.textContent = "Copied"; }, byHand);
}));
`;

const FONTS = "https://fonts.googleapis.com/css2?family=Libre+Franklin:wght@400;500;600;700&amp;family=Newsreader:ital,opsz,wght@0,6..72,400;0,6..72,600;0,6..72,700;1,6..72,400&amp;display=swap";

export const document_ = (title: string, body: string, style = ""): string => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${title}</title>
<link rel="stylesheet" href="${FONTS}">
<style>${STYLE}${style}</style>
</head>
<body>
<div class="page">
${body}
</div>
</body>
</html>
`;

export const messagePage = (title: string, text: string, more = ""): string => document_(`${SHORT}, ${esc(title)}`,
  `<header><div class="masthead">${PAPER}</div><div class="dateline"></div></header>
<main class="stack g14"><h1>${esc(title)}</h1><p class="serif story">${esc(text)}</p>${more}</main>`);

const KICKERS: Record<string, string> = { weakness: "This also costs you points", "weaker sign": "We are less sure of this one", strength: "What you do well", note: "Also in these games" };

export function paperPage({ edition: e, issues, share, puzzles, viewer = MINE, nonce }: View): string {
  const lead = e.lead ?? {}, path = editionPath(String(e.player ?? ""), Number(e.no));
  const solve = `${sectionPath(String(e.player ?? ""), "puzzles/solve")}?analysis=${Number(e.no)}`;
  const parts = list(lead.parts), notes = list(lead.notes), steps = list(lead.steps), positions = list(e.positions);
  const checks = list(e.checks), method = list(e.method), opened = list(e.openings);
  const rated = ratings(list(e.ratings), e.period);
  const players = new Set(list(issues).map((i) => i.player));
  const latest = Math.max(0, ...list(issues).filter((i) => i.player === e.player).map((i) => i.no));
  const games = isRecord(e.record) ? e.record : null;
  const dateline = [
    `<b>Game analysis No. ${esc(e.no)}</b>`,
    games && `<span>${[`${count(games[0])} ${esc(e.period?.time_class)}`.trim() + (games[0] === 1 ? " game" : " games"), periodText(e.period)].filter(Boolean).join(", ")}</span>`,
    when(longDate(e.date), (d) => `<span>${d}</span>`),
    when(e.by, (by) => `<span>By ${by}, coach</span>`),
  ].filter(Boolean).join("");

  const header = `<header class="stack">
<div class="masthead">${issues ? `<a href="/paper">${PAPER}</a>` : PAPER}</div>
${issues ? nav(String(e.player ?? ""), "", puzzles?.dueEverywhere ?? 0, viewer) + (viewer.own ? "" : switcher(String(e.player), viewer)) : ""}<div class="dateline">${dateline}</div>
<div class="who"><div class="name"><h1>${esc(e.player)}</h1>${games ? `<span>${count(games[1])} won, ${count(games[2])} drawn, ${count(games[3])} lost, ${percent(games)} of the points</span>` : ""}</div>
${issues ? `<div class="buttons">${latest > e.no ? `<a class="btn" href="${esc(editionPath(String(e.player), latest))}">Go to the latest analysis</a>` : ""}${share ? '<a class="tap" href="#sharing">Share</a>' : ""}${puzzles?.all ? `<a class="btn dark" href="${esc(solve)}">${!viewer.own ? `Try ${plural(puzzles.all, "puzzle")} from these games` : puzzles.due ? `Solve ${plural(puzzles.due, "puzzle")} from these games` : `Practice ${plural(puzzles.all, "puzzle")} from these games`}</a>` : ""}</div>` : ""}</div>
</header>`;

  const front = `<section class="cols${positions.length ? " lead" : ""}">
<div class="stack g20">
<b>Work on this next</b>
${when(lead.head, (t) => `<h2 class="big">${t}</h2>`)}
${when(lead.text, (t) => `<p class="serif story">${t}</p>`)}
${advice(lead.advice, "serif story try")}
<p>${when(lead.cost, (t) => `<b class="red">${t}. </b>`)}${esc(lead.confidence)}</p>
</div>
${positions.length ? `<div class="stack g26">${map(positions, (p, i) => position(p, i, positions.length))}</div>` : ""}
</section>`;

  const gap = parts.length || notes.length ? `<div class="stack g22">
${parts.length ? `<h2 class="h34">You and your opponents</h2>
${map(parts, (p) => `<div class="stack g10 ruled">${when(p.title, (t) => `<h3 class="h21">${t}</h3>`)}${bar("You", p.you)}${bar("Opponents", p.opponents)}</div>`)}
<div class="small legend"><span><i class="won"></i> Won</span><span><i class="drawn"></i> Drawn</span><span><i class="lost"></i> Lost</span><span>The percentage is the share of the points won</span></div>` : ""}
${map(notes, (t) => `<p class="serif s19">${esc(t)}</p>`)}
</div>` : "";
  const how = steps.length || lead.example ? `<div class="stack g14"><h2 class="h34">How we worked this out</h2>
<div class="small">A win counts as 1 point and a draw as half a point. “Clearly ahead” means ahead by 3 pawns or more. Stockfish, a strong chess program, is the judge of that. What we say under “Try this” is advice. We have not tested it.</div>
${numbered(steps)}
${lead.example ? `<p class="ruled">${example(lead.example)}</p>` : ""}
</div>` : "";

  const briefs = map(list(e.briefs), (k) => `<div class="stack g14">
${when(KICKERS[k.kind], (t) => `<b>${t}</b>`)}
${when(k.head, (t) => `<h2 class="h38">${t}</h2>`)}
${when(k.text, (t) => `<p class="serif s20">${t}</p>`)}
${map(list(k.bars), (b) => bar(b.label, b.record))}
${when(k.confidence, (t) => `<p>${t}</p>`)}
${advice(k.advice, "serif s19")}
${k.example ? `<p class="s14">${example(k.example)}</p>` : ""}
</div>`);

  const others = e.checks_period && periodText(e.checks_period);
  const checkedIn = others ? `This part is not only about the games above. It uses all your games from ${esc(others)}. ` : "";
  const checked = checks.length ? `<div class="stack g26"><div><h2 class="h34">Everything we checked</h2>
<p class="small">${checkedIn}We searched half of ${checkedIn ? "those" : "your"} games for habits. Then we used the other half to check if the habits were really there. “Clear” means we saw it, and luck alone would show that only about 1 time in 20. “Faint” means we saw a little of it, and it could be luck. “No” means we did not see it.</p></div>
${checkGroup(checks, "printed")}${checkGroup(checks, "left out")}</div>` : "";
  const watched = checkGroup(checks, "watching");
  const made = watched || method.length ? `<div class="stack g26">${watched}
${method.length ? `<div class="stack g14"><h2 class="h34">How this analysis was made</h2>${numbered(method)}</div>` : ""}</div>` : "";

  const section = (cls: string, html: string) => (html ? `<section class="section cols ${cls}">${html}</section>` : "");
  // The columns sit side by side only when there are two.
  const two = (cls: string, a: string, b: string) => section(a && b ? cls : "", a + b);

  const sharing = share ? `<section class="section stack g14" id="sharing"><h2 class="h34">Sharing</h2>
${share.url ? `<p>Anyone with this link can read this analysis without signing in.</p>
<label for="link" class="semi">Link to this analysis</label>
<div class="buttons"><input class="link" id="link" type="text" readonly value="${esc(share.url)}"><button type="button" class="btn dark js-only" data-copy>Copy link</button></div>
<form method="post" action="${esc(path)}/unshare"><button class="btn">Switch the link off</button></form>`
    : `<p>Only you can see this analysis.</p>
<form method="post" action="${esc(path)}/share"><button class="btn dark">Make a share link</button></form>`}
<p class="small">It shows your usernames, ratings and mistakes. Your other analyses stay private.</p></section>` : "";

  const back = issues ? `<section class="section stack g14" id="editions"><h2 class="h34">All analyses</h2>
<div>${map(list(issues), (i) => {
    const here = i.player === e.player && i.no === e.no;
    return `<a class="issue" href="${esc(editionPath(String(i.player), i.no))}"${here ? ' aria-current="page"' : ""}><b>No. ${esc(i.no)}</b>${players.size > 1 ? `<span>${esc(i.player)}</span>` : ""}<span>${longDate(i.date)}</span><span class="headline">${esc(i.headline)}</span><u>${here ? "You are reading it" : "Open"}</u></a>`;
  })}</div>
<div class="small">A saved analysis never changes. A new one gets the next number and is added here.</div></section>` : "";

  return document_(`${SHORT}, Game analysis No. ${esc(e.no)}: ${esc(lead.head)}`, [
    header, front, two("cost", gap, how), gamesList(list(e.games)), issues ? checklistPart(e.checklist, list(e.games)) : "", briefs && `<section class="section cols pair briefs">${briefs}</section>`,
    two("pair", checked, made), two("back", opened.length ? openings(opened) : "", rated), issues && list(e.puzzles).length ? puzzlesPart(list(e.puzzles).length, path, solve) : "", issues ? deeper() : "", sharing, back,
    `<script nonce="${esc(nonce)}">${SCRIPT}</script>`,
  ].filter(Boolean).join("\n"));
}
