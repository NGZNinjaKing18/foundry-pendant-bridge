// ── audio-calibrator.js — "Sound levels": each player sets their own hearing once ────────────────
//
// What the main menu's Settings button opens: a small calibration scene in the menu's own look (its button
// font and colours, the caption rule). Three steps, one at a time, all worked the same way — a sound plays,
// Quieter / Louder (or ← →, hold to keep going) move it on a quiet → loud meter, Next keeps it:
//   Can't hear   a soft steady chord, starting clearly audible → Quieter until they just can't hear it
//   Background   the menu's own music → as loud as background music should be, still easy to talk over
//   Too loud     the menu's music again, starting at their background → Louder until it's too loud
// It only goes forward (Start over at the end); Save is the last step; Close / Esc leaves without saving. Save keeps it on the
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

import { normalizeProfile, personalLevel, setMark, PROFILE_DEFAULT, gainToPos, posToGain, foundryVolumes } from "./audio-profile.js"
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
  #stopSources() {
    if (this.chord) { for (const o of [...this.chord.oscs, this.chord.lfo]) try { o.stop() } catch { /* */ } this.chord.bus.disconnect(); this.chord = null }
    if (this.music) { this.music.pause(); this.musicNode?.disconnect(); this.music.removeAttribute("src"); this.music.load(); this.music = null; this.musicNode = null }
    this.kind = ""
  }
  close() { this.#stopSources(); this.ctx?.close().catch(() => {}); this.ctx = null; this.out = null }
}

// ── the scene ──────────────────────────────────────────────────
const STEPS = [["floor", "Can't hear"], ["background", "Background"], ["ceiling", "Too loud"]]

/** The menu's own look (button font + colours), or quiet defaults when it isn't showing. */
function menuLook() {
  const nav = document.querySelector("#pb-main-menu .pbm-buttons")
  const v = (k, d) => (nav?.style.getPropertyValue(k) || "").trim() || d
  return { color: v("--pbm-color", "#e8e2d2"), hover: v("--pbm-hover", "#f3d9a4"), glow: v("--pbm-glow", ".45"), font: nav?.style.fontFamily || "var(--font-primary, serif)" }
}

/**
 * What the scene shows for its step: where you are, plain words on what to do, and Next / Save.
 * Every step works the same way: a sound plays, Quieter / Louder (or ← →) move it, Next keeps it.
 */
export function sceneWords(s) {
  const n = STEPS.findIndex(([k]) => k === s.step) + 1
  const head = n ? `Step ${n} of 3` : ""
  const what = s.tone ? "tone" : "music"
  if (s.step === "done") return { head: "", title: "All set", help: ["Save to use these levels for Foundry's music and sounds,", "and for the music RealmScreen sends you."], go: "Save" }
  if (s.step === "floor") return { head, title: "Can't hear", help: ["A soft tone is playing. Press Quieter until you just can't hear it anymore,", "then press Next."], go: "Next" }
  if (s.step === "background") return { head, title: "Background", help: [`Make the ${what} playing, as loud as background music should be,`, "while not too loud to talk over and hear others. Then press Next."], go: "Next" }
  return { head, title: "Too loud", help: [`Press Louder until the ${what} is too loud,`, "then press Next."], go: "Next" }
}

