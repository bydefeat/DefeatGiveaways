import { randomInt } from "node:crypto"
import {
  arg,
  type Ctx,
  contextChannel,
  contextGuild,
  contextUser,
  type DefeatClient,
  DefeatError,
  type DispatchListener,
  defineExtension,
  defineFunction,
  discord,
  type Extension,
  parseDuration,
  type Store,
  type Value,
  withTenant,
} from "@bydefeat/defeatscript"

export interface GiveawaysOptions {
  announce?: boolean
}

export interface Giveaway {
  id: string
  guild: string
  channel: string
  prize: string
  winners: number
  host?: string
  role?: string
  age?: number
  ageText?: string
  startedAt: number
  endsAt: number
  entries: string[]
  picked: string[]
  past: string[]
  ended: boolean
}

interface Click {
  id: string
  application_id: string
  type: number
  token: string
  guild_id?: string
  member?: { user?: { id?: string }; roles?: string[] }
  message?: { id?: string }
  data?: { custom_id?: string }
}

export const GIVEAWAY_EVENTS = ["giveawayEnd", "giveawayReroll"]

export const BUTTON_ID = "defeat.giveaway"
const KEY = "giveaway:"
const INDEX = "giveaways:"
const KEEP = 30 * 86_400_000
const MAX_DELAY = 2_147_483_647
const MAX_DURATION = 366 * 86_400_000
const MAX_WINNERS = 50
const DISCORD_EPOCH = 1_420_070_400_000n
const SNOWFLAKE = /^\d{17,20}$/

const key = (guild: string, id: string) => `${KEY}${guild}:${id}`
const unix = (ms: number) => Math.floor(ms / 1000)
const mention = (id: string) => `<@${id}>`
const createdAt = (id: string) => Number((BigInt(id) >> 22n) + DISCORD_EPOCH)
const list = (items: string[], sep?: string): Value => (sep === undefined ? items : items.join(sep))
const optional = <T>(fn: () => T): T | undefined => {
  try {
    return fn()
  } catch {
    return undefined
  }
}

export function draw(pool: readonly string[], count: number, exclude: readonly string[] = []): string[] {
  const skip = new Set(exclude)
  const left = [...new Set(pool)].filter((id) => !skip.has(id))
  const n = Math.max(0, Math.min(count, left.length))
  for (let i = 0; i < n; i++) {
    const j = randomInt(i, left.length)
    const picked = left[j] as string
    left[j] = left[i] as string
    left[i] = picked
  }
  return left.slice(0, n)
}

const button = (g: Giveaway, disabled: boolean) => ({
  type: 1,
  components: [
    { type: 2, style: 1, custom_id: BUTTON_ID, emoji: { name: "🎉" }, label: String(g.entries.length), disabled },
  ],
})

export const render = (g: Giveaway, cancelled = false) => {
  const at = unix(g.endsAt)
  const lines = cancelled
    ? ["This giveaway was cancelled."]
    : g.ended
      ? [`Ended <t:${at}:R>`, `Winners: ${g.picked.length ? g.picked.map(mention).join(", ") : "no valid entries"}`]
      : [`Ends <t:${at}:R> (<t:${at}:f>)`, `Winners: ${g.winners}`]
  if (g.host) lines.push(`Hosted by ${mention(g.host)}`)
  if (!g.ended && !cancelled) {
    if (g.role) lines.push(`Requires <@&${g.role}>`)
    if (g.ageText) lines.push(`Accounts older than ${g.ageText}`)
    lines.push("Click 🎉 to enter, click again to leave.")
  }
  return {
    embeds: [
      {
        title: g.prize,
        description: lines.join("\n"),
        color: g.ended || cancelled ? 0x2b2d31 : 0xff1f7a,
        timestamp: new Date(g.endsAt).toISOString(),
      },
    ],
    components: [button(g, g.ended || cancelled)],
    allowed_mentions: { parse: [] },
  }
}

export const view = (g: Giveaway) => ({
  message_id: g.id,
  guild_id: g.guild,
  channel_id: g.channel,
  prize: g.prize,
  winners: g.picked,
  winner_count: g.winners,
  entries: g.entries.length,
  host_id: g.host ?? null,
  role_id: g.role ?? null,
  min_age: g.age ?? null,
  started_at: g.startedAt,
  ends_at: g.endsAt,
  ended: g.ended,
})

const PROPERTIES = Object.keys(view({ entries: [], picked: [] } as unknown as Giveaway))

const count = (n: number, fn: string) => {
  if (!Number.isInteger(n) || n < 1 || n > MAX_WINNERS)
    throw new DefeatError(`${fn}: the number of winners must be a whole number from 1 to ${MAX_WINNERS}`)
  return n
}

