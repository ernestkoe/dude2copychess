// Looks for habits in analyzed games, and tests them on games that were not used to
// find them. A habit is a kind of move ("under 5 s & moves 1-10") or a kind of game
// ("black against e4") in which the owner does worse, or better, than can be expected.

import type { Sql, Value } from "./games.ts";

export type Half = "first_half" | "kept_aside" | "all";
type Counts = [games: number, won: number, drawn: number, lost: number];
interface Move { mine: boolean; loss: number; tags: string[]; no: number; san: string; like: number }
interface Ahead { slipChance: number | null }
// What an agent needs to retell one game. Moves are move numbers, times are seconds.
export interface Story {
  biggest_lead: { move: number; pawns: number | "forced mate" } | null; // only a clear one
  lead_gone_on_move: number | null;
  least_time_left: number | null; opponent_least_time_left: number | null;
}
export interface Played {
  key: string; id: string; ended_at: number; seconds: number; half: Half; score: number; expected: number; ending: string | null;
  tags: string[]; moves: Move[];
  me: Ahead | null; opponent: Ahead | null; // who was clearly ahead, and the chance to win once that lead was gone
  story: Story;
  onTime: number; // the chance to win that was lost on time. Below zero if the opponent lost on time.
}

export const LEADS = "clear leads given back";
export const TIMEOUTS = "losing on time";
const AHEAD = 3; // pawns
const SLIPPED = 0.5;
export const CLEAR = 1.65; // about 1 in 20 by luck
const MOST_GAMES = 2000;

const chance = (pawns: number): number => 1 / (1 + Math.exp(-0.368208 * Math.max(-10, Math.min(10, pawns))));
const seconds = (clock: string): number => clock.split(":").reduce((sum, part) => sum * 60 + Number(part), 0);
const round = (value: number, digits = 1): number => Number(value.toFixed(digits));

// The split uses only the id, so it cannot follow results, and it is the same every time.
export function halfOf(id: string): Half {
  return parseInt(id.slice(0, 8).at(-1) ?? "", 16) % 2 ? "kept_aside" : "first_half";
}

// --- The board: 64 squares from a8 to h1, White in upper case.

const STEPS: Record<string, [number, number][]> = {
  N: [[1, 2], [2, 1], [-1, 2], [-2, 1], [1, -2], [2, -1], [-1, -2], [-2, -1]],
  B: [[1, 1], [1, -1], [-1, 1], [-1, -1]], R: [[1, 0], [-1, 0], [0, 1], [0, -1]],
};
STEPS.Q = STEPS.K = [...STEPS.B!, ...STEPS.R!];
const WORTH: Record<string, number> = { P: 1, N: 3, B: 3, R: 5, Q: 9, K: 0 };
const START = [..."rnbqkbnrpppppppp" + ".".repeat(32) + "PPPPPPPPRNBQKBNR"];
const isWhite = (piece: string): boolean => piece < "a";

function attackers(board: string[], square: number, white: boolean): number[] {
  const found: number[] = [];
  const file = square & 7, row = square >> 3;
  const at = (f: number, r: number) => (f >= 0 && f < 8 && r >= 0 && r < 8 ? board[r * 8 + f]! : "");
  const back = row + (white ? 1 : -1);
  for (const f of [file - 1, file + 1]) if (at(f, back) === (white ? "P" : "p")) found.push(back * 8 + f);
  for (const kind of ["N", "K"]) for (const [x, y] of STEPS[kind]!) {
    if (at(file + x, row + y) === (white ? kind : kind.toLowerCase())) found.push((row + y) * 8 + file + x);
  }
  for (const [x, y] of STEPS.Q!) {
    let f = file + x, r = row + y;
    while (at(f, r) === ".") { f += x; r += y; }
    const piece = at(f, r);
    if (!piece || isWhite(piece) !== white) continue;
    const kind = piece.toUpperCase();
    if (kind === "Q" || kind === (x && y ? "B" : "R")) found.push(r * 8 + f);
  }
  return found;
}

interface Step { board: string[]; from: number; to: number; kind: string; captured: string | null; castled: boolean }

