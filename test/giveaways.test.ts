import { afterEach, describe, expect, test } from "bun:test"
import { arg, Container, compile, DefeatClient, defineFunction, memoryStore, type Store } from "@bydefeat/defeatscript"
import { BUTTON_ID, defeatGiveaways, draw, GIVEAWAY_EVENTS, type Giveaway, type GiveawaysOptions } from "@/index"

const G1 = "800000000000000001"
const G2 = "800000000000000002"
const C1 = "810000000000000001"
const C2 = "810000000000000002"
const HOST = "175928847299117063"
const OLD = "175928847299117064"
const NEW = `${(BigInt(Date.now() - 86_400_000 - 1_420_070_400_000) << 22n) + 5n}`
const ROLE = "820000000000000001"

const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c()
})

const until = async (cond: () => unknown, ms = 4000) => {
  const end = Date.now() + ms
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out waiting")
    await Bun.sleep(5)
  }
}

interface Call {
  method: string
  path: string
  body: Record<string, unknown> & { content?: string; embeds?: { description?: string; title?: string }[] }
}

const fakeDiscord = () => {
  const calls: Call[] = []
  const gate: { hold?: Promise<unknown>; held?: boolean } = {}
  let n = 0
  const channels: Record<string, string> = { [C1]: G1, [C2]: G2 }
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url)
      const path = url.pathname.slice(4)
      const text = await req.text()
      if (req.method === "PATCH" && path.endsWith("/messages/@original") && gate.hold) {
        gate.held = true
        await gate.hold
      }
      calls.push({ method: req.method, path, body: text ? JSON.parse(text) : {} })
      const channel = /^\/channels\/(\d+)$/.exec(path)?.[1]
      if (channel && req.method === "GET") {
        const guild = channels[channel]
        return guild
          ? Response.json({ id: channel, type: 0, guild_id: guild })
          : Response.json({ message: "Unknown Channel", code: 10003 }, { status: 404 })
      }
      if (/^\/channels\/\d+\/messages$/.test(path) && req.method === "POST")
        return Response.json({ id: `9000000000000000${String(++n).padStart(2, "0")}`, channel_id: path.split("/")[2] })
      if (req.method === "PATCH" || path.startsWith("/interactions/")) return new Response(null, { status: 204 })
      if (path.startsWith("/webhooks/")) return Response.json({ id: "1" })
      return Response.json({ message: "Unknown route" }, { status: 404 })
    },
  })
  return { api: `http://localhost:${server.port}/api`, calls, gate, stop: () => server.stop(true) }
}

const setup = async (
  options: GiveawaysOptions = {},
  extra: { sandbox?: boolean; store?: Store; fake?: ReturnType<typeof fakeDiscord> } = {},
) => {
  const fake = extra.fake ?? fakeDiscord()
  if (!extra.fake) cleanups.push(fake.stop)
  const events: string[] = []
  const errors: unknown[] = []
  const ext = defeatGiveaways(options)
  const client = new DefeatClient({
    token: "t",
    api: fake.api,
    extensions: [ext],
    store: extra.store,
    sandbox: extra.sandbox,
    onError: (e) => errors.push(e),
    functions: [
      defineFunction({
        name: "$record",
        args: [arg.string()],
        run: (_ctx, s) => {
          events.push(s)
        },
      }),
    ],
    commands: [
      { type: "giveawayEnd", code: "$record[end $event.message_id $event.prize $event.winners]" },
      { type: "giveawayReroll", code: "$record[reroll $event.message_id $event.winners]" },
    ],
  })
  await ext.setup?.(client)
  cleanups.push(() => ext.destroy(client))
  const exec = async (code: string, guild = G1, channel = C1, author = HOST) => {
    const data = {
      client,
      container: new Container(),
      message: { id: "700000000000000001", channel_id: channel, guild_id: guild, author: { id: author } },
      args: [],
    }
    const before = errors.length
    const out = await client.runScript(compile(code, client.registry, client.compileOptions), data)
    const failed = errors.slice(before)
    if (failed.length) throw failed[0]
    return out ?? ""
  }
  const dispatch = (event: string, data: unknown) => {
    for (const l of client.listeners) l(event, data, 0)
  }
  let clicks = 0
  const click = async (message: string, user: string, roles: string[] = [], guild = G1) => {
    const token = `tok${++clicks}`
    dispatch("INTERACTION_CREATE", {
      id: `95000000000000000${clicks}`,
      application_id: "900",
      type: 3,
      token,
      guild_id: guild,
      channel_id: C1,
      member: { user: { id: user }, roles },
      message: { id: message },
      data: { custom_id: BUTTON_ID, component_type: 2 },
    })
    const reply = () => fake.calls.find((c) => c.method === "POST" && c.path === `/webhooks/900/${token}`)
    await until(reply)
    const replies = fake.calls.filter((c) => c.path.includes(token))
    expect(replies[0]?.body).toEqual({ type: 6 })
    return {
      text: String(reply()?.body.content),
      update: replies.find((c) => c.method === "PATCH" && c.path.endsWith("/messages/@original"))?.body,
    }
  }
  const posts = () => fake.calls.filter((c) => c.method === "POST" && /^\/channels\/\d+\/messages$/.test(c.path))
  const edits = (id: string) => fake.calls.filter((c) => c.method === "PATCH" && c.path.endsWith(`/messages/${id}`))
  const read = (id: string, guild = G1) => ext.giveaways.read(guild, id) as Promise<Giveaway>
  return { fake, ext, client, events, errors, exec, dispatch, click, posts, edits, read }
}