const snowflake = (value: string, what: string, fn: string) => {
  const id = value.trim().replace(/^<@[&!]?(\d+)>$/, "$1")
  if (!SNOWFLAKE.test(id)) throw new DefeatError(`${fn}: ${JSON.stringify(value)} is not a ${what} ID`)
  return id
}

export class Giveaways {
  client?: DefeatClient
  readonly options: GiveawaysOptions
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly queues = new Map<string, Promise<unknown>>()
  private recovered = false

  constructor(options: GiveawaysOptions = {}) {
    this.options = options
  }

  private readonly listener: DispatchListener = (event, data) => {
    if (event === "READY" && !this.recovered) {
      this.recovered = true
      this.recover().catch((e) => this.client?.report(e))
    }
    if (event === "INTERACTION_CREATE") this.click(data as Click).catch((e) => this.client?.report(e))
  }

  attach(client: DefeatClient): void {
    this.client = client
    client.listeners.add(this.listener)
  }

  close(): void {
    this.client?.listeners.delete(this.listener)
    for (const t of this.timers.values()) clearTimeout(t)
    this.timers.clear()
    this.recovered = false
  }

  ready(): DefeatClient {
    if (!this.client) throw new DefeatError("DefeatGiveaways is not set up on a client")
    return this.client
  }

  store(guild: string): Store {
    const client = this.ready()
    return withTenant({ guild }, () => client.store)
  }

  private locked<T>(k: string, fn: () => Promise<T>): Promise<T> {
    const run = (this.queues.get(k) ?? Promise.resolve()).then(fn, fn)
    const tail = run.catch(() => {})
    this.queues.set(k, tail)
    void tail.then(() => {
      if (this.queues.get(k) === tail) this.queues.delete(k)
    })
    return run
  }

  async read(guild: string, id: string): Promise<Giveaway | undefined> {
    return ((await this.store(guild).get(key(guild, id))) ?? undefined) as Giveaway | undefined
  }

  async need(guild: string, id: string, fn: string): Promise<Giveaway> {
    const g = await this.read(guild, id.trim())
    if (!g) throw new DefeatError(`${fn}: there is no giveaway ${id} in this server`)
    return g
  }

  private async write(g: Giveaway): Promise<void> {
    await this.store(g.guild).set(key(g.guild, g.id), g as unknown as Value, g.ended ? KEEP : undefined)
  }

  async list(guild: string): Promise<Giveaway[]> {
    const rows = await this.store(guild).list(`${KEY}${guild}:`)
    return rows.map(([, v]) => v as unknown as Giveaway).sort((a, b) => a.endsAt - b.endsAt)
  }

  async recover(): Promise<void> {
    const client = this.ready()
    for (const [k, v] of await client.baseStore.list(INDEX)) {
      const [guild = "", id = ""] = k.slice(INDEX.length).split(":")
      if (guild && id) this.schedule(guild, id, Number(v))
    }
  }

  schedule(guild: string, id: string, endsAt: number): void {
    const k = key(guild, id)
    clearTimeout(this.timers.get(k))
    const wait = endsAt - Date.now()
    const timer = setTimeout(
      () => {
        this.timers.delete(k)
        if (wait > MAX_DELAY) this.schedule(guild, id, endsAt)
        else this.end(guild, id).catch((e) => this.client?.report(e))
      },
      Math.max(0, Math.min(wait, MAX_DELAY)),
    )
    this.timers.set(k, timer)
  }

  private async unschedule(guild: string, id: string): Promise<void> {
    const k = key(guild, id)
    clearTimeout(this.timers.get(k))
    this.timers.delete(k)
    await this.ready().baseStore.delete(`${INDEX}${guild}:${id}`)
  }

  start(g: Omit<Giveaway, "id">): Promise<Giveaway> {
    const client = this.ready()
    return withTenant({ guild: g.guild }, async () => {
      const sent = await client.rest.request<{ id: string }>(
        "POST",
        `/channels/${g.channel}/messages`,
        render({ ...g, id: "" }),
      )
      const created: Giveaway = { ...g, id: sent.id }
      await this.write(created)
      await client.baseStore.set(`${INDEX}${g.guild}:${sent.id}`, g.endsAt)
      this.schedule(g.guild, sent.id, g.endsAt)
      return created
    })
  }

  end(guild: string, id: string): Promise<Giveaway | undefined> {
    return withTenant({ guild }, async () => {
      const g = await this.locked(key(guild, id), async () => {
        const g = await this.read(guild, id)
        await this.unschedule(guild, id)
        if (!g || g.ended) return undefined
        g.ended = true
        g.endsAt = Math.min(g.endsAt, Date.now())
        g.picked = draw(g.entries, g.winners)
        g.past = [...g.picked]
        await this.write(g)
        return g
      })
      if (g) await this.publish(g, "giveawayEnd", g.picked)
      return g
    })
  }

