import { test, before } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { Library } from "../src/library.ts";
import { from } from "./fakes.ts";
import { clocksAt, halfOf } from "../src/habits.ts";

// 120 games of one line, in which Bob plays 3. Ng5 too fast and loses a knight
// whenever he has White, and gives back a won game as Black.
const BLUNDER = [["e4", 5, 0.3], ["e5", 9, 0.2], ["Nf3", 5, 0.3], ["Nc6", 9, 0.2], ["Ng5", 2, -4], ["Qxg5", 30, -4.1], ["d4", 20, -4.2], ["Qg6", 20, -4]] as const;
const WON = [["d4", 9, 0.2], ["d5", 9, 0.2], ["Nc3", 9, 0], ["Nf6", 9, 0.1], ["Nxd5", 9, -4], ["Nxd5", 9, -4], ["e4", 9, -3.9], ["Nf4", 9, 0], ["Bxf4", 9, 0.1], ["e6", 9, 3]] as const;
const clock = (s: number) => `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
function annotated(line: readonly (readonly [string, number, number])[]): string {
  const left = [900, 900];
  return '[White "x"]\n\n' + line.map(([san, spent, score], i) => {
    left[i % 2] = left[i % 2]! - spent;
    return `${(i >> 1) + 1}.${i % 2 ? ".." : ""} ${san}${san === "Ng5" ? " $4" : ""} { [%clk ${clock(left[i % 2]!)}] } { [%eval ${score}] }${san === "Ng5" ? " (3. Bb5 { a (better) line } a6)" : ""}`;
  }).join(" ") + " 0-1";
}

const PUZZLE = { before: "4k3/8/8/8/8/8/8/4K2R b K - 3 2", last: "Kf8", line: ["h1h8"], san: ["Rh8+"], also_wins: null, mate_in: null, score: 5.2, rest: null };
let db: DatabaseSync, library: Library;
const idOf = (i: number) => `0000000${(i % 16).toString(16)}-${i}`;
const START = Date.UTC(2026, 9, 1) / 1000;

function insert(table: string, row: Record<string, string | number | null>) {
  db.prepare(`INSERT INTO ${table} (${Object.keys(row)}) VALUES (${Object.keys(row).map(() => "?")})`).run(...Object.values(row));
}

before(() => {
  db = new DatabaseSync(":memory:");
  globalThis.fetch = async () => { throw new TypeError("offline"); };
  const exec = (query: string, ...values: (string | number | null)[]) => {
    if (values.length === 0 && query.includes("CREATE")) { db.exec(query); return { toArray: () => [] }; }
    const rows = db.prepare(query).all(...values);
    return { toArray: () => rows };
  };
  library = new Library({ storage: { sql: { exec }, transactionSync: (work: () => void) => work() } } as unknown as DurableObjectState,
    {} as unknown as ConstructorParameters<typeof Library>[1]);
  for (let i = 0; i < 121; i++) {
    const white = i % 3 !== 0, result = white ? (i % 5 ? "loss" : "win") : "loss", id = idOf(i);
    insert("games", {
      account: i % 10 ? "bob" : "bobby", id, url: `https://www.chess.com/game/live/${i}`, month: "2026-10", ended_at: START + i * 20_000, color: white ? "white" : "black",
      result, ending: "resigned", opponent: "rival", rating: 1000 + i, opponent_rating: 1000 + i, time_class: "rapid", time_control: "900+0", rated: 1, rules: "chess",
      eco: "C50", opening: white ? "Kings Knight" : "Queens Pawn", moves: 4, pgn: "x",
    });
    if (i === 120) continue; // not analyzed yet
    insert("analyses", { account: i % 10 ? "bob" : "bobby", id, analyzed_at: 1, pgn: annotated(white ? BLUNDER : WON) });
    if (white) insert("mistakes", { account: i % 10 ? "bob" : "bobby", id, ply: 5, mine: 1, severity: "blunder", phase: "opening", kind: "lost_material", piece: "knight", played: "3. Ng5", best: "3. Bb5", played_line: "a", best_line: "b", score_before: "+0.20", score_after: "-4.00", win_drop: 30, clock: 888, spent: 2, fen: "fen", puzzle: i === 1 ? JSON.stringify(PUZZLE) : null });
  }
});

