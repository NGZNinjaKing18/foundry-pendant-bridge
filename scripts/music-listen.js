// ──────────────────────────────────────────────────────────────
// Hear RealmScreen's music in Foundry.
//
// RealmScreen sends each listener a direct WebRTC audio link carrying the same
// mix as its Discord bot. Foundry only carries the few set-up messages
// (`music.rtc`, rules in RealmScreen's src/main/music-rtc.mjs):
//
//   this browser → { kind: "hello" | "answer" | "bye", peer, … } → the linked window → RealmScreen
//   RealmScreen  → { kind: "offer" | "nope", peer, … }           → the linked window → socket → this browser
//
// Players listen by default, the GM doesn't (RealmScreen already plays on the
// GM's PC); the switch and volume live at the top of the music panel, per
// browser. Browsers won't make sound before the first click, so a link that
// arrives before then starts on the first click anywhere.
//
// How loud it plays (target()): the panel's slider through the player's own
// Sound levels (main menu › Settings, scripts/audio-calibrator.js), times
// Foundry's own Music volume measured from where Sound levels put it — so
// Foundry's Music slider turns RealmScreen's music up and down too. It fades
// out while the main menu plays its own music and while Sound levels is
// testing, and fades back after. Every change is a short fade, never a jump.
//
// No fallback: if this network can't make a direct link, the panel says so.
// ──────────────────────────────────────────────────────────────

import { realmLive, linkedHere } from "./live.js"
import { listenLevel, foundryVolumes } from "./audio-profile.js"
import { getProfile } from "./audio-calibrator.js"

const MOD = "pendant-bridge"
const CHANNEL = `module.${MOD}`
const ON_KEY = `${MOD}.musicListen`
const VOL_KEY = `${MOD}.musicListenVol`
const ICE_SERVERS = [{ urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] }]
const JITTER_MS = 250             // music, not a call: a little more buffer for an even sound over the internet
const HELLO_WAIT_MS = 15000
const RETRY_MS = 20000

// ── pure (exported for tests) ─────────────────────────────────
/** Listening on? A choice made in this browser wins; otherwise players yes, GM no. */
export function listenOn(stored, isGM) {
  if (stored === "1") return true
  if (stored === "0") return false
  return !isGM
}
/** The slider, 0..2 from what's stored (default 0.8): up to 1 = their level, past 1 = a boost on top, to double. */
export const LISTEN_MAX = 2
export function listenVol(stored) {
  const n = Number(stored)
  return stored == null || stored === "" || !Number.isFinite(n) ? 0.8 : Math.max(0, Math.min(LISTEN_MAX, n))
}
/**
 * Foundry's own Music volume as a multiplier: 1 where Sound levels set it (or Foundry's default 0.5 when the player
 * never calibrated), more when they turn it up, 0 at silence. `current` null (unreadable) → 1.
 */
export function foundryMusicScale(current, normal) {
  const c = Number(current)
  if (current == null || !Number.isFinite(c)) return 1
  const n = Number(normal) > 0 ? Number(normal) : 0.5
  return Math.max(0, Math.min(2, c / n))
}
/**
 * What plays (a gain): 0 while hushed, else the player's level times Foundry's Music scale, capped at full — then
 * the slider's boost (past 100 %) on top, so only the slider ever takes it over full (up to 2×, +6 dB).
 */
export function listenTarget({ level, scale = 1, hushed = false, boost = 1 }) {
  if (hushed) return 0
  const base = Math.max(0, Math.min(1, (Number(level) || 0) * (Number.isFinite(Number(scale)) ? Number(scale) : 1)))
  return base * Math.max(1, Math.min(LISTEN_MAX, Number(boost) || 1))
}
/** What the panel says. */
export const STATUS_TEXT = {
  off: "",
  idle: "Waiting for RealmScreen",
  connecting: "Connecting…",
  click: "Click anywhere to start the sound",
  on: "",
  full: "Too many listeners",
  failed: "Couldn’t connect from this network — trying again",
  elsewhere: "Playing in your other Foundry tab",
}
/** The row at the top of the music panel. */
export function listenHtml({ on, status, vol }, esc) {
  const v = listenVol(vol), pct = Math.round(v * 100)
  const note = STATUS_TEXT[status] || ""
  return `<div class="pb-music-listen${on ? " pb-music-listen-on" : ""}" style="--pct:${(v / LISTEN_MAX) * 100}%">` +
    `<label class="checkbox"><input type="checkbox" data-pbm="listen"${on ? " checked" : ""}> Hear it here</label>` +
    (on ? `<input type="range" min="0" max="${LISTEN_MAX * 100}" step="1" value="${pct}" data-pbm="lvol" aria-label="Music volume here">` +
      `<span class="pb-music-pct${pct > 100 ? " pb-music-boost" : ""}" data-tooltip="Past 100 % boosts it, only for you">${pct}%</span>` : "") +
    (on && note ? `<span class="pb-music-listen-note${status === "failed" || status === "full" ? " pb-music-listen-bad" : ""}">${esc(note)}</span>` : "") +
    `</div>`
}

