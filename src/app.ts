// The pages around the saved analyses: the front page, the list of analyses, all puzzles, and the trainer.
// Everything that comes from saved data goes through esc().

import type { Issue } from "./editions.ts";
import type { Ideas } from "./ideas.ts";
import { LONGEST_NOTE, type Note } from "./notes.ts";
import { document_, editionPath, esc, homePath, longDate, map, nav, PAPER, plural, sectionPath, SHORT, switcher, type Viewer } from "./paper.ts";
import { PIECES } from "./pieces.ts";
import { GAPS, type Progress } from "./progress.ts";
import type { Trained } from "./puzzles.ts";

export interface Shelf {
  player: string; issues: Issue[]; puzzles: Trained[]; ideas: Ideas; questions: Record<string, string>;
  progress: Record<string, Progress>; clocks: boolean; now: number;
  notes: Note[]; viewer: Viewer; by: string;
}

const whose = (s: Shelf): string => (s.viewer.own ? "your" : `${esc(s.player)}’s`);

const NEW: Progress = { gap: 0, due: 0, seen: 0, solved: 0, missed: 0 };
const progressOf = (s: Shelf, p: Trained): Progress => s.progress[p.id] ?? NEW;
const tried = (r: Progress): boolean => r.solved + r.missed > 0;
const isDue = (s: Shelf, p: Trained): boolean => progressOf(s, p).due <= s.now;
const due = (s: Shelf, puzzles = s.puzzles): number => puzzles.filter((p) => isDue(s, p)).length;
const ofAnalysis = (s: Shelf, no: number): Trained[] => s.puzzles.filter((p) => p.analyses.includes(no));

export const puzzleCounts = (s: Shelf, no: number) => {
  const mine = ofAnalysis(s, no);
  return { all: mine.length, due: due(s, mine), dueEverywhere: due(s) };
};

// --- Small boards, with the locked look. The pieces are in the page once.

const SHAPES = `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>
<g id="sq"><rect width="400" height="400" fill="#FFFFFF"/><path fill="#CFCFCC" d="${Array.from({ length: 32 }, (_, i) => `M${((i % 4) * 2 + (i >> 2) % 2 ^ 1) * 50} ${(i >> 2) * 50}h50v50h-50z`).join("")}"/><rect x="-1.5" y="-1.5" width="403" height="403" fill="none" stroke="#161616" stroke-width="5"/></g>
${map(Object.entries(PIECES), ([name, [back, ink]]) => `<g id="pc-${name}"><path d="${back}" fill="#FFFFFF" stroke="#FFFFFF" stroke-width="1.5" stroke-linejoin="round"/><path d="${ink}" fill="#161616"/></g>`)}
</defs></svg>`;

function smallBoard(fen: string): string {
  const flip = fen.split(" ")[1] === "b";
  let pieces = "";
  fen.split(" ")[0]!.split("/").slice(0, 8).forEach((row, r) => {
    let f = 0;
    for (const ch of row) {
      if (/[1-8]/.test(ch)) { f += Number(ch); continue; }
      if (f < 8 && Object.hasOwn(PIECES, ch)) pieces += `<use href="#pc-${ch}" transform="translate(${(flip ? 7 - f : f) * 50 + 1.5} ${(flip ? 7 - r : r) * 50 + 10.9}) scale(.94)"/>`;
      f++;
    }
  });
  return `<svg class="mini" viewBox="-4 -4 408 408" aria-hidden="true"><use href="#sq"/>${pieces}</svg>`;
}

const side = (p: Trained): string => (p.fen.split(" ")[1] === "b" ? "Black" : "White");
const dayOf = (seconds: number | undefined): string => (seconds ? longDate(new Date(seconds * 1000).toISOString().slice(0, 10)).replace(/, \d+$/, "") : "");