// Returns null if the move does not fit the board, and the rest of the game is then left out.
function play(board: string[], san: string, white: boolean): Step | null {
  const next = board.slice();
  const own = (kind: string) => (white ? kind : kind.toLowerCase());
  const move = san.replace(/[+#?!]/g, "");
  if (move.startsWith("O-O")) {
    const row = white ? 56 : 0, long = move === "O-O-O";
    next[row + 4] = next[row + (long ? 0 : 7)] = ".";
    next[row + (long ? 2 : 6)] = own("K");
    next[row + (long ? 3 : 5)] = own("R");
    return { board: next, from: row + 4, to: row + (long ? 2 : 6), kind: "K", captured: null, castled: true };
  }
  const m = move.match(/^([NBRQK])?([a-h])?([1-8])?(x)?([a-h])([1-8])(?:=([NBRQ]))?$/);
  if (!m) return null;
  const kind = m[1] ?? "P", to = (8 - Number(m[6])) * 8 + m[5]!.charCodeAt(0) - 97, down = white ? 8 : -8;
  const fromFile = m[2] ? m[2].charCodeAt(0) - 97 : null;
  let from: number | undefined;
  if (kind === "P") {
    if (m[4]) {
      from = ((to >> 3) * 8) + down + fromFile!;
      if (board[to] === ".") next[to + down] = "."; // en passant
    } else from = board[to + down] === own("P") ? to + down : to + 2 * down;
  } else {
    const able = attackers(board, to, white).filter((i) => board[i]!.toUpperCase() === kind
      && (fromFile === null || (i & 7) === fromFile) && (!m[3] || 8 - (i >> 3) === Number(m[3])));
    from = able.length < 2 ? able[0] : able.find((i) => {
      const tried = board.slice();
      tried[to] = tried[i]!; tried[i] = ".";
      return attackers(tried, tried.indexOf(own("K")), !white).length === 0;
    });
  }
  if (from === undefined || board[from] !== own(kind)) return null;
  next[to] = own(m[7] ?? kind);
  next[from] = ".";
  return { board: next, from, to, kind, captured: m[4] ? (board[to] === "." ? "P" : board[to]!.toUpperCase()) : null, castled: false };
}

// The two squares of a move in a position, counted from a8. Null if the move does not fit it.
export function moveSquares(fen: string, san: string): { from: number; to: number } | null {
  const [rows = "", side] = fen.split(" ");
  const board = [...rows.replace(/[1-8]/g, (n) => ".".repeat(Number(n))).replaceAll("/", "")];
  if (board.length !== 64) return null;
  const white = side !== "b", step = play(board, san, white);
  if (!step) return null;
  // play() trusts the moves of a real game, so the rest is checked here.
  const { from, to, kind } = step, target = board[to]!, empty = (a: number, b: number) => board.slice(a + 1, b).every((p) => p === ".");
  if (step.castled) {
    const rook = to > from ? from + 3 : from - 4;
    if (board[from] !== (white ? "K" : "k") || board[rook] !== (white ? "R" : "r") || !empty(Math.min(from, rook), Math.max(from, rook))) return null;
    return { from, to };
  }
  if (target !== "." && isWhite(target) === white) return null;
  const aside = Math.abs((from & 7) - (to & 7)), takes = san.includes("x");
  if (takes !== (target !== "." || (kind === "P" && aside > 0))) return null;
  if (kind === "P") {
    if (aside !== (takes ? 1 : 0)) return null;
    if (takes && target === "." && board[(from & ~7) + (to & 7)] !== (white ? "p" : "P")) return null; // en passant
    if (Math.abs(from - to) === 16 && (from >> 3 !== (white ? 6 : 1) || board[(from + to) / 2] !== ".")) return null;
  }
  return { from, to };
}

// The most that this side can lose on one square: a piece that is not defended, or is attacked by something cheaper.
function loose(board: string[], white: boolean): number {
  let most = 0;
  for (let i = 0; i < 64; i++) {
    const piece = board[i]!;
    if (piece === "." || isWhite(piece) !== white) continue;
    const worth = WORTH[piece.toUpperCase()]!;
    if (worth < 3) continue;
    const against = attackers(board, i, !white);
    if (against.length === 0) continue;
    const cheapest = Math.min(...against.map((j) => WORTH[board[j]!.toUpperCase()] || 99));
    if (attackers(board, i, white).length === 0) most = Math.max(most, worth);
    else if (cheapest < worth) most = Math.max(most, worth - cheapest);
  }
  return most;
}

// --- One game

const PLY = /\d+\.(?:\.\.)?\s+(\S+)(?:\s+\$\d+)*\s*\{ \[%clk ([^\]]+)\] \}(?:\s*\{ \[%eval ([^\]]+)\] \})?/g;
const PARTS = ["moves 1-10", "moves 11-20", "moves 21-30", "moves 31-40", "moves 41+"];
const MAIN = new Set([...PARTS,
  "when winning", "when better", "when even", "when worse", "when losing",
  "under 5 s", "5 to 15 s", "15 to 30 s", "30 to 60 s", "1 to 2 min", "over 2 min",
  "clock over two thirds", "clock in the middle third", "clock in the last third", "clock under a tenth"]);

