// ── audio-calibrator.js — "Sound levels": each player sets their own hearing once ────────────────
//
// What the main menu's Settings button opens: a small calibration scene in the menu's own look (its button
// font and colours, the caption rule). Three marks on one quiet → loud scale:
//   Can't hear   a soft steady chord rises from silence; the player presses "I hear it" — twice, each after a
//                slightly random wait (rising from silence is how hearing tests find the edge; two runs steady it)
//   Background   the menu's own music plays; the player drags the mark to where music should sit
//   Too loud     the chord rises from their background; they press "Too loud" — it stops there (never past full)
// Every mark stays draggable afterwards (the sound plays at that level while dragged). Save keeps it on the
// player's own account and sets Foundry's own music / ambient / interface volumes from it (still theirs to move);
// RealmScreen's music (Hear it here, scripts/music-listen.js) rests at their background. Saved on the (V13+: a "user" setting; per browser before that) — never a world setting.
// The maths is scripts/audio-profile.js.
//
// API: game.modules.get("pendant-bridge").api.audioProfile
//   .get()                 the player's profile { floor, background, ceiling, set }
//   .level(base, kind?)    their own volume for a sound at `base` (0–1, 0.5 = background)
//   .open()                opens Sound levels
// Hooks: "pendantBridgeAudioProfile" (profile) on save · "pendantBridgeSoundCheck" (true / false) while open,
// so the menu can hush its own music during the test.

import { normalizeProfile, personalLevel, setMark, PROFILE_DEFAULT, gainToPos, posToGain, heardToFloor, tooLoudToCeiling, foundryVolumes } from "./audio-profile.js"
import { normalizeMenus, menuAt } from "./main-menu-model.js"

const MOD = "pendant-bridge"
const KEY = "audioProfile"
const ROOT = "pb-sound-levels"

export const getProfile = () => { try { return normalizeProfile(game.settings.get(MOD, KEY)) } catch { return normalizeProfile(null) } }
export const level = (base, _kind = "music") => personalLevel(getProfile(), base)

