// ── audio-calibrator.js — "Sound levels": each player sets their own hearing once ────────────────
//
// What the main menu's Settings button opens: a small calibration scene in the menu's own look (its button
// font and colours, the caption rule). Three steps in a fixed row — Can't hear · Background · Too loud — with one
// quiet → loud meter under them that fills with the sound playing now, and one line + one button that always say
// what to do next:
//   Can't hear   Start → a soft steady chord rises from silence → "I hear it" — twice, after a slightly random wait
//                (rising from silence is how hearing tests find the edge; two runs steady it)
//   Background   the menu's own music plays; Quieter / Louder (or ← →, or drag the meter) → Next
//   Too loud     Start → the chord rises from their background → "Too loud" (never past full)
// Any step can be tapped to redo it; Save is the last step; Close / Esc leaves without saving. Save keeps it on the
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
const STEPS = [["floor", "Can't hear"], ["background", "Background"], ["ceiling", "Too loud"]]
const pctX = (g) => `${(gainToPos(g) * 100).toFixed(2)}%`

/** The menu's own look (button font + colours), or quiet defaults when it isn't showing. */
function menuLook() {
  const nav = document.querySelector("#pb-main-menu .pbm-buttons")
  const v = (k, d) => (nav?.style.getPropertyValue(k) || "").trim() || d
  return { color: v("--pbm-color", "#e8e2d2"), hover: v("--pbm-hover", "#f3d9a4"), glow: v("--pbm-glow", ".45"), font: nav?.style.fontFamily || "var(--font-primary, serif)" }
}

/**
 * What the scene shows for its state — one line and one big button, always matching what's happening now.
 * phase: "ready" (before a test) · "rising" (the tone is climbing) · "again" (the pause before the 2nd can't-hear run)
 */
export function sceneWords(s) {
  if (s.step === "done") return { line: "All set", go: "Save", tally: "" }
  if (s.step === "background") return { line: "Set the music where it should sit", go: "Next", tally: "" }
  const tally = s.step === "floor" && s.phase !== "ready" ? `${Math.min(s.runs.length + 1, 2)} of 2` : ""
  if (s.phase === "again") return { line: "Once more", go: "", tally }
  if (s.phase === "rising") return { line: s.step === "floor" ? "Press as soon as you hear it" : "Press when it gets too loud", go: s.step === "floor" ? "I hear it" : "Too loud", tally }
  return { line: s.step === "floor" ? "A soft tone will rise from silence" : "The tone will rise from your background", go: "Start", tally }
}