function card(s: Shelf, p: Trained): string {
  const r = progressOf(s, p), number = s.puzzles.indexOf(p) + 1;
  const state = !tried(r) ? "<b>New</b>" : isDue(s, p) ? `<b${r.gap ? "" : ' class="red"'}>${r.gap ? "Solve it again today" : "Missed. Solve it again"}</b>`
    // The browser turns the time into a day, because only it knows the reader's time zone.
    : `<span data-back="${r.due}">Comes back ${longDate(new Date(r.due).toISOString().slice(0, 10))}</span>`;
  return `<a class="card" href="${esc(sectionPath(s.player, "puzzles/solve"))}?puzzle=${esc(p.id)}">${smallBoard(p.fen)}
<span class="semi">Puzzle ${number}</span><span class="small">${side(p)} to move</span>${p.opponent ? `<span class="small">Against ${esc(p.opponent)}, ${dayOf(p.ended_at)}</span>` : ""}
${p.picked ? `<span class="small">Picked by ${esc(p.picked.by)}</span>` : ""}<span class="s14">${state}</span><span class="steps" role="img" aria-label="Step ${r.gap} of ${GAPS.length - 1}">${map(GAPS.slice(1), (_, i) => `<i${i < r.gap ? ' class="on"' : ""}></i>`)}</span></a>`;
}

// --- The pages

const STYLE = `
.bar{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:0 32px;border-bottom:4px double #161616}
.bar nav{border:0}.brand{font:600 24px/1.2 Newsreader,Georgia,serif;letter-spacing:-.01em;text-decoration:none;min-height:44px;display:inline-flex;align-items:center}.brand abbr{display:none;text-decoration:none}
.top{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:end;gap:14px 32px}
.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:26px 22px}
.card{display:flex;flex-direction:column;gap:3px;text-decoration:none;content-visibility:auto;contain-intrinsic-size:auto 260px}.card:hover .semi{text-decoration:underline}
.mini{display:block;width:100%;margin-bottom:6px}
.steps{display:flex;gap:3px;margin-top:3px}.steps i{width:14px;height:7px;border:1px solid #161616;background:#FFFFFF}.steps i.on{background:#35546E}
.group{display:flex;flex-direction:column;gap:16px;border-top:1px solid #161616;padding-top:16px}
.note{border-top:1px solid #161616;padding:12px 0}.note .serif{white-space:pre-line;max-width:34em}
.front{display:grid;gap:28px 40px;grid-template-columns:minmax(0,1fr)}.front .mini{max-width:330px}
.entry{display:grid;grid-template-columns:minmax(0,1fr);gap:6px 24px;align-items:start;border-top:1px solid #161616;padding:18px 0}
.entry h2 a,.lead-link{text-decoration:none}.entry h2 a:hover,.lead-link:hover{text-decoration:underline;text-decoration-thickness:1px}
@media(min-width:760px){.front{grid-template-columns:minmax(0,1.35fr) minmax(0,1fr)}.front>*+*{border-left:1px solid #161616;padding-left:40px}.entry{grid-template-columns:150px minmax(0,1fr) auto}}
@media(max-width:759px){.front>*+*{order:-1;border-bottom:4px double #161616;padding-bottom:24px}}
@media(max-width:600px){.brand span{display:none}.brand abbr{display:inline}.bar{flex-wrap:nowrap;gap:12px}.bar nav{gap:0 18px;flex-wrap:nowrap;white-space:nowrap}.cards{gap:22px 16px;grid-template-columns:repeat(auto-fill,minmax(140px,1fr))}}
`;

const bar = (s: Shelf, here: Parameters<typeof nav>[1]): string =>
  `<header class="bar"><a class="brand" href="${esc(homePath(s.player, s.viewer))}" aria-label="${PAPER}"><span>${PAPER}</span><abbr>${SHORT}</abbr></a>${nav(s.player, here, due(s), s.viewer)}</header>${s.viewer.own ? "" : switcher(s.player, s.viewer)}`;
const page = (title: string, body: string, style = "") => document_(`${SHORT}, ${esc(title)}`, body, STYLE + style);

// Days are the reader's own, and a page that the browser kept is read again.
const DAYS = (nonce: string) => `<script nonce="${esc(nonce)}">
const start = new Date(); start.setHours(0, 0, 0, 0);
document.querySelectorAll("[data-back]").forEach((e) => {
  const t = new Date(Number(e.dataset.back)), n = Math.round((t - start) / 864e5);
  e.textContent = "Comes back " + (n < 1 ? "today" : n === 1 ? "tomorrow" : n < 7 ? "in " + n + " days" : "on " + t.toLocaleDateString("en-US", { month: "long", day: "numeric" }));
});
addEventListener("pageshow", (e) => { if (e.persisted) location.reload(); });
</script>`;

