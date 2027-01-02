// The page of people: a player's chess accounts and coaches, a coach's players, and for
// the owner everyone who may come in. The directory decides what each person may do.

import type { Deed, Roster } from "./directory.ts";
import { document_, esc, homePath, map, messagePage, PAPER, SHORT } from "./paper.ts";
import { respond } from "./web.ts";

export interface Desk {
  email(): Promise<string | null>;
  roster(email: string): Promise<Roster | null>;
  change(email: string, deed: string, form: Record<string, string>): Promise<{ problem?: string; erase?: string } | null>;
  // Empties the library of someone who was removed, and then forgets the person.
  erase(library: string): Promise<void>;
}

const STYLE = `
form{display:flex;flex-wrap:wrap;gap:10px 14px;align-items:end}
label{display:flex;flex-direction:column;gap:4px;font-size:14px}label .link{flex:none;width:280px;max-width:100%;font-size:16px}
.tick{flex-direction:row;align-items:center;gap:10px;min-height:44px;font-size:16px;flex-basis:100%}.tick input{width:20px;height:20px;margin:0;flex:none;accent-color:#161616}
.line{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px 20px;border-top:1px solid #161616;padding:8px 0;min-height:44px}
.problem{border:1px solid #9E3B31;padding:12px 16px;color:#9E3B31;font-weight:600}
.person{border-top:1px solid #161616;padding:16px 0}p{max-width:40em}
`;

const hidden = (fields: Record<string, string>): string => Object.entries(fields).map(([name, value]) => `<input type="hidden" name="${name}" value="${esc(value)}">`).join("");
const form = (deed: Deed, fields: Record<string, string>, inside: string, button: string, label = button, dark = false): string =>
  `<form method="post" action="/people">${hidden({ do: deed, ...fields })}${inside}<button class="btn${dark ? " dark" : ""}" type="submit"${label === button ? "" : ` aria-label="${esc(label)}"`}>${button}</button></form>`;
const field = (name: string, label: string, more = ""): string => `<label>${label}<input class="link" name="${name}" required autocomplete="off" ${more}></label>`;
const tick = (name: string, label: string, more = ""): string => `<label class="tick"><input type="checkbox" name="${name}" value="yes" ${more}><span>${label}</span></label>`;
const USERNAME = 'maxlength="50" autocapitalize="none" spellcheck="false"';

function everyone({ people }: Roster): string {
  const entry = (p: NonNullable<Roster["people"]>[number]): string => {
    const gone = !p.emails.length && !p.owner;
    return `<div class="person stack g10"><div><h3 class="h21">${esc(p.name)}</h3><p class="small">${gone ? "Can no longer sign in, but the games are not deleted yet. Remove again to finish." : `${p.owner ? "Owner. " : ""}${p.coach ? "Coach. " : ""}${esc(p.emails.join(", "))}`}</p></div>
${map(p.accounts, (a) => (a.approved ? `<span>chess.com: ${esc(a.account)}</span>` : `<div class="line"><span>chess.com: <b>${esc(a.account)}</b> waits for your yes</span><span class="buttons">${form("person approve", { account: a.account }, "", "Approve", `Approve ${a.account}`, true)}${form("person refuse", { account: a.account }, "", "Refuse", `Refuse ${a.account}`)}</span></div>`))}
${gone ? "" : `<div class="buttons">${form("person coach", { name: p.name, ...(!p.coach && { coach: "yes" }) }, "", p.coach ? "No longer a coach" : "Make a coach", `${p.name}: ${p.coach ? "no longer a coach" : "make a coach"}`)}</div>`}
${p.owner ? "" : `<details><summary class="btn">Remove ${esc(p.name)}</summary><div class="stack g10"><p>This deletes the sign-in, the games, the analyses and the progress of ${esc(p.name)}. It cannot be undone.</p>${form("person remove", { name: p.name }, field("sure", `Type ${esc(p.name)} to confirm`), "Delete everything", `Delete everything of ${p.name}`)}</div></details>`}</div>`;
  };
  return `<section class="section stack g16"><h2 class="h26">Everyone</h2><div>${map(people!, entry)}</div>
<h3 class="h21">Add a person</h3><p>They also need to be on the email list of Cloudflare Access. This page does not change that list, and it sends no email.</p>
${form("person add", {}, `${field("name", "Name", 'maxlength="40"')}${field("email", "Email address", 'type="email" autocapitalize="none"')}${tick("coach", "This person is a coach")}${tick("consent", "This person is 18 or older, or a parent said yes", "required")}`, "Add this person", undefined, true)}</section>`;
}

