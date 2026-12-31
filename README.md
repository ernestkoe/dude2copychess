# Dude2CopyChess

A Cloudflare Worker that passes chess.com's public API through to any client that has your access key. It has no user-agent filter. It is not affiliated with chess.com.

## Use it

Replace `YOUR-WORKER` with the address that Cloudflare gives you when you deploy.

Each request must have your access key in a header: `Authorization: Bearer KEY`. A plain browser link cannot send a header, so it does not work. The examples read the key from the file that you make in [Set up](#set-up).

    AUTH="Authorization: Bearer $(cat ~/.dude2copychess-key)"

Download every game of a player as one PGN file:

    curl -f -H "$AUTH" -o games.pgn https://YOUR-WORKER/pgn/USERNAME

Download a range of months:

    curl -f -H "$AUTH" -o games.pgn "https://YOUR-WORKER/pgn/USERNAME?from=2026-01&to=2026-12"

### Download only new games

`sync/sync.ts` compares chess.com with the PGN files on your computer and downloads only the games you do not have. It needs Node 22.19 or later and no packages. It reads the access key from `~/.dude2copychess-key`, or from `DUDE2COPYCHESS_KEY` if that is set.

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

## Set up

Use Node 22.19 or later.

1. Install the packages and run the checks.

        npm install
        npm run build

2. Make an access key. This keeps it in a file that only you can read, and does not show it.

        (umask 077; openssl rand -hex 32 > ~/.dude2copychess-key)

3. Give the key to Cloudflare. If Wrangler asks to create the Worker, answer yes.

        npx wrangler secret put ACCESS_KEY < ~/.dude2copychess-key

4. Deploy. The deploy fails if `ACCESS_KEY` is not set.

        npm run deploy

5. Give chess.com a way to reach you. `CONTACT` is an email address, and the Worker sends it to chess.com in the user agent, as chess.com asks.

        npx wrangler secret put CONTACT

Both are secrets, so they are not in this repository. A deploy keeps them, so set them only once. Cloudflare never shows a secret again, so keep a copy of the access key as described in [Look after the key](#look-after-the-key).

If you connect the repository to Cloudflare, use `npm run build` as the build command, so that a change that fails a check never goes live.

If you have more than one Cloudflare account, set `CLOUDFLARE_ACCOUNT_ID` so that the commands use the right one.

## Look after the key

The commands below are for a Mac. On another system, use its own clipboard commands in place of `pbcopy` and `pbpaste`.

**Keep a copy.** Save the key in a password manager, such as 1Password. This puts it on the clipboard without showing it:

    pbcopy < ~/.dude2copychess-key

Leave the key file where it is, because `sync.ts` and the `curl` examples read it. Do not put the key in a URL, a chat, an issue or this repository.

**Use another computer, or bring back a lost file.** Copy the key from your password manager, then run:

    (umask 077; pbpaste > ~/.dude2copychess-key)

**Replace a key that is lost or leaked.** Do steps 2 and 3 of [Set up](#set-up) again. You do not need to deploy. The old key then stops working, so save the new one in your password manager and on each computer that uses it.

A person with the key can use your Worker to read public chess.com data and can use up your request limits. They cannot change anything, and the key gives no access to your Cloudflare or chess.com account.
