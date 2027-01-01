// The idea behind a puzzle: a short question that finds the move, here and in other games.
// Puzzles are grouped by idea, so an analysis reuses the ideas on this list and those of the
// player's earlier analyses before it adds one.

import { z } from "zod";
import type { Sql } from "./games.ts";
import type { Puzzle } from "./puzzles.ts";

// These go into PGN comments, which end at a closing brace.
const text = (most: number) => z.string().trim().min(1).max(most).regex(/^[^{}]*$/, "Leave out { and }").transform((s) => s.replace(/\s+/g, " "));
const key = z.string().regex(/^[a-z]{2,20}$/, "Use one short word in small letters");

export interface Idea { name: string; ask: string }
export type Ideas = Record<string, Idea>;

const SHARED: Ideas = {
  checks: { name: "Compare every check", ask: "What are all my checks, and which one leaves the fewest replies?" },
  next: { name: "Look for their next check", ask: "After my move, what is their next check?" },
  king: { name: "Take away the king’s squares", ask: "Where can their king go, and can I guard those squares?" },
  two: { name: "One move, two threats", ask: "Can one move attack two things at once?" },
  count: { name: "Count attackers and guards", ask: "How many pieces attack that square, and how many guard it?" },
  jobs: { name: "A guard with two jobs", ask: "What else is this guard holding, and what happens if it has to move?" },
  pin: { name: "Pin it to the king", ask: "Does one of their pieces stand on the same line as their king?" },
};

export const puzzleIdeas = z.object({
  new_ideas: z.array(z.object({
    idea: key, name: text(60), ask: text(200).describe("The question that the player can ask at the board, in any game"),
  })).max(5).default([]).describe("Only if no idea from edition_numbers fits"),
  puzzles: z.array(z.object({
    puzzle: z.string().max(100).describe("The id from puzzles_to_explain"),
    idea: key,
    why: text(700).describe("Why the answer works here, in 2 to 5 short, plain sentences. Every claim must be checked."),
  })).min(1).max(30).describe("Leave out a puzzle without a clear idea"),
});
export type PuzzleIdeas = z.infer<typeof puzzleIdeas>;

// An idea keeps the words that it was first saved with.
export function ideasOf(sql: Sql, player: string | null): Ideas {
  const rows = player === null ? [] : sql.exec(
    "SELECT json_extract(body, '$.ideas') AS ideas FROM editions WHERE player = ? AND json_extract(body, '$.ideas') IS NOT NULL ORDER BY no DESC", player,
  ).toArray();
  return Object.assign({}, ...rows.map((row) => JSON.parse(row.ideas)), SHARED);
}

// Puts each idea on its puzzle, and keeps the words of the ideas that are used.
export function explain(written: PuzzleIdeas, puzzles: Puzzle[], known: Ideas): { puzzles: Puzzle[]; ideas: Ideas } {
  const all = new Map(Object.entries(known)), given = new Map(written.puzzles.map((p) => [p.puzzle, p]));
  for (const { idea, name, ask } of written.new_ideas) {
    if (all.has(idea)) throw new Error(`There is already an idea "${idea}". Use it as it is, or give the new one another word.`);
    all.set(idea, { name, ask });
  }
  if (given.size < written.puzzles.length) throw new Error("puzzle_ideas has a puzzle twice.");
  const extra = [...given.keys()].filter((id) => !puzzles.some((p) => p.id === id));
  if (extra.length) throw new Error(`There is no puzzle "${extra.join('", "')}" in these games. Use the ids in puzzles_to_explain from edition_numbers.`);
  const unknown = [...new Set(written.puzzles.map((p) => p.idea).filter((idea) => !all.has(idea)))];
  if (unknown.length) throw new Error(`There is no idea "${unknown.join('", "')}". Use one from edition_numbers, or add it to new_ideas.`);
  return {
    puzzles: puzzles.map((p) => { const found = given.get(p.id); return found ? { ...p, idea: found.idea, why: found.why } : p; }),
    ideas: Object.fromEntries([...new Set(written.puzzles.map((p) => p.idea))].map((idea) => [idea, all.get(idea)!])),
  };
}
