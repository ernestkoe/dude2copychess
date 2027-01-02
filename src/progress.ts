// How far a player has come with each puzzle. One short record per puzzle, keyed by the player whose
// games the puzzles come from, so that every device of that player shares it.

import { z } from "zod";
import type { Sql } from "./games.ts";

export function migrateProgress(sql: Sql): void {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS progress (
      player TEXT NOT NULL, puzzle TEXT NOT NULL, gap INTEGER NOT NULL, due INTEGER NOT NULL,
      seen INTEGER NOT NULL, solved INTEGER NOT NULL, missed INTEGER NOT NULL,
      PRIMARY KEY (player, puzzle)
    );
    CREATE TABLE IF NOT EXISTS trainer_settings (player TEXT PRIMARY KEY, clocks INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS extra_puzzles (player TEXT NOT NULL, id TEXT NOT NULL, puzzle TEXT NOT NULL, PRIMARY KEY (player, id));
  `);
}

// `gap` is the step in GAPS, `due` and `seen` are times in milliseconds.
export interface Progress { gap: number; due: number; seen: number; solved: number; missed: number }

// Days until a puzzle comes back, after each clean solve in a row.
export const GAPS = [0, 1, 3, 7, 14, 30, 90, 180];

// Until 2096, so that every time here can be shown as a date.
const time = z.number().int().min(0).max(4e12);
const whole = z.number().int().min(0).max(1e9);
const one = z.object({ puzzle: z.string().regex(/^[A-Za-z0-9-]{1,100}$/), gap: whole.max(GAPS.length - 1), due: time, seen: time, solved: whole, missed: whole });
export const sent = z.object({ records: z.array(one).max(500).default([]), clocks: z.boolean().optional() });

export const progressOf = (sql: Sql, player: string): Record<string, Progress> => Object.fromEntries(
  sql.exec("SELECT puzzle, gap, due, seen, solved, missed FROM progress WHERE player = ?", player).toArray().map(({ puzzle, ...rest }) => [puzzle, rest as Progress]));

export const clocksOf = (sql: Sql, player: string): boolean =>
  sql.exec("SELECT clocks FROM trainer_settings WHERE player = ?", player).toArray()[0]?.clocks !== 0;

// Two devices can send the same puzzle. The newest result wins, in whatever order they arrive.
export function keep(sql: Sql, player: string, { records, clocks }: z.infer<typeof sent>): void {
  for (const r of records) {
    sql.exec(
      `INSERT INTO progress (player, puzzle, gap, due, seen, solved, missed) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (player, puzzle) DO UPDATE SET gap = excluded.gap, due = excluded.due, seen = excluded.seen, solved = excluded.solved, missed = excluded.missed
       WHERE excluded.seen > seen`, player, r.puzzle, r.gap, r.due, r.seen, r.solved, r.missed);
  }
  if (clocks !== undefined) sql.exec("INSERT INTO trainer_settings (player, clocks) VALUES (?, ?) ON CONFLICT (player) DO UPDATE SET clocks = excluded.clocks", player, clocks ? 1 : 0);
}