interface Ply { san: string; clock: number; spent: number; score: number | null }

function plies(pgn: string, base: number, bonus: number): Ply[] {
  let text = pgn.slice(pgn.lastIndexOf("]\n\n") + 1), before;
  do { before = text; text = text.replace(/\([^()]*\)/g, " "); } while (text !== before); // the engine's better lines
  const list: Ply[] = [];
  for (const [, san, clock, score] of text.matchAll(PLY)) {
    const now = seconds(clock!), last = list.at(-2)?.clock ?? base;
    list.push({ san: san!, clock: now, spent: Math.max(0, last - now + bonus), score: !score ? null : score[0] === "#" ? (score[1] === "-" ? -100 : 100) : Number(score) });
  }
  return list;
}

// Both clocks when the player has to move, and the time that the player then took, in seconds.
export function clocksAt(pgn: string, control: string, ply: number, played: string): { you: number; opponent: number; spent: number } | null {
  const [base = 0, bonus = 0] = control.split("+").map(Number);
  if (!(base > 0)) return null;
  const list = plies(pgn, base, bonus), now = list[ply - 1], tenths = (n: number) => Math.round(n * 10) / 10;
  // A move without a clock is not in the list, and would put the others in the wrong place.
  if (!now || now.san !== played.split(" ").at(-1)) return null;
  return { you: tenths(list[ply - 3]?.clock ?? base), opponent: tenths(list[ply - 2]?.clock ?? base), spent: tenths(now.spent) };
}

function movesOf(list: Ply[], white: boolean, base: number, habits?: string[]): { moves: Move[]; castled: boolean } {
  const moves: Move[] = [];
  // These two take most of the time, so they are left out when nothing needs them.
  const danger = !habits || habits.some((h) => h.includes("own piece in danger") || h.includes("a piece can be won"));
  let board = START, lastCapture = -1;
  const castled = [false, false], slip = [0, 0];
  for (let i = 0; i < list.length; i++) {
    const { san, spent, score } = list[i]!;
    const side = i % 2, isW = side === 0, sign = isW ? 1 : -1, no = (i >> 1) + 1;
    const earlier = i ? list[i - 1]!.score : 0.3;
    const mineAttacked = danger && i > 7 && loose(board, isW) >= 2, otherAttacked = danger && i > 7 && loose(board, !isW) >= 2;
    const step = play(board, san, isW);
    if (!step) break;
    const before = earlier === null ? null : chance(earlier * sign);
    const loss = before === null || score === null ? null : Math.max(0, before - chance(score * sign));
    if (loss !== null && before !== null) {
      const left = (list[i - 2]?.clock ?? base) / base;
      const tags = [PARTS[Math.min(4, Math.floor((no - 1) / 10))]!,
        before > 0.8 ? "when winning" : before > 0.6 ? "when better" : before >= 0.4 ? "when even" : before >= 0.2 ? "when worse" : "when losing",
        spent < 5 ? "under 5 s" : spent < 15 ? "5 to 15 s" : spent < 30 ? "15 to 30 s" : spent < 60 ? "30 to 60 s" : spent < 120 ? "1 to 2 min" : "over 2 min",
        left < 0.1 ? "clock under a tenth" : left < 0.33 ? "clock in the last third" : left < 0.66 ? "clock in the middle third" : "clock over two thirds",
        `${{ P: "pawn", N: "knight", B: "bishop", R: "rook", Q: "queen", K: "king" }[step.kind]} moves`, step.captured ? "captures" : "quiet moves"];
      const add = (when: boolean, tag: string) => { if (when) tags.push(tag); };
      const queens = board.some((p) => p === "Q" || p === "q"), rank = isW ? 8 - (step.to >> 3) : (step.to >> 3) + 1, file = step.to & 7;
      add(san.includes("+"), "gives check");
      add(i > 0 && list[i - 1]!.san.includes("+"), "in check");
      add(lastCapture >= 0, step.captured !== null && step.to === lastCapture ? "takes back" : "does not take back");
      add(slip[side]! >= 0.15, "right after an own blunder");
      add(slip[1 - side]! >= 0.15, "right after the other side's blunder");
      add(mineAttacked, "own piece in danger");
      add(otherAttacked, "a piece can be won");
      add(step.captured !== null && step.captured !== "P" && step.to !== lastCapture, "starts a trade or wins a piece");
      add(!queens, "no queens");
      add(board.filter((p) => "RNBQrnbq".includes(p)).length <= 6, "few pieces left");
      add(no > 10 && !castled[side], "not castled after move 10");
      add(step.kind === "N" && (file === 0 || file === 7), "knight to the edge");
      add(step.kind === "P" && castled[side]! && file >= 5 && queens, "pawn move near the own castled king");
      add(step.kind === "P" && rank >= 5, "pawn past the middle");
      add(step.kind === "Q" && no <= 10, "early queen move");
      // "like" puts moves together that were made at the same stage, in an equally good position.
      if (!habits || habits.some((h) => fits(h, tags))) moves.push({ mine: isW === white, loss, tags, no, san, like: Math.min(11, Math.floor((no - 1) / 5)) * 10 + Math.min(9, Math.floor(before * 10)) });
    }
    if (step.castled) castled[side] = true;
    slip[side] = loss ?? 0;
    lastCapture = step.captured ? step.to : -1;
    board = step.board;
  }
  return { moves, castled: castled[white ? 0 : 1]! };
}

