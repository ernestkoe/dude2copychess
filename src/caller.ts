// What the Worker tells a library with each request: whose library it is, and who asks.
// The Worker has checked it with the directory. A library believes it, and nothing else.

export interface Caller {
  player: string; // whose games this library holds
  accounts: string[]; // the chess.com accounts to collect for it
  own: boolean; // the player asks, and not a coach
  by: string; // the name of who asks
  players: string[]; // all that this person may open, with themselves first
  newest: number | null; // analyze only this many of the newest rapid games; null for all games
  token?: string; // for a new share link
}

// GitHub's terms allow its machines only for work on the repository's own software. So the
// games of other players are analyzed only where the machines are Cloudflare's.
export const analyzesEveryone = (env: object): boolean => "RUNNER" in env && env.RUNNER === "cloudflare";

const HEADER = "x-ack-caller";

// Replaces whatever the request brought along under this name.
export function withCaller(request: Request, caller: Caller): Request {
  const headers = new Headers(request.headers);
  // A header holds no accents, and a name can.
  headers.set(HEADER, encodeURIComponent(JSON.stringify(caller)));
  return new Request(request, { headers });
}

export function callerOf(request: Request): Caller {
  const sent = request.headers.get(HEADER);
  if (!sent) throw new Error("This request does not say whose library it is for.");
  return JSON.parse(decodeURIComponent(sent)) as Caller;
}