  reroll(guild: string, id: string, n: number | undefined, fn: string): Promise<Giveaway> {
    return withTenant({ guild }, async () => {
      const { g, fresh } = await this.locked(key(guild, id), async () => {
        const g = await this.need(guild, id, fn)
        if (!g.ended) throw new DefeatError(`${fn}: giveaway ${id} has not ended yet, use $endGiveaway`)
        const replace = n === undefined ? g.picked.length : Math.min(count(n, fn), g.picked.length)
        const fresh = draw(g.entries, n === undefined ? g.winners : Math.min(count(n, fn), g.winners), g.past)
        if (!fresh.length) throw new DefeatError(`${fn}: nobody else entered giveaway ${id}`)
        g.picked = [...g.picked.slice(0, g.picked.length - replace), ...fresh]
        g.past = [...g.past, ...fresh]
        await this.write(g)
        return { g, fresh }
      })
      await this.publish(g, "giveawayReroll", fresh)
      return g
    })
  }

  cancel(guild: string, id: string, fn: string): Promise<void> {
    const client = this.ready()
    return withTenant({ guild }, async () => {
      const g = await this.locked(key(guild, id), async () => {
        const g = await this.need(guild, id, fn)
        if (g.ended) throw new DefeatError(`${fn}: giveaway ${id} has already ended`)
        await this.unschedule(guild, id)
        await this.store(guild).delete(key(guild, id))
        return g
      })
      await client.rest
        .request("PATCH", `/channels/${g.channel}/messages/${g.id}`, render(g, true))
        .catch((e) => client.report(e))
    })
  }

  private async publish(g: Giveaway, type: "giveawayEnd" | "giveawayReroll", fresh: string[]): Promise<void> {
    const client = this.ready()
    await client.rest
      .request("PATCH", `/channels/${g.channel}/messages/${g.id}`, render(g))
      .catch((e) => client.report(e))
    if (this.options.announce !== false) {
      const winners = fresh.map(mention).join(", ")
      const content = !fresh.length
        ? `No valid entries for **${g.prize}**, so there is no winner.`
        : type === "giveawayReroll"
          ? `🎉 New draw: congratulations ${winners}! You won **${g.prize}**.`
          : `🎉 Congratulations ${winners}! You won **${g.prize}**.`
      await client.rest
        .request("POST", `/channels/${g.channel}/messages`, {
          content,
          allowed_mentions: { parse: [], users: fresh },
          message_reference: { message_id: g.id, fail_if_not_exists: false },
        })
        .catch((e) => client.report(e))
    }
    client.emit(type, { event: { ...view(g), new_winners: fresh }, channel: g.channel })
  }

  private async click(i: Click): Promise<void> {
    if (i.type !== 3 || i.data?.custom_id !== BUTTON_ID) return
    const guild = i.guild_id
    const id = i.message?.id
    const user = i.member?.user?.id
    const client = this.ready()
    if (!guild || !id || !user || !client.allowed(user, guild)) return
    await withTenant({ guild }, async () => {
      const hook = `/webhooks/${i.application_id}/${i.token}`
      const original = (body: unknown) => client.rest.request("PATCH", `${hook}/messages/@original`, body)
      const followup = (content: string) =>
        client.rest.request("POST", hook, { content, flags: 64, allowed_mentions: { parse: [] } })
      await client.rest.request("POST", `/interactions/${i.id}/${i.token}/callback`, { type: 6 })
      let result: string | { text: string }
      try {
        result = await this.locked(key(guild, id), async () => {
          const g = await this.read(guild, id)
          if (!g || g.ended) return "This giveaway has ended."
          const at = g.entries.indexOf(user)
          if (at >= 0) g.entries.splice(at, 1)
          else if (g.role && !(i.member?.roles ?? []).includes(g.role))
            return `You need the <@&${g.role}> role to enter.`
          else if (g.age && Date.now() - createdAt(user) < g.age)
            return `Your account must be older than ${g.ageText} to enter.`
          else g.entries.push(user)
          await this.write(g)
          return { text: at >= 0 ? "You left the giveaway." : `You entered the giveaway for **${g.prize}**.` }
        })
      } catch (e) {
        await followup("Something went wrong, try again.").catch(() => {})
        throw e
      }
      if (typeof result === "string") {
        await followup(result)
        return
      }
      const open = await this.read(guild, id)
      if (open && !open.ended) {
        await original({ components: [button(open, false)] })
        const now = await this.read(guild, id)
        if (!now || now.ended) await original(render(now ?? open, !now))
      }
      await followup(result.text)
    })
  }
}

