// The directory: who may sign in, which chess accounts are theirs, and which coach is
// linked to which player. It holds no games. Each player's games are in a library of
// their own, and `open` is the only way to learn which one.

import type { Caller } from "./caller.ts";
import type { Sql } from "./games.ts";
import type { AppEnv } from "./upstream.ts";

export interface Person { id: string; name: string; owner: boolean; coach: boolean }
// read: games, analyses, puzzles, progress. add: analyses, puzzle picks, notes.
// own: what only the player does, such as solving, sharing and choosing a coach.
export type Act = "read" | "add" | "own";

export function migrateDirectory(sql: Sql): void {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS people (
      id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, library TEXT NOT NULL UNIQUE,
      owner INTEGER NOT NULL DEFAULT 0, coach INTEGER NOT NULL DEFAULT 0, added_at INTEGER NOT NULL,
      next_visit INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS share_links (token TEXT PRIMARY KEY, library TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS logins (email TEXT PRIMARY KEY, person TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS accounts (
      account TEXT PRIMARY KEY, person TEXT NOT NULL, approved INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS links (
      player TEXT NOT NULL, coach TEXT NOT NULL, linked_at INTEGER NOT NULL,
      PRIMARY KEY (player, coach)
    );
  `);
}

const now = (): number => Math.round(Date.now() / 1000);
const words = (list: string | undefined): string[] => (list ?? "").split(",").map((part) => part.trim()).filter(Boolean);
const person = (row: Record<string, any> | undefined): Person | null =>
  row ? { id: row.id, name: row.name, owner: row.owner === 1, coach: row.coach === 1 } : null;

// The OWNER secret is a name and one or more email addresses, with commas between them.
// It always wins: an address that is taken out of it no longer signs in as the owner.
export function setOwner(sql: Sql, owner: string | undefined, accounts: string | undefined): void {
  const parts = words(owner), emails = parts.filter((p) => p.includes("@")).map((p) => p.toLowerCase());
  const name = parts.find((p) => !p.includes("@"));
  sql.exec("DELETE FROM logins WHERE person = 'owner'");
  if (!name || emails.length === 0) return;
  // The owner's games were there before there were other people, in the library "main".
  sql.exec("INSERT INTO people (id, name, library, owner, added_at) VALUES ('owner', ?, 'main', 1, ?) ON CONFLICT (id) DO UPDATE SET name = excluded.name", name, now());
  for (const email of emails) sql.exec("INSERT OR REPLACE INTO logins (email, person) VALUES (?, 'owner')", email);
  // The first accounts come from CHESS_USERS. After that, the page of people decides.
  if (sql.exec("SELECT 1 FROM accounts WHERE person = 'owner'").toArray().length) return;
  for (const account of (accounts ?? "").toLowerCase().split(/[\s,]+/).filter(Boolean)) {
    sql.exec("INSERT OR IGNORE INTO accounts (account, person, approved) VALUES (?, 'owner', 1)", account);
  }
}

export const who = (sql: Sql, email: string): Person | null => person(sql.exec(
  "SELECT p.* FROM logins l JOIN people p ON p.id = l.person WHERE l.email = ?", email.toLowerCase()).toArray()[0]);

// The library of the player with this name, if this person may do this there. Null both
// for "no such player" and for "not allowed", so that the answer names nobody.
export function open(sql: Sql, me: string, player: string, act: Act): string | null {
  const row = sql.exec("SELECT id, library FROM people WHERE name = ?", player).toArray()[0];
  if (!row) return null;
  if (row.id === me) return row.library;
  if (act === "own") return null;
  const linked = sql.exec(
    "SELECT 1 FROM links l JOIN people c ON c.id = l.coach WHERE l.player = ? AND l.coach = ? AND c.coach = 1", row.id, me).toArray();
  return linked.length > 0 ? row.library : null;
}

// A new player starts with this many games. Every later game is newer, so it is analyzed too.
export const STARTS_WITH = 200;
const newest = (row: Record<string, any>): number | null => (row.owner === 1 ? null : STARTS_WITH);

// A library, and what to tell it about the person who asks.
export interface Entry { library: string; caller: Caller }

const accountsOf = (sql: Sql, id: string): string[] =>
  sql.exec("SELECT account FROM accounts WHERE person = ? AND approved = 1 ORDER BY account", id).toArray().map((row) => row.account);

// Without a player, a person enters their own library.
export function enter(sql: Sql, me: Person, player: string | null, act: Act): Entry | null {
  const library = open(sql, me.id, player ?? me.name, act);
  if (library === null) return null;
  const whose = sql.exec("SELECT id, name, owner FROM people WHERE library = ?", library).toArray()[0]!;
  const coached = me.coach ? sql.exec("SELECT p.name FROM links l JOIN people p ON p.id = l.player WHERE l.coach = ? ORDER BY p.name", me.id).toArray().map((row) => row.name as string) : [];
  return { library, caller: { player: whose.name, accounts: accountsOf(sql, whose.id), own: whose.id === me.id, by: me.name, players: [me.name, ...coached], newest: newest(whose) } };
}

// For work that no person asked for: collecting, and handing out games to analyze.
function itself(sql: Sql, row: Record<string, any>): Entry {
  const { id, name, library } = row;
  return { library, caller: { player: name, accounts: accountsOf(sql, id), own: true, by: name, players: [name], newest: newest(row) } };
}

// The libraries that collect games. With a time, only those that are due by then.
export const libraries = (sql: Sql, dueBy?: number): Entry[] => sql.exec(
  `SELECT * FROM people p WHERE EXISTS (SELECT 1 FROM accounts a WHERE a.person = p.id AND a.approved = 1)
   ${dueBy === undefined ? "" : "AND next_visit <= ?"} ORDER BY next_visit, id`, ...(dueBy === undefined ? [] : [dueBy]),
).toArray().map((row) => itself(sql, row));

export function libraryOf(sql: Sql, account: string): Entry | null {
  const row = sql.exec("SELECT p.* FROM accounts a JOIN people p ON p.id = a.person WHERE a.account = ? AND a.approved = 1", account.toLowerCase()).toArray()[0];
  return row ? itself(sql, row) : null;
}

// A share link says which library it is in. The library still decides if it works. Links
// from before there were other people are all the owner's.
export function shared(sql: Sql, token: string): Entry | null {
  const row = sql.exec("SELECT p.* FROM share_links s JOIN people p ON p.library = s.library WHERE s.token = ?", token).toArray()[0]
    ?? sql.exec("SELECT * FROM people WHERE owner = 1").toArray()[0];
  return row ? itself(sql, row) : null;
}

// Names appear in addresses, so they stay short and plain.
const NAME = /^[\p{L}\p{N}][\p{L}\p{N} .'-]{0,39}$/u;

export function addPerson(sql: Sql, name: string, email: string, coach: boolean): Person {
  if (!NAME.test(name)) throw new Error("A name has 1 to 40 letters, numbers, spaces, dots, apostrophes or hyphens.");
  const login = email.trim().toLowerCase();
  if (!/^[^\s@,]+@[^\s@,]+$/.test(login)) throw new Error("That is not an email address.");
  if (who(sql, login)) throw new Error("This email address already belongs to someone.");
  if (sql.exec("SELECT 1 FROM people WHERE name = ?", name).toArray().length > 0) throw new Error("This name is taken.");
  const id = crypto.randomUUID();
  sql.exec("INSERT INTO people (id, name, library, coach, added_at) VALUES (?, ?, ?, ?, ?)", id, name, id, coach ? 1 : 0, now());
  sql.exec("INSERT INTO logins (email, person) VALUES (?, ?)", login, id);
  return { id, name, owner: false, coach };
}

// An account belongs to one person. It is collected once the owner has approved it.
export function claimAccount(sql: Sql, me: string, account: string): void {
  const name = account.trim().toLowerCase();
  if (!/^[a-z0-9_-]{1,50}$/.test(name)) throw new Error("That is not a chess.com username.");
  const holder = sql.exec("SELECT person FROM accounts WHERE account = ?", name).toArray()[0]?.person;
  if (holder && holder !== me) throw new Error("This account already belongs to someone.");
  sql.exec("INSERT OR IGNORE INTO accounts (account, person) VALUES (?, ?)", name, me);
}

export function approveAccount(sql: Sql, account: string): void {
  const name = account.toLowerCase();
  sql.exec("UPDATE accounts SET approved = 1 WHERE account = ?", name);
  // Its games are wanted now, and not at the next visit that was planned before.
  sql.exec("UPDATE people SET next_visit = 0 WHERE id = (SELECT person FROM accounts WHERE account = ?)", name);
}

// Only the player calls this for themselves. A coach never links to a player.
export function linkCoach(sql: Sql, me: string, coach: string): void {
  const found = person(sql.exec("SELECT * FROM people WHERE name = ?", coach).toArray()[0]);
  if (!found?.coach || found.id === me) throw new Error(`There is no coach named "${coach}".`);
  sql.exec("INSERT OR IGNORE INTO links (player, coach, linked_at) VALUES (?, ?, ?)", me, found.id, now());
}

// Either of the two can end it.
export function endLink(sql: Sql, player: string, coach: string): void {
  sql.exec("DELETE FROM links WHERE player = ? AND coach = ?", player, coach);
}

// All that the page of people shows to this person. Only the owner gets `people`.
export interface Roster {
  me: Person; owner: string; accounts: { account: string; approved: boolean }[]; coaches: string[]; players: string[];
  people: (Person & { emails: string[]; accounts: { account: string; approved: boolean }[] })[] | null;
}

export function roster(sql: Sql, me: Person): Roster {
  const all = (query: string, ...values: string[]) => sql.exec(query, ...values).toArray();
  const accounts = (id: string) => all("SELECT account, approved FROM accounts WHERE person = ? ORDER BY account", id).map((a) => ({ account: a.account as string, approved: a.approved === 1 }));
  return {
    me, owner: all("SELECT name FROM people WHERE owner = 1")[0]?.name ?? "the owner", accounts: accounts(me.id),
    coaches: all("SELECT c.name FROM links l JOIN people c ON c.id = l.coach WHERE l.player = ? ORDER BY c.name", me.id).map((c) => c.name),
    players: all("SELECT p.name FROM links l JOIN people p ON p.id = l.player WHERE l.coach = ? ORDER BY p.name", me.id).map((p) => p.name),
    people: me.owner ? all("SELECT * FROM people ORDER BY owner DESC, name").map((row) => ({
      ...person(row)!, emails: all("SELECT email FROM logins WHERE person = ? ORDER BY email", row.id).map((l) => l.email), accounts: accounts(row.id),
    })) : null,
  };
}

// What the forms on the page of people ask for. Those of the owner start with "person".
export type Deed = "account add" | "account drop" | "coach link" | "coach end" | "player leave"
  | "person add" | "person approve" | "person refuse" | "person coach" | "person remove";

// Does it, or says why not. `erase` is a library that the Worker must empty now.
export function change(sql: Sql, me: Person, deed: string, form: Record<string, string>): { problem?: string; erase?: string } {
  const value = (name: string): string => (form[name] ?? "").trim();
  const named = (name: string): Person => {
    const found = person(sql.exec("SELECT * FROM people WHERE name = ?", name).toArray()[0]);
    if (!found) throw new Error(`There is nobody named "${name}".`);
    return found;
  };
  try {
    if (deed.startsWith("person ") && !me.owner) throw new Error("Only the owner can do that.");
    switch (deed as Deed) {
      case "account add":
        claimAccount(sql, me.id, value("account"));
        if (me.owner) approveAccount(sql, value("account"));
        break;
      case "account drop": sql.exec("DELETE FROM accounts WHERE account = ? AND person = ?", value("account").toLowerCase(), me.id); break;
      case "coach link": linkCoach(sql, me.id, value("name")); break;
      case "coach end": endLink(sql, me.id, named(value("name")).id); break;
      case "player leave": endLink(sql, named(value("name")).id, me.id); break;
      case "person add":
        if (!value("consent")) throw new Error("Someone under 18 can join only with a parent's yes. Tick the box to confirm.");
        addPerson(sql, value("name"), value("email"), value("coach") !== "");
        break;
      case "person approve": approveAccount(sql, value("account")); break;
      case "person refuse": sql.exec("DELETE FROM accounts WHERE account = ? AND approved = 0", value("account").toLowerCase()); break;
      case "person coach": {
        const { id } = named(value("name")), coach = value("coach") !== "";
        sql.exec("UPDATE people SET coach = ? WHERE id = ?", coach ? 1 : 0, id);
        // The links would come back to life if this person became a coach again.
        if (!coach) sql.exec("DELETE FROM links WHERE coach = ?", id);
        break;
      }
      case "person remove": {
        const { id, name, owner } = named(value("name"));
        if (owner) throw new Error("The owner cannot be removed.");
        if (value("sure") !== name) throw new Error(`Nothing was removed. To remove ${name}, type the name exactly as it is written.`);
        const { library } = sql.exec("SELECT library FROM people WHERE id = ?", id).toArray()[0]!;
        // First nobody can open the library, and the schedule no longer visits it. The name
        // stays until the library is empty, so that the owner can try again if that fails.
        sql.exec("DELETE FROM logins WHERE person = ?", id);
        sql.exec("DELETE FROM accounts WHERE person = ?", id);
        sql.exec("DELETE FROM links WHERE player = ? OR coach = ?", id, id);
        sql.exec("DELETE FROM share_links WHERE library = ?", library);
        return { erase: library };
      }
      default: throw new Error("This form is not known.");
    }
    return {};
  } catch (err) {
    return { problem: (err as Error).message };
  }
}

export class Directory implements DurableObject {
  private readonly sql: Sql;

  constructor(state: DurableObjectState, env: AppEnv) {
    this.sql = state.storage.sql;
    migrateDirectory(this.sql);
    state.storage.transactionSync(() => setOwner(this.sql, env.OWNER, env.CHESS_USERS));
  }

  // Only the Worker can reach this. Each question is one of the names below.
  async fetch(request: Request): Promise<Response> {
    const { ask, args } = await request.json<{ ask: keyof Questions; args: unknown[] }>();
    return Response.json((QUESTIONS[ask] as (sql: Sql, ...args: unknown[]) => unknown)(this.sql, ...args) ?? null);
  }
}

const QUESTIONS = {
  // For someone who signed in. Null if the owner has not let them in.
  enter: (sql: Sql, email: string, player: string | null, act: Act): { entry: Entry | null; players: string[] } | null => {
    const me = who(sql, email);
    return me && { entry: enter(sql, me, player, act), players: enter(sql, me, null, "read")!.caller.players };
  },
  // For the access key, which is the owner's.
  owner: (sql: Sql): Entry | null => {
    const row = sql.exec("SELECT p.* FROM people p WHERE owner = 1 AND EXISTS (SELECT 1 FROM logins WHERE person = p.id)").toArray()[0];
    return row ? itself(sql, row) : null;
  },
  roster: (sql: Sql, email: string): Roster | null => {
    const me = who(sql, email);
    return me && roster(sql, me);
  },
  change: (sql: Sql, email: string, deed: string, form: Record<string, string>): { problem?: string; erase?: string } | null => {
    const me = who(sql, email);
    return me && change(sql, me, deed, form);
  },
  // After their library was emptied. Somebody who can still sign in is never forgotten.
  forget: (sql: Sql, library: string): void => {
    sql.exec("DELETE FROM people WHERE library = ? AND owner = 0 AND id NOT IN (SELECT person FROM logins)", library);
  },
  libraries,
  libraryOf,
  shared,
  addShare: (sql: Sql, token: string, library: string): void => { sql.exec("INSERT INTO share_links (token, library) VALUES (?, ?)", token, library); },
  visitAt: (sql: Sql, library: string, at: number): void => { sql.exec("UPDATE people SET next_visit = ? WHERE library = ?", at, library); },
};
type Questions = typeof QUESTIONS;
type Rest<F> = F extends (sql: Sql, ...args: infer A) => unknown ? A : never;

export async function directory<Q extends keyof Questions>(env: AppEnv, ask: Q, ...args: Rest<Questions[Q]>): Promise<ReturnType<Questions[Q]>> {
  const res = await env.DIRECTORY.get(env.DIRECTORY.idFromName("main")).fetch("https://directory/", { method: "POST", body: JSON.stringify({ ask, args }) });
  if (!res.ok) throw new Error(`The directory answered ${res.status}.`);
  return res.json();
}

// The email address that Cloudflare Access has checked. Without ctx.access nobody has
// signed in, and the header could come from anyone, so it is not read then. To sign in
// some other way, change only this.
export async function emailOf(request: Request, access: ExecutionContext["access"]): Promise<string | null> {
  if (!access) return null;
  const identity = await access.getIdentity().catch(() => undefined);
  if (identity?.email) return identity.email;
  try {
    const claims = request.headers.get("cf-access-jwt-assertion")!.split(".")[1]!.replaceAll("-", "+").replaceAll("_", "/");
    const { email } = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(claims), (c) => c.charCodeAt(0))));
    return typeof email === "string" && email ? email : null;
  } catch {
    return null;
  }
}
