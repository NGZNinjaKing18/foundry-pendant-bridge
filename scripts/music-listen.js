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
// No fallback: if this network can't make a direct link, the panel says so.
// ──────────────────────────────────────────────────────────────

import { realmLive, linkedHere } from "./live.js"
import { listenLevel } from "./audio-profile.js"
import { getProfile } from "./audio-calibrator.js"

const MOD = "pendant-bridge"
const CHANNEL = `module.${MOD}`
const ON_KEY = `${MOD}.musicListen`
const VOL_KEY = `${MOD}.musicListenVol`
const ICE_SERVERS = [{ urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] }]
const HELLO_WAIT_MS = 15000
const RETRY_MS = 20000

// ── pure (exported for tests) ─────────────────────────────────
/** Listening on? A choice made in this browser wins; otherwise players yes, GM no. */
export function listenOn(stored, isGM) {
  if (stored === "1") return true
  if (stored === "0") return false
  return !isGM
}
/** 0..1 from what's stored (default 0.8). */
export function listenVol(stored) {
  const n = Number(stored)
  return stored == null || stored === "" || !Number.isFinite(n) ? 0.8 : Math.max(0, Math.min(1, n))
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
}
/** The row at the top of the music panel. */
export function listenHtml({ on, status, vol }, esc) {
  const pct = Math.round(listenVol(vol) * 100)
  const note = STATUS_TEXT[status] || ""
  return `<div class="pb-music-listen${on ? " pb-music-listen-on" : ""}" style="--pct:${pct}%">` +
    `<label class="checkbox"><input type="checkbox" data-pbm="listen"${on ? " checked" : ""}> Hear it here</label>` +
    (on ? `<input type="range" min="0" max="100" step="1" value="${pct}" data-pbm="lvol" aria-label="Music volume here">` : "") +
    (on && note ? `<span class="pb-music-listen-note${status === "failed" || status === "full" ? " pb-music-listen-bad" : ""}">${esc(note)}</span>` : "") +
    `</div>`
}

// ── state ─────────────────────────────────────────────────────
let sender = null                 // the linked window's send (main.js)
let onChange = () => {}           // the panel's redraw
let status = "off"
let pc = null, peer = null, audio = null
let helloT = 0, retryT = 0, dropT = 0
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
// their background; uncalibrated, the slider as it is
const playVol = () => listenLevel(getProfile(), vol())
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
  if (audio) { try { audio.pause(); audio.srcObject = null } catch { /* gone */ } }
}

function retryLater() {
  clearTimeout(retryT)
  retryT = setTimeout(() => { if (isOn() && realmLive()) start() }, RETRY_MS)
}

/** Ask RealmScreen for a link (again). */
export function start() {
  drop()
  if (!isOn()) { setStatus("off"); return }
  if (!realmLive()) { setStatus("idle"); return }
  if (typeof RTCPeerConnection !== "function") { setStatus("failed"); return }
  peer = `${game.user?.id || "u"}.${Math.random().toString(36).slice(2, 10)}`
  setStatus("connecting")
  up({ kind: "hello", peer, user: game.user?.id || "" })
  helloT = setTimeout(() => { if (!pc) { setStatus("failed"); retryLater() } }, HELLO_WAIT_MS)
}

function play() {
  if (!audio) return
  audio.volume = playVol()
  audio.play().then(() => { if (pc?.connectionState === "connected") setStatus("on") }).catch(() => {
    setStatus("click")
    const go = () => { window.removeEventListener("pointerdown", go, true); window.removeEventListener("keydown", go, true); play() }
    window.addEventListener("pointerdown", go, true)
    window.addEventListener("keydown", go, true)
  })
}

async function onOffer(sdp) {
  clearTimeout(helloT)
  const mine = peer
  try {
    pc = new RTCPeerConnection({ iceServers: ICE_SERVERS })
    const here = pc
    if (!audio) { audio = new Audio(); audio.autoplay = false }
    pc.ontrack = (e) => { audio.srcObject = e.streams?.[0] || new MediaStream([e.track]); play() }
    pc.onconnectionstatechange = () => {
      if (pc !== here) return
      const s = here.connectionState
      clearTimeout(dropT)
      if (s === "connected") { if (status !== "click") setStatus(audio && !audio.paused ? "on" : "connecting"); if (audio?.paused) play() }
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
  else { drop(); setStatus("off") }
  try { onChange() } catch { /* panel gone */ }
}
export function setListenVol(v) {
  write(VOL_KEY, String(listenVol(v)))
  if (audio) audio.volume = playVol()
}

Hooks.once("ready", () => { if (isOn()) setTimeout(start, 1500) })
Hooks.on("pendantBridgeAudioProfile", () => { if (audio) audio.volume = playVol() })   // new sound levels saved
Hooks.on("pendantBridgeLive", (live) => {
  if (!isOn()) return
  if (live && !pc) start()
  else if (!live) { drop({ bye: false }); setStatus("idle") }
})