/** The scene's markup (exported for the harness preview). */
export function sceneHTML(s) {
  const w = sceneWords(s)
  const adjust = s.step !== "done"
  const fill = adjust ? gainToPos(s.p[s.step]) * 100 : 0
  const meter = !adjust ? "" : `
      <div class="pb-sl-meter-row">
        <button type="button" class="pb-sl-nudge" data-act="down">Quieter</button>
        <div class="pb-sl-meter" aria-hidden="true">
          <span class="pb-sl-fill" style="width:${fill.toFixed(2)}%"></span>
          <span class="pb-sl-ends"><i>Quiet</i><i>Loud</i></span>
        </div>
        <button type="button" class="pb-sl-nudge" data-act="up">Louder</button>
      </div>`
  const dots = STEPS.map(([k]) => `<i class="${s.step === k ? "is-on" : s.done.includes(k) ? "is-set" : ""}"></i>`).join("")
  return `
    <div class="pb-sl-panel">
      <div class="pb-sl-title">Sound levels</div>
      <div class="pb-sl-rule"><i></i><b></b><i></i></div>
      <div class="pb-sl-head"><span class="pb-sl-dots" aria-hidden="true">${dots}</span>${w.head}</div>
      <div class="pb-sl-name">${w.title}</div>
      <div class="pb-sl-help">${w.help.map(l => `<div>${l}</div>`).join("")}</div>
      ${meter}
      <div class="pb-sl-step">
        <button type="button" class="pb-sl-go" data-act="go">${w.go}</button>
        <div class="pb-sl-key">or press Space${adjust ? " · ← → to change" : ""}</div>
      </div>
      <nav class="pb-sl-foot">${s.step === "done" ? `<button type="button" data-act="over">Start over</button>` : ""}<button type="button" data-act="close">Close</button></nav>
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
const NUDGE = 2 / 60   // Quieter / Louder: 2 dB a press, on the meter's decibel scale
const GAP_DB = 2 / 60   // too loud stays at least this far over background (it never pushes background down)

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
  // step: floor · background · ceiling · done
  const s = { p: was.set ? was : normalizeProfile(PROFILE_DEFAULT), step: "floor", done: [], tone: false }
  const paint = () => { root.innerHTML = sceneHTML(s) }
  const meter = () => { const f = root.querySelector(".pb-sl-fill"); if (f && s.step !== "done") f.style.width = `${(gainToPos(s.p[s.step]) * 100).toFixed(2)}%` }
  const nextStep = () => STEPS.map(([k]) => k).find(k => !s.done.includes(k)) || "done"

  const goTo = async (k) => {
    s.step = k
    if (k === "floor") {
      // start clearly audible (9 dB over their last can't-hear) so there is something to turn down
      s.p = setMark(s.p, "floor", Math.min(posToGain(gainToPos(s.p.floor) + 9 / 60), s.p.background * 0.7))
      await sound.use("chord"); s.tone = true
    } else if (k === "background") {
      await sound.use("music"); s.tone = sound.kind !== "music"
    } else if (k === "ceiling") {
      // start at their background: from there, up until it's too loud
      s.p = { ...s.p, ceiling: posToGain(gainToPos(s.p.background) + GAP_DB) }
      await sound.use("music"); s.tone = sound.kind !== "music"
    }
    sound.set(k === "done" ? 0 : s.p[k], 0.3)
    paint()
  }
  const setLevel = (pos) => {
    const k = s.step
    if (k === "done") return
    if (k === "ceiling") pos = Math.max(pos, gainToPos(s.p.background) + GAP_DB)
    s.p = setMark(s.p, k, posToGain(Math.max(0, Math.min(1, pos))))
    sound.set(s.p[k]); meter()
  }
  const nudge = (dir) => setLevel(gainToPos(s.p[s.step]) + dir * NUDGE)
  const go = () => {
    if (s.step === "done") return close(true)
    s.done = [...new Set([...s.done, s.step])]
    return goTo(nextStep())
  }
  const close = async (save) => {
    stopHold()
    if (save) {
      const p = { ...s.p, set: true }
      try { await game.settings.set(MOD, KEY, p) } catch (e) { console.warn("[pendant-bridge] sound levels", e) }
      await applyToFoundry(p)
      Hooks.callAll("pendantBridgeAudioProfile", normalizeProfile(p))
    }
    sound.set(0, 0.15); setTimeout(() => sound.close(), 400)
    removeEventListener("keydown", onKey, true)
    removeEventListener("pointerup", stopHold)
    root.classList.add("is-gone"); setTimeout(() => root.remove(), 350)
    open = null
    Hooks.callAll("pendantBridgeSoundCheck", false)
  }
  // holding Quieter / Louder keeps going (after a short pause), like holding an arrow key
  let hold = 0
  const stopHold = () => { clearTimeout(hold); clearInterval(hold); hold = 0 }
  root.addEventListener("pointerdown", (e) => {
    const a = e.target.closest(".pb-sl-nudge")?.dataset.act
    if (!a) return
    e.preventDefault(); stopHold()
    const dir = a === "up" ? 1 : -1
    nudge(dir)
    hold = setTimeout(() => { hold = setInterval(() => nudge(dir), 110) }, 380)
  })
  root.addEventListener("pointerleave", stopHold, true)
  addEventListener("pointerup", stopHold)
  const onKey = (e) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(false) }
    else if (e.key === " " || e.key === "Enter") { e.preventDefault(); e.stopPropagation(); if (!e.repeat) go() }
    else if (s.step !== "done" && (e.key === "ArrowLeft" || e.key === "ArrowRight")) { e.preventDefault(); e.stopPropagation(); nudge(e.key === "ArrowRight" ? 1 : -1) }
  }
  root.addEventListener("click", (e) => {
    const a = e.target.closest("[data-act]")?.dataset.act
    if (a === "go") go(); else if (a === "close") close(false)
    else if (a === "over") { s.done = []; goTo("floor") }
  })
  addEventListener("keydown", onKey, true)
  open = { close }
  goTo("floor")   // starts step 1's tone (and paints) — inside the Settings click, so the browser lets it play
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
