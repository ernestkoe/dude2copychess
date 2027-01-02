import { test } from "node:test";
import assert from "node:assert/strict";
import { addPerson, approveAccount, claimAccount, endLink, linkCoach, open, personOf, setOwner, who, type Act } from "../src/directory.ts";
import { directory, OWNER, signedIn } from "./fakes.ts";

const ACTS: Act[] = ["read", "add", "own"];
const can = (sql: Parameters<typeof open>[0], me: string, player: string) => ACTS.filter((act) => open(sql, me, player, act) !== null);

test("the owner comes from the secret, keeps the first library, and has both addresses", () => {
  const { sql } = directory({ OWNER, CHESS_USERS: "Bob1, bob2" });
  for (const email of ["bob@example.com", "BOB@work.example"]) assert.deepEqual(who(sql, email), { id: "owner", name: "Bob", owner: true, coach: false });
  assert.equal(open(sql, "owner", "Bob", "own"), "main");
  assert.deepEqual(sql.exec("SELECT * FROM accounts ORDER BY account").toArray().map((a) => ({ ...a })), [
    { account: "bob1", person: "owner", approved: 1 }, { account: "bob2", person: "owner", approved: 1 }]);
  // An address that leaves the secret stops working. Without the secret, nobody is the owner.
  setOwner(sql, "Bob, bob@work.example", undefined);
  assert.equal(who(sql, "bob@example.com"), null);
  for (const empty of [undefined, "", "Bob", "bob@example.com"]) {
    setOwner(sql, empty, undefined);
    assert.equal(who(sql, "bob@work.example"), null);
  }
});

test("a player's library opens for the player and the linked coach, and for no one else", () => {
  const { sql } = directory();
  const ann = addPerson(sql, "Ann", "ann@example.com", false), cy = addPerson(sql, "Cy", "cy@example.com", true);
  const dan = addPerson(sql, "Dan", "dan@example.com", false), eve = addPerson(sql, "Eve", "eve@example.com", true);
  assert.deepEqual(can(sql, ann.id, "Ann"), ACTS);
  for (const other of [cy, dan, eve, { id: "owner" }, { id: "nobody" }]) assert.deepEqual(can(sql, other.id, "Ann"), []);
  linkCoach(sql, ann.id, "Cy");
  assert.deepEqual(can(sql, cy.id, "Ann"), ["read", "add"]);
  // The link goes one way, and to one player.
  for (const [me, player] of [[ann.id, "Cy"], [cy.id, "Dan"], [cy.id, "Bob"], [eve.id, "Ann"], [dan.id, "Ann"], ["owner", "Ann"]] as const) assert.deepEqual(can(sql, me, player), [], `${me} ${player}`);
  // A coach who is no longer a coach, or whose link has ended, sees nothing.
  sql.exec("UPDATE people SET coach = 0 WHERE id = ?", cy.id);
  assert.deepEqual(can(sql, cy.id, "Ann"), []);
  sql.exec("UPDATE people SET coach = 1 WHERE id = ?", cy.id);
  endLink(sql, ann.id, cy.id);
  assert.deepEqual(can(sql, cy.id, "Ann"), []);
  const libraries = ["Ann", "Cy", "Dan", "Eve", "Bob"].map((name) => sql.exec("SELECT library FROM people WHERE name = ?", name).toArray()[0]!.library);
  assert.equal(new Set(libraries).size, 5);
});

test("names, addresses and accounts belong to one person, and only coaches can be linked", () => {
  const { sql } = directory({ OWNER, CHESS_USERS: "bob1" });
  const ann = addPerson(sql, "Ann", " Ann@Example.com ", false);
  assert.equal(who(sql, "ann@example.com")?.id, ann.id);
  for (const [name, email] of [["ann", "x@example.com"], ["Ann 2", "ann@example.com"], ["Bob", "y@example.com"], ["A/b", "z@example.com"], ["Zed", "zed"]] as const) {
    assert.throws(() => addPerson(sql, name, email, false), `${name} ${email}`);
  }
  assert.throws(() => claimAccount(sql, ann.id, "BOB1"), /already belongs/);
  claimAccount(sql, ann.id, "Ann1");
  const approved = () => sql.exec("SELECT approved FROM accounts WHERE account = 'ann1'").toArray()[0]!.approved;
  assert.equal(approved(), 0);
  approveAccount(sql, "Ann1");
  claimAccount(sql, ann.id, "ann1");
  assert.equal(approved(), 1);
  for (const coach of ["Bob", "Ann", "Nobody"]) assert.throws(() => linkCoach(sql, ann.id, coach), /no coach/);
});

test("only an address that Access has checked says who is asking", async () => {
  const env = { DIRECTORY: directory().binding } as unknown as Parameters<typeof personOf>[1];
  const token = (claims: object) => ({ "cf-access-jwt-assertion": `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s` });
  const ask = async (access: ExecutionContext["access"], headers = {}) => (await personOf(new Request("https://x.test", { headers }), env, access))?.name ?? null;
  const broken = { aud: "app", getIdentity: async () => { throw new Error("down"); } } as unknown as ExecutionContext["access"];
  assert.equal(await ask(undefined, token({ email: "bob@example.com" })), null);
  assert.equal(await ask(signedIn().access), "Bob");
  assert.equal(await ask(signedIn("eve@example.com").access, token({ email: "bob@example.com" })), null);
  assert.equal(await ask(broken, token({ email: "bob@example.com", name: "Bób" })), "Bob");
  for (const headers of [{}, token({}), token({ email: 1 }), { "cf-access-jwt-assertion": "x" }]) assert.equal(await ask(broken, headers), null);
});