const solveButton = (s: Shelf, puzzles: Trained[], query: string, dark = true): string => {
  if (!s.viewer.own) return puzzles.length ? `<a class="btn" href="${esc(sectionPath(s.player, "puzzles/solve") + query)}">Try ${plural(puzzles.length, "puzzle")}</a>` : "";
  const n = due(s, puzzles), cls = dark && n ? "btn dark" : "btn";
  return puzzles.length ? `<a class="${cls}" href="${esc(sectionPath(s.player, "puzzles/solve") + query)}">${n ? `Solve ${plural(n, "puzzle")}` : `Practice ${plural(puzzles.length, "puzzle")}`}</a>` : "";
};

export function homePage(s: Shelf, nonce: string): string {
  const [latest, ...older] = s.issues, waiting = s.puzzles.filter((p) => isDue(s, p));
  const next = [...(waiting.length ? waiting : s.puzzles)].sort((a, b) => progressOf(s, a).seen - progressOf(s, b).seen)[0];
  return page("Front page", `<header class="stack"><div class="masthead">${PAPER}</div>${nav(s.player, "home", waiting.length, s.viewer)}${switcher(s.player, s.viewer)}<div class="dateline"><b>${esc(s.player)}</b><span>${s.issues.length} ${s.issues.length === 1 ? "analysis" : "analyses"}, ${plural(s.puzzles.length, "puzzle")}</span>${s.viewer.own ? '<a href="/people">Accounts and coaches</a>' : ""}</div></header>
<main class="front">
<section class="stack g14"><b>Latest game analysis</b>
${latest ? `<h1 class="big"><a class="lead-link" href="${esc(editionPath(s.player, latest.no))}">${esc(latest.headline)}</a></h1><p>No. ${latest.no}, ${longDate(latest.date)}</p>
<div class="buttons"><a class="btn" href="${esc(editionPath(s.player, latest.no))}">Read the analysis</a></div>` : ""}
${older.length ? `<div class="stack" style="margin-top:18px"><h2 class="h24" style="padding-bottom:10px">Before that</h2>${map(older.slice(0, 4), (i) => `<a class="issue" style="padding-inline:0" href="${esc(editionPath(s.player, i.no))}"><b>No. ${i.no}</b><span>${longDate(i.date)}</span><span class="headline">${esc(i.headline)}</span></a>`)}</div>` : ""}
${s.notes.length || !s.viewer.own ? `<div class="stack g10" style="margin-top:18px"><h2 class="h24">Notes</h2>${map(s.notes.slice(0, 3), (n) => note(s, n))}<p><a class="tap" href="${esc(sectionPath(s.player, "notes"))}">${s.viewer.own ? "All notes" : "All notes, and write one"}</a></p></div>` : ""}</section>
<section class="stack g14"><b>Puzzles from ${whose(s)} games</b>
<h2 class="h38">${!s.puzzles.length ? "No puzzles yet" : waiting.length ? `${waiting.length} to solve today` : "None left today"}</h2>
${next ? `<div class="buttons">${solveButton(s, s.puzzles, "")}<a class="btn" href="${esc(sectionPath(s.player, "puzzles"))}">See all puzzles</a></div>${smallBoard(next.fen)}` : "<p>The next analysis of single games adds its puzzles here.</p>"}</section>
</main>${next ? SHAPES : ""}${DAYS(nonce)}`);
}

// What a note is about, as a link if there is a page for it.
const subject = (s: Shelf, n: Note): string => {
  if (n.about === "analysis") return `, about <a href="${esc(editionPath(s.player, Number(n.which)))}">analysis No. ${esc(n.which)}</a>`;
  if (n.about === "puzzle") return `, about <a href="${esc(sectionPath(s.player, "puzzles/solve"))}?puzzle=${esc(encodeURIComponent(n.which!))}">a puzzle</a>`;
  return n.about === "game" ? ", about one game" : "";
};
const note = (s: Shelf, n: Note, more = ""): string => `<div class="note"><p class="small"><b>${esc(n.by)}</b>, ${longDate(new Date(n.at * 1000).toISOString().slice(0, 10))}${subject(s, n)}</p><p class="serif s19">${esc(n.text)}</p>${more}</div>`;