function ahead(list: Ply[], sign: number): Ahead | null {
  const score = list.map((p) => (p.score === null ? null : p.score * sign));
  const peak = score.findIndex((s) => s !== null && s >= AHEAD);
  if (peak < 0) return null;
  const gone = score.findIndex((s, i) => i > peak && s !== null && s <= SLIPPED);
  return { slipChance: gone < 0 ? null : chance(score[gone]!) };
}

// A lead counts as gone at half a pawn or less, as in ahead().
function storyOf(list: Ply[], white: boolean, lostOnTime: "me" | "opponent" | null): Story {
  const sign = white ? 1 : -1, score = list.map((p) => (p.score === null ? null : p.score * sign)), move = (i: number) => (i >> 1) + 1;
  let best = -1;
  score.forEach((s, i) => { if (s !== null && s >= AHEAD && (best < 0 || s > score[best]!)) best = i; });
  const first = score.findIndex((s) => s !== null && s >= AHEAD), gone = first < 0 ? -1 : score.findIndex((s, i) => i > first && s !== null && s <= SLIPPED);
  const least = (side: number, flagged: boolean) => { const clocks = list.filter((_, i) => i % 2 === side).map((p) => p.clock); return flagged ? 0 : clocks.length ? Math.floor(Math.min(...clocks)) : null; };
  return {
    biggest_lead: best < 0 ? null : { move: move(best), pawns: score[best]! >= 100 ? "forced mate" : round(score[best]!) },
    lead_gone_on_move: gone < 0 ? null : move(gone),
    least_time_left: least(white ? 0 : 1, lostOnTime === "me"), opponent_least_time_left: least(white ? 1 : 0, lostOnTime === "opponent"),
  };
}

export interface Scope { clause: string; values: Value[] }

