// Downloads only the chess.com games that are not on this computer yet.
//
//   node sync/sync.ts --server https://YOUR-WORKER USERNAME [USERNAME ...]
//
// The PGN files are the record of what was downloaded. Each account has its own
// folder, and the script never changes or deletes a file that holds games.

import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

const KEY_FILE = join(homedir(), ".dude2copychess-key");
const MAX_TRIES = 4;
// The months that are complete, each with the IDs of its games. This only saves
// requests: a month is skipped only while all of its games are still in the files.
const STATE_FILE = ".finished-months.json";

type State = Record<string, string[]>;
type Game = { id: string | undefined; complete: boolean; pgn: string };

export interface Options {
  server: string;
  key: string;
  users: string[];
  dir: string;
  log?: (line: string) => void;
  sleep?: (ms: number) => Promise<unknown>;
}

export interface Result {
  user: string;
  added: number;
  file?: string;
  problems: string[];
}

// Every further request would fail the same way, so the run ends.
class StopRun extends Error {}

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

// The Link tag holds chess.com's own ID for the game. A game without its result
// at the end was cut off.
function parseGames(text: string): Game[] {
  return text.split(/^(?=\[Event ")/m).filter((part) => part.includes('[Event "')).map((part) => ({
    id: part.match(/^\[Link "([^"]+)"/m)?.[1],
    complete: /(1-0|0-1|1\/2-1\/2|\*)\s*$/.test(part),
    pgn: part.trim(),
  }));
}

