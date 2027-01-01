// A player's own thinking checklist: a few questions to ask before each move. An analysis
// says which of them could have caught each mistake. The questions are data, never code:
// they are saved with an analysis, and the next analysis gets them from there.

import { z } from "zod";
import type { Sql } from "./games.ts";

const text = (most: number) => z.string().trim().min(1).max(most);
const letter = z.string().regex(/^[A-Z]$/, "Use one capital letter");

const question = z.object({
  letter, name: text(60),
  ask: text(200).describe("The question, in the words that the player asks at the board"),
  counts: text(600).describe("When a mistake gets this letter, so that the next analysis counts the same way"),
});

export const checklist = z.object({
  questions: z.array(question).min(1).max(8),
  mistakes: z.array(z.object({
    game: text(100).describe("Game id"), played: text(20).describe('As find_mistakes gives it, such as "30. g3"'),
    letters: z.array(letter).max(8).describe("Every question that could have caught the mistake. Empty if none could."),
    text: text(300).describe("What the player could have seen, in one or two short sentences"),
  })).max(250).describe("Every move in mistakes_to_check, once"),
}).superRefine(({ questions, mistakes }, ctx) => {
  const known = questions.map((q) => q.letter);
  if (new Set(known).size < known.length) ctx.addIssue({ code: "custom", path: ["questions"], message: "Two questions have the same letter" });
  mistakes.forEach((m, i) => {
    if (new Set(m.letters).size < m.letters.length || m.letters.some((l) => !known.includes(l))) ctx.addIssue({ code: "custom", path: ["mistakes", i, "letters"], message: "Use each letter once, and only letters of the questions" });
  });
});
export type Checklist = z.infer<typeof checklist>;
export type Question = z.infer<typeof question>;

// More games than this give more mistakes than one answer can hold.
export const MOST_CHECKED = 20;
// The opening moves are memory more than thinking, so the first four do not count.
const FIRST_PLY = 9;
// Below this many pawns, the chance to win was already under 15%.
const LOST = -4.71;

const alreadyLost = (score: string): boolean => (score.startsWith("#") ? score.startsWith("#-") : Number(score) < LOST);
const marks = (values: unknown[]) => values.map(() => "?");

// The player's mistakes in these games that a question could have caught, in the order of play.
export function toCheck(sql: Sql, accounts: string[], ids: string[]): Record<string, any>[] {
  return sql.exec(
    `SELECT m.id AS game, m.played, m.best, m.win_drop, m.score_before, m.score_after, m.played_line, m.best_line, m.spent, m.fen
     FROM mistakes m JOIN games g ON g.account = m.account AND g.id = m.id
     WHERE m.account IN (${marks(accounts)}) AND m.id IN (${marks(ids)}) AND m.mine = 1 AND m.severity IN ('mistake', 'blunder') AND m.ply >= ${FIRST_PLY}
     ORDER BY g.ended_at DESC, m.id, m.ply`, ...accounts, ...ids,
  ).toArray().filter((m) => !alreadyLost(m.score_before));
}

// The questions of the player's newest analysis that has any.
export function questionsOf(sql: Sql, player: string | null): Question[] | null {
  const row = player === null ? undefined : sql.exec(
    "SELECT json_extract(body, '$.checklist.questions') AS questions FROM editions WHERE player = ? AND json_extract(body, '$.checklist') IS NOT NULL ORDER BY no DESC LIMIT 1", player,
  ).toArray()[0];
  return row ? JSON.parse(row.questions) : null;
}

// Puts the engine's facts next to each mistake. A missing mistake would make the counts wrong, so none may be left out.
export function complete(written: Checklist, all: Record<string, any>[]) {
  const key = (m: Record<string, any>) => `${m.played} in ${m.game}`;
  const given = new Map(written.mistakes.map((m) => [key(m), m]));
  const wanted = new Set(all.map(key));
  const missing = [...wanted].filter((k) => !given.has(k)), extra = [...given.keys()].filter((k) => !wanted.has(k));
  if (given.size < written.mistakes.length) throw new Error("The checklist has a mistake twice.");
  if (missing.length) throw new Error(`The checklist leaves out ${missing.length} of ${all.length} mistakes: ${missing.join(", ")}.`);
  if (extra.length) throw new Error(`These moves do not belong in the checklist: ${extra.join(", ")}. It covers mistakes and blunders after move 4, in positions that were not lost already.`);
  return {
    questions: written.questions,
    mistakes: all.map((m) => { const { letters, text } = given.get(key(m))!; return { game: m.game, played: m.played, best: m.best, win_drop: m.win_drop, letters, text }; }),
  };
}