// Reads the newest analyzed games in the scope. Only the moves that fit one of the
// habits are kept. With "explore", all moves are, but only those of the first half.
export function load(sql: Sql, scope: Scope, habits: string[] | "explore"): { games: Played[]; cut: boolean } {
  const games: Played[] = [];
  const rows = sql.exec(
    `SELECT account, id, url, color, result, ending, ended_at, rating, opponent_rating, time_control, opening
     FROM games ${scope.clause} AND rules = 'chess' AND result <> 'aborted' ORDER BY ended_at DESC, id LIMIT ?`, ...scope.values, MOST_GAMES + 1).toArray();
  const cut = rows.length > MOST_GAMES;
  for (const r of rows.slice(0, MOST_GAMES)) {
    const [base = 0, bonus = 0] = String(r.time_control).split("+").map(Number);
    // One at a time, because all the annotated games together take much memory.
    const pgn: string | null | undefined = sql.exec("SELECT pgn FROM analyses WHERE account = ? AND id = ?", r.account, r.id).toArray()[0]?.pgn;
    if (!pgn || !(base > 0)) continue;
    const white = r.color === "white", sign = white ? 1 : -1;
    const list = plies(pgn, base, bonus), half = halfOf(r.id);
    const { moves, castled } = movesOf(list, white, base, habits !== "explore" ? habits : half === "first_half" ? undefined : []);
    const last = list.findLast((p) => p.score !== null)?.score ?? null, finalChance = last === null ? 0 : chance(last * sign);
    const rated = r.rating !== null && r.opponent_rating !== null, gap = rated ? r.opponent_rating - r.rating : 0;
    const tags = [`as ${r.color}`, ...(r.opening ? [`${r.opening} as ${r.color}`] : []), ...(!white && list[0] ? [`black against ${list[0].san}`] : []),
      ...(gap >= 30 ? ["opponent rated 30+ higher"] : []), ...(gap <= -30 ? ["opponent rated 30+ lower"] : []),
      ...(list.length >= 40 && !castled ? ["never castled"] : []), ...(list.length >= 80 ? ["40 moves or more"] : [])];
    games.push({
      key: `${r.account} ${r.id}`, id: r.id, ended_at: r.ended_at, half, ending: r.ending, seconds: list.reduce((sum, p) => sum + p.spent, 0),
      score: r.result === "win" ? 1 : r.result === "draw" ? 0.5 : 0, expected: 1 / (1 + 10 ** (gap / 400)),
      tags, moves, me: ahead(list, sign), opponent: ahead(list, -sign),
      story: storyOf(list, white, r.ending !== "timeout" ? null : r.result === "loss" ? "me" : r.result === "win" ? "opponent" : null),
      onTime: r.ending !== "timeout" ? 0 : r.result === "loss" ? finalChance : r.result === "win" ? finalChance - 1 : 0,
    });
  }
  games.reverse();
  let inRow = 1;
  games.forEach((g, i) => {
    const previous = games[i - 1];
    if (!previous) return;
    const gap = g.ended_at - g.seconds - previous.ended_at;
    inRow = gap < 3600 ? inRow + 1 : 1;
    if (gap < 1800) g.tags.push("within 30 min of the last game");
    if (gap < 3600 && previous.score === 0) g.tags.push("within an hour of a loss");
    if (inRow >= 3) g.tags.push("third game in a row or later");
  });
  return { games, cut };
}

// --- Habits

const fits = (habit: string, tags: string[]): boolean => habit.split(" & ").every((tag) => tags.includes(tag));
const spread = (a: number, b: number): number => Math.sqrt(0.24 / a + 0.24 / b);

export interface Finding { cost: number; z: number; games: number; you: number; compared_with: number; moves?: number }

// For moves: how much more chance to win the owner gives up per move than the
// opponents do in the same situation. Moves of one game hang together, so the
// spread is taken over games.
function moveFinding(rows: Map<string, number[]>, games: number): Finding | null {
  const sum = [0, 0, 0, 0];
  let mineIn = 0;
  for (const row of rows.values()) { row.forEach((v, i) => { sum[i]! += v; }); if (row[0]) mineIn++; }
  const [n = 0, lost = 0, m = 0, theirs = 0] = sum;
  if (n < 40 || m < 40 || mineIn < 15) return null;
  const a = lost / n, b = theirs / m;
  let spreadOut = 0;
  for (const [n1, d1, n2, d2] of rows.values()) spreadOut += ((d1! - a * n1!) / n - (d2! - b * n2!) / m) ** 2;
  if (!spreadOut) return null;
  return { cost: round((a - b) * n / games * 100), z: round((a - b) / Math.sqrt(spreadOut), 2), games: mineIn, moves: n, you: round(a * 100, 2), compared_with: round(b * 100, 2) };
}

function addMove(rows: Map<string, number[]>, game: string, mine: boolean, loss: number): void {
  let row = rows.get(game);
  if (!row) rows.set(game, row = [0, 0, 0, 0]);
  row[mine ? 0 : 2]!++;
  row[mine ? 1 : 3]! += loss;
}

const mean = (list: number[]): number => list.reduce((sum, v) => sum + v, 0) / (list.length || 1);