export const notesPage = (s: Shelf, problem = ""): string => {
  const path = esc(sectionPath(s.player, "notes"));
  return page("Notes", `${bar(s, "")}
<main class="stack g20"><h1>Notes</h1>${problem && `<p class="red semi" role="alert">${esc(problem)}</p>`}
<p>Notes are for ${s.viewer.own ? "you and your coaches" : `${esc(s.player)} and all of ${esc(s.player)}’s coaches`}. They are not on shared pages.</p>
<form method="post" action="${path}" class="stack g10"><label class="stack g5">Write a note<textarea name="text" rows="5" maxlength="${LONGEST_NOTE}" required></textarea></label><div class="buttons"><button class="btn dark" type="submit">Save the note</button></div></form>
<div>${map(s.notes, (n) => note(s, n, s.viewer.own || n.by === s.by ? `<form method="post" action="${path}"><input type="hidden" name="delete" value="${n.id}"><button class="btn" type="submit" aria-label="Delete the note of ${esc(n.by)}">Delete</button></form>` : ""))}</div></main>`,
    ".note form{margin-top:6px}textarea{font:inherit;box-sizing:border-box;width:100%;max-width:640px;padding:10px;border:1px solid #161616;background:#FFFFFF;color:#161616}textarea:focus-visible{outline:3px solid #161616;outline-offset:3px}");
};

export const analysesPage = (s: Shelf): string => page("Analyses", `${bar(s, "analyses")}
<main class="stack g20"><h1>All analyses</h1>
<div>${map(s.issues, (i) => {
    const mine = ofAnalysis(s, i.no), n = due(s, mine);
    return `<article class="entry"><div><b>No. ${i.no}</b><br><span class="small">${longDate(i.date)}</span></div>
<div class="stack g6"><h2 class="h26"><a href="${esc(editionPath(s.player, i.no))}">${esc(i.headline)}</a></h2><span class="small">${mine.length ? `${plural(mine.length, "puzzle")}, ${n ? `${n} to solve today` : "none left today"}` : "No puzzles. This one was made before analyses had them, or its games gave none."}</span></div>
<div class="buttons">${solveButton(s, mine, `?analysis=${i.no}`, false)}</div></article>`;
  })}</div>
<p class="small">A saved analysis never changes. To get a new one, ask Claude to “analyze my last ten games”.</p></main>`);

