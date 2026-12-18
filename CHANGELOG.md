# Changelog

## 1.0.0

First stable release. Needs `@bydefeat/defeatscript` 1.6.0 or later (a peer dependency).

- `$startGiveaway[channelID;duration;winners;prize;...options]` posts a giveaway with an Enter button that shows the number of entries, and returns its message ID. Options: `role=ID`, `age=7d` and `host=ID`.
- Clicking the button enters, clicking again leaves, with a private confirmation. The click is acknowledged at once, so a slow store never times it out, and a click that lands as the giveaway ends never leaves the button enabled. The role and account age requirements are checked when entering.
- Giveaways end on time, even across restarts: the end time is kept in the client's store and scheduled again on `READY`, and a giveaway that should have ended while the bot was down ends at once.
- Winners are drawn with `crypto.randomInt`, without duplicates, and a giveaway with fewer entries than winners gives every entrant a win.
- `$rerollGiveaway[messageID;count?]` replaces `count` winners, all by default, and keeps the others. Nobody who already won the giveaway is drawn again, across every reroll.
- `$endGiveaway`, `$rerollGiveaway`, `$cancelGiveaway`, `$giveawayEntries`, `$giveawayWinners`, `$giveaways` and `$giveawayData`.
- The `giveawayEnd` and `giveawayReroll` events, with the winners (and `new_winners` on a reroll), run in the giveaway's channel. The `announce` option (on by default) replies to the giveaway with the winners.
- In sandbox mode each server only reads and changes its own giveaways, kept in its own part of the store.
