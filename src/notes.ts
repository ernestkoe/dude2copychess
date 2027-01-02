// What a coach adds besides analyses: notes, and puzzles picked from the player's games.
// The player can do the same. Each one keeps the name of who made it.

import type { Caller } from "./caller.ts";
import type { Sql } from "./games.ts";
import { allPuzzles, type Puzzle, puzzleId, puzzlesOf } from "./puzzles.ts";

export function migrateNotes(sql: Sql): void {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT, about TEXT, which TEXT, text TEXT NOT NULL, by TEXT NOT NULL, at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS picks (
      id TEXT PRIMARY KEY, puzzle TEXT NOT NULL, why TEXT, by TEXT NOT NULL, at INTEGER NOT NULL, after INTEGER NOT NULL
    );
  `);
}

export const ABOUT = ["analysis", "game", "puzzle"] as const;
export interface Note { id: number; about: (typeof ABOUT)[number] | null; which: string | null; text: string; by: string; at: number }

export const LONGEST_NOTE = 2000;
const MOST = 500;
const now = (): number => Math.round(Date.now() / 1000);
const room = (sql: Sql, table: "notes" | "picks"): void => {
  if (sql.exec(`SELECT count(*) AS n FROM ${table}`).toArray()[0]!.n >= MOST) throw new Error(`There are ${MOST} of these already. Take some back first.`);
};

export const notesOf = (sql: Sql, most = MOST): Note[] => sql.exec("SELECT * FROM notes ORDER BY id DESC LIMIT ?", most).toArray() as Note[];

export function addNote(sql: Sql, { player, by }: Caller, text: string, about: Note["about"] = null, which: string | null = null): number {
  const words = text.trim();
  if (!words || words.length > LONGEST_NOTE) throw new Error(`A note has 1 to ${LONGEST_NOTE} letters.`);
  const there = about === null ? which === null
    : about === "analysis" ? sql.exec("SELECT 1 FROM editions WHERE player = ? AND no = ?", player, Number(which)).toArray().length > 0
    : about === "game" ? sql.exec("SELECT 1 FROM games WHERE id = ?", which).toArray().length > 0
    : allPuzzles(sql, player).puzzles.some((p) => p.id === which);
  if (!there) throw new Error(`There is no ${about ?? "subject"} "${which}".`);
  room(sql, "notes");
  // A call that is repeated does not make a second note.
  const last = notesOf(sql, 1)[0];
  if (last && last.text === words && last.by === by && last.about === about && last.which === which) return last.id;
  sql.exec("INSERT INTO notes (about, which, text, by, at) VALUES (?, ?, ?, ?, ?)", about, which, words, by, now());
  return notesOf(sql, 1)[0]!.id;
}

// Only rapid games give puzzles, as in the analyses.
export function pickPuzzle(sql: Sql, { player, accounts, by }: Caller, game: string, played: string, why: string | null): string {
  const found = puzzlesOf(sql, { clause: `WHERE id = ? AND time_class = 'rapid' AND account IN (${accounts.map(() => "?")})`, values: [game, ...accounts] }).find((p) => p.played === played);
  if (!found) throw new Error(`"${played}" in game "${game}" gives no fair puzzle. Use find_mistakes with puzzles true and time_class rapid.`);
  room(sql, "picks");
  const id = puzzleId(found), { no } = sql.exec("SELECT coalesce(max(no), 0) AS no FROM editions WHERE player = ?", player).toArray()[0]!;
  // Who picked it first keeps it.
  sql.exec("INSERT OR IGNORE INTO picks (id, puzzle, why, by, at, after) VALUES (?, ?, ?, ?, ?, ?)", id, JSON.stringify(found satisfies Puzzle), why, by, now(), no);
  return id;
}

// The player can take anything back, and a coach only what is their own.
export function takeBack(sql: Sql, { own, by }: Caller, table: "notes" | "picks", id: number | string): void {
  const row = sql.exec(`SELECT by FROM ${table} WHERE id = ?`, id).toArray()[0];
  if (!row || (!own && row.by !== by)) throw new Error("There is nothing of yours with this number.");
  sql.exec(`DELETE FROM ${table} WHERE id = ?`, id);
}
