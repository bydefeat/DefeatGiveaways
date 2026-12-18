import assert from "node:assert/strict"
import { Container, compile, DefeatClient, run } from "@bydefeat/defeatscript"
import { defeatGiveaways, definitions, draw, GIVEAWAY_EVENTS } from "../dist/index.js"

const ext = defeatGiveaways()
const client = new DefeatClient({ token: "t", extensions: [ext] })
await ext.setup(client)
const exec = (code) =>
  run(compile(code, client.registry), {
    data: {
      client,
      container: new Container(),
      message: { id: "m", channel_id: "c", guild_id: "g", author: { id: "u" } },
      args: [],
    },
  })

const names = new Set(client.registry.names())
for (const name of [
  "$startGiveaway",
  "$endGiveaway",
  "$rerollGiveaway",
  "$cancelGiveaway",
  "$giveawayEntries",
  "$giveawayWinners",
  "$giveaways",
  "$giveawayData",
])
  assert.ok(names.has(name), name)
assert.deepEqual(GIVEAWAY_EVENTS, ["giveawayEnd", "giveawayReroll"])
assert.equal(definitions().functions.length, 8)
assert.equal(new Set(draw(["a", "b", "c"], 3)).size, 3)
assert.equal(await exec("$giveaways[,]"), "")
await assert.rejects(exec("$giveawayData[1;prize]"), /no giveaway 1/)
ext.destroy(client)
console.log(`${"Deno" in globalThis ? `deno ${Deno.version.deno}` : `node ${process.version}`} smoke ok`)
