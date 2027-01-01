import { test } from "node:test";
import assert from "node:assert/strict";
import { moveSquares } from "../src/habits.ts";
import { editionPath, messagePage, paperPage, PAPER, type View } from "../src/paper.ts";

// All invented.
const position = (more: Record<string, unknown> = {}) => ({
  game: "g1", url: "https://www.chess.com/game/live/1", played: "1. e4", best: "1. d4", played_line: "1. e4 e5 2. Nf3", best_line: "1. d4 d5",
  score_before: "+0.20", score_after: "-1.50", spent: 1, fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", ...more,
});
const example = { game: "g1", text: "You were ahead.", url: "https://www.chess.com/game/live/2", ended_at: "2025-03-31T23:30:00Z" };
const full = () => ({
  player: "Robin Doe", no: 2, date: "2025-04-01", accounts: ["robin"], period: { from: "2025-01-01", to: "2025-03-31", time_class: "blitz" }, record: [1200, 600, 100, 500],
  lead: {
    head: "Slow down.", text: "Some text.", advice: "Count to ten.", cost: "About 3 points per 100 games", confidence: "Firm.",
    parts: [{ title: "Long games", you: [40, 10, 0, 30], opponents: [40, 30, 0, 10] }], notes: ["A note."], steps: ["A step."], example,
  },
  briefs: [
    { kind: "weakness", head: "One.", text: "a", confidence: "b", advice: "c", bars: [{ label: "Early", record: [10, 5, 0, 5] }], example },
    { kind: "weaker sign", head: "Two.", text: "a", confidence: "b", bars: [] },
    { kind: "strength", head: "Three.", text: "a", confidence: "b" },
  ],
  checks: [
    { title: "P", verdict: "printed", first_half: 1.65, kept_aside: 1, older_games: null, note: "n" },
    { title: "W", verdict: "watching", first_half: 0.99, kept_aside: -2, older_games: 3, note: "n" },
    { title: "L", verdict: "left out", first_half: 2, kept_aside: 0, older_games: null, note: "n" },
  ],
  method: ["Half and half."],
  positions: [position(), position({ fen: "4k3/8/8/8/8/8/4q3/7K b - - 0 7", played: "7... Qd2", best: "7... Qf1+", played_line: "7... Qd2 8. Kg1" })],
  openings: [{ opening: "Queens Pawn Opening Zukertort Variation", color: "white", record: [40, 20, 0, 20] }, { opening: "Caro Kann Defense", color: "black", record: [9, 3, 0, 6] }],
  ratings: [{ account: "robin", months: [{ month: "2025-01", rating: 900, games: 500 }, { month: "2025-03", rating: 1010, games: 700 }] }],
});
const smallest = () => ({
  player: "Sam", no: 1, date: "2025-04-01", accounts: ["sam"], period: { from: "2025-03-01", to: "2025-03-31" }, record: [1, 0, 0, 1],
  lead: { head: "Head.", text: "Text.", confidence: "Firm.", parts: [], notes: [], steps: [] }, briefs: [],
  checks: [{ title: "T", verdict: "watching", first_half: null, kept_aside: null, older_games: null, note: "n" }], method: ["M."], positions: [], openings: [], ratings: [],
});
const issues = [{ player: "Robin Doe", no: 2, date: "2025-04-01", headline: "Slow down." }, { player: "Robin Doe", no: 1, date: "2025-01-02", headline: "An older headline." }];
const page = (edition: Record<string, any>, more: Partial<View> = {}) => paperPage({ edition, issues, share: { url: null }, nonce: "abc123", ...more });
// What a reader sees: no style, no script, no tags.
const words = (html: string) => html.replace(/<(style|script)[^]*?<\/\1>/g, "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
const inOrder = (html: string, parts: string[]) => parts.reduce((from, part) => {
  const at = html.indexOf(part, from);
  assert.ok(at >= 0, `missing or out of order: ${part}`);
  return at + part.length;
}, 0);

test("a full edition", () => {
  const html = page(full()), text = words(html);
  inOrder(text, [PAPER, "Game analysis No. 2", "1,200 blitz games, January to March 2025", "April 1, 2025", "Robin Doe", "600 won, 100 drawn, 500 lost, 54% of the points", "Work on this next", "Slow down.",
    "Count to ten.", "About 3 points per 100 games.", "White to move", "You and your opponents", "How we worked this out", "One of your games: March 31, 2025.",
    "This also costs you points", "We are less sure of this one", "What you do well", "Everything we checked", "Confirmed", "Ruled out", "Watching", "How this analysis was made",
    "Openings", "Queen’s Pawn Opening, Zukertort Variation", "Caro-Kann Defense", "Blitz rating", "Go deeper", "Look for habits in my last six months.", "Sharing", "All analyses", "An older headline."]);
  assert.match(text, /Older games/);
  assert.match(text, /P Clear Faint – n/);
  assert.match(text, /W No No Clear n/);
  assert.doesNotMatch(text, /undefined|null|NaN|After ten moves/);
  assert.doesNotMatch(html, /undefined|NaN/);
  assert.match(html, /<title>ACK, Game analysis No. 2: Slow down.<\/title>/);
  assert.match(html, /<html lang="en">/);
  assert.match(html, /name="robots" content="noindex, nofollow"/);
  assert.match(html, /name="viewport"/);
  assert.match(html, /aria-pressed="true">As White.*\n.*aria-pressed="false">As Black/);
  assert.equal(html.match(/<script/g)!.length, 1);
  assert.match(html, /<script nonce="abc123">/);
  assert.doesNotMatch(html, / on[a-z]+=|<script[^>]*src=/);
  assert.doesNotMatch(html.match(/<script[^]*<\/script>/)![0], /Robin|Slow down|chess\.com/);
  assert.deepEqual([...new Set([...html.matchAll(/<link[^>]*href="(https:\/\/[^/]+)/g)].map((m) => m[1]))], ["https://fonts.googleapis.com"]);
  assert.match(html, /<a class="issue" href="\/paper\/Robin%20Doe\/2" aria-current="page">/);
  assert.match(html, /href="\/paper\/Robin%20Doe\/1">/);
  assert.equal(html.match(/aria-current="page"/g)!.length, 1);
  assert.equal(editionPath("a/b", 3), "/paper/a%2Fb/3");
});

test("the better move is closed until asked for", () => {
  const html = page(full());
  assert.equal(html.match(/<details><summary[^>]*>Show the better move/g)!.length, 2);
  assert.doesNotMatch(html, /<details open|aria-label="[^"]*1\. d4/);
  assert.match(html, /\.better\{display:none\}/);
  assert.equal(html.match(/<g class="better">/g)!.length, 2);
  assert.equal(html.match(/>Next position</g)!.length, 2);
});

test("an analysis of single games lists them, with its exact dates", () => {
  const game = { game: "g1", url: "https://www.chess.com/game/live/1", ended_at: "2025-03-31T23:30:00Z", color: "black", result: "loss", opponent: "rival", rating: 990, opening: "Caro Kann Defense", least_time_left: 9, text: "You ran out of time." };
  const few = { ...full(), period: { from: "2025-03-29", to: "2025-03-31", time_class: "rapid" }, record: [2, 1, 1, 0], checks_period: { from: "2024-10-01", to: "2025-03-31" }, openings: [], ratings: [],
    games: [game, { ...game, result: "draw", color: "white", url: "javascript:alert(1)", least_time_left: null, opening: null, rating: null }], briefs: [{ kind: "note", head: "H", text: "t", confidence: "c" }] };
  const text = words(page(few));
  inOrder(text, ["2 rapid games, March 29 to 31, 2025", "The games", "Lost against rival March 31", "You ran out of time.", "You had Black. Caro-Kann Defense. Least time left: 0:09. Your rating after: 990. Open the game",
    "Drew against rival", "You had White.", "Also in these games", "It uses all your games from October 2024 to March 2025.", "We searched half of those games"]);
  assert.doesNotMatch(text, /undefined|null|NaN|Openings|Rapid rating/);
  assert.ok(!page(few).includes("javascript:"));
  for (const [from, to, dates] of [["2025-01-30", "2025-02-02", "January 30 to February 2, 2025"], ["2024-12-30", "2025-01-02", "December 30, 2024 to January 2, 2025"], ["2025-01-02", "2025-01-02", "January 2, 2025"]]) {
    assert.ok(words(page({ ...few, period: { from, to, time_class: "rapid" } })).includes(`2 rapid games, ${dates} `), dates);
  }
  assert.doesNotMatch(words(page(full())), /The games |It uses all your games/);
});

test("the smallest edition has no empty parts", () => {
  const html = page(smallest(), { issues: [{ player: "Sam", no: 1, date: "2025-04-01", headline: "Head." }] }), text = words(html);
  assert.match(text, /1 game, March 2025/);
  for (const gone of ["You and your opponents", "How we worked", "Try this", "One of your games", "Openings", "Rapid rating", "Confirmed", "Ruled out", "to move", "undefined", "null", "NaN"]) {
    assert.ok(!text.includes(gone), gone);
  }
  assert.doesNotMatch(html, /class="section cols (cost|back)"|class="cols lead"|<h[23][^>]*><\/h[23]>/);
  assert.match(words(page({ player: "Sam", no: 1 })), /Game analysis No. 1/);
});

test("notes show without parts, but not their heading", () => {
  const edition = full();
  edition.lead.parts = [];
  const text = words(page(edition));
  assert.match(text, /A note\./);
  assert.doesNotMatch(text, /You and your opponents|The percentage is the share/);
});

test("everything from an edition is escaped", () => {
  const bad = `<img src=x onerror=alert(1)>"'`;
  const spoil = (v: unknown, keep: string[], key = ""): unknown => (typeof v === "string" ? (keep.includes(key) ? v : bad)
    : Array.isArray(v) ? v.map((x) => spoil(x, keep, key)) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, spoil(x, keep, k)])) : v);
  // The second time, the fields that choose what is shown stay, so that more is shown.
  for (const keep of [[], ["kind", "verdict", "color", "month", "fen"]]) {
    const html = page(spoil(full(), keep) as Record<string, any>, { issues: spoil(issues, keep) as View["issues"], share: { url: bad }, nonce: bad });
    assert.ok(!html.includes("<img"), "raw tag");
    assert.ok(html.includes("&lt;img src=x onerror=alert(1)&gt;&quot;&#39;"));
  }
  assert.ok(!messagePage(bad, bad).includes("<img"));
});

test("only links to chess.com are written", () => {
  for (const url of ["javascript:alert(1)", "https://www.chess.com.evil.test/x", "https://evil.test/https://www.chess.com/", "http://www.chess.com/game/1", "https://www.chess.com@evil.test/", "nonsense"]) {
    const edition = full();
    edition.positions = [position({ url })];
    edition.lead.example = { ...example, url };
    edition.briefs = [];
    const html = page(edition);
    assert.ok(!html.includes("Open the game"), url);
    assert.ok(words(html).includes("You were ahead."));
  }
  assert.match(page(full()), /href="https:\/\/www\.chess\.com\/game\/live\/1" target="_blank" rel="noopener noreferrer"/);
});

test("the owner's page and the shared page", () => {
  const shared = page(full(), { issues: null, share: null });
  assert.ok(!shared.includes("/paper") && !shared.includes("An older headline") && !shared.includes("<form"));
  assert.doesNotMatch(words(shared), /All analyses|Sharing|share link|Go deeper/);

  const off = page(full()), note = "It shows your usernames, ratings and mistakes. Your other analyses stay private.";
  assert.match(off, /<form method="post" action="\/paper\/Robin%20Doe\/2\/share">/);
  assert.ok(words(off).includes("Only you can see this analysis.") && words(off).includes("Make a share link") && words(off).includes(note));

  const url = "https://example.test/s/abc";
  const on = page(full(), { share: { url } });
  assert.match(on, /action="\/paper\/Robin%20Doe\/2\/unshare"/);
  assert.match(on, /<label for="link"[^]*id="link" type="text" readonly value="https:\/\/example\.test\/s\/abc"/);
  assert.match(on, /js-only" data-copy>Copy link/);
  assert.ok(words(on).includes("Anyone with this link can read this analysis without signing in.") && words(on).includes("Switch the link off") && words(on).includes(note));

  assert.doesNotMatch(words(off), /Go to the latest|Robin Doe No\./);
  const old = page({ ...full(), no: 1 }, { issues: [...issues, { player: "Sam", no: 1, date: "2025-01-01", headline: "x" }] });
  assert.match(old, /href="\/paper\/Robin%20Doe\/2">Go to the latest analysis/);
  assert.match(old, /<span>Sam<\/span>/);
});

const at = (name: string) => (8 - Number(name[1])) * 8 + name.charCodeAt(0) - 97;
const squares = (from: string, to: string) => ({ from: at(from), to: at(to) });

test("the squares of each kind of move", () => {
  const castle = "r3k2r/8/8/8/8/8/8/R3K2R";
  for (const [fen, san, from, to] of [
    [`${castle} w`, "O-O", "e1", "g1"], [`${castle} w`, "O-O-O+", "e1", "c1"], [`${castle} b`, "O-O", "e8", "g8"], [`${castle} b`, "O-O-O", "e8", "c8"],
    ["4k3/8/8/3p4/4P3/8/8/4K3 w", "exd5", "e4", "d5"], ["4k3/8/8/3p4/8/4N3/8/4K3 w", "Nxd5", "e3", "d5"],
    ["4k3/8/8/3pP3/8/8/8/4K3 w", "exd6", "e5", "d6"], ["4k3/8/8/8/3Pp3/8/8/4K3 b", "exd3", "e4", "d3"],
    ["4k3/8/8/8/8/8/4P3/4K3 w", "e4", "e2", "e4"], ["7k/4P3/8/8/8/8/8/4K3 w", "e8=Q+", "e7", "e8"], ["4k3/8/8/8/8/8/6p1/5R1K b", "gxf1=N", "g2", "f1"],
    ["4k3/8/8/8/8/5N2/8/1N2K3 w", "Nbd2", "b1", "d2"], ["4k3/8/8/8/8/5N2/8/1N2K3 w", "Nfd2", "f3", "d2"], ["4k3/8/8/R7/8/8/8/R3K3 w", "R1a3", "a1", "a3"],
    ["4r1k1/8/8/8/8/8/4N3/1N2K3 w", "Nc3", "b1", "c3"], // the other knight is pinned
  ] as const) assert.deepEqual(moveSquares(`${fen} - - 0 1`, san), squares(from, to), `${fen} ${san}`);
});

test("a move that does not fit gives no arrow", () => {
  const start = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
  for (const san of ["O-O", "Nf6", "Nxf3", "exd3", "e5", "Bb5", "Nd2", "xx", "", "<img>"]) assert.equal(moveSquares(start, san), null, san);
  assert.equal(moveSquares("4k3/8/8/8/8/4n3/4P3/4K3 w - - 0 1", "e4"), null); // jumps over a piece
  assert.equal(moveSquares("nonsense", "e4"), null);
  const html = page({ ...full(), positions: [position({ played: "9. Qh7", best: undefined, fen: "<img>" })] });
  assert.doesNotMatch(html, /<g class="(played|better)">/);
});

test("the heading and the sentence after the better move", () => {
  const show = (more: Record<string, unknown>) => {
    const html = page({ ...full(), positions: [position(more)] });
    return [words(html.match(/<h3 class="h26">[^<]*/)![0]).trim(), words(html.match(/<div class="answer"[^]*?<\/div>/)![0]).replace("Open the game", "").trim()];
  };
  for (const [score, heading] of [["#5", ", and winning"], ["+3.00", ", and winning"], ["+2.99", ""], ["#-3", ""], ["-4.00", ""]] as const) {
    assert.equal(show({ score_before: score })[0], `<h3 class="h26">White to move${heading}`.replace(/<[^>]*>/, "").trim(), score);
  }
  const sentence = (more: Record<string, unknown>) => show(more)[1]!.replace("1. d4 . ", "");
  for (const [score, said] of [
    ["#5", "You can still force checkmate in 5 moves."], ["+4.40", "You stay 4.4 pawns ahead."], ["-0.40", "The game stays even."],
    ["-1.25", "You are still 1.3 pawns behind."], ["#-3", "Even this move does not stop checkmate in 3 moves."],
  ] as const) assert.ok(sentence({ score_before: score }).startsWith(said), `${score}: ${sentence({ score_before: score })}`);
  for (const [score, said] of [
    ["#4", "still lets you force checkmate in 4 moves"], ["+2.00", "leaves you 2 pawns ahead"], ["+0.00", "makes the game even"],
    ["-7.33", "leaves you 7.3 pawns behind"], ["#-2", "forces checkmate in 2 moves"],
  ] as const) assert.ok(sentence({ score_after: score }).endsWith(`After 1. e4, the reply 1... e5 ${said}.`), sentence({ score_after: score }));
  assert.match(sentence({ played_line: "1. e4 Qh4#" }), /the reply 1\.\.\. Qh4# is checkmate\.$/);
  assert.match(sentence({ played_line: "1. e4" }), /After 1\. e4, you are 1\.5 pawns behind\.$/);
  assert.match(sentence({ fen: "4k3/8/8/8/8/8/8/4K3 b - - 0 26", played: "26... Kd7", played_line: "26... Kd7 27. Kd2 Kc6" }), /After 26\.\.\. Kd7, the reply 27\. Kd2 leaves/);
});

test("the time zone of the machine makes no difference", () => {
  const zone = process.env.TZ;
  const pages = ["Pacific/Kiritimati", "Pacific/Pago_Pago", "UTC"].map((tz) => { process.env.TZ = tz; return page(full()); });
  if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone;
  assert.equal(new Set(pages).size, 1);
  const text = words(page({ ...full(), date: "2025-01-01", period: { from: "2024-11-01", to: "2025-01-01", time_class: "rapid" } }));
  assert.match(text, /November 1, 2024 to January 1, 2025 January 1, 2025/);
});

test("the message page", () => {
  const html = messagePage("Not found", "There is nothing here.");
  assert.match(words(html), /Agentic Chess Kit Not found There is nothing here\./);
  assert.doesNotMatch(html, /<script|\/paper/);
});

test("the checklist shows each question with its mistakes, and only to the owner", () => {
  const mistake = (played: string, letters: string[]) => ({ game: "g1", played, best: "9. Qd1", win_drop: 12.4, letters, text: "The <king> was open." });
  const edition = { ...smallest(), games: [{ game: "g1", url: "https://www.chess.com/game/live/1", ended_at: "2025-03-31T23:30:00Z", color: "white", result: "loss", opponent: "rival", text: "Story." }],
    checklist: { questions: [{ letter: "K", name: "King", ask: "Is my king safe?", counts: "secret rule" }, { letter: "T", name: "Time", ask: "Do I have time?", counts: "c" }], mistakes: [mistake("9. Qh5", ["K"]), mistake("10. Qe2", [])] } };
  const html = page(edition), text = words(html);
  inOrder(text, ["The games", "Your checklist", "You made 2 mistakes", "K. King", "1 of 2", "Is my king safe?", "Too few to say more", "Show this mistake", "You played 9. Qh5 . Better was 9. Qd1 .", "Cost 12", "Against rival, March 31.", "T. Time", "0 of 2", "None of them", "1 of 2", "10. Qe2"]);
  assert.match(html, /The &lt;king&gt; was open/);
  assert.doesNotMatch(text, /secret rule|undefined|NaN/);
  assert.doesNotMatch(words(page(edition, { issues: null, share: null })), /Your checklist|Is my king safe/);
  assert.doesNotMatch(words(page(smallest())), /Your checklist/);
});
