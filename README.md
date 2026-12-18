<p align="center">
  <img src=".github/icon.svg" alt="DefeatGiveaways" width="128" height="128">
</p>

<h1 align="center">@bydefeat/defeat.giveaways</h1>

<p align="center">
  Giveaways for <a href="https://github.com/bydefeat/DefeatScript">DefeatScript</a>.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@bydefeat/defeat.giveaways"><img alt="npm version" src="https://img.shields.io/npm/v/%40bydefeat%2Fdefeat.giveaways?style=for-the-badge&labelColor=18181b&color=d814b8&logo=npm&label=npm"></a>
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/github/license/bydefeat/DefeatGiveaways?style=for-the-badge&labelColor=18181b&color=71717a"></a>
  <a href="https://discord.defeat.vn"><img alt="Discord" src="https://img.shields.io/badge/Discord-Join%20us-5865F2?style=for-the-badge&labelColor=18181b&logo=discord&logoColor=white"></a>
</p>

<p align="center">
  <a href="https://docs.defeat.vn/defeat-giveaways">Documentation</a> ·
  <a href="https://www.npmjs.com/package/@bydefeat/defeat.giveaways">npm</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

- One function posts a giveaway with an Enter button that shows the number of entries. Users click to enter and click again to leave, with a private confirmation.
- Optional requirements: a role, a minimum account age.
- Ends on time, even across restarts: the end time is kept in the client's store and scheduled again when the bot is ready.
- Fair draws with `crypto`, no user wins twice in a draw, and fewer entries than winners is fine.
- End early, reroll, cancel, and read entries, winners and data from scripts.
- `giveawayEnd` and `giveawayReroll` events with the winners, for your own announcements and rewards.
- Each server only sees its own giveaways in sandbox mode.
- No dependencies. Works on Bun, Node 22.13+ and Deno 2.

## Install

```sh
bun add @bydefeat/defeatscript @bydefeat/defeat.giveaways
```

## Quick start

```ts
import { DefeatClient } from "@bydefeat/defeatscript"
import { defeatDB } from "@bydefeat/defeat.db"
import { defeatGiveaways } from "@bydefeat/defeat.giveaways"

const client = new DefeatClient({
  token: process.env.TOKEN!,
  prefixes: ["!"],
  extensions: [defeatDB({ path: "data/bot.sqlite" }), defeatGiveaways()],
  commands: [
    {
      name: "giveaway",
      code: "$onlyIf[$hasPerms[$guildID;$authorID;ManageGuild];You need Manage Server.]$let[id;$startGiveaway[;$message[0];$message[1];$messageSlice[2]]]",
    },
    { name: "reroll", code: "$onlyIf[$hasPerms[$guildID;$authorID;ManageGuild];You need Manage Server.]$rerollGiveaway[$message[0]]" },
    { type: "giveawayEnd", code: "$log[$event.prize won by $event.winners]" },
  ],
})
await client.login()
```

`!giveaway 1d 2 Discord Nitro` posts a giveaway for 2 winners in the current channel, ending in a day. `$startGiveaway` returns the message ID, kept here with `$let` so the command sends nothing else.

Giveaways live in the client's store. Without a store such as [DefeatDB](https://github.com/bydefeat/DefeatDB) they are kept in memory and lost on restart.

## Options

| Option | Default | Meaning |
| --- | --- | --- |
| `announce` | `true` | When a giveaway ends or is rerolled, reply to it in its channel with the winners. Set `false` to announce from the `giveawayEnd` and `giveawayReroll` events yourself. |

## Functions

Arguments with `?` are optional. `messageID` is the giveaway message, returned by `$startGiveaway`. A list with no `sep` is a JSON array.

| Function | |
| --- | --- |
| `$startGiveaway[channelID;duration;winners;prize;...options]` | posts a giveaway and returns its message ID. An empty `channelID` is the current channel. `duration` is like `30m`, `1d12h` (1 second to 366 days), `winners` is 1 to 50, `prize` up to 256 characters. Options: `role=ID` (entrants need the role), `age=7d` (accounts older than this), `host=ID` (shown as the host, the command's user by default). |
| `$endGiveaway[messageID]` | ends it now and draws the winners |
| `$rerollGiveaway[messageID;count?]` | replaces `count` winners (all of them by default) with new ones drawn among entries that never won this giveaway; the other winners stay |
| `$cancelGiveaway[messageID]` | stops a running giveaway without winners and deletes it |
| `$giveawayEntries[messageID;sep?]` | the IDs of the users who entered |
| `$giveawayWinners[messageID;sep?]` | the IDs of the winners of the last draw |
| `$giveaways[sep?]` | the message IDs of the running giveaways in the server |
| `$giveawayData[messageID;property?]` | `message_id`, `guild_id`, `channel_id`, `prize`, `winners`, `winner_count`, `entries` (how many), `host_id`, `role_id`, `min_age` (ms), `started_at`, `ends_at`, `ended`; everything as JSON without `property` |

Requirements are checked when a user enters. A user who already entered can always leave. Ended giveaways are kept 30 days for rerolls.

## Events

| Event | When | `$event` |
| --- | --- | --- |
| `giveawayEnd` | a giveaway ended, on time or with `$endGiveaway` | the `$giveawayData` fields, with `winners` the winners' IDs |
| `giveawayReroll` | `$rerollGiveaway` drew new winners | the same, with `winners` all current winners and `new_winners` the ones just drawn |

The events run in the giveaway's channel, so their output is sent there.

## How it works

The giveaway is stored under `giveaway:<guild>:<message>` in the client's store (per server in sandbox mode), with its end time under `giveaways:<guild>:<message>`. When the bot is ready, every running giveaway is scheduled again, and those that should have ended while it was down end at once. The button's custom ID is `defeat.giveaway`. A click is acknowledged at once, then the entries count on the button is updated and a private follow-up message sent. A click that lands as the giveaway ends never leaves the button enabled.

## Development

```sh
bun test
bun run typecheck
bun run lint
bun run build && bun run smoke
```

## License

[LGPL-3.0-or-later](LICENSE): the GNU Lesser General Public License, version 3 or (at your option) any later version. It adds permissions to the GNU General Public License version 3, in [COPYING](COPYING).