// ── sound: one gain the whole scene plays through; a steady chord or the menu's music ──
function menuMusicSrc() {
  try { const c = normalizeMenus(game.settings.get(MOD, "mainMenu")); return (menuAt(c) || c.menus[0])?.music?.src || "" } catch { return "" }
}
class TestSound {
  ctx = null; out = null; chord = null; music = null; musicNode = null; kind = ""
  #ensure() {
    if (this.ctx) return true
    const AC = window.AudioContext || window.webkitAudioContext
    if (!AC) return false
    this.ctx = new AC(); this.out = this.ctx.createGain(); this.out.gain.value = 0; this.out.connect(this.ctx.destination)
    return true
  }
  /** "chord" (steady, for the edges) or "music" (the menu's own, for background). */
  async use(kind) {
    if (!this.#ensure()) return
    if (this.ctx.state === "suspended") await this.ctx.resume().catch(() => {})
    if (kind === this.kind) return
    this.#stopSources()
    this.kind = kind
    const src = kind === "music" ? menuMusicSrc() : ""
    if (src) {
      this.music = new Audio(src); this.music.loop = true; this.music.crossOrigin = "anonymous"
      this.musicNode = this.ctx.createMediaElementSource(this.music); this.musicNode.connect(this.out)
      try { await this.music.play(); return } catch { this.#stopSources(); this.kind = "chord" }
    }
    // a soft, steady chord with a slow swell — even loudness, easy to judge
    const bus = this.ctx.createGain(); bus.gain.value = 0.22; bus.connect(this.out)
    const lfo = this.ctx.createOscillator(); lfo.frequency.value = 0.18; const lg = this.ctx.createGain(); lg.gain.value = 0.05; lfo.connect(lg); lg.connect(bus.gain); lfo.start()
    const oscs = [196, 246.94, 293.66, 392].map((f, i) => { const o = this.ctx.createOscillator(); o.type = i === 3 ? "triangle" : "sine"; o.frequency.value = f; o.connect(bus); o.start(); return o })
    this.chord = { bus, lfo, oscs }
  }
  get gain() { return this.out ? this.out.gain.value : 0 }
  set(g, secs = 0.05) { if (this.out) { this.out.gain.cancelScheduledValues(this.ctx.currentTime); this.out.gain.setTargetAtTime(Math.max(0, Math.min(1, g)), this.ctx.currentTime, secs) } }
  /** Rise smoothly from gain a to b over `secs` (even steps in decibels). */
  rise(a, b, secs) {
    const t = this.ctx.currentTime, g = this.out.gain
    g.cancelScheduledValues(t); g.setValueAtTime(Math.max(a, 1e-4), t); g.exponentialRampToValueAtTime(Math.max(b, 1e-4), t + secs)
  }
  hold() { const v = this.out.gain.value; this.out.gain.cancelScheduledValues(this.ctx.currentTime); this.out.gain.setValueAtTime(v, this.ctx.currentTime); return v }
  #stopSources() {
    if (this.chord) { for (const o of [...this.chord.oscs, this.chord.lfo]) try { o.stop() } catch { /* */ } this.chord.bus.disconnect(); this.chord = null }
    if (this.music) { this.music.pause(); this.musicNode?.disconnect(); this.music.removeAttribute("src"); this.music.load(); this.music = null; this.musicNode = null }
    this.kind = ""
  }
  close() { this.#stopSources(); this.ctx?.close().catch(() => {}); this.ctx = null; this.out = null }
}

// ── the scene ──────────────────────────────────────────────────
const MARKS = [["floor", "Can't hear"], ["background", "Background"], ["ceiling", "Too loud"]]
const LINES = { floor: "Press when you hear it", background: "Drag to where music sits", ceiling: "Press when it's too loud", done: "" }
const pctX = (g) => `${(gainToPos(g) * 100).toFixed(2)}%`

/** The menu's own look (button font + colours), or quiet defaults when it isn't showing. */
function menuLook() {
  const nav = document.querySelector("#pb-main-menu .pbm-buttons")
  const v = (k, d) => (nav?.style.getPropertyValue(k) || "").trim() || d
  return { color: v("--pbm-color", "#e8e2d2"), hover: v("--pbm-hover", "#f3d9a4"), glow: v("--pbm-glow", ".45"), font: nav?.style.fontFamily || "var(--font-primary, serif)" }
}

/** The scene's markup (exported for the harness preview). state = { p, step, now (gain|null), running, word } */
export function sceneHTML(state) {
  const { p, step } = state
  const marks = MARKS.map(([k, name]) => `
    <button type="button" class="pb-sl-mark${step === k ? " is-on" : ""}${k === "background" || state.done?.includes(k) ? " is-set" : ""}" data-mark="${k}" style="left:${pctX(p[k])}" aria-label="${name}">
      <span class="pb-sl-gem"></span><span class="pb-sl-name">${name}</span>
    </button>`).join("")
  const now = state.now == null ? "" : `<span class="pb-sl-now" style="left:${pctX(state.now)}"></span>`
  return `
    <div class="pb-sl-panel">
      <div class="pb-sl-title">Sound levels</div>
      <div class="pb-sl-rule"><i></i><b></b><i></i></div>
      <div class="pb-sl-scale">
        <span class="pb-sl-track"></span>
        <span class="pb-sl-band" style="left:${pctX(p.floor)};right:calc(100% - ${pctX(p.ceiling)})"></span>
        ${now}${marks}
      </div>
      <div class="pb-sl-step">
        <div class="pb-sl-line">${LINES[step] ?? ""}</div>
        ${state.word ? `<button type="button" class="pb-sl-go${state.running ? " is-live" : ""}" data-act="go">${state.word}</button>` : ""}
      </div>
      <nav class="pb-sl-foot">
        <button type="button" data-act="save">Save</button>
        <button type="button" data-act="back">Back</button>
      </nav>
    </div>`
}

/** Saving sets Foundry's own music / ambient / interface volumes from the profile (the "normal" each starts at);
 *  the player can still move Foundry's sliders afterwards. */
async function applyToFoundry(profile) {
  const v = foundryVolumes(profile)
  if (!v) return
  for (const [k, val] of [["globalPlaylistVolume", v.music], ["globalAmbientVolume", v.ambient], ["globalInterfaceVolume", v.interface]]) {
    try { await game.settings.set("core", k, Math.round(val * 1000) / 1000) } catch (e) { console.warn("[pendant-bridge] sound levels: " + k, e) }
  }
}

let open = null   // the scene while it's up

export function openSoundLevels() {
  if (open) return
  const look = menuLook()
  const root = document.createElement("div")
  root.id = ROOT
  root.style.setProperty("--pbm-color", look.color); root.style.setProperty("--pbm-hover", look.hover); root.style.setProperty("--pbm-glow", look.glow)
  root.style.fontFamily = look.font
  document.body.appendChild(root)
  const sound = new TestSound()
  const was = getProfile()
  const s = { p: was.set ? was : normalizeProfile(PROFILE_DEFAULT), step: was.set ? "done" : "floor", now: null, running: false, word: "", done: was.set ? ["floor", "ceiling"] : [], runs: [], timer: null }
  const words = () => { s.word = s.step === "floor" ? (s.running ? "I hear it" : "Listen") : s.step === "background" ? "Sounds right" : s.step === "ceiling" ? (s.running ? "Too loud" : "Listen") : "" }
  let raf = 0
  const paint = () => { words(); root.innerHTML = sceneHTML(s) }
  const follow = () => {   // the glow on the scale follows the sound while it rises
    cancelAnimationFrame(raf)
    const tick = () => { if (!s.running) return; s.now = sound.gain; const n = root.querySelector(".pb-sl-now"); if (n) n.style.left = pctX(s.now); raf = requestAnimationFrame(tick) }
    raf = requestAnimationFrame(tick)
  }
  const stopRun = () => { s.running = false; clearTimeout(s.timer); cancelAnimationFrame(raf) }
  const go = async () => {
    if (s.step === "floor" || s.step === "ceiling") {
      if (!s.running) {   // start a rise
        await sound.use("chord")
        s.running = true
        const up = s.step === "floor" ? [0.0008, 0.35, 16] : [Math.max(s.p.background, 0.02), 1, 14]
        sound.set(s.step === "floor" ? 0 : up[0], 0.02)
        s.timer = setTimeout(() => { sound.rise(...up); follow() }, s.step === "floor" ? 500 + Math.random() * 1500 : 300)
        s.now = s.step === "floor" ? 0.0008 : up[0]; paint(); return
      }
      const heard = sound.hold(); stopRun()
      if (s.step === "floor") {
        sound.set(0, 0.05)
        s.runs.push(heard)
        if (s.runs.length < 2) { s.now = heard; paint(); s.timer = setTimeout(go, 900); return }   // once more
        s.p = setMark(s.p, "floor", heardToFloor(s.runs)); s.runs = []; s.done = [...new Set([...s.done, "floor"])]
        s.step = "background"; s.now = s.p.background; await sound.use("music"); sound.set(s.p.background, 0.4); paint(); return
      }
      sound.set(s.p.background, 0.3)
      s.p = setMark(s.p, "ceiling", tooLoudToCeiling(heard)); s.done = [...new Set([...s.done, "ceiling"])]
      s.step = "done"; s.now = null; sound.set(0, 0.6); paint(); return
    }
    if (s.step === "background") { s.step = "ceiling"; s.now = s.p.background; sound.set(0, 0.3); paint() }
  }
  // drag a mark: it moves along the scale and the sound plays at that level (the music for background)
  const drag = async (e, k) => {
    e.preventDefault(); stopRun()
    const scale = root.querySelector(".pb-sl-scale").getBoundingClientRect()
    await sound.use(k === "background" ? "music" : "chord")
    const move = (ev) => {
      const g = posToGain((ev.clientX - scale.left) / scale.width)
      s.p = setMark(s.p, k, g); s.now = s.p[k]; sound.set(s.p[k])
      for (const [m] of MARKS) { const el = root.querySelector(`[data-mark="${m}"]`); if (el) el.style.left = pctX(s.p[m]) }
      const band = root.querySelector(".pb-sl-band"); if (band) { band.style.left = pctX(s.p.floor); band.style.right = `calc(100% - ${pctX(s.p.ceiling)})` }
    }
    const up = () => { removeEventListener("pointermove", move); removeEventListener("pointerup", up); if (s.step !== "background") sound.set(0, 0.4); s.now = s.step === "background" ? s.p.background : null; paint() }
    move(e); addEventListener("pointermove", move); addEventListener("pointerup", up)
  }
  const close = async (save) => {
    stopRun()
    if (save) {
      const p = { ...s.p, set: true }
      try { await game.settings.set(MOD, KEY, p) } catch (e) { console.warn("[pendant-bridge] sound levels", e) }
      await applyToFoundry(p)
      Hooks.callAll("pendantBridgeAudioProfile", normalizeProfile(p))
    }
    sound.set(0, 0.15); setTimeout(() => sound.close(), 400)
    removeEventListener("keydown", onKey, true)
    root.classList.add("is-gone"); setTimeout(() => root.remove(), 350)
    open = null
    Hooks.callAll("pendantBridgeSoundCheck", false)
  }
  const onKey = (e) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(false) }
    else if ((e.key === " " || e.key === "Enter") && s.word) { e.preventDefault(); e.stopPropagation(); go() }
  }
  root.addEventListener("pointerdown", (e) => {
    const m = e.target.closest("[data-mark]")
    if (m) {   // a mark: drag it; a plain tap on Can't hear / Too loud while not dragging re-runs that test
      const k = m.dataset.mark
      if (s.step !== k && k !== "background" && !e.target.closest(".pb-sl-gem")) { stopRun(); s.step = k; s.now = null; sound.set(0, 0.2); paint(); return }
      return drag(e, k)
    }
  })
  root.addEventListener("click", (e) => {
    const a = e.target.closest("[data-act]")?.dataset.act
    if (a === "go") go(); else if (a === "save") close(true); else if (a === "back") close(false)
    else if (e.target === root) close(false)
  })
  addEventListener("keydown", onKey, true)
  open = { close }
  paint()
  if (s.step === "done") { s.now = null; paint() }
  Hooks.callAll("pendantBridgeSoundCheck", true)
}

Hooks.once("init", () => {
  const userScope = (game.release?.generation || 0) >= 13
  game.settings.register(MOD, KEY, { scope: userScope ? "user" : "client", config: false, type: Object, default: PROFILE_DEFAULT })
})
Hooks.once("setup", () => {
  try {
    const mod = game.modules.get(MOD)
    if (mod) mod.api = Object.assign(mod.api || {}, { audioProfile: { get: getProfile, level, open: openSoundLevels } })
  } catch { /* */ }
})
