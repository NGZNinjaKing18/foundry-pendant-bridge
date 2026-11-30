import { test } from "node:test"
import assert from "node:assert/strict"

const store = { townCards: "gm" }, reg = {}, hooks = {}, sent = []
let msgs = [], n = 0
globalThis.canvas = null
class Msg {
  constructor(d) { Object.assign(this, d); this.id = `m${++n}` }
  async update(p) { for (const [k, v] of Object.entries(p)) { const path = k.split("."), last = path.pop(); let o = this; for (const s of path) o = o[s]; o[last] = v } hooks.updateChatMessage?.forEach(f => f(this)) }
  async delete() { msgs = msgs.filter(m => m !== this); hooks.deleteChatMessage?.forEach(f => f(this)) }
}
globalThis.Hooks = { on: (k, f) => { (hooks[k] ||= []).push(f) }, once: (k, f) => { (hooks[k] ||= []).push(f) }, callAll() {} }
globalThis.ChatMessage = { create: async (d) => { const m = new Msg(d); msgs.push(m); return m } }
const gm = { id: "gm", isGM: true, active: true }
const users = [gm, { id: "ana" }, { id: "bo" }]
users.activeGM = gm
globalThis.game = {
  user: gm, users,
  settings: { get: (m, k) => store[k], set: async (m, k, v) => { store[k] = v; reg[k]?.onChange?.(v) }, register: (m, k, o) => { reg[k] = o } },
  scenes: { get: (id) => (id === "s1" ? { id, dimensions: { sceneWidth: 3000, sceneHeight: 2000 } } : null) },
  messages: { filter: (f) => msgs.filter(f), get: (id) => msgs.find(m => m.id === id), find: (f) => msgs.find(f) },
}
const T = await import("../scripts/town-cards.js")
for (const f of hooks.init) f()
T.setCardsSender((m) => sent.push(m.type))
const src = "data:image/webp;base64,AAAA", box = { x: -120, y: -300, w: 240, h: 280 }
const put = (key = "s1|m|p", o = {}) => T.cardsPut({ key, sceneId: "s1", sig: "1", x: 0.5, y: 0.4, unit: 0.0002, band: null, light: true, variants: [
  { to: "gm", src: src + "A", box }, { to: "rest", except: ["bo"], src: src + "R", box }, { to: ["bo"], src: src + "B", box },
], ...o })
const tick = () => new Promise(r => setTimeout(r, 5))

test("the default is DM only", () => { assert.equal(reg.townCards.default, "gm"); assert.equal(reg.townCards.scope, "world") })

test("DM only: a card is whispered to the GMs alone, even when players' readings were sent", async () => {
  assert.equal((await put()).ok, true)
  assert.equal(msgs.length, 1)
  assert.deepEqual(msgs[0].whisper, ["gm"])
  assert.equal(msgs[0].flags["pendant-bridge"].townCard.gm, true)
  assert.equal(msgs[0].flags["pendant-bridge"].hidden, true)
})

test("sending it again is the same card, not a second one", async () => {
  await put(undefined, { sig: "2" })
  assert.equal(msgs.length, 1)
  assert.deepEqual(T.cardsState({ sceneIds: ["s1", "nope"] }), { mode: "gm", have: { "s1|m|p": "2" }, scenes: ["s1"], aspects: { s1: 1.5 }, players: ["ana", "bo"] })
})

test("On: each player gets only their own reading, and RealmScreen is asked at once", async () => {
  await T.cardsSet({ mode: "all" }); await tick()
  assert.ok(sent.includes("cards.ask"))
  await put(undefined, { sig: "3", mode: "all" })
  const by = (id) => msgs.filter(m => m.whisper.includes(id)).map(m => m.flags["pendant-bridge"].townCard.src.slice(-1))
  assert.deepEqual(by("gm"), ["A"]); assert.deepEqual(by("ana"), ["R"]); assert.deepEqual(by("bo"), ["B"])
})

test("someone taken off a reading loses the old message rather than keeping a copy", async () => {
  const old = msgs.find(m => m.whisper.includes("bo"))
  await put(undefined, { sig: "4", mode: "all", variants: [{ to: "gm", src: src + "A", box }, { to: "rest", except: ["bo"], src: src + "R", box }] })
  assert.ok(!msgs.includes(old)); assert.ok(!msgs.some(m => m.whisper.includes("bo")))
})

test("back to DM only: the players' messages are deleted there and then", async () => {
  await T.cardsSet({ mode: "gm" }); await tick()
  assert.equal(msgs.length, 1); assert.deepEqual(msgs[0].whisper, ["gm"])
})

test("a card made for another switch is not kept", async () => {
  assert.deepEqual(await put("s1|m|q", { mode: "all" }), { ok: true, skipped: true })
  assert.equal(msgs.length, 1)
})

test("cards no longer placed go away", async () => {
  await put("s1|m|q")
  assert.equal(msgs.length, 2)
  await T.cardsKeep({ keys: ["s1|m|q"] })
  assert.deepEqual(msgs.map(m => m.flags["pendant-bridge"].townCard.key), ["s1|m|q"])
})

test("Off deletes every card", async () => {
  await T.cardsSet({ mode: "off" }); await tick()
  assert.equal(msgs.length, 0)
  assert.equal((await put()).skipped, true); assert.equal(msgs.length, 0)
})

test("bad pictures, boxes and scenes are refused", async () => {
  await T.cardsSet({ mode: "gm" }); await tick()
  assert.equal((await put("s9|m|p", { sceneId: "s9" })).ok, false)
  assert.equal((await put("s1|m|z", { unit: 0 })).ok, false)
  assert.deepEqual(T.deliveries({ variants: [{ to: "gm", src: "javascript:1", box }, { to: "gm", src, box: { x: 0 } }] }, "gm", [{ id: "g", isGM: true }]), [])
})

test("who draws what", () => {
  assert.equal(T.drawnFor({ gm: true }, "gm", true), true)
  assert.equal(T.drawnFor({ gm: true }, "all", false), false)
  assert.equal(T.drawnFor({ gm: false }, "gm", false), false)
  assert.equal(T.drawnFor({ gm: false }, "all", false), true)
  assert.equal(T.drawnFor({ gm: false }, "all", true), false, "a GM wrote it but draws the GM's")
})

test("where it lies: the town's spot, the card's px as a share of the map's width", () => {
  const d = { sceneX: 100, sceneY: 50, sceneWidth: 5000, sceneHeight: 2500 }
  assert.deepEqual(T.cardRect({ x: 0.5, y: 0.4, unit: 0.0002, box }, d), { x: 100 + 2500 - 120, y: 50 + 1000 - 300, w: 240, h: 280 })
  assert.equal(T.inBand(2, { min: 3, max: null }), false); assert.equal(T.inBand(3, { min: 3, max: 5 }), true); assert.equal(T.inBand(5, { min: 3, max: 5 }), false)
})
