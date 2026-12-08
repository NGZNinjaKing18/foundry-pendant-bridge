// scripts/music-listen.js — hearing RealmScreen's music in Foundry (WebRTC set-up).
import { test } from "node:test"
import assert from "node:assert/strict"

globalThis.setInterval = () => 0
globalThis.clearInterval = () => {}
const hooks = {}
globalThis.Hooks = { on(n, f) { (hooks[n] ||= []).push(f) }, once(n, f) { (hooks[n] ||= []).push(f) }, callAll() {} }
const emitted = []
globalThis.game = {
  user: { id: "p1", isGM: false },
  users: { some: () => true, get: () => ({ active: true }), filter: () => [] },
  settings: { register() {}, get() { return true }, async set() {} },
  socket: { emit(ch, m) { emitted.push(m) }, on() {} },
}
const ls = new Map()
globalThis.localStorage = { getItem: (k) => (ls.has(k) ? ls.get(k) : null), setItem: (k, v) => ls.set(k, String(v)) }
globalThis.window = { addEventListener() {}, removeEventListener() {} }
globalThis.document = { querySelectorAll: () => [], activeElement: null }
// A stand-in browser link: records what happens; ICE "completes" at once.
const pcs = []
globalThis.RTCPeerConnection = class {
  constructor(cfg) { this.cfg = cfg; this.iceGatheringState = "complete"; this.connectionState = "new"; pcs.push(this) }
  async setRemoteDescription(d) { this.remote = d }
  async createAnswer() { return { type: "answer", sdp: "v=0 answer" } }
  async setLocalDescription(d) { this.localDescription = d }
  addEventListener() {}
  close() { this.closed = true }
}
let played = 0
globalThis.Audio = class { constructor() { this.paused = true; this.volume = 1 } play() { played++; this.paused = false; return Promise.resolve() } pause() { this.paused = true } }
globalThis.MediaStream = class { constructor(t) { this.tracks = t } }
// no Web Locks unless a test brings them (newer Node has its own navigator.locks)
Object.defineProperty(globalThis, "navigator", { value: {}, configurable: true, writable: true })

const live = await import("../scripts/live.js")
const L = await import("../scripts/music-listen.js")
const sent = []
L.setListenSender((m) => { sent.push(m); return true })
const tick = () => new Promise(r => setTimeout(r, 0))

test("players listen by default, the GM doesn't; a choice in this browser wins", () => {
  assert.equal(L.listenOn(null, false), true)
  assert.equal(L.listenOn(null, true), false)
  assert.equal(L.listenOn("1", true), true)
  assert.equal(L.listenOn("0", false), false)
  assert.equal(L.listenVol(null), 0.8)
  assert.equal(L.listenVol("0.3"), 0.3)
  assert.equal(L.listenVol("7"), 2)
  assert.equal(L.listenVol("x"), 0.8)
})

test("the row: a switch, a slider while on, and a note only when something is wrong or waiting", () => {
  const esc = (s) => s
  const off = L.listenHtml({ on: false, status: "off", vol: null }, esc)
  assert.match(off, /data-pbm="listen"/)
  assert.doesNotMatch(off, /checked/)
  assert.doesNotMatch(off, /data-pbm="lvol"/)
  const on = L.listenHtml({ on: true, status: "on", vol: "0.5" }, esc)
  assert.match(on, /checked/)
  assert.match(on, /value="50"/)
  assert.doesNotMatch(on, /listen-note/)
  assert.match(L.listenHtml({ on: true, status: "click", vol: null }, esc), /Click anywhere/)
  assert.match(L.listenHtml({ on: true, status: "failed", vol: null }, esc), /pb-music-listen-bad/)
})

test("a player's message reaches RealmScreen only through a linked window", () => {
  assert.equal(L.onListenSocket({ t: "music.rtc", up: { type: "music.rtc", kind: "hello", peer: "p2.x" } }), false, "not linked here")
  assert.equal(sent.length, 0)
  live.setLinked(true)
  assert.equal(L.onListenSocket({ t: "music.rtc", up: { type: "music.rtc", kind: "hello", peer: "p2.x" } }), true)
  assert.equal(sent.at(-1).peer, "p2.x")
})

test("hello → offer → answer: the whole set-up, through the linked window", async () => {                     // this window holds the RealmScreen link
  L.start()
  const hello = sent.at(-1)
  assert.equal(hello.type, "music.rtc")
  assert.equal(hello.kind, "hello")
  assert.match(hello.peer, /^p1\./)
  assert.ok(hello.mid)

  // RealmScreen's offer for someone else: ignored
  L.musicRtcDown({ kind: "offer", peer: "other.x", sdp: "v=0 offer", mid: "a1" })
  assert.equal(pcs.length, 0)
  assert.deepEqual(emitted.at(-1), { t: "music.rtc", down: { kind: "offer", peer: "other.x", sdp: "v=0 offer", why: undefined, mid: "a1" } }, "still passed on to every client")

  // ours (twice — two linked GM windows): one link
  L.musicRtcDown({ kind: "offer", peer: hello.peer, sdp: "v=0 offer", mid: "a2" })
  L.onListenSocket({ t: "music.rtc", down: { kind: "offer", peer: hello.peer, sdp: "v=0 offer", mid: "a2" } })
  await tick(); await tick(); await tick()
  assert.equal(pcs.length, 1)
  assert.deepEqual(pcs[0].remote, { type: "offer", sdp: "v=0 offer" })
  const answer = sent.at(-1)
  assert.equal(answer.kind, "answer")
  assert.equal(answer.peer, hello.peer)
  assert.equal(answer.sdp, "v=0 answer")

  // the sound arrives
  pcs[0].ontrack({ streams: [{ id: "s" }] })
  await tick()
  assert.equal(played, 1)

  // switching off says bye and closes the link
  L.setListening(false)
  assert.equal(sent.at(-1).kind, "bye")
  assert.ok(pcs[0].closed)
  assert.equal(L.listenState().on, false)
})

