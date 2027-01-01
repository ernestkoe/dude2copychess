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

- Use plain, short words. Write to the player as "you". Use no chess engine terms without saying what they mean.
- Lead with the one thing that costs the most points and that the player can change.
- Costs are points per 100 games, where a win is 1 and a draw is half. Use \`cost_to_print\`, and say "about".
- Say how sure you are. A habit that is clear in the older games too is firm. One that only just passed is a weaker sign.
- A reason that you found after the test is an explanation, not a tested result. Say so.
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
