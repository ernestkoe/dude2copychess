// Editions: numbered reports about a player. Each is written once and never changed.

import { z } from "zod";
import { checklist } from "./checklist.ts";
import type { Sql } from "./games.ts";
import { puzzleIdeas } from "./ideas.ts";

export function migrateEditions(sql: Sql): void {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS editions (
      player TEXT NOT NULL, no INTEGER NOT NULL, date TEXT NOT NULL, headline TEXT NOT NULL,
      accounts TEXT NOT NULL, draft TEXT NOT NULL, body TEXT NOT NULL, saved_at INTEGER NOT NULL,
      PRIMARY KEY (player, no)
    );
    CREATE TABLE IF NOT EXISTS shares (
      token TEXT PRIMARY KEY, player TEXT NOT NULL, no INTEGER NOT NULL, created_at INTEGER NOT NULL,
      UNIQUE (player, no)
    );
  `);
}

const text = (most: number) => z.string().trim().min(1).max(most);
const record = z.array(z.number().int().min(0)).length(4)
  .refine(([n, ...parts]) => n === parts.reduce((a, b) => a + b, 0), "The first number must be the sum of the other three")
  .describe("[games, won, drawn, lost]");
const example = z.object({ game: text(100).describe("Game id"), text: text(600).describe("What happened, in one to three sentences") });
const strength = z.number().nullable();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use 2026-12-31");
// Each id is a value in a query, and a Durable Object allows 100 of them.
export const MOST_LISTED = 50;

export const draft = z.object({
  lead: z.object({
    head: text(120).describe("The headline: one short sentence that says what happens in the player's games, clear without the story below it"),
    text: text(900).describe("The story in plain words: first what happens in the games, then the numbers, one idea per sentence"),
    advice: text(500).optional().describe("One thing to do at the board"),
    cost: text(120).optional().describe('Such as "About 8 points per 100 games"'),
    confidence: text(500).describe("How sure this is, and whether older games show it"),
    parts: z.array(z.object({ title: text(80), you: record, opponents: record })).max(4).default([]).describe("Results to show side by side, such as games with a clear lead"),
    notes: z.array(text(600)).max(4).default([]).describe("Explanations found after the test"),
    steps: z.array(text(600)).max(6).default([]).describe("How the number was worked out, step by step, in words that need no statistics"),
    example: example.optional(),
  }),
  briefs: z.array(z.object({
    kind: z.enum(["weakness", "weaker sign", "strength", "note"]).describe("note: something that happened in these games, with no claim that it is a habit"),
    head: text(120), text: text(900), confidence: text(500), advice: text(500).optional(),
    bars: z.array(z.object({ label: text(60), record })).max(3).default([]),
    example: example.optional(),
  })).max(5).default([]),
  checks: z.array(z.object({
    title: text(100), habit: text(200).optional().describe("The exact name from test_habits, so that the next edition can test it again"),
    verdict: z.enum(["printed", "watching", "left out"]),
    first_half: strength, kept_aside: strength, older_games: strength.default(null), note: text(500),
  })).max(15).default([]).describe("Every habit that was tested, with the z values from test_habits. Leave out if none was tested."),
  checks_period: z.object({ from: day, to: day }).optional().describe("The dates that test_habits used, if they are not the dates of the analysis"),
  games: z.array(z.object({ game: text(100).describe("Game id"), text: text(300).describe("What happened in this game, in one or two short sentences") })).min(1).max(MOST_LISTED).optional()
    .describe("For an analysis of single games, such as the last ten: every game it covers. Then give no dates."),
  checklist: checklist.optional().describe("Only together with games: which questions of the player's own checklist could have caught each mistake"),
  puzzle_ideas: puzzleIdeas.optional().describe("The idea behind each puzzle in puzzles_to_explain from edition_numbers"),
  method: z.array(text(500)).min(1).max(8).describe("How this edition was made, with how many patterns were scanned and habits tested"),
  positions: z.array(z.object({ game: text(100), played: text(20).describe('As find_mistakes gives it, such as "30. g3"') })).max(8).default([])
    .describe("Positions for the reader to solve, from find_mistakes"),
});
export type Draft = z.infer<typeof draft>;

export interface Issue { player: string; no: number; date: string; headline: string }

export const list = (sql: Sql, player?: string): Issue[] => sql.exec(
  `SELECT player, no, date, headline FROM editions ${player === undefined ? "" : "WHERE player = ?"} ORDER BY player, no DESC`, ...(player === undefined ? [] : [player]),
).toArray() as Issue[];

// One person keeps one name, or their numbers would start again at 1.
export function playerOf(sql: Sql, accounts: string[]): string | null {
  const row = sql.exec("SELECT player, accounts FROM editions ORDER BY saved_at DESC").toArray()
    .find((e) => (JSON.parse(e.accounts) as string[]).some((a) => accounts.includes(a)));
  return row?.player ?? null;
}

export function read(sql: Sql, player: string, no: number): Record<string, unknown> | null {
  const row = sql.exec("SELECT body FROM editions WHERE player = ? AND no = ?", player, no).toArray()[0];
  return row ? JSON.parse(row.body) : null;
}

// The edition that was saved last, whoever it is about.
export function latestEdition(sql: Sql): { player: string; no: number } | null {
  const row = sql.exec("SELECT player, no FROM editions ORDER BY saved_at DESC, rowid DESC LIMIT 1").toArray()[0];
  return row ? { player: row.player, no: row.no } : null;
}

// A share link is a secret token that opens one edition. Switching it off deletes it.
export function shareOf(sql: Sql, player: string, no: number): string | null {
  return sql.exec("SELECT token FROM shares WHERE player = ? AND no = ?", player, no).toArray()[0]?.token ?? null;
}

export function sharedBy(sql: Sql, token: string): { player: string; no: number } | null {
  const row = sql.exec("SELECT player, no FROM shares WHERE token = ?", token).toArray()[0];
  return row ? { player: row.player, no: row.no } : null;
}

// An edition that has a link keeps it.
export function share(sql: Sql, player: string, no: number, token: string): void {
  sql.exec("INSERT OR IGNORE INTO shares (token, player, no, created_at) VALUES (?, ?, ?, ?)", token, player, no, Math.round(Date.now() / 1000));
}

export function unshare(sql: Sql, player: string, no: number): void {
  sql.exec("DELETE FROM shares WHERE player = ? AND no = ?", player, no);
}

// A call that is repeated, for example after a timeout, does not make a second edition.
export function save(sql: Sql, player: string, accounts: string[], date: string, written: Draft, build: (no: number) => unknown): { no: number; repeated: boolean } {
  const kept = JSON.stringify(written);
  const last = sql.exec("SELECT no, date, draft FROM editions WHERE player = ? ORDER BY no DESC LIMIT 1", player).toArray()[0];
  if (last && last.draft === kept && last.date === date) return { no: last.no, repeated: true };
  if (last && date < last.date) throw new Error(`Edition ${last.no} is from ${last.date}. A new one cannot be older.`);
  const no = (last?.no ?? 0) + 1;
  sql.exec("INSERT INTO editions (player, no, date, headline, accounts, draft, body, saved_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    player, no, date, written.lead.head, JSON.stringify(accounts), kept, JSON.stringify(build(no)), Math.round(Date.now() / 1000));
  return { no, repeated: false };
}
