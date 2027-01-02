# Agentic Chess Kit (ACK)

A Cloudflare Worker that does two things with chess.com's public API:

- It collects your games by itself, and lets AI agents find and read them over [MCP](https://modelcontextprotocol.io).
- It passes the API through to any client that has your access key, with no user-agent filter.

It runs on Cloudflare's free plan. It is not affiliated with chess.com. The repository and the Worker keep their first name, `dude2copychess`, so that addresses do not change.

## Use it

Replace `YOUR-WORKER` with the address that Cloudflare gives you when you deploy.

Each request for games must have your access key in a header: `Authorization: Bearer KEY`. A plain browser link cannot send a header, so it does not work. The pages with your analyses work differently: see [Read your analyses](#read-your-analyses). The examples read the key from the file that you make in [Set up](#set-up).

    AUTH="Authorization: Bearer $(cat ~/.dude2copychess-key)"

Download every game of a player as one PGN file:

    curl -f -H "$AUTH" -o games.pgn https://YOUR-WORKER/pgn/USERNAME

Download a range of months:

    curl -f -H "$AUTH" -o games.pgn "https://YOUR-WORKER/pgn/USERNAME?from=2026-01&to=2026-12"

### Let AI agents read your games

The MCP server is at `https://YOUR-WORKER/mcp`. These tools only read:

| Tool | What it does |
| --- | --- |
| `find_games` | Lists games by account, date, opponent, result, color, opening, time class or rating |
| `get_games` | Gives the PGN of up to 10 games |
| `summarize_games` | Counts wins, losses and draws, in total or by opening, opponent, month and more |
| `get_analysis` | Gives up to 5 games with Stockfish's scores, marks and better lines |
| `find_mistakes` | Lists the moves that Stockfish marked, with the better line, or only those that make a fair puzzle |
| `summarize_mistakes` | Counts those moves by phase, kind, opening, time left and more |
| `collection_status` | Shows how many games are stored and analyzed, and when chess.com was last checked |

### Let AI agents analyze your games

A game analysis is a numbered report about a player's games, saved as a page. The tools call it an edition. Ask an agent that is connected to the MCP server to "analyze my last ten games". It needs games with [Stockfish analysis](#add-stockfish-analysis).

Without other instructions, an analysis covers the last ten games. They show what happened, but ten games cannot show a habit. To go deeper, ask for one of these:

- **A longer stretch**, such as the last three months: results, openings and rating.
- **Habits**, over at least 40 games: what you do again and again, with a test that guards against luck.
- **Old or new**: the same, compared with your older games.
- **One question**, such as how you do with Black against 1. e4. Nothing is saved.

The steps are a [skill](https://modelcontextprotocol.io/extensions/skills/overview) that the MCP server gives to apps that load skills from connectors. Other agents get the same text from the tool `edition_guide`. The text is in [`src/skill.ts`](src/skill.ts).

| Tool | What it does |
| --- | --- |
| `edition_guide` | Gives the choices and the steps |
| `edition_numbers` | Gives the results of the last ten games one by one, or of a period with its openings and ratings, and what happens after a clear lead |
| `explore_habits` | Looks for habits in one half of the games |
| `test_habits` | Tests them on the other half, and says which ones hold up |
| `save_edition` | Saves an analysis under the next number |
| `read_editions` | Lists the saved analyses, or gives one in full |
| `read_puzzles` | Gives the puzzles of the saved analyses, with their ideas, for a puzzle trainer |

Many patterns in a few hundred games are luck. So a habit is found in one half of the games and tested on the other. The split uses only the game's id. [`src/habits.ts`](src/habits.ts) has the rules.

`save_edition` is the only tool that writes. It adds an analysis, and no tool can change or delete one.

### Score your games with a checklist

If you ask yourself the same few questions before each move, an analysis can show which of them could have caught your mistakes. Give Claude your questions once, when you ask for a game analysis. They are saved with that analysis, and the next one uses them again. This works for analyses of up to 20 single games.

Your questions stay in your own Worker. None are in this repository. [`src/checklist.ts`](src/checklist.ts) has the rules for which mistakes count.

### Read your analyses

`https://YOUR-WORKER/paper` is the front page, in the style of a newspaper. It shows your latest analysis, and how many puzzles wait for you today. From there you reach every analysis and every puzzle. `save_edition` and `read_editions` give each analysis's own address. An analysis also has a button that saves its puzzles as a PGN file for [Chessable](https://www.chessable.com). A puzzle is one of your mistakes where a single move was clearly best. The analysis can also explain the idea behind it, and the file then has that after the answer. These pages open only after you [sign in with Cloudflare Access](#protect-the-page). The access key does not open them.

### Solve your puzzles

**Puzzles** shows every puzzle from your analyses, by idea or by analysis. The trainer plays your opponent's last move, and then it is your turn. Solve a puzzle on the first try and it stays away longer each time, from 1 day up to 6 months. Miss it and it comes back the same day.

Your progress is saved in the Worker, so your phone and your computer share it. Results that could not be sent wait in the browser until the next visit.

The browser files are in [`web/`](web). After a change there, run `npm run web`. The chess rules come from [chess.js](https://github.com/jhlywa/chess.js) by Jeff Hlywa, under its own license at the top of the file.

### Share an analysis

On the page of an analysis, **Make a share link** gives a secret address, `https://YOUR-WORKER/s/TOKEN`. Anyone with the link can read that one analysis without signing in, and nothing else.

A shared analysis shows your usernames, ratings and mistakes. It does not show your checklist. The link works until you press **Switch the link off**. A new link then has a new address, and the old one stays dead. No MCP tool can make or show a link.

### Connect an agent

An agent that can send a header uses your access key. Claude's custom connectors sign in instead: see [Sign in with Cloudflare](#sign-in-with-cloudflare).

The Worker looks for new games more often while you play:

- It waits a sixth of the time since your last game, but at least 5 minutes and at most 6 hours. Each account has its own pace.
- When an agent asks for games, the Worker looks for new ones first, unless it did so in the last minute.
- If a check fails, the Worker keeps what it has, tries again later, and tells the agent that games may be missing.

### Add Stockfish analysis

Stockfish needs more computing time than a Worker has, so it runs somewhere else, such as in a scheduled job. The Worker hands out the games and keeps the results:

- `GET /analysis?limit=20` gives the newest games that have no analysis yet, as `games`, and how many there are in total, as `waiting`. Each game is reserved for half an hour, so several jobs can run at once without doing the same work.
- `POST /analysis` stores the result of one game as JSON. [`src/analysis.ts`](src/analysis.ts) has the exact form. If a game cannot be analyzed, send its `account`, its `id` and a `problem`, and it is not handed out again.

This path has its own key, so that the job cannot use the rest of the Worker. Make a key and set it as the secret `ANALYSIS_KEY`. Without that secret, the path is closed.

The Worker can also start the job when games wait, and it starts nothing when every game is analyzed. The setting `RUNNER` in `wrangler.jsonc` says what it starts:

**`cloudflare`** is for machines in Cloudflare Containers. The Worker calls `start({ key, machines, minutes })` on a second Worker, which is bound as `STOCKFISH` and is not part of this repository. It asks for one machine for every 20 games, up to 10. If you have no such Worker, take the `services` line out of `wrangler.jsonc`, or the deploy fails.

**`github`** is for a GitHub Actions workflow named `analyze.yml` that can be started by hand and takes `minutes` as an input. It gets a short run for a new game, and a longer one every three hours while older games wait. GitHub's terms only allow jobs that have to do with the repository's own software. For this, set two secrets:

- `RUNNER_REPO` is the repository with the workflow, as `OWNER/NAME`.
- `RUNNER_TOKEN` is a fine-grained GitHub token for only that repository, with the permission **Actions: Read and write**.

Without analysis, everything else works as before.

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
- chess.com says that its data can be 12 hours old. Recent games usually show much sooner.
- Finished months are cached for a day.
- Cloudflare's free plan reads at most 5 million database rows a day, counted from midnight UTC. With 2,000 games, the regular checks use about 1.2 million of them, and an analysis far less than 100,000. If the limit is reached, the tools, the pages and the collecting stop until midnight UTC.

## Set up

Use Node 22.19 or later.

1. Install the packages and run the checks.

        npm install
        npm run build

2. Make an access key. This keeps it in a file that only you can read, and does not show it.

        (umask 077; openssl rand -hex 32 > ~/.dude2copychess-key)

3. Give the key to Cloudflare. If Wrangler asks to create the Worker, answer yes.

        npx wrangler secret put ACCESS_KEY < ~/.dude2copychess-key

4. Say who you are: your name and the email addresses that you sign in with, with commas between them, such as `Ann, ann@example.com`. Use the name that your saved analyses have, if there are any.

        npx wrangler secret put OWNER

5. Deploy. The deploy fails if `ACCESS_KEY` or `OWNER` is not set.

        npm run deploy

6. Give chess.com a way to reach you. `CONTACT` is an email address, and the Worker sends it to chess.com in the user agent, as chess.com asks.

        npx wrangler secret put CONTACT

7. Name the chess.com accounts to collect, with commas between them. The first collection starts within 5 minutes and can take half an hour.

        npx wrangler secret put CHESS_USERS

These are all secrets, so they are not in this repository. A deploy keeps them, so set them only once. Cloudflare never shows a secret again, so keep a copy of the access key as described in [Look after the key](#look-after-the-key).

If you connect the repository to Cloudflare, use `npm run build` as the build command, so that a change that fails a check never goes live.

If you have more than one Cloudflare account, set `CLOUDFLARE_ACCOUNT_ID` so that the commands use the right one.

### Sign in with Cloudflare

Claude's custom connectors sign in with OAuth. Cloudflare Access can do that for you:

1. In the Cloudflare dashboard, open **Zero Trust** and choose the free plan. Cloudflare asks for payment details, but the plan costs nothing.
2. Add a self-hosted Access application for the address of your Worker with the path `mcp`. Allow only your own email address.
3. In the application's advanced settings, turn on **Managed OAuth**, and allow the redirect address `https://claude.ai/api/mcp/auth_callback`.
4. In Claude, add a custom connector with the address `https://YOUR-WORKER/mcp`.

Access then guards `/mcp` in place of the key. The key still guards the games.

A person must pass two checks. Cloudflare Access checks their email address, and the Worker then looks it up in its own list of people, in [`src/directory.ts`](src/directory.ts). The owner comes from the secret `OWNER`, and adds the others on the page `/people`. Everyone uses that page to name their chess.com accounts and to choose their coaches. The owner approves each account before its games are collected.

To let someone in, do both: add them on `/people`, and allow their email address in the Access applications. Removing someone on `/people` deletes their games, analyses and progress. Take them off in Access too.

Each person has a library of their own: a separate database with only their games, analyses, puzzles and progress. The Worker opens one only after the list says that this person may. A coach can read the library of a player who is linked to them, and add analyses, notes and picked puzzles there under the coach's own name. A coach can try the player's puzzles, but the results are not kept. Only the player can solve puzzles for the record, share an analysis or switch a link off. The analysis job gives each player an equal turn. A new player starts with the newest 200 rapid games, and every later rapid game is added. Only the owner's games are analyzed if `RUNNER` is not `cloudflare`, because GitHub's terms do not allow its machines for the games of others. [`test/apart.test.ts`](test/apart.test.ts) tries every page, tool and link as each kind of person.

If you let Access guard the whole Worker, a scheduled job cannot sign in. Add an Access application for the path `analysis` with a **Bypass** policy for everyone. The Worker still refuses requests without the analysis key.

### Protect the page

`/paper` and `/people` need Cloudflare Access in front of them. Without Access, the Worker refuses everyone there.

1. In **Zero Trust**, add a self-hosted Access application for the address of your Worker with the paths `paper` and `people`. Allow only your own email address. If Access guards the whole Worker, this is already done.
2. If Access guards the whole Worker, people with a share link cannot sign in. Add an Access application for the path `s` with a **Bypass** policy for everyone. Do this for shared links only.

The Bypass is safe because the Worker checks the token itself. Under `/s/` it gives out only the analysis that a token belongs to. Everything else stays behind the sign-in or the key.

The chess pieces on the page are from Chess Merida by Armando Hernandez Marroquin. They are freeware, and not under the MIT license.

## Look after the key

The commands below are for a Mac. On another system, use its own clipboard commands in place of `pbcopy` and `pbpaste`.

**Keep a copy.** Save the key in a password manager, such as 1Password. This puts it on the clipboard without showing it:

    pbcopy < ~/.dude2copychess-key

Leave the key file where it is, because `sync.ts` and the `curl` examples read it. Do not put the key in a URL, a chat, an issue or this repository.

**Use another computer, or bring back a lost file.** Copy the key from your password manager, then run:

    (umask 077; pbpaste > ~/.dude2copychess-key)

**Replace a key that is lost or leaked.** Do steps 2 and 3 of [Set up](#set-up) again. You do not need to deploy. The old key then stops working, so save the new one in your password manager and on each computer that uses it.

A person with the key can use your Worker to read public chess.com data and can use up your request limits. They cannot change anything, and the key gives no access to your Cloudflare or chess.com account.
