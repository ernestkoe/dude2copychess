// A real directory on an in-memory database, and sign-ins as Cloudflare Access gives them.
import { DatabaseSync } from "node:sqlite";
import { Directory } from "../src/directory.ts";
import type { Sql } from "../src/games.ts";

export const OWNER = "Bob, bob@example.com, bob@work.example";

export function memory(): { db: DatabaseSync; sql: Sql } {
  const db = new DatabaseSync(":memory:");
  return { db, sql: { exec: (query, ...values) => {
    if (values.length === 0 && query.includes("CREATE")) { db.exec(query); return { toArray: () => [] }; }
    const found = db.prepare(query).all(...values);
    return { toArray: () => found };
  } } };
}

export function directory(secrets: { OWNER?: string; CHESS_USERS?: string } = { OWNER }, { sql } = memory()) {
  const object = new Directory({ storage: { sql, transactionSync: (work: () => void) => work() } } as unknown as DurableObjectState,
    secrets as unknown as ConstructorParameters<typeof Directory>[1]);
  return { sql, binding: { idFromName: (name: string) => name, get: () => ({ fetch: (...args: [string, RequestInit]) => object.fetch(new Request(...args)) }) } };
}

export const signedIn = (email: string | undefined = "bob@example.com"): ExecutionContext =>
  ({ access: { aud: "app", getIdentity: async () => email && { email } } }) as unknown as ExecutionContext;