// ── state ─────────────────────────────────────────────────────
let sender = null                 // the linked window's send (main.js)
let onChange = () => {}           // the panel's redraw
let status = "off"
let pc = null, peer = null, audio = null
let helloT = 0, retryT = 0, dropT = 0, fadeT = 0
let hushMenu = false, hushCheck = false   // the main menu's own music is playing · Sound levels is testing
const seen = []

/** main.js hands over its send (only the linked window's reaches RealmScreen). */
export function setListenSender(fn) { sender = typeof fn === "function" ? fn : null }
/** The panel asks to be told when the row should change. */
export function onListenChange(fn) { onChange = typeof fn === "function" ? fn : () => {} }

const store = () => { try { return globalThis.localStorage } catch { return null } }
const read = (k) => { try { return store()?.getItem(k) ?? null } catch { return null } }
const write = (k, v) => { try { store()?.setItem(k, v) } catch { /* private mode */ } }
const isOn = () => listenOn(read(ON_KEY), !!game.user?.isGM)
const vol = () => listenVol(read(VOL_KEY))
// what plays: the slider through the player's own sound levels (scripts/audio-profile.js) — its resting place is
// their background; uncalibrated, the slider as it is — times Foundry's Music volume (foundryMusicScale)
const coreMusic = () => { try { return game.settings.get("core", "globalPlaylistVolume") } catch { return null } }
const target = () => {
  const p = getProfile(), s = vol()
  return listenTarget({ level: listenLevel(p, Math.min(1, s)), scale: foundryMusicScale(coreMusic(), foundryVolumes(p)?.music), hushed: hushMenu || hushCheck, boost: s })
}

// ── playing it: the stream → a gain (can go past full, for the boost) → a limiter that only catches peaks ──
// The <audio> element still plays the stream, muted (Chrome only feeds a remote stream to Web Audio while an
// element plays it). No Web Audio → the element plays it itself, at most full volume.
let ctx = null, gainN = null, srcN = null
function wire(stream) {
  const AC = globalThis.AudioContext || globalThis.webkitAudioContext
  if (!AC) return false
  try {
    if (!ctx) {
      ctx = new AC()
      gainN = ctx.createGain(); gainN.gain.value = 0
      const lim = ctx.createDynamicsCompressor()
      lim.threshold.value = -1; lim.knee.value = 0; lim.ratio.value = 20; lim.attack.value = 0.003; lim.release.value = 0.15
      gainN.connect(lim); lim.connect(ctx.destination)
    }
    try { srcN?.disconnect() } catch { /* gone */ }
    srcN = ctx.createMediaStreamSource(stream); srcN.connect(gainN)
    return true
  } catch (e) { console.warn("[pendant-bridge] music boost unavailable:", e); return false }
}
const viaGain = () => !!(gainN && srcN)
const sounding = () => !!audio && !audio.paused && (!viaGain() || ctx.state === "running")