export function puzzlesPage(s: Shelf, by: "idea" | "analysis", nonce: string): string {
  const cards = (puzzles: Trained[]) => `<div class="cards">${map(puzzles, (p) => card(s, p))}</div>`;
  const group = (title: string, text: string, puzzles: Trained[], query: string) => (puzzles.length ? `<section class="group"><div class="top"><div class="stack g5"><h2 class="h26">${title}</h2>${text}</div>${query && `<div class="buttons">${solveButton(s, puzzles, query, false)}</div>`}</div>${cards(puzzles)}</section>` : "");
  const missed = (puzzles: Trained[]) => puzzles.filter((p) => progressOf(s, p).missed).length;
  let groups: string;
  if (by === "idea") {
    // An idea gives the answer away, so it stays hidden until its puzzle was tried.
    // A coach sees them all.
    const known = (p: Trained) => ((!s.viewer.own || tried(progressOf(s, p))) && p.why && p.idea && s.ideas[p.idea] ? p.idea : "");
    const ideas = [...new Set(s.puzzles.map(known))].filter(Boolean).map((key) => ({ key, mine: s.puzzles.filter((p) => known(p) === key) })).sort((a, b) => missed(b.mine) - missed(a.mine));
    groups = map(ideas, ({ key, mine }) => group(esc(s.ideas[key]!.name), `<p>${esc(s.ideas[key]!.ask)}</p><p class="small">${missed(mine) ? `<b class="red">${s.viewer.own ? "You" : esc(s.player)} missed ${missed(mine)} of ${mine.length}</b>` : "<b>No misses</b>"}</p>`, mine, `?idea=${encodeURIComponent(key)}`))
      + group(ideas.length ? "Idea still hidden" : "Solve a puzzle to see its idea", ideas.length ? '<p class="small">Solve a puzzle, and it moves to its idea.</p>' : "", s.puzzles.filter((p) => !known(p)), "");
  } else {
    groups = map(s.issues, (i) => group(`No. ${i.no}, ${longDate(i.date)}`, `<p><a href="${esc(editionPath(s.player, i.no))}">${esc(i.headline)}</a></p>`, ofAnalysis(s, i.no), `?analysis=${i.no}`))
      + group("Not in an analysis", '<p class="small">These were picked by hand, or came before analyses had puzzles.</p>', s.puzzles.filter((p) => !p.analyses.length), "");
  }
  const path = esc(sectionPath(s.player, "puzzles")), n = due(s);
  return page("Puzzles", `${bar(s, "puzzles")}
<main class="stack g26"><div class="top"><div class="stack g5"><h1>All puzzles</h1><p>${plural(s.puzzles.length, "puzzle")} from ${whose(s)} own games. ${n ? `${n} to solve today.` : s.puzzles.length ? "None left today." : ""}</p></div><div class="buttons">${solveButton(s, s.puzzles, "")}</div></div>
${s.puzzles.length ? `<div class="toggle" role="group" aria-label="Group the puzzles"><a href="${path}"${by === "idea" ? ' aria-current="true"' : ""}>By idea</a><a href="${path}?by=analysis"${by === "analysis" ? ' aria-current="true"' : ""}>By analysis</a></div>${groups}
<section class="group"><h2 class="h26">When a puzzle comes back</h2><p>Solve it on the first try and it stays away longer each time: 1 day, 3 days, 1 week, 2 weeks, 1 month, 3 months, then 6 months.</p><p>Miss it and it comes back the same day. After a hint, it comes back the next day.</p></section>` : "<p>The next analysis of single games adds its puzzles here.</p>"}
</main>${SHAPES}${DAYS(nonce)}`, ".toggle a{display:inline-flex;align-items:center;min-height:44px;padding:0 16px;font-weight:600;font-size:15px;text-decoration:none}.toggle a[aria-current]{background:#161616;color:#FFFFFF}");
}

const TRAINER_STYLE = `
.page{max-width:1124px;gap:14px;padding-top:14px}.play{display:grid;gap:12px 36px}.play h1{font-size:26px}
#turn p{margin:2px 0 0}#stage{width:100%;max-width:560px}
.clock{display:flex;justify-content:flex-end;align-items:center;gap:10px;min-height:32px}.clock[hidden],#you[hidden]{display:none}
.clock b{font-size:20px}.clock b.low{color:#9E3B31}#you{display:flex;align-items:center;gap:10px;margin-left:auto}
.clock label{display:flex;align-items:center;gap:8px;min-height:44px;font-size:14px;cursor:pointer}.clock input{width:20px;height:20px;margin:0;accent-color:#161616}
#board{position:relative;width:100%;aspect-ratio:1;touch-action:none;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none}
#board svg{width:100%;height:100%;display:block;overflow:visible}
#keys{position:absolute;inset:.74%;display:grid;grid-template:repeat(8,1fr)/repeat(8,1fr);pointer-events:none}
#keys button{border:0;padding:0;min-width:0;background:none}#keys button:focus-visible{outline:3px solid #35546E;outline-offset:-3px}
#promo{position:absolute;inset:0;display:flex;flex-wrap:wrap;gap:8px;align-content:center;justify-content:center;background:#F2F2F1E6}#promo span{flex-basis:100%;text-align:center;font-weight:600}
#promo button{min-height:60px;padding:0 10px;border:1px solid #161616;background:#F2F2F1}#promo svg{width:48px;height:48px}
#panel{display:flex;flex-direction:column;gap:14px}#msg{min-height:84px;display:flex;flex-direction:column;gap:8px}
.say{font:22px/1.3 Newsreader,Georgia,serif}.good b{color:#35546E}.bad b{color:#9E3B31}
#panel .row{flex-wrap:wrap;justify-content:flex-start;gap:10px}.idea{border:solid #161616;border-width:1px 0;padding:10px 0;display:flex;flex-direction:column;gap:6px}.idea h3{font-size:21px;line-height:1.2}
.facts{display:flex;flex-wrap:wrap;justify-content:space-between;gap:0 20px;font-size:14px}
@media(max-width:799px){.page{padding-top:4px;gap:8px}.play{gap:6px}#turn{display:flex;flex-wrap:wrap;align-items:baseline;gap:0 12px}#turn p{margin:0}.play h1{font-size:23px}#panel{gap:10px}#msg{min-height:58px}.say{font-size:20px}}
@media(min-width:800px){.play{grid-template-columns:minmax(0,560px) minmax(0,1fr);grid-template-rows:auto 1fr}#stage{grid-row:1/3;max-width:min(560px,max(380px,calc(100vh - 220px)))}#turn{border-bottom:1px solid #161616;padding-bottom:14px}}
`;

