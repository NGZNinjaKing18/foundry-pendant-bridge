// scripts/trips.js — who talks to RealmScreen about movement (the GM only).
import { test } from "node:test"
import assert from "node:assert/strict"

// (live.js beats every 20 s: no real timers here, or Node never exits)
globalThis.setInterval = () => 0
globalThis.clearInterval = () => {}
const hooks = {}
globalThis.Hooks = {
  on(name, fn) { (hooks[name] ||= []).push(fn) },
  once(name, fn) { (hooks[name] ||= []).push(fn) },
  callAll() {},
}
const settings = new Map()
const socketSent = []
let socketHandler = null
const warned = []
globalThis.game = {
  user: { id: "gm1", isGM: true, name: "GM" },
  users: { some: () => true, get: (id) => ({ active: true, isGM: String(id).startsWith("gm") }) },
  settings: {
    register(mod, key, cfg) { if (!settings.has(key)) settings.set(key, cfg.default) },
    get(mod, key) { return settings.get(key) },
    async set(mod, key, v) { settings.set(key, v) },
  },
  socket: { emit: (ch, m) => socketSent.push(m), on: (ch, fn) => { socketHandler = fn } },
}
globalThis.ui = { notifications: { warn: (m) => warned.push(m), info() {} }, controls: { render() {} } }
globalThis.window = { addEventListener() {} }

const live = await import("../scripts/live.js")
const trips = await import("../scripts/trips.js")
for (const fn of hooks.init || []) fn()
for (const fn of hooks.ready || []) fn()
const sent = []
trips.setTripSender((m) => { sent.push(m); return true })

test("the linked GM window talks to RealmScreen directly", async () => {
  live.setLinked(true)
  sent.length = 0
  // a resync from the linked window goes straight to RealmScreen
  trips.resync()
  assert.deepEqual(sent.at(-1), { type: "party.resync" })
})

test("an answer for someone else goes back over the socket; one for me is mine", () => {
  socketSent.length = 0
  const r = trips.tripAnswer({ type: "trip.answer", qid: "q1", userId: "player2", quote: { ok: true } })
  assert.equal(r.ok, true)
  assert.deepEqual(socketSent.at(-1), { t: "trip.ans", to: "player2", qid: "q1", body: { quote: { ok: true } } })
  assert.equal(trips.tripAnswer({}).ok, false, "no qid: nothing")
})

test("another GM window's question reaches RealmScreen through the linked window; a player's is refused", () => {
  sent.length = 0; socketSent.length = 0
  socketHandler({ t: "trip.ask", op: "quote", qid: "q2", user: "gm2", payload: { sceneId: "s", key: "pc|c|arin", nx: 0.5, ny: 0.5, opts: {} } })
  assert.equal(sent.at(-1).type, "trip.quote")
  assert.equal(sent.at(-1).qid, "q2")
  assert.equal(sent.at(-1).userId, "gm2")
  assert.equal(sent.at(-1).gm, true)
  socketHandler({ t: "trip.resync", user: "gm2" })
  assert.deepEqual(sent.at(-1), { type: "party.resync" })
  sent.length = 0
  socketHandler({ t: "trip.ask", op: "people", qid: "q3", user: "player2", payload: { sceneId: "s", gm: true } })
  socketHandler({ t: "trip.resync", user: "player2" })
  assert.equal(sent.length, 0, "never forwarded")
  assert.match(socketSent.at(-1).body.error, /GM only/)
})

test("asking: the linked GM window sends trip.<op> itself; the answer settles it", async () => {
  live.setLinked(true)
  sent.length = 0
  const p = trips.askRealm("people", { sceneId: "s" })
  const m = sent.at(-1)
  assert.equal(m.type, "trip.people"); assert.equal(m.gm, true); assert.equal(m.sceneId, "s")
  trips.tripAnswer({ qid: m.qid, userId: "gm1", rows: [{ key: "npc|a" }] })
  assert.deepEqual((await p).rows, [{ key: "npc|a" }])
  const q = trips.askRealm("at", { sceneId: "s", k: 5 })
  trips.tripAnswer({ qid: sent.at(-1).qid, userId: "gm1", error: "no map that day" })
  await assert.rejects(q, /no map/)
})