const call = (request: Request) => library.fetch(from(request, { accounts: ["bob", "bobby"] }));
async function rpc(method: string, params: unknown, version = "2025-06-18") {
  const res = await call(new Request("https://library/mcp", {
    method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": version },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }));
  const body = await res.text();
  return JSON.parse(body.match(/^data: (.*)$/m)?.[1] ?? body);
}
async function tool(name: string, args: Record<string, unknown> = {}) {
  const { result } = await rpc("tools/call", { name, arguments: args });
  const text: string = result.content[0].text;
  return result.isError || name === "edition_guide" ? text : JSON.parse(text);
}
const PERIOD = { from: "2026-10-01", to: "2026-12-31" };

test("the split uses only the id and gives two halves", () => {
  assert.equal(halfOf("1234567a-bcde"), "first_half");
  assert.equal(halfOf("12345671-bcde"), "kept_aside");
  assert.equal(halfOf("abcdefab-0000"), "kept_aside");
});

test("the clocks at a move are left out when the game has none, or not for every move", () => {
  const moves = (a: string, b: string) => `[White "x"]\n\n1. e4 ${a} 1... e5 ${b} 2. Nf3 { [%clk 0:01:01.5] } *`, clk = "{ [%clk 0:00:59.3] }";
  assert.deepEqual(clocksAt(moves(clk, clk), "60+5", 3, "2. Nf3"), { you: 59.3, opponent: 59.3, spent: 2.8 });
  assert.deepEqual(clocksAt(moves(clk, clk), "60+5", 1, "1. e4"), { you: 60, opponent: 60, spent: 5.7 });
  for (const [pgn, control] of [[moves("", clk), "60+5"], [moves("", ""), "60+5"], [moves(clk, clk), "1/86400"]] as const) assert.equal(clocksAt(pgn, control, 3, "2. Nf3"), null);
});

test("the numbers of a period", async () => {
  const n = await tool("edition_numbers", PERIOD);
  assert.deepEqual([n.record, n.analyzed_games, n.games_not_analyzed_yet], [[121, 16, 0, 105], 120, 1]);
  assert.deepEqual(n.openings, [{ opening: "Kings Knight", color: "white", record: [80, 16, 0, 64] }, { opening: "Queens Pawn", color: "black", record: [41, 0, 0, 41] }]);
  // As Black, Bob was ahead in all 40 analyzed games and lost them. The opponents were ahead in the 80 others.
  assert.deepEqual(n.clear_leads.you, { clearly_ahead: [40, 0, 0, 40], lead_kept: [0, 0, 0, 0], lead_slipped: [40, 0, 0, 40], chance_right_after_slip: 50, lost_on_time_after_lead: 0 });
  assert.deepEqual(n.clear_leads.opponents.clearly_ahead, [120, 104, 0, 16]);
  assert.deepEqual(n.ratings.map((r: any) => [r.account, r.months.map((m: any) => m.month)]), [["bob", ["2026-10"]], ["bobby", ["2026-10"]]]);
  assert.deepEqual((await tool("edition_numbers", { ...PERIOD, accounts: ["Bobby"] })).record, [13, 8, 0, 5]);
  assert.match(await tool("edition_numbers", { from: "2026-12-31", to: "2026-01-01" }), /is after/);
});

test("habits are found in one half and tested on the other", async () => {
  const found = await tool("explore_habits", PERIOD);
  assert.equal(found.games_explored + found.games_kept_aside, 120);
  assert.ok(found.weaknesses.some((w: any) => w.habit.includes("under 5 s")) === false); // no opponent moves that fast, so there is nothing to compare
  const leads = found.weaknesses.find((w: any) => w.habit === "clear leads given back");
  assert.deepEqual([leads.you, leads.compared_with > 80], [0, true]);

  const { results, chance_of_a_lucky_pass } = await tool("test_habits", { ...PERIOD, habits: [{ habit: "clear leads given back" }, { habit: "knight moves" }, { habit: "as white", expect: "strength" }] });
  assert.equal(chance_of_a_lucky_pass, "14%");
  assert.equal(results[0].verdict, "printed");
  assert.ok(results[0].cost_to_print <= results[0].kept_aside.cost);
  for (const { game } of results[0].examples) assert.equal(halfOf(game), "kept_aside");
  // The knight is lost in some positions and not in others that are like them, or it is left out with a reason.
  assert.ok(["printed", "left out"].includes(results[1].verdict));
  assert.equal(results[2].expect, "strength");
  assert.match(await tool("test_habits", { ...PERIOD, habits: [{ habit: "nonsense" }, { habit: "as white" }, { habit: "as white & odd" }] }), /fits "nonsense", "as white & odd"\. /);
  // Every name can be tested, also those of habits that do not stand out.
  assert.ok(found.names.includes("as white") && found.names.every((n: string) => !n.includes(" & ")));
  assert.equal((await tool("test_habits", { ...PERIOD, habits: found.names.slice(0, 12).map((habit: string) => ({ habit })) })).results.length, Math.min(12, found.names.length));
  assert.match(await tool("test_habits", { ...PERIOD, habits: [{ habit: "as white" }], older_from: "2026-01-01", older_to: "2026-10-05" }), /must end before/);
});

const edition = (head = "You give back won games.") => ({
  lead: { head, text: "Text.", confidence: "Firm.", parts: [{ title: "All", you: [40, 0, 0, 40], opponents: [120, 104, 0, 16] }], example: { game: idOf(3), text: "You were ahead." } },
  checks: [{ title: "Leads", habit: "clear leads given back", verdict: "printed", first_half: 3, kept_aside: 4, note: "Lead story." }],
  method: ["Half and half."], positions: [{ game: idOf(1), played: "3. Ng5" }],
});

test("editions get the next number, are filled in, and cannot be changed", async () => {
  const save = (args: Record<string, unknown> = {}) => tool("save_edition", { ...PERIOD, date: "2026-12-31", edition: edition(), ...args });
  assert.deepEqual((await tool("read_editions")).editions, []);
  assert.match(await save({ player: "Bob", to: "2027-01-05" }), /after the date/);
  assert.match(await save({ player: "Bob", edition: { ...edition(), positions: [{ game: idOf(1), played: "9. Qh5" }] } }), /no marked move/);
  assert.match(await save({ player: "Bob", edition: { ...edition(), lead: { ...edition().lead, parts: [{ title: "x", you: [5, 1, 1, 1], opponents: [1, 1, 0, 0] }] } } }), /sum/);
  assert.deepEqual((await tool("read_editions")).editions, []);

  assert.equal((await save({ player: "Bob" })).no, 1);
  const first = await tool("read_editions", { no: 1 });
  assert.deepEqual([first.player, first.no, first.date, first.record, first.positions[0].best], ["Bob", 1, "2026-12-31", [121, 16, 0, 105], "3. Bb5"]);
  assert.equal(first.puzzles, 1);
  const { puzzles } = JSON.parse((db.prepare("SELECT body FROM editions WHERE no = 1").get() as { body: string }).body);
  assert.deepEqual(puzzles, [{ id: `${idOf(1)}-5`, game: idOf(1), url: "https://www.chess.com/game/live/1", played: "3. Ng5", played_line: "a", fen: "fen", ...PUZZLE, clock: { you: 890, opponent: 882, spent: 2 } }]);
  assert.deepEqual((await tool("find_mistakes", { puzzles: true })).mistakes.map((m: any) => m.game), [idOf(1)]);
  assert.equal(first.lead.example.url, "https://www.chess.com/game/live/3");

  const again = await save({ player: "Bob" });
  assert.deepEqual([again.no, /saved before/.test(again.note)], [1, true]);
  // Another spelling, or only one of the accounts, is still the same person.
  assert.deepEqual(await save({ player: "BOB", accounts: ["bobby"], date: "2027-01-07", edition: { ...edition("Second."), lead: { head: "Second.", text: "Text.", confidence: "Firm." }, positions: [] } }), { saved: true, player: "Bob", no: 2, date: "2027-01-07", page: "https://library/paper/Bob/2" });
  assert.match(await save({ edition: edition("Older.") }), /cannot be older/);
  assert.deepEqual(await tool("read_editions", { no: 1 }), first);
  assert.deepEqual((await tool("read_editions")).editions.map((e: any) => [e.no, e.headline]), [[2, "Second."], [1, "You give back won games."]]);
  assert.match(await tool("read_editions", { no: 9 }), /no edition 9/);
});

test("without dates, an analysis covers the last ten games, one by one", async () => {
  const n = await tool("edition_numbers");
  assert.equal(n.record[0], 10);
  assert.deepEqual(n.games.map((g: any) => g.game), Array.from({ length: 10 }, (_, i) => idOf(120 - i)));
  assert.equal(n.games_not_analyzed_yet, 1);
  assert.equal(n.games[0].least_time_left, undefined); // not analyzed yet
  // Game 117 is a game as Black: 4 pawns ahead on move 3, and even on move 4.
  const { biggest_lead, lead_gone_on_move, least_time_left, opponent_least_time_left } = n.games[3];
  assert.deepEqual([biggest_lead, lead_gone_on_move, least_time_left, opponent_least_time_left], [{ move: 3, pawns: 4 }, 4, 855, 855]);
  assert.equal(n.games[1].biggest_lead, null);
  assert.equal((await tool("edition_numbers", { last: 3 })).record[0], 3);
  assert.equal((await tool("edition_numbers", PERIOD)).games, undefined);
  assert.match(await tool("edition_numbers", { ...PERIOD, last: 3 }), /not both/);
  assert.match(await tool("edition_numbers", { from: PERIOD.from }), /Give both/);
});

test("an analysis of the last games is saved with each game and without checks", async () => {
  const { games } = await tool("edition_numbers");
  const written = { lead: { head: "Ten games.", text: "Text.", confidence: "May be luck." }, briefs: [{ kind: "note", head: "N", text: "t", confidence: "c" }], method: ["M."],
    games: games.map((g: any) => ({ game: g.game, text: `Story of ${g.game}.` })), checks_period: { from: "2026-07-01", to: "2026-12-31" } };
  assert.match(await tool("save_edition", { ...PERIOD, date: "2027-01-08", edition: written }), /Give either/);
  assert.match(await tool("save_edition", { date: "2027-01-08", edition: { ...written, games: undefined } }), /Give either/);
  assert.match(await tool("save_edition", { date: "2027-01-08", edition: { ...written, games: [...written.games, { game: "nope", text: "x" }] } }), /no rapid game "nope"/);
  const { no } = await tool("save_edition", { date: "2027-01-08", edition: written });
  const saved = await tool("read_editions", { no });
  assert.deepEqual([saved.record[0], saved.period, saved.checks, saved.openings, saved.ratings], [10, { from: "2026-10-26", to: "2026-10-28", time_class: "rapid" }, [], [], []]);
  assert.deepEqual([saved.games.length, saved.games[0].text, saved.games[0].opponent], [10, `Story of ${idOf(120)}.`, "rival"]);
});

test("a checklist covers every mistake, and the next analysis gets its questions", async () => {
  const before = await tool("edition_numbers");
  assert.equal(before.checklist, undefined); // the player has no questions yet
  const ids: string[] = before.games.map((g: any) => g.game), white = ids.filter((id) => Number(id.split("-")[1]) % 3 && id !== idOf(120));
  const mark = (id: string, ply: number, played: string, score_before: string, severity = "mistake") => insert("mistakes", { account: Number(id.split("-")[1]) % 10 ? "bob" : "bobby", id, ply, mine: 1, severity, phase: "middlegame", kind: "other", piece: "queen",
    played, best: "9. Qd1", played_line: "a", best_line: "b", score_before, score_after: "-9.00", win_drop: 12.4, clock: 500, spent: 9, fen: "fen" });
  mark(white[0]!, 17, "9. Qh5", "+1.00");
  mark(white[1]!, 17, "9. Qg4", "#4");
  mark(white[1]!, 19, "10. Qe2", "-4.72"); // already lost
  mark(white[1]!, 21, "11. Qe3", "#-3"); // already lost
  mark(white[1]!, 23, "12. Qe4", "+1.00", "inaccuracy");

  const questions = [{ letter: "K", name: "King", ask: "Is my king safe?", counts: "The king could be attacked." }, { letter: "T", name: "Time", ask: "Do I have time?", counts: "Under a minute left." }];
  const first = { game: white[0], played: "9. Qh5", letters: ["K", "T"], text: "The king was open." }, second = { game: white[1], played: "9. Qg4", letters: [], text: "Nothing showed this." };
  const save = (mistakes: unknown[], more: object = {}) => tool("save_edition", { date: "2027-01-09", edition: {
    lead: { head: "Checklist.", text: "Text.", confidence: "May be luck." }, method: ["M."], games: ids.map((game) => ({ game, text: "Story." })), checklist: { questions, mistakes }, ...more } });
  assert.match(await save([first]), new RegExp(`leaves out 1 of 2 mistakes: 9\\. Qg4 in ${white[1]}`));
  assert.match(await save([first, first, second]), /a mistake twice/);
  assert.match(await save([first, second, { ...first, game: white[1], played: "10. Qe2" }]), /do not belong in the checklist: 10\. Qe2/);
  assert.match(await save([first, { ...second, letters: ["X"] }]), /only letters of the questions/);
  assert.match(await tool("save_edition", { ...PERIOD, date: "2027-01-09", edition: { ...edition(), checklist: { questions, mistakes: [first] } } }), /needs edition\.games/);

  const { no } = await save([second, first]);
  const { checklist } = await tool("read_editions", { no });
  assert.deepEqual(checklist, { questions, mistakes: [{ ...first, best: "9. Qd1", win_drop: 12.4 }, { ...second, best: "9. Qd1", win_drop: 12.4 }] });
  const next = (await tool("edition_numbers")).checklist;
  assert.deepEqual([next.questions, next.mistakes_to_check.map((m: any) => m.played)], [questions, ["9. Qh5", "9. Qg4"]]);
  assert.equal((await tool("edition_numbers", { last: 21 })).checklist, undefined);
  assert.equal((await tool("edition_numbers", PERIOD)).checklist, undefined);
});

test("losing on time leaves no time, and a forced mate is a lead", async () => {
  insert("games", { account: "bob", id: "blitz-1", url: null, month: "2026-10", ended_at: START, color: "white", result: "loss", ending: "timeout", opponent: "rival", rating: 1000, opponent_rating: 1000,
    time_class: "blitz", time_control: "900+0", rated: 1, rules: "chess", eco: null, opening: null, moves: 1, pgn: "x" });
  insert("analyses", { account: "bob", id: "blitz-1", analyzed_at: 1, pgn: '[White "x"]\n\n1. e4 { [%clk 0:00:03.2] } { [%eval #3] } 1... e5 { [%clk 0:00:09.9] } { [%eval 0.2] } 0-1' });
  const [game] = (await tool("edition_numbers", { time_class: "blitz" })).games;
  assert.deepEqual([game.biggest_lead, game.lead_gone_on_move, game.least_time_left, game.opponent_least_time_left], [{ move: 1, pawns: "forced mate" }, 1, 0, 9]);
});

test("an analysis takes its examples only from its own kind of games", async () => {
  insert("mistakes", { account: "bob", id: "blitz-1", ply: 1, mine: 1, severity: "blunder", phase: "opening", kind: "other", piece: "pawn", played: "1. e4", best: "1. d4", played_line: "a", best_line: "b", score_before: "+0.20", score_after: "-4.00", win_drop: 30, clock: 3, spent: 2, fen: "fen" });
  const saved = (await tool("read_editions")).editions.length, example = { game: "blitz-1", text: "Text." }, refused = /"blitz-1" is a blitz game, and this analysis is of rapid games/;
  const save = (more: object) => tool("save_edition", { ...PERIOD, date: "2027-01-10", edition: { ...edition("Kinds."), ...more } });
  assert.match(await save({ positions: [{ game: "blitz-1", played: "1. e4" }] }), refused);
  assert.match(await save({ lead: { ...edition("Kinds.").lead, example } }), refused);
  assert.match(await save({ briefs: [{ kind: "note", head: "N", text: "t", confidence: "c", example }] }), refused);
  assert.equal((await tool("read_editions")).editions.length, saved);
});

test("the steps are there as a skill and as a tool, and say the same", async () => {
  const meta = { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "t", version: "1" }, "io.modelcontextprotocol/clientCapabilities": {} } };
  const call = async (method: string, params: object = {}) => {
    const res = await library.fetch(from(new Request("https://library/mcp", {
      method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2026-07-28", "mcp-method": method, ...("uri" in params ? { "mcp-name": String(params.uri) } : {}) },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, ...meta } }),
    })));
    const body = await res.text();
    return JSON.parse(body.match(/^data: (.*)$/m)?.[1] ?? body);
  };
  const { result } = await call("server/discover");
  assert.ok(result.capabilities.extensions["io.modelcontextprotocol/skills"], JSON.stringify(result));
  const [skill] = (await call("skills/list")).result.skills;
  assert.equal(skill.frontmatter.name, "make-edition");
  const text = (await call("resources/read", { uri: skill.uri })).result.contents[0].text;
  assert.equal(Buffer.byteLength(text), skill.resources[0].size);
  const guide = await tool("edition_guide");
  assert.ok(text.endsWith(guide) && guide.startsWith("# Make a game analysis"));
  // Every tool that the steps name must exist.
  const names = (await rpc("tools/list", {})).result.tools.map((t: any) => t.name);
  for (const [, name] of guide.matchAll(/`((?:read|edition|explore|test|save|find|get)_\w+)`/g)) assert.ok(names.includes(name), name);
});

test("puzzles are saved with the idea behind them, and a new idea is there for the next analysis", async () => {
  const id = `${idOf(1)}-5`, n = await tool("edition_numbers", PERIOD);
  assert.deepEqual(n.puzzles_to_explain, [{ puzzle: id, game: idOf(1), played: "3. Ng5", played_line: "a", fen: "fen", last: "Kf8", answer: ["Rh8+"], also_wins: null, mate_in: null, rest: null }]);
  assert.ok(n.ideas.checks.ask && !n.ideas.corner);
  const save = (puzzle_ideas: unknown, date = "2027-02-01") => tool("save_edition", { ...PERIOD, date, edition: { ...edition("Ideas."), puzzle_ideas } });
  const why = "The rook  gives check.\nThe king must move.", corner = { idea: "corner", name: "Look at the corner", ask: "Is the corner free?" };
  assert.match(await save({ puzzles: [{ puzzle: "nope-1", idea: "checks", why }] }), /no puzzle "nope-1"/);
  assert.match(await save({ puzzles: [{ puzzle: id, idea: "corner", why }] }), /no idea "corner"/);
  assert.match(await save({ puzzles: [{ puzzle: id, idea: "checks", why }, { puzzle: id, idea: "two", why }] }), /twice/);
  assert.match(await save({ new_ideas: [{ ...corner, idea: "checks" }], puzzles: [{ puzzle: id, idea: "checks", why }] }), /already an idea/);
  assert.match(await save({ puzzles: [{ puzzle: id, idea: "checks", why: "a } b" }] }), /Leave out/);
  const { no } = await save({ new_ideas: [corner], puzzles: [{ puzzle: id, idea: "corner", why }] });
  const body = JSON.parse((db.prepare("SELECT body FROM editions WHERE no = ?").get(no) as { body: string }).body);
  assert.deepEqual([body.puzzles[0].idea, body.puzzles[0].why, body.ideas, body.puzzle_ideas], ["corner", "The rook gives check. The king must move.", { corner: { name: corner.name, ask: corner.ask } }, undefined]);
  assert.deepEqual((await tool("edition_numbers", PERIOD)).ideas.corner, body.ideas.corner);
});

test("a trainer reads the saved puzzles, and then only those of newer analyses", async () => {
  const id = `${idOf(1)}-5`, all = await tool("read_puzzles");
  assert.equal(all.more, false);
  assert.ok(all.analyses.length >= 2 && all.analyses.every((a: any) => a.puzzles.some((p: any) => p.id === id)));
  const last = all.analyses.at(-1);
  assert.deepEqual([last.puzzles[0].idea, last.ideas.corner.name, last.puzzles[0].letters, last.questions], ["corner", "Look at the corner", undefined, undefined]);
  assert.deepEqual((await tool("read_puzzles", { after: last.no })).analyses, []);

  // Six more, the last one with a checklist. They come five at a time.
  const { body, ...row } = db.prepare("SELECT * FROM editions WHERE no = ?").get(last.no) as { body: string; no: number };
  const checklist = { questions: [{ letter: "L", name: "Loose pieces", ask: "a", counts: "b" }], mistakes: [{ game: idOf(1), played: "3. Ng5", letters: ["L"], text: "c" }, { game: idOf(2), played: "3. Ng5", letters: [], text: "c" }] };
  for (let i = 1; i <= 6; i++) insert("editions", { ...row, no: last.no + i, body: JSON.stringify({ ...JSON.parse(body), ...(i === 6 && { checklist }) }) });
  const first = await tool("read_puzzles", { after: last.no });
  assert.deepEqual([first.more, first.analyses.map((a: any) => a.no - last.no)], [true, [1, 2, 3, 4, 5]]);
  const rest = await tool("read_puzzles", { after: last.no + 5 });
  assert.deepEqual([rest.more, rest.analyses.length, rest.analyses[0].questions, rest.analyses[0].puzzles[0].letters], [false, 1, { L: "Loose pieces" }, ["L"]]);
  db.prepare("DELETE FROM editions WHERE no > ?").run(last.no);
});
