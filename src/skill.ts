// How an agent makes a game analysis. It is served as a skill, for apps that load skills
// from a connector, and through the edition_guide tool for all others.

export const SKILL = `---
name: make-edition
description: Make a game analysis (an edition) of a chess player's recent games and save it as a page. It covers the last ten games, or goes deeper into older games to find habits and test them. Use when someone asks for a game analysis, an edition, a chess report, a player profile, or what to work on next.
---

# Make a game analysis

A game analysis is a dated, numbered report about one player. The tools call it an edition. A player is a person with one or more accounts. A saved analysis never changes. The next one gets the next number.

## Choose how far back to go

If the person does not say, take the last ten games. Do not ask first. When you are done, offer the deeper choices in plain words, and name the one that fits what you saw.

| Choice | What it covers | What it can tell | What it costs the person |
|---|---|---|---|
| Last ten games (the default) | The ten newest games | What happened in each game, and which moments decided them. It cannot show a habit. | The quickest, and a short read |
| A longer stretch | Any dates, such as three months | Results, openings and rating over time. It shows where points are won and lost, but not why. | Also quick |
| Habits | The last six months, or other dates with at least 40 games. 200 or more is better. | What the player does again and again, tested so that luck does not fool them | Slower, and a longer read |
| Old or new | Habits, and all older games to compare with | If a habit is new, or has been there for years | The slowest |
| One question | One opening, color, opponent or kind of mistake | A direct answer. Use \`summarize_games\`, \`summarize_mistakes\` and \`find_mistakes\`, and save nothing. | The quickest |

Reading many games uses up a daily limit of the server. One deep analysis uses only a small part of it, but call each tool once and do not repeat a search with slightly different dates.

## The last ten games

1. **Get the games.** Call \`edition_numbers\` without dates. It lists the ten games, with the biggest lead and the least time left in each. If the person wants another number, give \`last\`. If \`games_not_analyzed_yet\` is there, say how many games are missing, or wait.
2. **Read them all** with \`get_analysis\`, five at a time. Find positions for the reader with \`find_mistakes\` and \`puzzles: true\`, so that each has one clearly best move. If there are too few, leave \`puzzles\` out.
3. **Check the known habits.** Call \`read_editions\` without a number for the list, and read the newest one that has checks. If there is one, call \`test_habits\` one time with its \`habit\` names, on the last six months. Do not search for new habits. If there is none, or there are under 40 games in that time, leave out \`checks\`.
4. **Go through the checklist**, if \`edition_numbers\` gives one. See "The checklist" below.
5. **Explain the puzzles**, if \`edition_numbers\` gives \`puzzles_to_explain\`. See "The ideas behind the puzzles" below.
6. **Write what happened.** The lead is what these games had in common, or the moment that decided most points. Ten games are too few to show a habit, so never call something in them a habit, a trend or an improvement, and give no cost. Say in \`confidence\` that these are only ten games and that it may be luck. You may add what the last six months show, if \`test_habits\` gave \`printed\`. Use the kind \`note\` for briefs.
7. **Write one or two short sentences for each game** in \`games\`. Say what decided it.
8. **Save it** with \`save_edition\`, with \`games\` and without dates. If you have checks, put the dates of the six months in \`checks_period\`. Say in \`method\` which games it covers and that you did not look for new habits.
9. **Show it.** Give the person the result in your reply, and the address in \`page\`. Then offer the deeper choices.

For a longer stretch, do the same with dates, and leave out \`games\`.

## The checklist

Some players have a short list of questions that they ask before each move. An analysis of up to 20 single games then says which questions could have caught each mistake. \`edition_numbers\` gives the questions of the last analysis and \`mistakes_to_check\`. If a player gives you their questions for the first time, use those, and take the mistakes from \`find_mistakes\`. If there are no questions, leave out \`checklist\` and do not make any up.

1. **Copy the questions** as they are, so that the counts stay the same from one analysis to the next. Change them only if the player asks.
2. **Look at every mistake** in \`mistakes_to_check\`. Look at the position in \`fen\`, the opponent's last move in the game, and both lines.
3. **Give it each letter that could have caught it.** Follow \`counts\`. The player must have been able to see it by asking that one question at the board. Many mistakes get two letters. If no question fits, give none. That is a real answer too.
4. **Say what there was to see** in \`text\`, in one or two short sentences. Name the piece and the square. Check in \`fen\` that each thing you say is true.
5. **Do not compare letters that are close.** In ten games, 19 against 18 is no difference. Under 5 mistakes for a letter is too few to say anything about it.

These are counts of mistakes, not grades. A letter with few mistakes does not show that the player asks that question well.

## The ideas behind the puzzles

A puzzle is one of the player's mistakes where a single move was clearly best. The idea behind it matters more than the move, because it also works in other games. \`edition_numbers\` gives \`puzzles_to_explain\`, with the biggest mistakes first, and the \`ideas\` to choose from. Put your answers in \`puzzle_ideas\`. If there are many puzzles, explain the first ten.

1. **Read the puzzle.** Look at the position in \`fen\`, the opponent's move in \`last\`, the \`answer\`, and \`played_line\`, which shows what happens after the move that was played. Ask what the opponent threatens.
2. **Choose one idea**: the question that would have found the answer at the board. Use one from \`ideas\` if it fits, because puzzles are grouped by idea. Add one to \`new_ideas\` only if none fits. Its question must be useful in other games too.
3. **Say why the answer works here** in \`why\`, in 2 to 5 short, plain sentences. Name the pieces and squares. If it helps, say what went wrong with the move that was played.
4. **Check every claim** against the position and the lines. Claims such as "the only legal move", "nothing guards it" and "checkmate next" are easy to get wrong. Use a chess program if you have one. If you cannot show that something is true, leave it out.
5. **If no idea is clear, leave the puzzle out.** It is still saved, without an idea.

## Habits

The point is honesty: many patterns look real and are luck. So find habits in one half of the games, write your guesses down, and only then test them on the other half.

1. **Look at the last analysis with checks.** Call \`read_editions\` without a number for the list, then with the newest number. Note what was printed and what was on the watch list. Test these again.
2. **Choose the games.** Use one time class, normally rapid, and the period the person asks for. Without one, use the last six months. Call \`edition_numbers\` with those dates. Under 40 games, stop and say that there are too few. If \`games_not_analyzed_yet\` is there, say how many games are missing, or wait.
3. **Explore the first half.** Call \`explore_habits\`. It sees only half of the games. Choose at most 7 habits that the player could do something about, and that are not the same thing twice. Look for what is special about this player.
4. **Say your guesses before you test.** Tell the person the list, and whether each is a weakness or a strength. Add the habits from step 1. \`habit\` in the old edition's checks is the exact name. Where it is missing, find the name that fits the title in \`names\` from \`explore_habits\`. At most 12 in all.
5. **Test once.** Call \`test_habits\` one time with the full list. Give an older period to compare with, if there are older games. Do not add habits after you have seen the answer, and do not test again with other dates.
6. **Follow the verdicts.** \`printed\` held up. \`watching\` did not hold up clearly, but may be real. \`left out\` was luck, or has another explanation. If nothing is \`printed\`, the lead story says that nothing held up. Do not fill the space.
7. **Read two or three of the example games** with \`get_analysis\`, so that you describe what really happened. Find positions for the reader with \`find_mistakes\` and \`puzzles: true\`, so that each has one clearly best move. If there are too few, leave \`puzzles\` out.
8. **Write it** and call \`save_edition\` once. Explain the puzzles too, as in "The ideas behind the puzzles". Give each check its exact \`habit\` name. The tool adds the record, openings, ratings, positions and puzzles itself. The page offers the puzzles as a file for Chessable.
9. **Show it.** Give the person the edition in your reply, and the address in \`page\` that \`save_edition\` gave. There they can read it as a newspaper after signing in, and share it.

## Write it well

The reader plays chess for fun. They know nothing about statistics or chess engines. They should understand every sentence the first time they read it.

- Write to the player as "you". Use short, common words.
- Say first what happens in the games. Then give the number that shows it.
- Put one idea in a sentence. Use at most two numbers in a sentence, and say what each one counts.
- The headline says what the player does, or what happens to them, in everyday words. If it needs the story below to make sense, write it again. Use no wordplay and no image, such as "slips", "the gap opens" or "the price of haste".
- Say "you won 30 of 50 games" or "you got 64% of the points", not "you scored 64%".
- Explain a chess or engine term the first time. "Clearly ahead" is "ahead by 3 pawns or more". Never print \`z\`, "pattern", "sample", "like for like", "kept aside" or "hold up" in the edition. Call the two halves "the games we searched" and "the games used to check". Say "we checked this in your other games, and it was there too".
- Advice is one thing that the player can do at the board.
- Before you save, read each sentence alone. If a friend who plays chess would ask "what does that mean?", write it again. This goes for the notes, steps, checks and method too.

Some examples, for a made-up player:

| Hard to read | Plain |
|---|---|
| Haste has a price once the queens come off. | You play too fast after the queens are traded. |
| You score 38% in queenless middlegames at under 10 seconds a move, against 51% for opponents. The gap opens in rook endings. | The queens are traded, and you start to move quickly. This happened in 80 games. You lost 48 of them. When your opponents did the same, they lost only 35 of 80. |
| It held in the half kept aside, but not in older games. | We checked this in games we had not looked at yet, and it was there too. We did not see it in your older games, so it may be new. |
| Respect the transition. | When the queens are traded, stop for a minute. Look for the weakest pawn before you move. |

Say "usually" only if it happened in more than half of the games. Plain words must still be true.

Also:

- Lead with the one thing that costs the most points and that the player can change.
- Costs are points per 100 games, where a win is 1 and a draw is half. Use \`cost_to_print\`, and say "about".
- Say how sure you are. If a habit is clear in the older games too, say that you are sure. If it only just passed, use the kind \`weaker sign\` and say that it may be luck.
- If you found a reason after the test, say that it is your best guess and that you did not test it.
- Advice is a suggestion. It is not tested.
- Use only numbers that a tool gave you.

## What the numbers mean

- \`z\` says how far a result is from luck. 1.65 or more happens by luck about 1 time in 20. In \`test_habits\`, a positive \`z\` means that the guess was right.
- For a kind of move, \`you\` and \`compared_with\` are the chance to win given up per move, in percentage points, by the player and by the opponents in the same situation.
- For a kind of game, \`you\` is the score in percent, and \`compared_with\` is what the two ratings predict.
- For "clear leads given back", they are your score and the opponents' score after a lead of 3 pawns or more.
- For "losing on time", they are the number of games lost and won on time.
- \`z_like_for_like\` compares only moves from the same stage of the game and equally good positions.
- With k habits tested, the chance that at least one passes by luck is given as \`chance_of_a_lucky_pass\`. Print it in the edition.
`;