/** The scene's markup (exported for the harness preview). */
export function sceneHTML(s) {
  const w = sceneWords(s)
  const steps = STEPS.map(([k, name]) => `
    <button type="button" class="pb-sl-tab${s.step === k ? " is-on" : ""}${s.done.includes(k) ? " is-set" : ""}" data-step="${k}">
      <span class="pb-sl-gem"></span><span class="pb-sl-name">${name}</span>
    </button>`).join(`<span class="pb-sl-join"></span>`)
  // the meter: quiet → loud; fills to the sound playing now; small ticks at the levels already set
  const ticks = STEPS.filter(([k]) => s.done.includes(k) && k !== s.step).map(([k]) => `<span class="pb-sl-tick" style="left:${pctX(s.p[k])}"></span>`).join("")
  const fill = s.now == null ? 0 : gainToPos(s.now) * 100
  const adjust = s.step === "background"
  return `
    <div class="pb-sl-panel">
      <div class="pb-sl-title">Sound levels</div>
      <div class="pb-sl-rule"><i></i><b></b><i></i></div>
      <nav class="pb-sl-steps">${steps}</nav>
      <div class="pb-sl-meter-row">
        ${adjust ? `<button type="button" class="pb-sl-nudge" data-act="down" aria-label="Quieter">−</button>` : ""}
        <div class="pb-sl-meter${adjust ? " is-drag" : ""}${s.phase === "rising" ? " is-live" : ""}">
          <span class="pb-sl-fill" style="width:${fill.toFixed(2)}%"></span>${ticks}
          <span class="pb-sl-ends"><i>Quiet</i><i>Loud</i></span>
        </div>
        ${adjust ? `<button type="button" class="pb-sl-nudge" data-act="up" aria-label="Louder">+</button>` : ""}
      </div>
      <div class="pb-sl-step">
        <div class="pb-sl-line">${w.line}${w.tally ? ` <span class="pb-sl-tally">${w.tally}</span>` : ""}</div>
        <button type="button" class="pb-sl-go${s.phase === "rising" ? " is-live" : ""}" data-act="go"${w.go ? "" : " hidden"}>${w.go || "&nbsp;"}</button>
      </div>
      <nav class="pb-sl-foot"><button type="button" data-act="close">Close</button></nav>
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
const NUDGE = 1.5 / 60   // Quieter / Louder: 1.5 dB a press, on the meter's decibel scale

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
  // step: floor · background · ceiling · done   phase: ready · rising · again
  const s = { p: was.set ? was : normalizeProfile(PROFILE_DEFAULT), step: "floor", phase: "ready", now: null, done: was.set ? ["floor", "background", "ceiling"] : [], runs: [], timer: null }
  if (was.set) { s.step = "done" }
  let raf = 0
  const paint = () => { root.innerHTML = sceneHTML(s) }
  const meter = () => { const f = root.querySelector(".pb-sl-fill"); if (f) f.style.width = `${(s.now == null ? 0 : gainToPos(s.now) * 100).toFixed(2)}%` }
  const follow = () => { cancelAnimationFrame(raf); const tick = () => { if (s.phase !== "rising") return; s.now = sound.gain; meter(); raf = requestAnimationFrame(tick) }; raf = requestAnimationFrame(tick) }
  const halt = () => { clearTimeout(s.timer); cancelAnimationFrame(raf) }
  const finish = (k) => { s.done = [...new Set([...s.done, k])] }
  // the next step not yet done (in order), else the end
  const nextStep = () => STEPS.map(([k]) => k).find(k => !s.done.includes(k)) || "done"

  const goTo = async (k) => {
    halt(); s.step = k; s.phase = "ready"; s.runs = []; s.armed = false
    if (k === "background") { await sound.use("music"); s.now = s.p.background; sound.set(s.p.background, 0.4) }
    else { s.now = k === "done" ? null : 0; sound.set(0, 0.3) }
    paint()
  }
  const rise = async () => {
    await sound.use("chord")
    s.phase = "rising"; s.armed = false
    const [a, b, secs] = s.step === "floor" ? [0.0008, 0.35, 16] : [Math.max(s.p.background, 0.02), 1, 14]
    sound.set(s.step === "floor" ? 0 : a, 0.02); s.now = s.step === "floor" ? 0 : a
    paint()
    // can't hear: a short, slightly random wait so nobody can press on a beat
    s.timer = setTimeout(() => {
      s.armed = true; sound.rise(a, b, secs); follow()
      s.timer = setTimeout(go, secs * 1000 + 300)   // reached the top with no press: take the top
    }, s.step === "floor" ? 400 + Math.random() * 1400 : 250)
  }
  const go = async () => {
    if (s.step === "done") return close(true)
    if (s.step === "background") { finish("background"); return goTo(nextStep()) }
    if (s.phase === "ready") return rise()
    if (s.phase !== "rising" || !s.armed) return   // pressed before the tone began: ignore it
    const heard = sound.hold(); halt(); s.now = heard
    if (s.step === "floor") {
      sound.set(0, 0.05); s.runs.push(heard)
      if (s.runs.length < 2) { s.phase = "again"; paint(); s.timer = setTimeout(rise, 1400); return }
      s.p = setMark(s.p, "floor", heardToFloor(s.runs)); finish("floor")
      return goTo(nextStep())
    }
    sound.set(0, 0.25)
    s.p = setMark(s.p, "ceiling", tooLoudToCeiling(heard)); finish("ceiling")
    return goTo(nextStep())
  }
  const setBackground = (g) => { s.p = setMark(s.p, "background", g); s.now = s.p.background; sound.set(s.p.background); meter() }
  const nudge = (dir) => setBackground(posToGain(gainToPos(s.p.background) + dir * NUDGE))
  const dragMeter = (e) => {
    e.preventDefault()
    const box = root.querySelector(".pb-sl-meter").getBoundingClientRect()
    const move = (ev) => setBackground(posToGain((ev.clientX - box.left) / box.width))
    const up = () => { removeEventListener("pointermove", move); removeEventListener("pointerup", up) }
    move(e); addEventListener("pointermove", move); addEventListener("pointerup", up)
  }
  const close = async (save) => {
    halt()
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
    else if (e.key === " " || e.key === "Enter") { e.preventDefault(); e.stopPropagation(); if (root.querySelector(".pb-sl-go:not([hidden])")) go() }
    else if (s.step === "background" && (e.key === "ArrowLeft" || e.key === "ArrowRight")) { e.preventDefault(); e.stopPropagation(); nudge(e.key === "ArrowRight" ? 1 : -1) }
  }
  root.addEventListener("pointerdown", (e) => { if (s.step === "background" && e.target.closest(".pb-sl-meter")) dragMeter(e) })
  root.addEventListener("click", (e) => {
    const tab = e.target.closest("[data-step]")
    if (tab) return goTo(tab.dataset.step)   // any step, any time: redo it
    const a = e.target.closest("[data-act]")?.dataset.act
    if (a === "go") go(); else if (a === "close") close(false); else if (a === "up") nudge(1); else if (a === "down") nudge(-1)
    else if (e.target === root) close(false)
  })
  addEventListener("keydown", onKey, true)
  open = { close }
  paint()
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