describe("draw", () => {
  test("picks distinct winners, never more than the entries", () => {
    for (let i = 0; i < 200; i++) {
      const picked = draw(["a", "b", "c", "d", "a"], 3)
      expect(picked.length).toBe(3)
      expect(new Set(picked).size).toBe(3)
    }
    expect(draw(["a", "b"], 5).sort()).toEqual(["a", "b"])
    expect(draw([], 3)).toEqual([])
    expect(draw(["a", "b", "c"], 3, ["a", "b"])).toEqual(["c"])
  })

  test("every entry can win", () => {
    const seen = new Map<string, number>()
    for (let i = 0; i < 3000; i++) {
      const [w = ""] = draw(["a", "b", "c"], 1)
      seen.set(w, (seen.get(w) ?? 0) + 1)
    }
    for (const id of ["a", "b", "c"]) expect(seen.get(id) ?? 0).toBeGreaterThan(800)
  })
})

describe("giveaways", () => {
  test("lists its functions and events", async () => {
    const t = await setup()
    const names = new Set(t.client.registry.names())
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
      expect(names.has(name)).toBe(true)
    expect(GIVEAWAY_EVENTS).toEqual(["giveawayEnd", "giveawayReroll"])
  })

  test("starts a giveaway with an Enter button and stores it", async () => {
    const t = await setup()
    const id = await t.exec("$startGiveaway[;1h;2;Nitro]")
    const post = t.posts()[0]
    expect(post?.path).toBe(`/channels/${C1}/messages`)
    expect(post?.body.embeds?.[0]?.title).toBe("Nitro")
    expect(post?.body.embeds?.[0]?.description).toContain("Winners: 2")
    expect(post?.body.embeds?.[0]?.description).toContain(`Hosted by <@${HOST}>`)
    expect(JSON.stringify(post?.body.components)).toContain(`"custom_id":"${BUTTON_ID}"`)
    const g = await t.read(id)
    expect(g).toMatchObject({ id, guild: G1, channel: C1, prize: "Nitro", winners: 2, host: HOST, ended: false })
    expect(g.endsAt - Date.now()).toBeGreaterThan(3_590_000)
    expect(await t.exec(`$giveaways[,]`)).toBe(id)
    expect(await t.exec(`$giveawayData[${id};prize]`)).toBe("Nitro")
    expect(await t.exec(`$giveawayData[${id};winner_count]`)).toBe("2")
    expect(await t.exec(`$giveawayData[${id};ended]`)).toBe("false")
  })

  test("checks its arguments", async () => {
    const t = await setup()
    await expect(t.exec("$startGiveaway[;soon;1;Nitro]")).rejects.toThrow(/Invalid duration/)
    await expect(t.exec("$startGiveaway[;500;1;Nitro]")).rejects.toThrow(/1 second to 366 days/)
    await expect(t.exec("$startGiveaway[;1h;0;Nitro]")).rejects.toThrow(/1 to 50/)
    await expect(t.exec("$startGiveaway[;1h;1; ]")).rejects.toThrow(/prize/)
    await expect(t.exec("$startGiveaway[;1h;1;Nitro;color=red]")).rejects.toThrow(/unknown option/)
    await expect(t.exec("$startGiveaway[;1h;1;Nitro;role=abc]")).rejects.toThrow(/not a role ID/)
    await expect(t.exec("$endGiveaway[123]")).rejects.toThrow(/no giveaway 123/)
    await expect(t.exec("$giveawayData[123;prize]")).rejects.toThrow(/no giveaway/)
    const id = await t.exec("$startGiveaway[;1h;1;Nitro]")
    await expect(t.exec(`$giveawayData[${id};nope]`)).rejects.toThrow(/unknown property/)
    await expect(t.exec(`$rerollGiveaway[${id}]`)).rejects.toThrow(/has not ended/)
    expect(t.posts().length).toBe(1)
  })

  test("clicking enters and clicking again leaves", async () => {
    const t = await setup()
    const id = await t.exec("$startGiveaway[;1h;1;Nitro]")
    const first = await t.click(id, OLD)
    expect(first.text).toBe("You entered the giveaway for **Nitro**.")
    expect(JSON.stringify(first.update)).toContain('"label":"1"')
    await t.click(id, NEW)
    expect(await t.exec(`$giveawayEntries[${id};,]`)).toBe(`${OLD},${NEW}`)
    expect(await t.exec(`$giveawayData[${id};entries]`)).toBe("2")
    const leave = await t.click(id, OLD)
    expect(leave.text).toBe("You left the giveaway.")
    expect(JSON.stringify(leave.update)).toContain('"label":"1"')
    expect(await t.exec(`$giveawayEntries[${id}]`)).toBe(`["${NEW}"]`)
    const webhook = t.fake.calls.find((c) => c.method === "POST" && c.path.startsWith("/webhooks/900/"))
    expect(webhook?.body.flags).toBe(64)
    expect(t.errors).toEqual([])
  })

  test("concurrent clicks are all counted", async () => {
    const t = await setup()
    const id = await t.exec("$startGiveaway[;1h;1;Nitro]")
    const users = Array.from({ length: 20 }, (_, i) => `${BigInt(OLD) + BigInt(i)}`)
    await Promise.all(users.map((u) => t.click(id, u)))
    expect((await t.read(id)).entries.sort()).toEqual(users.sort())
  })

  test("requirements: a role and a minimum account age", async () => {
    const t = await setup()
    const id = await t.exec(`$startGiveaway[;1h;1;Nitro;role=<@&${ROLE}>;age=7d]`)
    const post = t.posts()[0]
    expect(post?.body.embeds?.[0]?.description).toContain(`Requires <@&${ROLE}>`)
    expect(post?.body.embeds?.[0]?.description).toContain("Accounts older than 7d")
    expect((await t.click(id, OLD)).text).toBe(`You need the <@&${ROLE}> role to enter.`)
    expect((await t.click(id, NEW, [ROLE])).text).toBe("Your account must be older than 7d to enter.")
    expect((await t.click(id, OLD, [ROLE])).text).toContain("You entered")
    expect((await t.read(id)).entries).toEqual([OLD])
  })

  test("ends on time, picks winners and runs giveawayEnd", async () => {
    const t = await setup()
    const id = await t.exec("$startGiveaway[;1s;1;Nitro]")
    await t.click(id, OLD)
    await until(() => t.events.length)
    expect(t.events).toEqual([`end ${id} Nitro ["${OLD}"]`])
    const g = await t.read(id)
    expect(g.ended).toBe(true)
    expect(g.picked).toEqual([OLD])
    const edit = t.edits(id).at(-1)
    expect(edit?.body.embeds?.[0]?.description).toContain(`Winners: <@${OLD}>`)
    expect(JSON.stringify(edit?.body.components)).toContain('"disabled":true')
    const announce = t.posts().at(-1)
    expect(announce?.body.content).toBe(`🎉 Congratulations <@${OLD}>! You won **Nitro**.`)
    expect(announce?.body.allowed_mentions).toEqual({ parse: [], users: [OLD] })
    expect(announce?.body.message_reference).toEqual({ message_id: id, fail_if_not_exists: false })
    expect(await t.exec(`$giveawayWinners[${id};,]`)).toBe(OLD)
    expect(await t.exec("$giveaways[,]")).toBe("")
    expect((await t.click(id, NEW)).text).toBe("This giveaway has ended.")
    await expect(t.exec(`$endGiveaway[${id}]`)).rejects.toThrow(/already ended/)
  })

  test("ending early with fewer entries than winners, and with none", async () => {
    const t = await setup({ announce: false })
    const id = await t.exec("$startGiveaway[;1h;5;Nitro]")
    await t.click(id, OLD)
    await t.click(id, NEW)
    await t.exec(`$endGiveaway[${id}]`)
    const g = await t.read(id)
    expect(g.picked.sort()).toEqual([OLD, NEW].sort())
    expect(g.endsAt).toBeLessThanOrEqual(Date.now())
    const empty = await t.exec("$startGiveaway[;1h;1;Mug]")
    await t.exec(`$endGiveaway[${empty}]`)
    expect(t.edits(empty).at(-1)?.body.embeds?.[0]?.description).toContain("Winners: no valid entries")
    expect(t.posts().length).toBe(2)
    await until(() => t.events.length === 2)
    expect(t.events[1]).toBe(`end ${empty} Mug []`)
  })

  test("reroll draws new winners, never a past one, and runs giveawayReroll", async () => {
    const t = await setup()
    const id = await t.exec("$startGiveaway[;1h;1;Nitro]")
    await t.click(id, OLD)
    await t.click(id, NEW)
    await t.exec(`$endGiveaway[${id}]`)
    const [first = ""] = (await t.read(id)).picked
    const other = first === OLD ? NEW : OLD
    await t.exec(`$rerollGiveaway[${id}]`)
    expect((await t.read(id)).picked).toEqual([other])
    await until(() => t.events.length === 2)
    expect(t.events[1]).toBe(`reroll ${id} ["${other}"]`)
    expect(t.posts().at(-1)?.body.content).toBe(`🎉 New draw: congratulations <@${other}>! You won **Nitro**.`)
    await expect(t.exec(`$rerollGiveaway[${id};1]`)).rejects.toThrow(/nobody else entered/)
    await expect(t.exec(`$rerollGiveaway[${id};0]`)).rejects.toThrow(/1 to 50/)
  })

  test("reroll with a count replaces only that many winners", async () => {
    const t = await setup()
    const id = await t.exec("$startGiveaway[;1h;2;Nitro]")
    const users = Array.from({ length: 4 }, (_, i) => `${BigInt(OLD) + BigInt(i)}`)
    for (const u of users) await t.click(id, u)
    await t.exec(`$endGiveaway[${id}]`)
    const [keep = "", gone = ""] = (await t.read(id)).picked
    await t.exec(`$rerollGiveaway[${id};1]`)
    const after = (await t.read(id)).picked
    const [, fresh = ""] = after
    expect(after[0]).toBe(keep)
    expect([keep, gone]).not.toContain(fresh)
    expect(after).toHaveLength(2)
    expect(t.posts().at(-1)?.body.content).toBe(`🎉 New draw: congratulations <@${fresh}>! You won **Nitro**.`)
    expect(t.posts().at(-1)?.body.allowed_mentions).toEqual({ parse: [], users: [fresh] })
    expect(t.edits(id).at(-1)?.body.embeds?.[0]?.description).toContain(`Winners: <@${keep}>, <@${fresh}>`)
    const last = users.find((u) => ![keep, gone, fresh].includes(u)) ?? ""
    await t.exec(`$rerollGiveaway[${id}]`)
    expect((await t.read(id)).picked).toEqual([last])
    await expect(t.exec(`$rerollGiveaway[${id}]`)).rejects.toThrow(/nobody else entered/)
  })

  test("a click that lands as the giveaway ends never leaves the button enabled", async () => {
    const t = await setup({ announce: false })
    const id = await t.exec("$startGiveaway[;1h;1;Nitro]")
    let open = () => {}
    t.fake.gate.hold = new Promise<void>((r) => {
      open = r
    })
    const clicked = t.click(id, OLD)
    await until(() => t.fake.gate.held)
    await t.exec(`$endGiveaway[${id}]`)
    open()
    t.fake.gate.hold = undefined
    await clicked
    const last = t.fake.calls.filter((c) => c.method === "PATCH").at(-1)
    expect(JSON.stringify(last?.body.components)).toContain('"disabled":true')
    expect(last?.body.embeds?.[0]?.description).toContain(`Winners: <@${OLD}>`)
  })

  test("a store error still answers the click", async () => {
    const base = memoryStore()
    let fail = false
    const store: Store = {
      ...base,
      set: (k, v, ttl) => {
        if (fail && k.includes("giveaway:")) throw new Error("disk full")
        return base.set(k, v, ttl)
      },
    }
    const t = await setup({}, { store })
    const id = await t.exec("$startGiveaway[;1h;1;Nitro]")
    fail = true
    expect((await t.click(id, OLD)).text).toBe("Something went wrong, try again.")
    await until(() => t.errors.length)
    expect(String(t.errors[0])).toContain("disk full")
  })

  test("cancel stops it without winners", async () => {
    const t = await setup()
    const id = await t.exec("$startGiveaway[;1s;1;Nitro]")
    await t.click(id, OLD)
    await t.exec(`$cancelGiveaway[${id}]`)
    expect(t.edits(id).at(-1)?.body.embeds?.[0]?.description).toBe(`This giveaway was cancelled.\nHosted by <@${HOST}>`)
    expect(await t.read(id)).toBeUndefined()
    expect(await t.exec("$giveaways")).toBe("[]")
    await Bun.sleep(1200)
    expect(t.events).toEqual([])
    expect(t.posts().length).toBe(1)
    await expect(t.exec(`$cancelGiveaway[${id}]`)).rejects.toThrow(/no giveaway/)
  })

  test("survives a restart: the end time is kept and rescheduled on READY", async () => {
    const store = memoryStore()
    const fake = fakeDiscord()
    cleanups.push(fake.stop)
    const a = await setup({}, { store, fake })
    const soon = await a.exec("$startGiveaway[;1s;1;Nitro]")
    const later = await a.exec("$startGiveaway[;1h;1;Mug]")
    await a.click(soon, OLD)
    a.ext.destroy(a.client)
    await Bun.sleep(1200)
    expect(a.events).toEqual([])
    const b = await setup({}, { store, fake })
    expect(await b.exec("$giveaways[,]")).toBe(`${soon},${later}`)
    b.dispatch("READY", { user: { id: "900" } })
    await until(() => b.events.length)
    expect(b.events).toEqual([`end ${soon} Nitro ["${OLD}"]`])
    expect(await b.exec("$giveaways[,]")).toBe(later)
    expect((await b.read(later)).ended).toBe(false)
    expect([...a.errors, ...b.errors]).toEqual([])
  })
})