const functions = (giveaways: Giveaways) => {
  const where = (ctx: Ctx, fn: string, id: string) => giveaways.need(contextGuild(ctx, fn), id, fn)
  return [
    defineFunction({
      name: "$startGiveaway",
      args: [arg.string(), arg.string(), arg.number(), arg.string(), arg.string().rest().optional()],
      run: async (ctx, channelId, duration, winners, prize, options) => {
        const fn = "$startGiveaway"
        const client = discord(ctx).client
        const channel = contextChannel(ctx, fn, channelId.trim() || undefined)
        const ms = parseDuration(duration)
        if (!(ms >= 1000 && ms <= MAX_DURATION))
          throw new DefeatError(`${fn}: the duration must be from 1 second to 366 days`)
        const title = prize.trim()
        if (!title || title.length > 256) throw new DefeatError(`${fn}: the prize must be 1 to 256 characters`)
        const now = Date.now()
        const g: Omit<Giveaway, "id"> = {
          guild: "",
          channel,
          prize: title,
          winners: count(winners, fn),
          host: optional(() => contextUser(ctx, fn)),
          startedAt: now,
          endsAt: now + ms,
          entries: [],
          picked: [],
          past: [],
          ended: false,
        }
        for (const option of options ?? []) {
          if (!option.trim()) continue
          const eq = option.indexOf("=")
          const name = (eq < 0 ? option : option.slice(0, eq)).trim().toLowerCase()
          const value = eq < 0 ? "" : option.slice(eq + 1).trim()
          if (name === "role") g.role = snowflake(value, "role", fn)
          else if (name === "host") g.host = snowflake(value, "user", fn)
          else if (name === "age") {
            g.age = parseDuration(value)
            g.ageText = value
          } else throw new DefeatError(`${fn}: unknown option ${JSON.stringify(option)}, use role=, age= or host=`)
        }
        const found = (await client.fetchChannel(channel)) as { guild_id?: string }
        if (!found.guild_id) throw new DefeatError(`${fn}: giveaways need a channel in a server`)
        g.guild = contextGuild(ctx, fn, found.guild_id)
        return (await giveaways.start(g)).id
      },
    }),
    defineFunction({
      name: "$endGiveaway",
      args: [arg.string()],
      run: async (ctx, id) => {
        const fn = "$endGiveaway"
        const g = await where(ctx, fn, id)
        if (g.ended) throw new DefeatError(`${fn}: giveaway ${id} has already ended`)
        await giveaways.end(g.guild, g.id)
      },
    }),
    defineFunction({
      name: "$rerollGiveaway",
      args: [arg.string(), arg.number().optional()],
      run: async (ctx, id, n) => {
        const fn = "$rerollGiveaway"
        await giveaways.reroll(contextGuild(ctx, fn), id.trim(), n, fn)
      },
    }),
    defineFunction({
      name: "$cancelGiveaway",
      args: [arg.string()],
      run: async (ctx, id) => {
        const fn = "$cancelGiveaway"
        await giveaways.cancel(contextGuild(ctx, fn), id.trim(), fn)
      },
    }),
    defineFunction({
      name: "$giveawayEntries",
      args: [arg.string(), arg.string().optional()],
      run: async (ctx, id, sep) => list((await where(ctx, "$giveawayEntries", id)).entries, sep),
    }),
    defineFunction({
      name: "$giveawayWinners",
      args: [arg.string(), arg.string().optional()],
      run: async (ctx, id, sep) => list((await where(ctx, "$giveawayWinners", id)).picked, sep),
    }),
    defineFunction({
      name: "$giveaways",
      args: [arg.string().optional()],
      run: async (ctx, sep) => {
        const all = await giveaways.list(contextGuild(ctx, "$giveaways"))
        return list(
          all.filter((g) => !g.ended).map((g) => g.id),
          sep,
        )
      },
    }),
    defineFunction({
      name: "$giveawayData",
      args: [arg.string(), arg.string().optional()],
      run: async (ctx, id, property) => {
        const fn = "$giveawayData"
        const data = view(await where(ctx, fn, id)) as Record<string, Value>
        if (!property) return data
        if (!Object.hasOwn(data, property))
          throw new DefeatError(`${fn}: unknown property ${property}, use one of ${PROPERTIES.join(", ")}`)
        return data[property] ?? null
      },
    }),
  ]
}

export function defeatGiveaways(options: GiveawaysOptions = {}): Extension & {
  giveaways: Giveaways
  destroy: (client: DefeatClient) => void
} {
  const giveaways = new Giveaways(options)
  return {
    giveaways,
    destroy: () => giveaways.close(),
    ...defineExtension({
      name: "@bydefeat/defeat.giveaways",
      functions: functions(giveaways),
      events: GIVEAWAY_EVENTS,
      setup: (client) => giveaways.attach(client),
    }),
  }
}

export const definitions = (): Extension => defeatGiveaways()
