// How games are stored, and how one game from chess.com becomes a row.

export type Value = string | number | null;
export type Row = Record<string, Value>;
export interface Sql {
  exec(query: string, ...values: Value[]): { toArray(): Record<string, any>[] };
}

export function migrate(sql: Sql): void {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS games (
      account TEXT NOT NULL, id TEXT NOT NULL, url TEXT, month TEXT NOT NULL,
      ended_at INTEGER NOT NULL, color TEXT NOT NULL, result TEXT NOT NULL, ending TEXT,
      opponent TEXT NOT NULL, rating INTEGER, opponent_rating INTEGER,
      time_class TEXT, time_control TEXT, rated INTEGER, rules TEXT,
      eco TEXT, opening TEXT, moves INTEGER,
      accuracy REAL, opponent_accuracy REAL, pgn TEXT NOT NULL,
      PRIMARY KEY (account, id)
    );
    CREATE INDEX IF NOT EXISTS games_by_time ON games (account, ended_at);
    CREATE TABLE IF NOT EXISTS months (
      account TEXT NOT NULL, month TEXT NOT NULL, etag TEXT,
      checked_at INTEGER NOT NULL DEFAULT 0, games INTEGER NOT NULL DEFAULT 0,
      finished INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (account, month)
    );
    CREATE TABLE IF NOT EXISTS accounts (
      account TEXT PRIMARY KEY, next_check INTEGER NOT NULL DEFAULT 0,
      last_success INTEGER, months_listed_at INTEGER NOT NULL DEFAULT 0,
      failures INTEGER NOT NULL DEFAULT 0, problem TEXT
    );
  `);
}

interface Player { username: string; rating?: number; result: string }
export interface ApiGame {
  uuid: string; url?: string; end_time: number; pgn?: string;
  time_class?: string; time_control?: string; rated?: boolean; rules?: string; eco?: string;
  white: Player; black: Player; accuracies?: { white: number; black: number };
}

// ".../openings/Caro-Kann-Defense-2.Nf3-d5" becomes "Caro Kann Defense".
export function openingName(link: string | undefined): string | null {
  const slug = link?.split("/openings/")[1];
  return slug ? slug.replace(/[-.]*\d+\..*$/, "").replaceAll("-", " ") : null;
}

export function countMoves(pgn: string): number {
  const moves = pgn.slice(pgn.lastIndexOf("]\n\n") + 1).replace(/\{[^}]*\}/g, "");
  return Number([...moves.matchAll(/(?:^|\s)(\d+)\.+\s/g)].at(-1)?.[1] ?? 0);
}

// Throws on a game that is not in the expected form, so its month is tried again
// and not marked as collected.
export function toRow(account: string, month: string, game: ApiGame): Row {
  const white = game.white?.username?.toLowerCase() === account;
  if (!white && game.black?.username?.toLowerCase() !== account) throw new Error(`a game in ${month} is not by ${account}`);
  if (!game.uuid || !Number.isFinite(game.end_time)) throw new Error(`a game in ${month} has no id or time`);
  const [me, other] = white ? [game.white, game.black] : [game.black, game.white];
  const pgn = game.pgn ?? "";
  const result = me.result === "win" ? "win" : other.result === "win" ? "loss"
    : me.result === "aborted" || other.result === "aborted" ? "aborted" : "draw";
  return {
    account, id: game.uuid, url: game.url ?? null, month,
    ended_at: game.end_time, color: white ? "white" : "black", result,
    // chess.com gives the reason on the side that did not win.
    ending: me.result === "win" ? other.result : me.result,
    opponent: other.username, rating: me.rating ?? null, opponent_rating: other.rating ?? null,
    time_class: game.time_class ?? null, time_control: game.time_control ?? null,
    rated: game.rated ? 1 : 0, rules: game.rules ?? null,
    eco: pgn.match(/^\[ECO "([^"]+)"/m)?.[1] ?? null, opening: openingName(game.eco), moves: countMoves(pgn),
    accuracy: game.accuracies?.[white ? "white" : "black"] ?? null,
    opponent_accuracy: game.accuracies?.[white ? "black" : "white"] ?? null,
    pgn,
  };
}

// Accuracies come later, once a game has been reviewed. A game that has not
// changed is not written again.
export function saveGame(sql: Sql, row: Row): void {
  const names = Object.keys(row);
  sql.exec(
    `INSERT INTO games (${names}) VALUES (${names.map(() => "?")})
     ON CONFLICT (account, id) DO UPDATE SET ${names.map((n) => `${n} = excluded.${n}`)}
     WHERE pgn IS NOT excluded.pgn OR accuracy IS NOT excluded.accuracy
        OR opponent_accuracy IS NOT excluded.opponent_accuracy`,
    ...Object.values(row),
  );
}