describe("sandbox", () => {
  test("each server only sees its own giveaways", async () => {
    const t = await setup({}, { sandbox: true })
    const one = await t.exec("$startGiveaway[;1h;1;Nitro]")
    const two = await t.exec("$startGiveaway[;1h;1;Mug]", G2, C2)
    expect(await t.exec("$giveaways[,]")).toBe(one)
    expect(await t.exec("$giveaways[,]", G2, C2)).toBe(two)
    await expect(t.exec(`$giveawayData[${two};prize]`)).rejects.toThrow(/no giveaway/)
    await expect(t.exec(`$endGiveaway[${two}]`)).rejects.toThrow(/no giveaway/)
    await expect(t.exec(`$startGiveaway[${C2};1h;1;Nitro]`)).rejects.toThrow(/outside this script's sandbox/)
    expect((await t.click(one, OLD)).text).toContain("You entered")
    expect((await t.click(two, OLD, [], G1)).text).toBe("This giveaway has ended.")
    expect(await t.exec(`$giveawayEntries[${one};,]`)).toBe(OLD)
    expect(await t.exec(`$giveawayEntries[${two};,]`, G2, C2)).toBe("")
    await t.exec(`$endGiveaway[${one}]`)
    await until(() => t.events.length)
    expect(t.events).toEqual([`end ${one} Nitro ["${OLD}"]`])
  })
})