export function peoplePage(r: Roster, problem = ""): string {
  const { me } = r;
  return document_(`${SHORT}, Accounts and coaches`, `<header><div class="masthead"><a href="/paper">${PAPER}</a></div><div class="dateline"><b>${esc(me.name)}</b><a href="/paper">Front page</a></div></header>
<main class="stack g26"><h1>Accounts and coaches</h1>${problem && `<p class="problem" role="alert">${esc(problem)}</p>`}
<section class="stack g14"><h2 class="h26">Your chess.com accounts</h2>
<div>${map(r.accounts, (a) => `<div class="line"><span><b>${esc(a.account)}</b>${a.approved ? "" : `, waits for ${esc(r.owner)} to approve it`}</span>${form("account drop", { account: a.account }, "", "Take off", `Take off ${a.account}`)}</div>`) || "<p>None yet.</p>"}</div>
${form("account add", {}, field("account", "chess.com username", USERNAME), "Add this account")}
<p class="small">Only add your own accounts. ${me.owner ? "" : `${esc(r.owner)} approves each one before its games are collected. `}If you take one off, its games are no longer collected, and agents no longer see them. Saved analyses stay.</p></section>
<section class="section stack g14"><h2 class="h26">Your coaches</h2>
<p>A coach can read your games, analyses, puzzles and progress, and can add analyses, puzzles and notes. A coach cannot change your progress or share anything. You can end this at any time.</p>
<div>${map(r.coaches, (name) => `<div class="line"><b>${esc(name)}</b>${form("coach end", { name }, "", "End", `End coaching by ${name}`)}</div>`)}</div>
${form("coach link", {}, field("name", "Name of the coach", 'maxlength="40"'), "Let this coach in")}
${me.owner ? "" : `<p class="small">${esc(r.owner)} runs this app. In the app, ${esc(r.owner)} sees your games only if you add them as your coach. Whoever runs the app could also open its database by hand.</p>`}</section>
${me.coach || r.players.length ? `<section class="section stack g14"><h2 class="h26">Players you coach</h2><div>${map(r.players, (name) => `<div class="line"><a class="semi tap" href="${esc(homePath(name, { own: false, players: [] }))}">${esc(name)}</a>${form("player leave", { name }, "", "Stop coaching", `Stop coaching ${name}`)}</div>`) || "<p>None yet. A player adds you on their own page, with your name as it is written above.</p>"}</div></section>` : ""}
${r.people ? everyone(r) : ""}</main>`, STYLE);
}

export async function people(request: Request, desk: Desk): Promise<Response> {
  const say = (status: number, title: string, text: string, headers?: Record<string, string>) => respond(request, status, () => messagePage(title, text), headers);
  try {
    const email = await desk.email();
    const mine = email ? await desk.roster(email) : null;
    if (!email || !mine) return say(403, "Sign in needed", "Only people that the owner has let in can open this page, after signing in with Cloudflare Access.");
    if (request.method === "GET" || request.method === "HEAD") return respond(request, 200, () => peoplePage(mine));
    if (request.method !== "POST") return say(405, "Not allowed", "This page cannot be used that way.", { allow: "GET, HEAD, POST" });
    // A browser names the site that a form is on, so other sites cannot send these.
    if (request.headers.get("origin") !== new URL(request.url).origin) return say(403, "Not allowed", "Use the buttons on the page.");
    const sent: Record<string, string> = {};
    for (const [name, value] of new URLSearchParams(await request.text())) sent[name] = value;
    const done = await desk.change(email, sent.do ?? "", sent);
    if (done?.erase) await desk.erase(done.erase);
    if (!done?.problem) return respond(request, 303, null, { location: "/people" });
    return respond(request, 400, () => peoplePage(mine, done.problem));
  } catch (err) {
    console.error(JSON.stringify({ message: "page of people failed", error: String(err) }));
    return say(500, "Something went wrong", "Try again in a minute.");
  }
}