/** Move the volume to where it should be, over `secs` (0 = at once). */
function settle(secs = 0.4) {
  clearInterval(fadeT)
  if (!audio) return
  const to = target()
  if (viaGain()) {
    const g = gainN.gain, now = ctx.currentTime
    g.cancelScheduledValues(now)
    if (secs <= 0) g.setValueAtTime(to, now); else { g.setValueAtTime(g.value, now); g.setTargetAtTime(to, now, secs / 3) }
    return
  }
  if (secs <= 0) { audio.volume = Math.min(1, to); return }
  const from = audio.volume, t0 = performance.now(), ms = secs * 1000
  fadeT = setInterval(() => {
    const k = Math.min(1, (performance.now() - t0) / ms)
    audio.volume = Math.max(0, Math.min(1, from + (Math.min(1, to) - from) * k))
    if (k >= 1) clearInterval(fadeT)
  }, 40)
}
const mid = () => `${game.user?.id || "u"}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
const emit = (msg) => { try { game.socket?.emit(CHANNEL, msg) } catch { /* socket not ready */ } }
const repeat = (id) => { if (!id) return false; if (seen.includes(id)) return true; seen.push(id); if (seen.length > 100) seen.shift(); return false }

function setStatus(s) { if (s === status) return; status = s; try { onChange() } catch { /* panel gone */ } }

/** What the panel draws. */
export function listenState() { return { on: isOn(), status: isOn() ? status : "off", vol: read(VOL_KEY) } }

function up(m) {
  const msg = { type: "music.rtc", ...m, mid: mid() }
  if (linkedHere() && sender) { sender(msg); return }
  emit({ t: "music.rtc", up: msg })
}

// ── the link ──────────────────────────────────────────────────
function drop({ bye = true } = {}) {
  clearTimeout(helloT); clearTimeout(retryT); clearTimeout(dropT)
  if (pc) { try { pc.close() } catch { /* already */ } pc = null }
  if (peer && bye) up({ kind: "bye", peer })
  peer = null
  clearInterval(fadeT)
  try { srcN?.disconnect() } catch { /* gone */ }
  srcN = null
  if (audio) { try { audio.pause(); audio.srcObject = null } catch { /* gone */ } }
}

function retryLater() {
  clearTimeout(retryT)
  retryT = setTimeout(() => { if (isOn() && realmLive()) start() }, RETRY_MS)
}

// ── one listening tab per browser ─────────────────────────────
// The switch is per browser, so every open Foundry tab would get its own link and play the same music a moment
// apart — a doubled, ringing sound. A Web Lock picks one tab; the others wait ("Playing in your other Foundry
// tab") and take over when it closes or stops listening.
const LOCK = `${MOD}.musicListen`
let tabRelease = null, tabWaiting = null
/** true = this tab plays; false = it waits for the lock (and starts when it gets it). No Web Locks → always this tab. */
function holdTab() {
  const locks = globalThis.navigator?.locks
  if (!locks || tabRelease) return true
  if (tabWaiting) { setStatus("elsewhere"); return false }
  const ac = new AbortController()
  tabWaiting = ac
  setStatus("elsewhere")
  locks.request(LOCK, { signal: ac.signal }, () => new Promise((release) => {
    tabWaiting = null
    tabRelease = release
    if (isOn()) start(); else letTabGo()
  })).catch(() => { /* aborted: switched off while waiting */ })
  return false
}
function letTabGo() {
  if (tabWaiting) { tabWaiting.abort(); tabWaiting = null }
  if (tabRelease) { const r = tabRelease; tabRelease = null; r() }
}

/** Ask RealmScreen for a link (again). */
export function start() {
  drop()
  if (!isOn()) { setStatus("off"); return }
  if (!realmLive()) { setStatus("idle"); return }
  if (!holdTab()) return
  if (typeof RTCPeerConnection !== "function") { setStatus("failed"); return }
  peer = `${game.user?.id || "u"}.${Math.random().toString(36).slice(2, 10)}`
  setStatus("connecting")
  up({ kind: "hello", peer, user: game.user?.id || "" })
  helloT = setTimeout(() => { if (!pc) { setStatus("failed"); retryLater() } }, HELLO_WAIT_MS)
}

function play() {
  if (!audio) return
  settle(0)
  const waitForClick = () => {
    setStatus("click")
    const go = () => { window.removeEventListener("pointerdown", go, true); window.removeEventListener("keydown", go, true); play() }
    window.addEventListener("pointerdown", go, true)
    window.addEventListener("keydown", go, true)
  }
  audio.play()
    .then(() => (viaGain() && ctx.state !== "running" ? ctx.resume() : null))
    .then(() => { if (!sounding()) return waitForClick(); if (pc?.connectionState === "connected") setStatus("on") })
    .catch(waitForClick)
}

async function onOffer(sdp) {
  clearTimeout(helloT)
  const mine = peer
  try {
    pc = new RTCPeerConnection({ iceServers: ICE_SERVERS })
    const here = pc
    if (!audio) { audio = new Audio(); audio.autoplay = false }
    pc.ontrack = (e) => {
      // a steadier sound for music: a little more buffer (Chrome: jitterBufferTarget, older: playoutDelayHint)
      try { if ("jitterBufferTarget" in e.receiver) e.receiver.jitterBufferTarget = JITTER_MS; else if ("playoutDelayHint" in e.receiver) e.receiver.playoutDelayHint = JITTER_MS / 1000 } catch { /* not offered */ }
      const stream = e.streams?.[0] || new MediaStream([e.track])
      audio.srcObject = stream
      audio.muted = wire(stream)   // through the gain: the element only keeps the stream flowing
      play()
    }
    pc.onconnectionstatechange = () => {
      if (pc !== here) return
      const s = here.connectionState
      clearTimeout(dropT)
      if (s === "connected") { if (status !== "click") setStatus(sounding() ? "on" : "connecting"); if (!sounding()) play() }
      else if (s === "failed") { setStatus("failed"); drop({ bye: false }); retryLater() }
      else if (s === "disconnected") dropT = setTimeout(() => { if (pc === here && here.connectionState !== "connected") start() }, 8000)
    }
    await pc.setRemoteDescription({ type: "offer", sdp })
    await pc.setLocalDescription(await pc.createAnswer())
    await new Promise((resolve) => {
      if (here.iceGatheringState === "complete") return resolve()
      const t = setTimeout(resolve, 4000)
      here.addEventListener("icegatheringstatechange", () => { if (here.iceGatheringState === "complete") { clearTimeout(t); resolve() } })
    })
    if (pc !== here || peer !== mine) return
    up({ kind: "answer", peer: mine, sdp: here.localDescription.sdp })
  } catch (e) {
    console.warn("[pendant-bridge] music link:", e)
    setStatus("failed"); drop({ bye: false }); retryLater()
  }
}

/** A message from RealmScreen for some listener — acted on only if it's for this browser. */
export function onListenDown(m) {
  if (!m || repeat(m.mid) || !peer || m.peer !== peer) return
  if (m.kind === "offer" && typeof m.sdp === "string" && !pc) onOffer(m.sdp)
  else if (m.kind === "nope") { clearTimeout(helloT); drop({ bye: false }); setStatus(m.why === "full" ? "full" : "failed"); retryLater() }
}

/** `music.rtc` from RealmScreen (every relay-linked window gets it): to every client, and to this one. */
export function musicRtcDown(msg) {
  const m = { kind: msg?.kind, peer: msg?.peer, sdp: msg?.sdp, why: msg?.why, mid: msg?.mid }
  emit({ t: "music.rtc", down: m })
  onListenDown(m)
  return { ok: true }
}

/** Socket `music.rtc`: a listener's message for RealmScreen (linked window passes it on), or RealmScreen's for a listener. */
export function onListenSocket(m) {
  if (m?.up && linkedHere() && sender) { sender(m.up); return true }
  if (m?.down) { onListenDown(m.down); return true }
  return false
}

// ── the panel's switch + slider ───────────────────────────────
export function setListening(on) {
  write(ON_KEY, on ? "1" : "0")
  if (on) start()
  else { drop(); letTabGo(); setStatus("off") }
  try { onChange() } catch { /* panel gone */ }
}
export function setListenVol(v) {
  write(VOL_KEY, String(listenVol(v)))
  settle(0.15)
}

// the main menu marks <body> while it plays its own music (scripts/main-menu.js)
const menuMusicUp = () => { try { return document.body?.dataset?.pbMenuMusic === "1" } catch { return false } }
Hooks.once("ready", () => { hushMenu = menuMusicUp(); if (isOn()) setTimeout(start, 1500) })
Hooks.on("pendantBridgeAudioProfile", () => settle(1))                         // new Sound levels saved
Hooks.on("globalPlaylistVolumeChanged", () => settle(0.15))                    // Foundry's own Music slider
Hooks.on("pendantBridgeSoundCheck", (on) => { hushCheck = !!on; settle(on ? 0.6 : 1.5) })   // Sound levels testing
Hooks.on("pendantBridgeMainMenu", (m) => { hushMenu = !!(m?.on && m?.music); settle(hushMenu ? 1 : 2) })   // the menu's own music in front
Hooks.on("pendantBridgeLive", (live) => {
  if (!isOn()) return
  if (live && !pc) start()
  else if (!live) { drop({ bye: false }); setStatus("idle") }
})