// `scope` limits the page to some of the puzzles, and `start` is the one to open with.
export function solvePage(s: Shelf, pick: { analysis?: number; idea?: string; puzzle?: string }, nonce: string): string {
  const scope = pick.analysis !== undefined ? ofAnalysis(s, pick.analysis) : pick.idea ? s.puzzles.filter((p) => p.idea === pick.idea) : null;
  const of = pick.analysis !== undefined ? `Puzzles from analysis No. ${pick.analysis}` : pick.idea ? "Puzzles with one idea" : s.viewer.own ? "All your puzzles" : `${whose(s)} puzzles`;
  if (!(scope ?? s.puzzles).length) return page("Puzzles", `${bar(s, "puzzles")}<main class="stack g14"><h1>No puzzles here</h1><p><a href="${esc(sectionPath(s.player, "puzzles"))}">See all puzzles</a></p></main>`);
  const data = {
    puzzles: s.puzzles.map((p, i) => ({ ...p, n: i + 1, side: side(p).toLowerCase() })), pieces: PIECES, gaps: GAPS, ideas: s.ideas, questions: s.questions,
    progress: s.viewer.own ? s.progress : {}, clocks: s.clocks, scope: scope && scope.map((p) => p.id), start: pick.puzzle ?? null,
    save: s.viewer.own ? sectionPath(s.player, "progress") : null, name: s.viewer.own ? null : s.player, all: sectionPath(s.player, "puzzles"), solve: sectionPath(s.player, "puzzles/solve"), analysis: editionPath(s.player, 0).slice(0, -1),
  };
  return page("Solve puzzles", `${bar(s, "puzzles")}
<main class="stack g8"><div class="facts"><span>${of}</span><b id="left"></b></div>
<section class="play" aria-label="Puzzle">
<div id="turn"><h1 id="head">Getting your puzzles</h1><p id="sub"></p></div>
<div id="stage"><div class="clock" id="c-opp" hidden><span>Opponent</span><b></b></div>
<div id="board"><svg id="svg" viewBox="-3 -3 406 406" aria-hidden="true"></svg><div id="keys" role="group" aria-label="Chess board"></div><div id="promo" hidden></div></div>
<div class="clock" id="c-you"><label><input type="checkbox" id="clocks"> Show the clocks</label><span id="you"><span>You</span><b></b></span></div></div>
<div id="panel"><div id="msg" role="status"></div>
<div class="row"><button id="next" class="btn dark" type="button" hidden>Next puzzle</button><button id="hint" class="btn" type="button" hidden>Give me a hint</button><button id="show" class="btn" type="button" hidden>Show the move</button><button id="again" class="btn" type="button" hidden>See their last move again</button></div>
<p class="small" id="about"></p><p class="red" id="trouble" role="alert" hidden>Your last result is saved only in this browser. Reload the page to sign in and send it.</p></div>
</section></main>
<script type="application/json" id="data">${JSON.stringify(data).replaceAll("<", "\\u003c")}</script>
<script nonce="${esc(nonce)}" src="/paper/chess.js"></script><script nonce="${esc(nonce)}" src="/paper/trainer.js"></script>`, TRAINER_STYLE);
}