async function readLocal(folder: string): Promise<{ have: Set<string>; state: State }> {
  const have = new Set<string>();
  let names: string[] = [];
  try {
    names = await readdir(folder);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  for (const name of names.filter((n) => n.toLowerCase().endsWith(".pgn"))) {
    for (const game of parseGames(await readFile(join(folder, name), "utf8"))) {
      if (game.id && game.complete) have.add(game.id);
    }
  }
  const state: State = {};
  try {
    const saved: unknown = JSON.parse(await readFile(join(folder, STATE_FILE), "utf8"));
    for (const [month, ids] of Object.entries(saved ?? {})) {
      if (Array.isArray(ids) && ids.length > 0) state[month] = ids;
    }
  } catch {
    // Missing or damaged: every month is checked again, which is safe.
  }
  return { have, state };
}

// Write under another name first, so a stopped run never leaves half a file that
// looks like a whole one.
async function writeWhole(path: string, content: string): Promise<void> {
  const temp = `${path}.${process.pid}.tmp`;
  await writeFile(temp, content, { flush: true });
  await rename(temp, path);
}

async function get(url: string, { key, log, sleep }: Required<Options>): Promise<{ body: string; at: number }> {
  for (let tries = 1; ; tries++) {
    let problem: string;
    let limited = false;
    let wait = 5;
    try {
      const res = await fetch(url, {
        headers: { authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(60_000),
      });
      const body = await res.text();
      // The server's clock decides when a month is over. This one may be wrong.
      if (res.ok) return { body, at: Date.parse(res.headers.get("date") ?? "") || Date.now() };
      if (res.status === 401) throw new StopRun("the server refused the access key");
      problem = `the server answered ${res.status}`;
      limited = res.status === 429;
      if (!limited && res.status < 500) throw new Error(problem);
      if (limited) wait = Math.min(Number(res.headers.get("retry-after")) || 60, 120);
    } catch (err) {
      if (err instanceof StopRun) throw err;
      if (err instanceof Error && err.message.startsWith("the server answered")) throw err;
      problem = `could not reach the server (${message(err)})`;
    }
    if (tries === MAX_TRIES) throw limited ? new StopRun("chess.com is limiting requests") : new Error(problem);
    if (limited) log(`  chess.com is limiting requests. Waiting ${wait} s.`);
    await sleep(wait * 1000);
  }
}

// chess.com can be 12 hours late, and the Worker can keep a month from the 3rd of
// the next month for a day. From the 5th, no late game can be missing.
function isFinal(month: string, at: number): boolean {
  const [year, number] = month.split("-").map(Number);
  return at > Date.UTC(year!, number!, 5);
}

async function syncUser(user: string, options: Required<Options>): Promise<Result & { stop: boolean }> {
  const { server, dir, log } = options;
  const folder = join(dir, user);
  const { have, state } = await readLocal(folder);
  const problems: string[] = [];
  const fresh: string[] = [];
  let stop = false;
  let stateChanged = false;

  let months: string[] = [];
  try {
    const { body } = await get(`${server}/pub/player/${user}/games/archives`, options);
    months = (JSON.parse(body) as { archives: string[] }).archives.map((link) => {
      const m = link.match(/\/games\/(\d{4})\/(\d{2})$/);
      if (!m) throw new Error("the list of months is not in the expected form");
      return `${m[1]}-${m[2]}`;
    });
  } catch (err) {
    problems.push(`list of months: ${message(err)}`);
    stop = err instanceof StopRun;
  }

  const wanted = months.filter((month) => !state[month]?.every((id) => have.has(id)));
  if (wanted.length > 0) log(`${user}: checking ${wanted.length} of ${months.length} months.`);
  for (const month of wanted) {
    try {
      const { body, at } = await get(`${server}/pub/player/${user}/games/${month.replace("-", "/")}/pgn`, options);
      const games = parseGames(body);
      if (body.trim() && !body.trimStart().startsWith('[Event "')) throw new Error("the answer is not PGN");
      if (games.some((game) => !game.id || !game.complete)) throw new Error("a game is cut off or has no link");
      for (const { id, pgn } of games) {
        if (have.has(id!)) continue;
        have.add(id!);
        fresh.push(pgn);
      }
      // chess.com lists some months that have no games. Those are checked each time,
      // because an empty answer proves too little to skip the month for good.
      if (games.length > 0 && isFinal(month, at)) {
        state[month] = games.map((game) => game.id!);
        stateChanged = true;
      }
    } catch (err) {
      problems.push(`${month}: ${message(err)}`);
      if (err instanceof StopRun) {
        stop = true;
        break;
      }
    }
  }

  // Games first, then the list of finished months, so the list never runs ahead.
  let file: string | undefined;
  if (fresh.length > 0) {
    await mkdir(folder, { recursive: true });
    file = join(folder, `${user}_${new Date().toISOString().replace(/[-:.]/g, "")}.pgn`);
    await writeWhole(file, fresh.join("\n\n") + "\n");
  }
  if (stateChanged) {
    await mkdir(folder, { recursive: true });
    await writeWhole(join(folder, STATE_FILE), JSON.stringify(state) + "\n");
  }

  if (file) log(`${user}: ${fresh.length} new games in ${file}`);
  else if (problems.length === 0) log(`${user}: no new games.`);
  for (const problem of problems) log(`${user}: PROBLEM, ${problem}`);
  return { user, added: fresh.length, ...(file && { file }), problems, stop };
}

export async function sync(input: Options): Promise<Result[]> {
  const options: Required<Options> = {
    log: console.log,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    ...input,
    server: input.server.replace(/\/+$/, ""),
  };
  // The key must not cross the network in plain text.
  const { protocol, hostname } = new URL(options.server);
  if (protocol !== "https:" && !["localhost", "127.0.0.1"].includes(hostname)) {
    throw new Error("The server address must start with https://");
  }
  // chess.com ignores case in names, so one account must not get two folders.
  const users = [...new Set(input.users.map((user) => user.toLowerCase()))];
  for (const user of users) {
    if (!/^[a-z0-9_-]+$/.test(user)) throw new Error(`"${user}" is not a chess.com username.`);
  }
  const results: Result[] = [];
  let stopped = false;
  for (const user of users) {
    if (stopped) {
      options.log(`${user}: PROBLEM, not checked, because the run stopped early`);
      results.push({ user, added: 0, problems: ["not checked"] });
      continue;
    }
    try {
      const { stop, ...result } = await syncUser(user, options);
      stopped = stop;
      results.push(result);
    } catch (err) {
      options.log(`${user}: PROBLEM, ${message(err)}`);
      results.push({ user, added: 0, problems: [message(err)] });
    }
  }
  return results;
}

const USAGE = `Usage: node sync/sync.ts --server https://YOUR-WORKER [--dir games] USERNAME [USERNAME ...]
You can set DUDE2COPYCHESS_SERVER instead of --server.
The access key is read from ${KEY_FILE}, or from DUDE2COPYCHESS_KEY.`;

async function readKey(): Promise<string> {
  const key = process.env.DUDE2COPYCHESS_KEY ?? await readFile(KEY_FILE, "utf8").catch(() => "");
  if (!key.trim()) throw new Error(`No access key. Put it in ${KEY_FILE}, or set DUDE2COPYCHESS_KEY.`);
  return key.trim();
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { server: { type: "string" }, dir: { type: "string", default: "games" } },
  });
  const server = values.server ?? process.env.DUDE2COPYCHESS_SERVER;
  if (!server || positionals.length === 0) throw new Error(USAGE);
  const results = await sync({ server, key: await readKey(), users: positionals, dir: values.dir });
  if (results.some((result) => result.problems.length > 0)) {
    console.log("Some games may be missing. Run the same command again; nothing is downloaded twice.");
    process.exitCode = 1;
  }
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(message(err));
    process.exitCode = 1;
  });
}
