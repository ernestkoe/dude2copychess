# Dude2CopyChess

A Cloudflare Worker that passes chess.com's public API through to any client. It has no user-agent filter. It is not affiliated with chess.com.

## Use it

Replace `YOUR-WORKER` with the address that Cloudflare gives you when you deploy.

Download every game of a player as one PGN file:

    curl -f -o games.pgn https://YOUR-WORKER/pgn/USERNAME

Download a range of months:

    curl -f -o games.pgn "https://YOUR-WORKER/pgn/USERNAME?from=2026-01&to=2026-12"

### Download only new games

`sync/sync.ts` compares chess.com with the PGN files on your computer and downloads only the games you do not have. It needs Node 22.19 or later and no packages.

    node sync/sync.ts --server https://YOUR-WORKER USERNAME OTHER-USERNAME

- Each account has its own folder: `games/USERNAME/`. To use another place than `games`, add `--dir`.
- Each run that finds new games writes them to one new PGN file. The script never changes or deletes your PGN files.
- Your files are the record. If you delete a file, its games are downloaded again.
- If you already have PGN files from this Worker, put them in the account's folder before the first run. Their games are then not downloaded again. A game counts only if its `Link` tag is the one that the chess.com API gives.
- If something fails, the script tells you which month, keeps the rest, and exits with an error. Run the same command again to get what is missing.

### The chess.com API

Any path under `/pub/` works as it does on `api.chess.com`. There are two changes: links in the archive list point to this Worker, and PGN is sent as plain text so that AI tools can read it.

## Limits

- One `/pgn/` request covers at most 40 months that contain games. For more, the error lists the links to fetch, one at a time.
- chess.com blocks for about a minute after a burst of month requests. The Worker then answers 429. Wait a minute and try again.
- New games can take up to 12 hours to show, because chess.com refreshes its API that often.
- Finished months are cached for a day.

## Test and deploy

Use Node 22.19 or later.

    npm install
    npm run build
    npm run deploy
    npx wrangler secret put CONTACT

`npm run build` checks the types and runs the tests. Use it as the build command if you connect the repository to Cloudflare, so that a change that fails a check never goes live.

`CONTACT` is an email address. The Worker sends it to chess.com in the user agent, as chess.com asks. It is a secret, so it is not in this repository. A deploy keeps it, so set it only once.

If you have more than one Cloudflare account, set `CLOUDFLARE_ACCOUNT_ID` so the deploy goes to the right one.