test("Foundry's own Music volume turns it up and down, measured from where Sound levels put it", () => {
  assert.equal(L.foundryMusicScale(0.5, undefined), 1)          // never calibrated: Foundry's default is the normal
  assert.equal(L.foundryMusicScale(0.25, undefined), 0.5)
  assert.equal(L.foundryMusicScale(0.4, 0.4), 1)                // calibrated: where Sound levels set it is the normal
  assert.equal(L.foundryMusicScale(0, 0.4), 0)
  assert.equal(L.foundryMusicScale(1, 0.2), 2)                  // capped
  assert.equal(L.foundryMusicScale(null, 0.4), 1)               // unreadable: leave it alone
  assert.equal(L.listenTarget({ level: 0.6, scale: 0.5 }), 0.3)
  assert.equal(L.listenTarget({ level: 0.8, scale: 2 }), 1)
  assert.equal(L.listenTarget({ level: 0.8, scale: 1, hushed: true }), 0)
})

test("it makes way for the main menu's music and for Sound levels, and follows Foundry's Music slider", () => {
  for (const h of ["pendantBridgeMainMenu", "pendantBridgeSoundCheck", "pendantBridgeAudioProfile", "globalPlaylistVolumeChanged"]) assert.ok(hooks[h]?.length, h)
})

test("the slider goes to 200 %: past 100 it boosts, only on this player's side", () => {
  assert.equal(L.listenVol("2"), 2)
  assert.equal(L.listenVol("5"), 2)
  assert.equal(L.listenTarget({ level: 0.5, scale: 1, boost: 2 }), 1)          // 100 % level, doubled
  assert.equal(L.listenTarget({ level: 0.9, scale: 2, boost: 1 }), 1)          // Foundry's slider alone never goes past full
  assert.equal(L.listenTarget({ level: 0.9, scale: 2, boost: 1.5 }), 1.5)
  assert.equal(L.listenTarget({ level: 0.5, boost: 2, hushed: true }), 0)
  const row = L.listenHtml({ on: true, status: "on", vol: "1.5" }, (s) => s)
  assert.match(row, /max="200"/)
  assert.match(row, /value="150"/)
  assert.match(row, /150%/)
  assert.match(row, /pb-music-boost/)
  assert.match(row, /--pct:75%/)
  assert.doesNotMatch(L.listenHtml({ on: true, status: "on", vol: "0.8" }, (s) => s), /pb-music-boost/)
})

test("with Web Audio it plays through a gain (so it can pass full); the element only keeps the stream flowing", async () => {
  const gains = []
  globalThis.AudioContext = class {
    constructor() { this.state = "running"; this.currentTime = 0; this.destination = {} }
    createGain() { const g = { gain: { value: 0, cancelScheduledValues() {}, setValueAtTime(v) { g.gain.value = v }, setTargetAtTime(v) { g.gain.value = v } }, connect() {} }; gains.push(g); return g }
    createDynamicsCompressor() { const p = () => ({ value: 0 }); return { threshold: p(), knee: p(), ratio: p(), attack: p(), release: p(), connect() {} } }
    createMediaStreamSource() { return { connect() {}, disconnect() {} } }
    resume() { this.state = "running"; return Promise.resolve() }
  }
  L.setListening(true)
  L.setListenVol(2)
  const hello = sent.filter(m => m.kind === "hello").at(-1)
  L.musicRtcDown({ kind: "offer", peer: hello.peer, sdp: "v=0 offer", mid: "b1" })
  await tick(); await tick(); await tick()
  const pc = pcs.at(-1)
  pc.ontrack({ streams: [{ id: "s" }], receiver: {} })
  await tick()
  assert.equal(gains.length, 1)
  assert.ok(gains[0].gain.value > 1, "boosted past full: " + gains[0].gain.value)
  L.setListening(false)
  delete globalThis.AudioContext
})

test("only one tab per browser plays it: a second tab waits and takes over when the first stops", async () => {
  // a stand-in Web Locks: one holder, the rest queue
  let holder = null; const queue = []
  const grant = () => { if (holder || !queue.length) return; const q = queue.shift(); if (q.signal?.aborted) return grant(); holder = q; Promise.resolve(q.cb()).then(() => { holder = null; grant() }) }
  globalThis.navigator = { locks: { request(name, opts, cb) { return new Promise((res, rej) => { const q = { cb, signal: opts.signal }; opts.signal?.addEventListener?.("abort", () => { const i = queue.indexOf(q); if (i >= 0) { queue.splice(i, 1); rej(new Error("aborted")) } }); queue.push(q); grant(); res() }) } } }
  live.setLinked(true)
  const before = sent.filter(m => m.kind === "hello").length
  holder = { cb() {} }                                    // another tab already holds it
  L.setListening(true)
  await tick()
  assert.equal(L.listenState().status, "elsewhere")
  assert.equal(sent.filter(m => m.kind === "hello").length, before, "no second link")
  assert.match(L.listenHtml(L.listenState(), (s) => s), /other Foundry tab/)
  holder = null; grant()                                  // the other tab closed
  await tick(); await tick()
  assert.equal(sent.filter(m => m.kind === "hello").length, before + 1, "this tab takes over")
  L.setListening(false)
  globalThis.navigator = {}
})