// For games: the score against what the two ratings predict, compared with all other games.
function gameFinding(habit: string, games: Played[]): Finding | null {
  const inside = games.filter((g) => fits(habit, g.tags)), rest = games.filter((g) => !fits(habit, g.tags));
  if (inside.length < 15 || rest.length < 15) return null;
  const over = (list: Played[]) => mean(list.map((g) => g.score - g.expected)), gap = over(rest) - over(inside);
  return { cost: round(gap * inside.length / games.length * 100), z: round(gap / spread(inside.length, rest.length), 2), games: inside.length, you: round(mean(inside.map((g) => g.score)) * 100), compared_with: round(mean(inside.map((g) => g.expected)) * 100) };
}

function leadFinding(games: Played[]): Finding | null {
  const me = games.filter((g) => g.me), them = games.filter((g) => g.opponent);
  if (me.length < 15 || them.length < 15) return null;
  const you = mean(me.map((g) => g.score)), other = mean(them.map((g) => 1 - g.score));
  return { cost: round((other - you) * me.length / games.length * 100), z: round((other - you) / spread(me.length, them.length), 2), games: me.length, you: round(you * 100), compared_with: round(other * 100) };
}

function timeFinding(games: Played[]): Finding | null {
  const lost = games.filter((g) => g.onTime > 0), won = games.filter((g) => g.onTime < 0), average = mean(games.map((g) => g.onTime));
  const deviation = Math.sqrt(mean(games.map((g) => (g.onTime - average) ** 2)) / games.length);
  return lost.length + won.length < 5 ? null : { cost: round(average * 100), z: round(average / deviation, 2), games: lost.length, you: lost.length, compared_with: won.length };
}

const isMove = (habit: string, games: Played[]): boolean => games.some((g) => g.moves.some((m) => fits(habit, m.tags)));

function finding(habit: string, games: Played[]): Finding | null {
  if (habit === LEADS) return leadFinding(games);
  if (habit === TIMEOUTS) return timeFinding(games);
  if (!isMove(habit, games)) return gameFinding(habit, games);
  const rows = new Map<string, number[]>();
  for (const g of games) for (const m of g.moves) if (fits(habit, m.tags)) addMove(rows, g.key, m.mine, m.loss);
  return moveFinding(rows, games.length);
}

// The same test after taking out what the stage of the game and the position explain.
function likeForLike(habit: string, games: Played[]): number | null {
  const same = new Map<number, [number, number, number, number]>();
  for (const g of games) for (const m of g.moves) if (fits(habit, m.tags)) {
    const s = same.get(m.like) ?? [0, 0, 0, 0];
    s[m.mine ? 0 : 2]++; s[m.mine ? 1 : 3] += m.loss;
    same.set(m.like, s);
  }
  const rows = new Map<string, number[]>();
  for (const g of games) for (const m of g.moves) if (fits(habit, m.tags)) {
    const [n, a, k, b] = same.get(m.like)!;
    if (n && k) addMove(rows, g.key, m.mine, m.loss - (a / n + b / k) / 2);
  }
  return moveFinding(rows, games.length)?.z ?? null;
}

// Every kind of move and game, and pairs of kinds of moves. With this many, some look strong by luck.
export function explore(games: Played[]): { scanned: number; weaknesses: ({ habit: string } & Finding)[]; strengths: ({ habit: string } & Finding)[]; names: string[] } {
  const rows = new Map<string, Map<string, number[]>>();
  for (const g of games) for (const { tags, mine, loss } of g.moves) {
    const add = (habit: string) => {
      let of = rows.get(habit);
      if (!of) rows.set(habit, of = new Map());
      addMove(of, g.key, mine, loss);
    };
    for (let i = 0; i < tags.length; i++) {
      add(tags[i]!);
      if (MAIN.has(tags[i]!)) for (let j = i + 1; j < tags.length; j++) add(`${tags[i]} & ${tags[j]}`);
    }
  }
  const found: ({ habit: string } & Finding)[] = [];
  const keep = (habit: string, f: Finding | null) => { if (f) found.push({ habit, ...f }); };
  for (const [habit, of] of rows) keep(habit, moveFinding(of, games.length));
  for (const habit of new Set(games.flatMap((g) => g.tags))) keep(habit, gameFinding(habit, games));
  keep(LEADS, leadFinding(games));
  keep(TIMEOUTS, timeFinding(games));
  const strong = (sign: number, most: number) => found.filter((f) => f.z * sign >= 1.3).sort((a, b) => (b.z - a.z) * sign).slice(0, most);
  return { scanned: found.length, weaknesses: strong(1, 30), strengths: strong(-1, 12), names: [...new Set(found.flatMap((f) => f.habit.split(" & ")))].sort() };
}

