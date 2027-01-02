// Puzzles from the player's own mistakes. The analysis job checks that each has one clearly best
// move. A puzzle opens one move earlier, so that the opponent's last move is seen first.

import { z } from "zod";
import type { Checklist } from "./checklist.ts";
import type { Sql, Value } from "./games.ts";
import { clocksAt } from "./habits.ts";
import type { Ideas } from "./ideas.ts";

const fen = z.string().max(100).regex(/^[1-8pnbrqkPNBRQK/]+ [wb] \S+ \S+ \d+ \d+$/);
const san = z.string().max(10).regex(/^[A-Za-z0-9+#=-]+$/);
const notes = z.string().max(500).regex(/^[^{}]*$/);

// As the analysis job sends it. `line` and `san` are the same moves: the answer, the reply, the next answer.
export const puzzle = z.object({
  before: fen, last: san, line: z.array(z.string().regex(/^[a-h][1-8][a-h][1-8][nbrq]?$/)).min(1).max(20), san: z.array(san).min(1).max(20),
  also_wins: san.nullable(), mate_in: z.number().int().nullable(), score: z.number().nullable(), rest: notes.nullable(),
}).refine((p) => p.line.length === p.san.length, "line and san must have the same moves");

// `idea` and `why` come from the analysis that the puzzle is saved with, if it explains the puzzle.
export interface Puzzle extends z.infer<typeof puzzle> {
  id: string; game: string; url: string | null; fen: string; played: string; played_line: string;
  clock?: { you: number; opponent: number; spent: number }; idea?: string; why?: string;
}

const MOST = 30;

// The puzzles from the games that a query on "games" picks, with the biggest mistakes first.
export function puzzlesOf(sql: Sql, games: { clause: string; values: Value[] }): Puzzle[] {
  return sql.exec(
    `SELECT g.account, g.time_control, g.id AS game, g.url, m.ply, m.played, m.played_line, m.fen, m.puzzle FROM (SELECT account, id, url, time_control FROM games ${games.clause}) g
     JOIN mistakes m ON m.account = g.account AND m.id = g.id WHERE m.mine = 1 AND m.puzzle IS NOT NULL ORDER BY m.win_drop DESC, g.id, m.ply LIMIT ${MOST}`, ...games.values,
  ).toArray().map(({ account, time_control, ply, puzzle: made, ...row }) => {
    const pgn: string | undefined = sql.exec("SELECT pgn FROM analyses WHERE account = ? AND id = ?", account, row.game).toArray()[0]?.pgn;
    const clock = pgn && clocksAt(pgn, String(time_control), ply, row.played);
    return { id: `${row.game}-${ply}`, ...row, ...JSON.parse(made), ...(clock && { clock }) } as Puzzle;
  });
}

// A reader that keeps its own copy, such as a puzzle trainer, asks only for what came after the last analysis it has.
const AT_ONCE = 5;

// The puzzles of the saved analyses after one number, oldest first. Analyses can share games, and then
// they repeat a puzzle under the same id. `letters` are the checklist questions that could have caught the mistake.
export function savedPuzzles(sql: Sql, player: string, after: number, atOnce = AT_ONCE) {
  const rows = sql.exec(
    `SELECT no, date, json_extract(body, '$.puzzles') AS puzzles, json_extract(body, '$.ideas') AS ideas, json_extract(body, '$.checklist') AS checklist
     FROM editions WHERE player = ? AND no > ? AND json_array_length(body, '$.puzzles') > 0 ORDER BY no LIMIT ?`, player, after, atOnce + 1,
  ).toArray();
  return {
    more: rows.length > atOnce,
    analyses: rows.slice(0, atOnce).map(({ no, date, puzzles, ideas, checklist }) => {
      const { questions, mistakes }: Partial<Checklist> = JSON.parse(checklist ?? "{}");
      return {
        no: no as number, date: date as string, ideas: JSON.parse(ideas ?? "{}") as Ideas,
        ...(questions && { questions: Object.fromEntries(questions.map((q) => [q.letter, q.name])) }),
        puzzles: (JSON.parse(puzzles) as Puzzle[]).map((p) => {
          const letters = mistakes?.find((m) => m.game === p.game && m.played === p.played)?.letters;
          return { ...p, ...(letters && { letters }) };
        }),
      };
    }),
  };
}

// What the trainer shows: each puzzle once, with the numbers of all the analyses that have it.
export interface Trained extends Omit<Puzzle, "game" | "played_line"> {
  letters?: string[]; analyses: number[]; opponent?: string; ended_at?: number;
  picked?: { by: string; why: string | null };
}

// The same puzzle has one id everywhere: the number in the game's address, and the half-move.
export const puzzleId = (p: Pick<Puzzle, "id" | "url">): string => {
  const game = p.url?.match(/\/(\d+)\/?$/)?.[1], ply = p.id.match(/-(\d+)$/)?.[1];
  return game && ply ? `${game}-${ply}` : p.id;
};

// Every puzzle of a player. The ones that came first stay first, so a puzzle keeps its number.
// A few puzzles can be stored by hand, outside of any analysis, in extra_puzzles.
export function allPuzzles(sql: Sql, player: string): { puzzles: Trained[]; questions: Record<string, string> } {
  const found = new Map<string, Trained>(), games = new Map<string, string>(), questions: Record<string, string> = {};
  const add = ({ game, played_line, ...p }: Puzzle & { letters?: string[] }, no?: number) => {
    const id = puzzleId(p), had = found.get(id);
    if (had && no !== undefined) had.analyses.push(no);
    // Only a later analysis may explain it.
    if (had) { if (!had.why && p.why) Object.assign(had, { idea: p.idea, why: p.why }); if (!had.letters && p.letters) had.letters = p.letters; }
    else { found.set(id, { ...p, id, analyses: no === undefined ? [] : [no] }); games.set(id, p.url ?? ""); }
  };
  for (const row of sql.exec("SELECT puzzle FROM extra_puzzles WHERE player = ? ORDER BY rowid", player).toArray()) add(JSON.parse(row.puzzle));
  // A pick comes after the analyses that were there when it was made.
  const picks = sql.exec("SELECT * FROM picks ORDER BY after, at, rowid").toArray();
  const addPicks = (before: number) => {
    while (picks.length && picks[0]!.after < before) {
      const { id, puzzle: picked, by, why } = picks.shift()!;
      add(JSON.parse(picked));
      found.get(id)!.picked = { by, why };
    }
  };
  for (const a of savedPuzzles(sql, player, 0, 1e6).analyses) {
    addPicks(a.no);
    Object.assign(questions, a.questions);
    for (const p of a.puzzles) add(p, a.no);
  }
  addPicks(Infinity);
  const urls = [...new Set(games.values())].filter(Boolean);
  const about = new Map(sql.exec("SELECT url, opponent, ended_at FROM games WHERE url IN (SELECT value FROM json_each(?))", JSON.stringify(urls)).toArray().map((g) => [g.url, g]));
  return { questions, puzzles: [...found.values()].map((p) => { const g = about.get(p.url); return g ? { ...p, opponent: g.opponent, ended_at: g.ended_at } : p; }) };
}

const numbered = (at: number, black: boolean, move: string): string => `${at}${black ? "..." : "."} ${move}`;

// One game per puzzle, in the form that Chessable's guide asks for: comments only in { }, and no side lines.
function game(p: Puzzle, n: number, ideas: Ideas): string {
  const [, turn, , , , no] = p.before.split(" ");
  // The opponent moves first. After a move by Black, the number goes up.
  const theirs = turn === "b", mine = !theirs, at = Number(no), from = at + (theirs ? 1 : 0), side = mine ? "Black" : "White";
  const told = [
    p.mate_in !== null ? `This forces checkmate in ${p.mate_in}.` : p.score !== null && p.score >= 1 ? `${side} is ahead by about ${Math.round(p.score)} ${Math.round(p.score) === 1 ? "pawn" : "pawns"} after this move.` : "This is clearly the best move.",
    p.also_wins && `${numbered(from, mine, p.also_wins)} ${p.mate_in !== null ? "also wins, but it takes longer" : "is also good, but not as strong"}.`,
    p.idea && ideas[p.idea] && `The idea: ${ideas[p.idea]!.name}. ${ideas[p.idea]!.ask}`,
    p.why,
  ].filter(Boolean).join(" ");
  const ends = p.rest ? `Checkmate follows. The main line is ${p.rest}.` : "";
  const moves = p.san.map((move, i) => {
    const black = mine !== (i % 2 === 1), number = from + Math.floor((i + (mine ? 1 : 0)) / 2);
    const comment = [i === 0 && told, i === p.san.length - 1 && ends].filter(Boolean).join(" ");
    return (i < 2 || !black ? numbered(number, black, move) : move) + (comment && ` { ${comment} }`);
  });
  const url = /^https:\/\/www\.chess\.com\/[\w/-]+$/.test(p.url ?? "") ? p.url : "?";
  return `[Event "Agentic Chess Kit puzzles"]
[Site "${url}"]
[Date "????.??.??"]
[Round "${n}"]
[White "Puzzle ${n}"]
[Black "${side} to move"]
[Result "*"]
[FEN "${p.before}"]
[SetUp "1"]

${numbered(at, theirs, p.last)} { ${side} to move. In the game you played ${p.played}. Find a better move. } ${moves.join(" ")} *
`;
}

export const puzzlesPgn = (puzzles: Puzzle[], ideas: Ideas = {}): string => puzzles.map((p, i) => game(p, i + 1, ideas)).join("\n");
