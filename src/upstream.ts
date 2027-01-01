// How this app calls chess.com's Published Data API.

export const UPSTREAM = "https://api.chess.com";
const APP = "Dude2CopyChess/1.0";
const DAY = 86400;

// These are optional, so they are declared here and not in wrangler.jsonc.
export interface AppEnv extends Env {
  CONTACT?: string;
  CHESS_USERS?: string;
  ANALYSIS_KEY?: string;
  RUNNER_REPO?: string;
  RUNNER_TOKEN?: string;
}

// True for a month that ended over two days ago, so its games no longer change.
// The two days cover chess.com's own refresh delay.
function isFinishedMonth(path: string): boolean {
  const m = path.match(/\/games\/(\d{4})\/(\d{2})(\/pgn)?$/);
  return m !== null && Date.now() > Date.UTC(Number(m[1]), Number(m[2]), 3);
}

// chess.com asks for contact details here, so it can reach the owner before it
// blocks the app. The address is the CONTACT secret, to keep it out of the code.
export function userAgent(env: AppEnv): string {
  return env.CONTACT ? `${APP} (contact: ${env.CONTACT})` : APP;
}

export function callUpstream(
  env: AppEnv,
  path: string,
  { method = "GET", headers = {} }: { method?: string; headers?: Record<string, string> } = {},
): Promise<Response> {
  return fetch(UPSTREAM + path, {
    method,
    headers: { ...headers, "user-agent": userAgent(env) },
    // chess.com lets its answers be cached for only 5 seconds, and it blocks for
    // about a minute after a burst of month requests. Keeping finished months for
    // a day avoids most of that. Errors are never cached.
    cf: {
      cacheEverything: true,
      cacheTtlByStatus: {
        ...(isFinishedMonth(path.split("?")[0]!) && { "200-299": DAY }),
        "400-599": -1,
      },
    },
  });
}