export interface Guess { habit: string; expect: "weakness" | "strength" }

const known = (habit: string, games: Played[]): boolean => habit === LEADS || habit === TIMEOUTS || isMove(habit, games) || games.some((g) => fits(habit, g.tags));

// Names that fit no move and no game, so that all of them can be corrected at once.
export const unknown = (habits: string[], games: Played[]): string[] => habits.filter((h) => !known(h, games));

// The rule is fixed here, so that no agent can bend it after seeing the numbers.
export function test(guess: Guess, games: Played[], older: Played[]) {
  const { habit, expect } = guess, sign = expect === "weakness" ? 1 : -1;
  const kept = games.filter((g) => g.half === "kept_aside");
  const turn = (f: Finding | null) => f && { ...f, cost: f.cost * sign || 0, z: f.z * sign || 0 };
  const [first, aside, all, before] = [games.filter((g) => g.half === "first_half"), kept, games, older].map((list) => turn(finding(habit, list)));
  const like = isMove(habit, kept) ? likeForLike(habit, kept) : null, matched = like === null ? null : like * sign || 0;
  const passed = (aside?.z ?? 0) >= CLEAR;
  const explained = passed && matched !== null && matched < CLEAR;
  const verdict = !aside ? "too few games" : explained ? "left out" : passed ? "printed" : (before?.z ?? 0) >= CLEAR || aside.z >= 1 ? "watching" : "left out";
  const examples = habit === TIMEOUTS ? kept.filter((g) => g.onTime > 0) : habit === LEADS ? kept.filter((g) => g.me && g.score === 0)
    : isMove(habit, kept) ? [] : kept.filter((g) => fits(habit, g.tags) && g.score === (sign === 1 ? 0 : 1));
  const moves = kept.flatMap((g) => g.moves.filter((m) => m.mine && fits(habit, m.tags)).map((m) => ({ g, m }))).sort((a, b) => b.m.loss - a.m.loss).slice(0, sign === 1 ? 3 : 0);
  return {
    habit, expect, verdict,
    ...(explained && { why: "It passed the test, but not when moves from the same stage of the game and equally good positions are compared. The positions explain it, not a habit." }),
    first_half: first, kept_aside: aside, all_games: all, older_games: before,
    ...(matched !== null && { z_like_for_like: matched }),
    ...(aside && all && { cost_to_print: round(Math.max(0, Math.min(aside.cost, all.cost))) }),
    examples: [...examples.slice(-3).reverse().map((g) => ({ game: g.id })), ...moves.map(({ g, m }) => ({ game: g.id, move: m.no, played: m.san, chance_lost: round(m.loss * 100) }))],
  };
}

// --- The numbers of an edition

const record = (games: { score: number }[]): Counts => [games.length, games.filter((g) => g.score === 1).length, games.filter((g) => g.score === 0.5).length, games.filter((g) => g.score === 0).length];

export function leads(games: Played[]) {
  const side = (who: "me" | "opponent") => {
    const won = games.filter((g) => g[who]).map((g) => ({ slipChance: g[who]!.slipChance, score: who === "me" ? g.score : 1 - g.score, timeout: g.ending === "timeout" }));
    const slipped = won.filter((g) => g.slipChance !== null);
    return {
      clearly_ahead: record(won), lead_kept: record(won.filter((g) => g.slipChance === null)), lead_slipped: record(slipped),
      chance_right_after_slip: slipped.length ? round(mean(slipped.map((g) => g.slipChance!)) * 100) : null,
      lost_on_time_after_lead: won.filter((g) => g.timeout && g.score === 0).length,
    };
  };
  return { you: side("me"), opponents: side("opponent") };
}

export function restarts(games: Played[]) {
  const soon = (g: Played) => g.tags.includes("within 30 min of the last game");
  return { within_30_minutes: record(games.filter(soon)), after_a_longer_break: record(games.filter((g) => !soon(g))) };
}
