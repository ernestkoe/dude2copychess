// How an agent makes an edition. It is served as a skill, for apps that load skills
// from a connector, and through the edition_guide tool for all others.

export const SKILL = `---
name: make-edition
description: Make a new edition of a chess player's paper, a saved report on their recent games that finds habits, tests them on games kept aside, and prints only what holds up. Use when someone asks for an edition, a chess report, a player profile, or what to work on next.
---

# Make an edition

An edition is a dated, numbered report about one player. A player is a person with one or more accounts. A saved edition never changes. The next one gets the next number.

The point is honesty: many patterns look real and are luck. So find habits in one half of the games, write your guesses down, and only then test them on the other half.

## Steps

1. **Look at the last edition.** Call \`read_editions\` without a number for the list, then with the newest number. Note what was printed and what was on the watch list. Test these again.
2. **Choose the games.** Use one time class, normally rapid, and the period the person asks for. Without one, use the last six months. Call \`edition_numbers\`. Under 40 games, stop and say that there are too few. If \`games_not_analyzed_yet\` is there, say how many games are missing, or wait.
3. **Explore the first half.** Call \`explore_habits\`. It sees only half of the games. Choose at most 7 habits that the player could do something about, and that are not the same thing twice. Look for what is special about this player.
4. **Say your guesses before you test.** Tell the person the list, and whether each is a weakness or a strength. Add the habits from step 1. \`habit\` in the old edition's checks is the exact name. Where it is missing, find the name that fits the title in \`names\` from \`explore_habits\`. At most 12 in all.
5. **Test once.** Call \`test_habits\` one time with the full list. Give an older period to compare with, if there are older games. Do not add habits after you have seen the answer, and do not test again with other dates.
6. **Follow the verdicts.** \`printed\` held up. \`watching\` did not hold up clearly, but may be real. \`left out\` was luck, or has another explanation. If nothing is \`printed\`, the lead story says that nothing held up. Do not fill the space.
7. **Read two or three of the example games** with \`get_analysis\`, so that you describe what really happened. Find positions for the reader with \`find_mistakes\`.
8. **Write it** and call \`save_edition\` once. Give each check its exact \`habit\` name. The tool adds the record, openings, ratings and positions itself.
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
