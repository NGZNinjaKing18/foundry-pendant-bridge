// ──────────────────────────────────────────────────────────────
// A new day — when the campaign clock moves into a new day, every screen shows it like a game's
// title card (pendant-home _handoffs/foundry-next-ideas.md, picks 1 · 2 · 3).
//
//   1 day      the screen dims, the date writes itself in the main menu's caption look (font, colours,
//              the gold rule with its diamond), weekday over it, year + moons under it; then it lifts.
//   2+ days    the days flip past fast while the sun and moons spin round a sky dial on the card,
//              landing on today with "6 days passed" under it.
//   sound      the campaign's new-day sound (clock.daySound: bells · horn · drum · choir · chimes · none, made
//              here, no file) at the player's own Sound levels background; a soft tick per day while they flip.
//
// Trigger: clock.js's "pendantClockChanged". Only FORWARD moves of the same campaign (or the world date)
// show — any move that crosses midnight, hour steps included. The first clock after loading never shows,
// nor does a day passing under the main menu. Click, Esc or any key lifts it early.
// Player setting "New day": Card + sound (default) · Card only · Off. GM setting "New day look": Film bars (B, showFilm — the user's pick, default) · Title card (A).
//
// Labels for the days in between come from the calendar this user may see (calendar.js myCalendar(),
// wired by main.js: setDayCalendar); without it the flip counts days instead.
// ──────────────────────────────────────────────────────────────

import { normalizeMenus, menuAt } from "./main-menu-model.js"
import { level as audioLevel } from "./audio-calibrator.js"

const MOD = "pendant-bridge"
const ROOT = "pb-day-card"
const FONT_FILES = {   // the main menu's fonts (main-menu.js) — same family names, so they load once
  garineldo: ["PB Garineldo", "Garineldo.otf"],
  garineldo1: ["PB Garineldo No1", "GarineldoNo01.otf"],
  garineldo2: ["PB Garineldo No2", "GarineldoNo02.otf"],
  prida: ["PB Prida65", "Prida65.otf"],
}
const LOOK_DEFAULT = { font: "garineldo", color: "#f4ead2", line: "#eadfc4", accent: "#d0b040" }

const n = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d)
const arr = (v) => (Array.isArray(v) ? v : [])
const str = (v) => (typeof v === "string" ? v.trim() : "")
const f1 = (v) => Math.round(v * 10) / 10
const hex = (v, d) => (/^#[0-9a-f]{6}$/i.test(String(v || "")) ? v : d)

// ── pure parts (tests/dayChange.test.mjs) ──────────────────────
/** The clock's absolute day (worldTime counts whole days of the calendar + the hour). */
export function dayOf(c) {
  const t = n(c?.worldTime, NaN)
  if (!Number.isFinite(t)) return null
  return Math.floor(t / 3600 / Math.max(1, n(c?.hoursPerDay, 24)) + 1e-9)
}
/** How many days the move from `a` to `b` passed: > 0 only forward, in the same campaign (or both the world date). */
export function daysPassed(a, b) {
  if (!a || !b) return 0
  if ((a.campaignId || null) !== (b.campaignId || null)) return 0
  const da = dayOf(a), db = dayOf(b)
  return da == null || db == null ? 0 : Math.max(0, db - da)
}
/** Which days flip past for a jump of `days` ending on day `to` (always ends on `to`; at most `max` cards). */
export function flipDays(to, days, max = 12) {
  const N = Math.max(1, Math.floor(days))
  if (N <= max) return Array.from({ length: N }, (_, i) => to - N + 1 + i)
  return Array.from({ length: max }, (_, i) => to - Math.round((N - 1) * (1 - i / (max - 1))))
}
/** Seconds each card stays while they flip (shorter the more there are). */
export const flipBeat = (count) => Math.min(0.75, Math.max(0.18, 2.6 / Math.max(1, count)))

const ord = (d) => { const t = d % 100, o = d % 10; return `${d}${t >= 11 && t <= 13 ? "th" : o === 1 ? "st" : o === 2 ? "nd" : o === 3 ? "rd" : "th"}` }
/** { wd, day, year } for absolute day `k` from the calendar the user sees; null when it doesn't cover it. */
export function labelOf(cal, k) {
  const ms = arr(cal?.months)
  const m = ms.find(x => k >= x.k0 && k < x.k0 + x.len)
  if (!m) return null
  const i = k - m.k0
  const fest = m.festival ? m.name : m.fest?.[i] || null
  let num = 0
  for (let j = 0; j <= i; j++) if (m.festival || !m.fest?.[j]) num++
  const own = str(arr(m.dl)[i])
  const day = own || (m.festival ? `${m.name}${m.len > 1 ? ` ${num}` : ""}` : fest || `${ord(num)} of ${m.name}`)
  const w = parseInt(m.wd?.[i] || "0", 36) || 0
  return { wd: str(arr(cal.dayNames)[w]), day, year: str(m.yl) || String(m.year ?? "") }
}
/** "6 days passed", "A day passed"… */
export const passedWords = (d) => (d <= 1 ? "" : d === 7 ? "A week passed" : `${d} days passed`)

// ── the look: the main menu's caption (or its buttons) ─────────
function lookNow() {
  let c = null
  try { c = normalizeMenus(game.settings.get(MOD, "mainMenu")) } catch { return { ...LOOK_DEFAULT } }
  const menu = (() => { try { return menuAt(c) } catch { return null } })() || c.menus[0]
  if (!menu) return { ...LOOK_DEFAULT }
  const cap = menu.layers?.find(l => l.kind === "slides")?.caption
  if (cap) return { font: cap.font, color: cap.color, line: cap.line, accent: cap.accent }
  return { ...LOOK_DEFAULT, font: menu.buttons?.font || LOOK_DEFAULT.font, color: menu.buttons?.color || LOOK_DEFAULT.color }
}
const fontStack = (f) => (FONT_FILES[f] ? `"${FONT_FILES[f][0]}", var(--font-primary, serif)` : "var(--font-primary, serif)")
function ensureFonts() {
  if (document.getElementById("pb-main-menu-fonts")) return
  const base = `modules/${MOD}/assets/fonts/`
  const st = document.createElement("style")
  st.id = "pb-main-menu-fonts"
  st.textContent = Object.values(FONT_FILES).map(([fam, file]) => `@font-face{font-family:"${fam}";src:url("${base}${file}") format("opentype");font-display:block}`).join("")
  document.head.appendChild(st)
}

// ── drawing ───────────────────────────────────────────────────
function moonPath(cx, cy, r, p) {
  const k = Math.cos(2 * Math.PI * p), w = Math.abs(k) * r
  const lit = p < 0.5 ? 1 : 0, s2 = k > 0 ? 1 - lit : lit
  return `M${f1(cx)},${f1(cy - r)}A${f1(r)},${f1(r)} 0 0 ${lit} ${f1(cx)},${f1(cy + r)}A${f1(w)},${f1(r)} 0 0 ${s2} ${f1(cx)},${f1(cy - r)}Z`
}
const moonSvg = (cx, cy, r, m) => `<circle cx="${f1(cx)}" cy="${f1(cy)}" r="${f1(r)}" class="pbd-moon-dark"/><path d="${moonPath(cx, cy, r, n(m.phase))}" fill="${hex(m.color, "#d8d4c8")}"/>`
function moonsRow(c) {
  const ms = arr(c.moons)
  if (!ms.length) return ""
  let x = 0, s = ""
  for (const m of ms) { const r = Math.max(1.6, 9 * Math.min(1, n(m.rel, 1))); x += r; s += moonSvg(x, 11, r, m); x += r + 6 }
  const w = f1(Math.max(1, x - 6))
  return `<svg class="pbd-moons" viewBox="0 0 ${w} 22" style="aspect-ratio:${w}/22" aria-hidden="true">${s}</svg>`
}
/** The card's own sky dial (the Players-area dial, bigger): the sun + every moon on arms that spin from the centre. */
function dialSvg(c) {
  const sky = ["day", "twilight", "night"].includes(c.sky) ? c.sky : "night"
  let s = `<svg class="pbd-dial" viewBox="0 0 120 120" aria-hidden="true"><circle cx="60" cy="60" r="52" class="pbd-ground"/>` +
    `<path d="M8,60A52,52 0 0 1 112,60Z" class="pbd-sky pbd-sky-${sky}"/><circle cx="60" cy="60" r="52" class="pbd-ring"/>` +
    `<line x1="8" y1="60" x2="112" y2="60" class="pbd-horizon"/>`
  for (const m of arr(c.moons)) s += `<g class="pbd-arm pbd-arm-moon" data-angle="${n(m.angle)}">${moonSvg(60, 20, Math.max(1.2, 8 * Math.min(1, n(m.rel, 1))), m)}</g>`
  s += `<g class="pbd-arm pbd-arm-sun" data-angle="${n(c.sun?.angle)}"><circle cx="60" cy="20" r="7" class="pbd-sun"/></g></svg>`
  return s
}

function el(tag, cls, html) { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e }
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]))
const reduced = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches
const wait = (s) => new Promise(r => setTimeout(r, s * 1000))
const anim = (e, kf, o) => (typeof e.animate === "function" ? e.animate(kf, { fill: "both", easing: "cubic-bezier(.2,.7,.2,1)", ...o }) : null)

function dayBlock(lb) {
  const b = el("div", "pbd-day")
  const date = el("div", "pbd-date", esc(lb.day || ""))
  date.dataset.text = lb.day || ""
  b.append(el("div", "pbd-wd", esc(lb.wd || "")), date)
  return b
}

// ── sound: a dawn sting + a tick, made on the spot ─────────────
let actx = null
function ctx() {
  try { actx ||= new (window.AudioContext || window.webkitAudioContext)() } catch { return null }
  if (actx.state === "suspended") actx.resume().catch(() => {})
  return actx
}
function out(a, vol) {
  const g = a.createGain(); g.gain.value = vol
  // a short hall: noise that dies away
  const len = Math.floor(a.sampleRate * 2.6), ir = a.createBuffer(2, len, a.sampleRate)
  for (let ch = 0; ch < 2; ch++) { const d = ir.getChannelData(ch); for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3.2) }
  const verb = a.createConvolver(); verb.buffer = ir
  const wet = a.createGain(); wet.gain.value = 0.55
  g.connect(a.destination); g.connect(verb); verb.connect(wet); wet.connect(a.destination)
  return g
}
const vol = () => { try { return Math.max(0, Math.min(1, audioLevel(0.5, "interface"))) } catch { return 0.5 } }
/** The dawn sting: a low swell under three bell notes rising (a fifth, an octave, a ninth). */
export function playDawn(volume = vol()) {
  const a = ctx(); if (!a || volume <= 0) return
  const t0 = a.currentTime + 0.05, bus = out(a, volume * 0.9)
  const root = 146.83 // D3
  // the swell
  for (const [mul, gainV] of [[1, 0.16], [1.5, 0.09], [2, 0.06]]) {
    const o = a.createOscillator(), g = a.createGain(), lp = a.createBiquadFilter()
    o.type = "sawtooth"; o.frequency.value = root * mul; o.detune.value = (Math.random() - 0.5) * 8
    lp.type = "lowpass"; lp.frequency.setValueAtTime(300, t0); lp.frequency.linearRampToValueAtTime(1400, t0 + 1.6); lp.frequency.linearRampToValueAtTime(500, t0 + 4.2)
    g.gain.setValueAtTime(0, t0); g.gain.linearRampToValueAtTime(gainV, t0 + 1.4); g.gain.linearRampToValueAtTime(0, t0 + 4.4)
    o.connect(lp); lp.connect(g); g.connect(bus); o.start(t0); o.stop(t0 + 4.6)
  }
  // the bells
  ;[[2, 0.55], [3, 0.95], [4, 1.35], [4.5, 1.75]].forEach(([mul, at]) => {
    for (const [h, gv, dec] of [[1, 0.22, 2.8], [2.76, 0.07, 1.2], [5.4, 0.03, 0.6]]) {
      const o = a.createOscillator(), g = a.createGain()
      o.type = "sine"; o.frequency.value = root * mul * h
      g.gain.setValueAtTime(0, t0 + at); g.gain.linearRampToValueAtTime(gv, t0 + at + 0.012); g.gain.exponentialRampToValueAtTime(0.0001, t0 + at + dec)
      o.connect(g); g.connect(bus); o.start(t0 + at); o.stop(t0 + at + dec + 0.1)
    }
  })
}
/** A soft page-turn tick for each day flipping past. */
export function playTick(volume = vol()) {
  const a = ctx(); if (!a || volume <= 0) return
  const t0 = a.currentTime + 0.01, len = Math.floor(a.sampleRate * 0.08)
  const b = a.createBuffer(1, len, a.sampleRate), d = b.getChannelData(0)
  for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 4)
  const src = a.createBufferSource(), bp = a.createBiquadFilter(), g = a.createGain()
  src.buffer = b; bp.type = "bandpass"; bp.frequency.value = 2400; bp.Q.value = 0.8
  g.gain.value = volume * 0.35
  src.connect(bp); bp.connect(g); g.connect(a.destination); src.start(t0)
}

// ── the card ──────────────────────────────────────────────────
let showing = null   // { root, skip, from (the clock the card counts from), cut (remove at once) }

// sky colours the dial's upper half passes through as the sun goes round (night · twilight · day)
const SKY = { night: [21, 26, 48], twilight: [74, 52, 80], day: [47, 74, 110] }
const mixRgb = (a, b, t) => `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * t)).join(",")})`
/** The sky's colour with the sun at `deg` (0 = noon, top). Exported for tests. */
export function skyFill(deg) {
  const c = Math.cos(deg * Math.PI / 180)
  if (c >= 0.2) return mixRgb(SKY.twilight, SKY.day, Math.min(1, (c - 0.2) / 0.3))
  if (c >= -0.2) return mixRgb(SKY.night, SKY.twilight, (c + 0.2) / 0.4)
  return `rgb(${SKY.night.join(",")})`
}
/** Where the day lands: "dawn" · "day" · "dusk" · "night" — tints the light behind the card. Exported for tests. */
export function lightOf(c) {
  const a = n(c?.sun?.angle, Math.PI), cos = Math.cos(a), rising = Math.sin(a) < 0
  if (cos >= 0.25) return "day"
  if (cos >= -0.25) return rising ? "dawn" : "dusk"
  return "night"
}

/**
 * Show a new day. `clock` = the clock now; `days` = how many passed; `cal` = the calendar the user sees (optional).
 * opts.sound (default true). Returns a promise that settles when the card has lifted.
 */
export async function showNewDay(clock, days = 1, { cal = null, sound = true, look = null, from = null } = {}) {
  if (!clock) return
  const swap = !!showing           // a card already up: this one takes its place without the screen flashing
  if (showing) showing.cut()
  ensureFonts()
  const lk = look || lookNow()
  const to = dayOf(clock)
  const N = Math.max(1, Math.floor(days))
  const finalLb = { wd: clock.weekday || "", day: clock.dateDay || clock.date || "", year: clock.dateYear || "" }
  const flips = N > 1 && !reduced() ? flipDays(to, N) : [to]
  // the days in between: the calendar's own words, else "3rd day"
  const labels = flips.map((k, i) => (i === flips.length - 1 ? finalLb : labelOf(cal, k) || { wd: "", day: `${ord(Math.max(1, N - (to - k)))} day`, year: "" }))

  const root = el("div", "")
  root.id = ROOT
  root.setAttribute("role", "status"); root.setAttribute("aria-live", "polite")
  root.style.setProperty("--pbd-font", fontStack(lk.font))
  root.style.setProperty("--pbd-color", hex(lk.color, LOOK_DEFAULT.color))
  root.style.setProperty("--pbd-line", hex(lk.line, LOOK_DEFAULT.line))
  root.style.setProperty("--pbd-accent", hex(lk.accent, LOOK_DEFAULT.accent))
  root.className = `pbd-l-${lightOf(clock)}`
  const veil = el("div", "pbd-veil")
  const glow = el("div", "pbd-glow")
  const stack = el("div", "pbd-stack")
  const dial = N > 1 ? el("div", "pbd-dialbox", dialSvg(clock)) : null
  const days$ = el("div", "pbd-days")
  const rule = el("div", "pbd-rule", `<i class="pbd-bar"></i><i class="pbd-dia"></i><i class="pbd-bar"></i>`)
  const year = el("div", "pbd-year", esc(finalLb.year))
  const moons = el("div", "pbd-moonrow", moonsRow(clock))
  const passed = el("div", "pbd-passed", esc(passedWords(N)))
  if (dial) stack.append(dial)
  stack.append(days$, rule, year, moons, passed)
  root.append(veil, glow, stack)
  document.body.appendChild(root)

  let lifted = false, resolveDone
  const done = new Promise(r => { resolveDone = r })
  const cut = () => { if (lifted) return; lifted = true; removeEventListener("keydown", onKey, true); root.remove(); resolveDone() }
  const lift = async (fast = false) => {
    if (lifted) return
    lifted = true
    removeEventListener("keydown", onKey, true)
    anim(glow, [{ opacity: 1 }, { opacity: 0 }], { duration: fast ? 300 : 900 })
    const d = fast ? 350 : 1300
    anim(stack, [{ opacity: 1, transform: "none", filter: "blur(0)" }, { opacity: 0, transform: "translateY(-1.5cqh)", filter: "blur(.4cqh)" }], { duration: d * 0.8, easing: "ease-in" })
    await anim(veil, [{ opacity: 1 }, { opacity: 0 }], { duration: d, delay: fast ? 0 : 200, easing: "ease-in-out" })?.finished.catch(() => {})
    root.remove()
    if (showing?.root === root) showing = null
    landed()
    resolveDone()
  }
  const onKey = (ev) => { if (ev.repeat) return; ev.stopPropagation(); if (ev.key === "Escape") ev.preventDefault(); lift(true) }
  root.addEventListener("click", () => lift(true))
  addEventListener("keydown", onKey, true)
  showing = { root, skip: () => lift(true), cut, from: from || null }

  // in: the screen dims
  if (!swap) anim(veil, [{ opacity: 0 }, { opacity: 1 }], { duration: 700, easing: "ease-out" })
  for (const e of [rule, year, moons, passed]) e.style.opacity = "0"
  if (dial) anim(dial, [{ opacity: 0, transform: "scale(.92)" }, { opacity: 1, transform: "none" }], { duration: 600, delay: 200 })

  // the dial spins: the sun a whole turn a day, each moon a little less (it falls behind the sun day by day)
  if (dial && typeof Element.prototype.animate === "function") {
    const spin = flips.length * flipBeat(flips.length) + 0.2
    for (const g of dial.querySelectorAll(".pbd-arm")) {
      const endA = n(g.dataset.angle) * 180 / Math.PI
      const turns = g.classList.contains("pbd-arm-sun") ? N : N * (1 - 1 / 29.5)
      const startA = endA - Math.min(turns, flips.length) * 360
      const a = g.animate([{ transform: `rotate(${startA}deg)` }, { transform: `rotate(${endA}deg)` }], { duration: spin * 1000, delay: 250, fill: "both", easing: "cubic-bezier(.45,.05,.25,1)" })
      if (g.classList.contains("pbd-arm-sun")) {
        const skyEl = dial.querySelector(".pbd-sky")
        const paint = () => {
          if (!root.isConnected) return
          const p = a.effect?.getComputedTiming?.().progress
          if (p != null) skyEl.style.fill = skyFill(startA + (endA - startA) * p)
          if (a.playState !== "finished") requestAnimationFrame(paint)
        }
        requestAnimationFrame(paint)
      }
    }
  } else if (dial) for (const g of dial.querySelectorAll(".pbd-arm")) g.style.transform = `rotate(${n(g.dataset.angle) * 180 / Math.PI}deg)`

  await wait(0.35)
  if (lifted) return done
  // the days
  const beat = flipBeat(flips.length)
  let cur = null
  for (let i = 0; i < flips.length && !lifted; i++) {
    const last = i === flips.length - 1
    const blk = dayBlock(labels[i])
    days$.appendChild(blk)
    if (cur) {
      const old = cur
      anim(old, [{ opacity: 1, transform: "none", filter: "blur(0)" }, { opacity: 0, transform: "translateY(-100%)", filter: "blur(.3cqh)" }], { duration: beat * 450, easing: "cubic-bezier(.5,0,.75,0)" })?.finished.then(() => old.remove()).catch(() => old.remove())
    }
    if (last) {
      // the real day writes itself: letters close in from wide, out of a blur
      anim(blk, [{ opacity: 0, letterSpacing: ".45em", filter: "blur(.8cqh)", transform: "translateY(1.2cqh)" }, { opacity: 1, letterSpacing: ".04em", filter: "blur(0)", transform: "none" }], { duration: 1500, delay: cur ? beat * 350 : 0 })
      // the light of the hour it lands on rises behind it, and a glint runs along the words
      anim(glow, [{ opacity: 0, transform: "translateY(8cqh) scale(.9)" }, { opacity: 1, transform: "none" }], { duration: 2200, delay: 200, easing: "ease-out" })
      const date = blk.querySelector(".pbd-date")
      if (date && !reduced()) anim(date, [{ backgroundPosition: "130% 0" }, { backgroundPosition: "-30% 0" }], { duration: 1600, delay: 1500, easing: "ease-in-out", pseudoElement: "::after" })
      if (sound) { try { playDaySound(clock.daySound) } catch { /* no audio */ } }
    } else {
      anim(blk, [{ opacity: 0, transform: "translateY(100%)", filter: "blur(.3cqh)" }, { opacity: 1, transform: "none", filter: "blur(0)" }], { duration: beat * 600, delay: cur ? beat * 250 : 0, easing: "cubic-bezier(.25,1,.5,1)" })
      if (sound) { try { playTick() } catch { /* no audio */ } }
      await wait(beat)
    }
    cur = blk
  }
  if (lifted) return done
  await wait(0.55)
  // the rule draws out from its diamond, then the year, moons and how long it was
  anim(rule, [{ opacity: 0 }, { opacity: 1 }], { duration: 300 })
  for (const b of rule.querySelectorAll(".pbd-bar")) anim(b, [{ transform: "scaleX(0)" }, { transform: "scaleX(1)" }], { duration: 900 })
  anim(rule.querySelector(".pbd-dia"), [{ transform: "rotate(45deg) scale(0)" }, { transform: "rotate(45deg) scale(1)" }], { duration: 500, easing: "cubic-bezier(.3,1.6,.5,1)" })
  anim(year, [{ opacity: 0, transform: "translateY(.8cqh)" }, { opacity: 1, transform: "none" }], { duration: 800, delay: 350 })
  anim(moons, [{ opacity: 0 }, { opacity: 1 }], { duration: 900, delay: 600 })
  if (N > 1) anim(passed, [{ opacity: 0, letterSpacing: ".4em" }, { opacity: 1, letterSpacing: ".14em" }], { duration: 1100, delay: 750 })
  await wait(N > 1 ? 3.6 : 3.1)
  lift(false)
  return done
}

// ── version B: film bars ──────────────────────────────────────
// The map stays in view and the camera pushes in a little. Black bars close in top and bottom like a film,
// the screen takes the light of the hour it lands on (a dawn wash sweeping in from the east…), and the date
// writes itself low on the left like a chapter title.
// Many days: the top bar is the sky — the sun and the world's own moons (RealmScreen's lunar model: each
// moon's cycle, phase offset, size and colour, the day's sunrise and sunset) cross it hour by hour, rising
// and setting through the bar's lower edge, the lit side of each moon turned to the sun, a moon crossing the
// sun covering it, moons pale by day and a new moon all but gone, stars out at night; a ribbon of days slides past in the bottom
// bar, stopping on today.

/** RealmScreen's dial angle (foundryClockModel dialAngle): 0 = overhead, ±π/2 = the horizon, day stretched to sunrise–sunset. */
export function dialAngle(f, { rise = 0.25, set = 0.75 } = {}) {
  const x = n(f) - Math.floor(n(f))
  const day = Math.max(0.0001, set - rise)
  if (x >= rise && x <= set) return -Math.PI / 2 + Math.PI * (x - rise) / day
  const night = Math.max(0.0001, 1 - day)
  const g = (((x - set) % 1) + 1) % 1
  return Math.PI / 2 + Math.PI * g / night
}
/** A moon's phase (0 new … 0.5 full) on absolute day k — RealmScreen's rule (lunarWeather moonPhase): whole days of its
 *  own cycle from its offset. Older RealmScreen sent no cycle: count back from today's phase over 28 days. */
export function phaseOn(m, k, to) {
  const cl = n(m?.cycle, 0)
  if (cl > 0) { const d = Math.floor(k); return ((((n(m.phase0) * cl + d) % cl) + cl) % cl) / cl }
  return (((n(m?.phase) - (to - k) / 28) % 1) + 1) % 1
}
/** A moon's phase at a moment `t` (days, with the hour: day + 0–1), running smoothly between whole days so it never
 *  jumps at midnight, yet exactly RealmScreen's whole-day phase at the hour `fEnd` of every day (the hour the card
 *  lands on). `to` = today. Exported for tests. */
export function phaseAt(m, t, to, fEnd) {
  const cl = n(m?.cycle, 0)
  if (cl > 0) return ((((n(m.phase0) * cl + (t - fEnd)) % cl) + cl) % cl) / cl
  return (((n(m?.phase) - (to + fEnd - t) / 28) % 1) + 1) % 1
}
/** How much of a moon is lit (0 new … 1 full). */
export const litOf = (ph) => (1 - Math.cos(2 * Math.PI * ph)) / 2
/** The hour of the day (0–1) a clock is at. */
export const dayFrac = (c) => { const h = Math.max(1, n(c?.hoursPerDay, 24)); const t = n(c?.worldTime) / 3600; return ((t % h) + h) % h / h }

/** The new-day sounds (campaign.foundry.daySound in RealmScreen). */
export const DAY_SOUNDS = ["bells", "horn", "drum", "choir", "chimes", "none"]

/** Horn: a low drone and a rising fifth, brassy, far off. */
export function playHorn(volume = vol()) {
  const a = ctx(); if (!a || volume <= 0) return
  const t0 = a.currentTime + 0.05, bus = out(a, volume * 0.8)
  const note = (fq, at, dur, g0) => {
    for (const det of [-6, 5]) {
      const o = a.createOscillator(), lp = a.createBiquadFilter(), g = a.createGain()
      o.type = "sawtooth"; o.frequency.setValueAtTime(fq * 0.985, t0 + at); o.frequency.linearRampToValueAtTime(fq, t0 + at + 0.18); o.detune.value = det
      lp.type = "lowpass"; lp.Q.value = 1.2
      lp.frequency.setValueAtTime(250, t0 + at); lp.frequency.linearRampToValueAtTime(1100, t0 + at + 0.35); lp.frequency.linearRampToValueAtTime(600, t0 + at + dur)
      g.gain.setValueAtTime(0, t0 + at); g.gain.linearRampToValueAtTime(g0, t0 + at + 0.25); g.gain.setValueAtTime(g0, t0 + at + dur - 0.5); g.gain.linearRampToValueAtTime(0, t0 + at + dur)
      o.connect(lp); lp.connect(g); g.connect(bus); o.start(t0 + at); o.stop(t0 + at + dur + 0.05)
    }
  }
  note(73.42, 0, 4.2, 0.08); note(146.83, 0.3, 1.1, 0.12); note(220, 1.35, 2.4, 0.12)
}
/** Drum: three deep war-drum hits, the last one held in the hall. */
export function playDrum(volume = vol()) {
  const a = ctx(); if (!a || volume <= 0) return
  const t0 = a.currentTime + 0.05, bus = out(a, volume)
  ;[[0, 0.7], [0.42, 0.55], [1.05, 1]].forEach(([at, g0]) => {
    const o = a.createOscillator(), g = a.createGain()
    o.type = "sine"; o.frequency.setValueAtTime(120, t0 + at); o.frequency.exponentialRampToValueAtTime(48, t0 + at + 0.5)
    g.gain.setValueAtTime(0, t0 + at); g.gain.linearRampToValueAtTime(g0 * 0.55, t0 + at + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t0 + at + 1.4)
    o.connect(g); g.connect(bus); o.start(t0 + at); o.stop(t0 + at + 1.5)
    const len = Math.floor(a.sampleRate * 0.12), b = a.createBuffer(1, len, a.sampleRate), d = b.getChannelData(0)
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3)
    const src = a.createBufferSource(), lp = a.createBiquadFilter(), gn = a.createGain()
    src.buffer = b; lp.type = "lowpass"; lp.frequency.value = 900; gn.gain.value = g0 * 0.25
    src.connect(lp); lp.connect(gn); gn.connect(bus); src.start(t0 + at)
  })
}
/** Choir: a soft "ah" chord swelling in and away. */
export function playChoir(volume = vol()) {
  const a = ctx(); if (!a || volume <= 0) return
  const t0 = a.currentTime + 0.05, bus = out(a, volume * 0.8)
  for (const fq of [146.83, 220, 293.66, 369.99]) {
    for (const det of [-9, 0, 8]) {
      const o = a.createOscillator(), g = a.createGain()
      o.type = "sawtooth"; o.frequency.value = fq; o.detune.value = det
      const f1 = a.createBiquadFilter(), f2 = a.createBiquadFilter(), mix = a.createGain()
      f1.type = "bandpass"; f1.frequency.value = 800; f1.Q.value = 6
      f2.type = "bandpass"; f2.frequency.value = 1150; f2.Q.value = 7
      g.gain.setValueAtTime(0, t0); g.gain.linearRampToValueAtTime(0.05, t0 + 1.3); g.gain.linearRampToValueAtTime(0.04, t0 + 3); g.gain.linearRampToValueAtTime(0, t0 + 4.6)
      o.connect(f1); o.connect(f2); f1.connect(mix); f2.connect(mix); mix.connect(g); g.connect(bus); o.start(t0); o.stop(t0 + 4.7)
    }
  }
}
/** Chimes: a high, quick run of little bells. */
export function playChimes(volume = vol()) {
  const a = ctx(); if (!a || volume <= 0) return
  const t0 = a.currentTime + 0.05, bus = out(a, volume * 0.7)
  ;[1174.66, 1318.51, 1567.98, 1760, 2349.32, 1975.53].forEach((fq, i) => {
    const at = i * 0.13 + Math.random() * 0.04
    for (const [h, gv] of [[1, 0.09], [2.4, 0.03]]) {
      const o = a.createOscillator(), g = a.createGain()
      o.type = "sine"; o.frequency.value = fq * h
      g.gain.setValueAtTime(0, t0 + at); g.gain.linearRampToValueAtTime(gv, t0 + at + 0.005); g.gain.exponentialRampToValueAtTime(0.0001, t0 + at + 1.8)
      o.connect(g); g.connect(bus); o.start(t0 + at); o.stop(t0 + at + 1.9)
    }
  })
}
export function playDaySound(kind) {
  const k = DAY_SOUNDS.includes(kind) ? kind : "bells"
  if (k === "none") return
  ;({ bells: playDawn, horn: playHorn, drum: playDrum, choir: playChoir, chimes: playChimes })[k]()
}

/** Push the view in a little while the title shows (Foundry's canvas; elsewhere #board), and back after. */
function pushIn(ms) {
  try {
    if (globalThis.canvas?.ready && typeof canvas.animatePan === "function") {
      const s0 = canvas.stage.scale.x
      canvas.animatePan({ scale: s0 * 1.08, duration: ms, easing: "easeInOutCosine" })
      return () => canvas.animatePan({ scale: s0, duration: 1400, easing: "easeInOutCosine" })
    }
  } catch { /* no canvas */ }
  const b = document.getElementById("board")
  if (!b?.animate) return () => {}
  const a = b.animate([{ transform: "scale(1)" }, { transform: "scale(1.08)" }], { duration: ms, fill: "both", easing: "ease-in-out" })
  return () => { const cur = getComputedStyle(b).transform; a.cancel(); b.animate([{ transform: cur }, { transform: "scale(1)" }], { duration: 1400, easing: "ease-in-out" }) }
}

/** The sky strip in the top bar: dome line, horizon, stars, the sun and every moon (phase disc, true relative size). */
function skyStrip(clock) {
  const box = el("div", "pbf-sky")
  const stars = el("div", "pbf-stars")
  let seed = 7
  const rnd = () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280 }
  for (let i = 0; i < 46; i++) { const s = el("i"); s.style.cssText = `left:${(rnd() * 100).toFixed(1)}%;top:${(rnd() * 92).toFixed(1)}%;--s:${(0.5 + rnd() * 0.9).toFixed(2)};--tw:${(1.5 + rnd() * 3).toFixed(1)}s`; stars.append(s) }
  const arc = el("div", "pbf-arc", `<svg class="pbf-dome" viewBox="0 0 100 50" preserveAspectRatio="none" aria-hidden="true"><path d="M0,50 A50,50 0 0 1 100,50" vector-effect="non-scaling-stroke"/></svg><i class="pbf-horizon"></i>`)
  const sun = el("i", "pbf-body pbf-sun")
  arc.append(sun)
  const moons = arr(clock.moons).map(m => {
    const b = el("i", "pbf-body pbf-moon")
    const d = Math.max(1.1, 2.7 * Math.min(1, n(m.rel, 1)))
    b.style.setProperty("--d", `${d}cqh`)
    b.style.setProperty("--mc", hex(m.color, "#d8d4c8"))
    b.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="11" class="pbf-moon-dark"/><path class="pbf-moon-lit" fill="${hex(m.color, "#d8d4c8")}"/></svg>`
    b.title = m.name || ""
    arc.append(b)
    return { m, b, lit: b.querySelector(".pbf-moon-lit"), svg: b.querySelector("svg") }
  })
  box.append(stars, arc)
  // where an angle sits on the dome: x 0–1 across (east = left), y 0 overhead … 1 the horizon (more = below it)
  const xyOf = (a) => [0.5 + 0.5 * Math.sin(a), 1 - Math.cos(a)]
  const place = (el$, a) => {
    const [x, y] = xyOf(a)
    el$.style.left = `${(x * 100).toFixed(2)}%`
    el$.style.top = `${(y * 100).toFixed(2)}%`
    return [x, y]
  }
  /** Draw the sky at the moment `t` (absolute days with the hour); `to` = today, `fEnd` = the hour it lands on. */
  const draw = (t, to, fEnd) => {
    const light = clock.daylight || {}
    const f = ((t % 1) + 1) % 1
    const sa = dialAngle(f, light)
    const [sx, sy] = place(sun, sa)
    sun.style.opacity = Math.cos(sa) > -0.08 ? "1" : "0"
    const sunUp = Math.max(0, Math.cos(sa))
    const night = Math.max(0, Math.min(1, (-Math.cos(sa) + 0.1) / 0.35))
    box.style.setProperty("--night", night.toFixed(3))
    box.style.setProperty("--sunx", `${(sx * 100).toFixed(1)}%`)
    box.style.setProperty("--sunup", sunUp.toFixed(3))
    const W = arc.clientWidth || 1, H = arc.clientHeight || 1
    for (const o of moons) {
      const ph = phaseAt(o.m, t, to, fEnd)
      const ma = dialAngle(f - ph, light)
      const [mx, my] = place(o.b, ma)
      o.lit.setAttribute("d", moonPath(12, 12, 11, ph))
      // the lit side faces the sun, wherever it is (below the horizon too)
      const turn = Math.atan2((sy - my) * H, (sx - mx) * W) * 180 / Math.PI + (ph < 0.5 ? 0 : 180)
      o.svg.style.transform = `rotate(${turn.toFixed(1)}deg)`
      // a thin new moon all but vanishes; any moon is pale while the sun is up; under the horizon = gone
      const vis = Math.min(1, 0.2 + litOf(ph) * 1.6) * (1 - 0.5 * sunUp)
      o.b.style.opacity = Math.cos(ma) > -0.08 ? vis.toFixed(3) : "0"
    }
  }
  return { box, draw }
}

export async function showFilm(clock, days = 1, { cal = null, sound = true, look = null, from = null } = {}) {
  if (!clock) return
  const swap = !!showing
  if (showing) showing.cut()
  ensureFonts()
  const lk = look || lookNow()
  const to = dayOf(clock)
  const N = Math.max(1, Math.floor(days))
  const fEnd = dayFrac(clock)
  const finalLb = { wd: clock.weekday || "", day: clock.dateDay || clock.date || "", year: clock.dateYear || "" }
  const many = N > 1 && !reduced()
  // Up to 16 days: the real hours, day by day, from the same hour N days back. More: 16 days picked out, one turn each.
  const dense = many && N <= 16
  const flips = !many ? [to] : dense ? Array.from({ length: N + 1 }, (_, i) => to - N + i) : flipDays(to, N, 16)
  const fromLb = from?.dateDay ? { wd: from.weekday || "", day: from.dateDay, year: from.dateYear || "" } : null
  const labels = flips.map((k, i) => (i === flips.length - 1 ? finalLb
    : labelOf(cal, k) || (dense && i === 0 && fromLb) || { wd: "", day: k === to - N ? "" : `${ord(Math.max(1, N - (to - k)))} day`, year: "" }))

  const root = el("div", `pbd-film pbd-l-${lightOf(clock)}`)
  root.id = ROOT
  root.setAttribute("role", "status"); root.setAttribute("aria-live", "polite")
  root.style.setProperty("--pbd-font", fontStack(lk.font))
  root.style.setProperty("--pbd-color", hex(lk.color, LOOK_DEFAULT.color))
  root.style.setProperty("--pbd-line", hex(lk.line, LOOK_DEFAULT.line))
  root.style.setProperty("--pbd-accent", hex(lk.accent, LOOK_DEFAULT.accent))
  const wash = el("div", "pbf-wash")
  const shade = el("div", "pbf-shade")
  const top = el("div", "pbf-bar pbf-top"), bot = el("div", "pbf-bar pbf-bot")
  const sky = many ? skyStrip(clock) : null
  if (sky) top.append(sky.box)
  const ribbon = many ? el("div", "pbf-ribbon") : null
  const track = ribbon ? el("div", "pbf-track") : null
  if (ribbon) {
    labels.forEach((lb, i) => { const t = el("span", "pbf-tick", esc(lb.day)); if (i === labels.length - 1) t.classList.add("pbf-today"); track.append(t) })
    ribbon.append(track, el("i", "pbf-mark"))
    bot.append(ribbon)
  }
  const title = el("div", "pbf-title")
  const wd = el("div", "pbf-wd", esc(labels[0].wd))
  const date = el("div", "pbf-date", esc(labels[0].day))
  const rule = el("div", "pbf-rule", `<i class="pbd-dia"></i><i class="pbf-line"></i>`)
  const under = el("div", "pbf-under", `<span class="pbf-year">${esc(finalLb.year)}</span>${moonsRow(clock)}${N > 1 ? `<span class="pbf-passed">${esc(passedWords(N))}</span>` : ""}`)
  title.append(wd, date, rule, under)
  root.append(wash, shade, top, bot, title)
  document.body.appendChild(root)

  let lifted = false, resolveDone, raf = 0
  const done = new Promise(r => { resolveDone = r })
  const unpush = pushIn(7000)
  const cut = () => { if (lifted) return; lifted = true; cancelAnimationFrame(raf); removeEventListener("keydown", onKey, true); unpush(); root.remove(); resolveDone() }
  const lift = async (fast = false) => {
    if (lifted) return
    lifted = true
    cancelAnimationFrame(raf)
    removeEventListener("keydown", onKey, true)
    const d = fast ? 400 : 1400
    unpush()
    anim(title, [{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateX(-2cqh)" }], { duration: d * 0.7, easing: "ease-in" })
    anim(wash, [{ opacity: 1 }, { opacity: 0 }], { duration: d * 1.4 })
    anim(shade, [{ opacity: 1 }, { opacity: 0 }], { duration: d })
    anim(top, [{ transform: "none" }, { transform: "translateY(-100%)" }], { duration: d, delay: d * 0.2, easing: "cubic-bezier(.6,0,.3,1)" })
    await anim(bot, [{ transform: "none" }, { transform: "translateY(100%)" }], { duration: d, delay: d * 0.2, easing: "cubic-bezier(.6,0,.3,1)" })?.finished.catch(() => {})
    root.remove()
    if (showing?.root === root) showing = null
    landed()
    resolveDone()
  }
  const onKey = (ev) => { if (ev.repeat) return; ev.stopPropagation(); if (ev.key === "Escape") ev.preventDefault(); lift(true) }
  root.addEventListener("click", () => lift(true))
  addEventListener("keydown", onKey, true)
  showing = { root, skip: () => lift(true), cut, from: from || null }

  // in: the bars close, the light of the hour sweeps across from the east
  const barIn = swap ? 0 : 900
  anim(top, [{ transform: "translateY(-100%)" }, { transform: "none" }], { duration: barIn, easing: "cubic-bezier(.2,.8,.2,1)" })
  anim(bot, [{ transform: "translateY(100%)" }, { transform: "none" }], { duration: barIn, easing: "cubic-bezier(.2,.8,.2,1)" })
  anim(shade, [{ opacity: 0 }, { opacity: 1 }], { duration: swap ? 0 : 900 })
  anim(wash, [{ opacity: 0, backgroundPosition: "100% 0" }, { opacity: 1, backgroundPosition: "0% 0" }], { duration: 2600, easing: "ease-out" })
  for (const e of [rule, under]) e.style.opacity = "0"
  title.style.opacity = "0"
  // where the sky is at progress p (0–1): { f (hour), k (day), i (which label) }
  // where the sky is at progress p (0–1): { t (the moment: days + hour), i (which day's label) }
  const skyAt = (p) => {
    if (dense) {
      const r = (to - N + fEnd) + N * p
      const k = Math.min(to, Math.floor(r + 1e-9))
      return { t: r, i: k - (to - N) }
    }
    const t = (flips.length - 1) * p, i = Math.floor(t), u = t - i
    const next = i < flips.length - 1 && fEnd + u >= 1
    // 16 picked days, one turn each: the hour runs smoothly, the day steps to each picked one
    return { t: flips[i] + fEnd + u, i: next ? i + 1 : i }
  }
  if (sky) sky.draw(flips[0] + fEnd, to, fEnd)
  await wait(swap ? 0.1 : 0.6)
  if (lifted) return done
  anim(title, [{ opacity: 0 }, { opacity: 1 }], { duration: 500 })

  if (many) {
    const dur = (dense ? Math.min(5, Math.max(2, N * 0.6)) : 5) * 1000
    const ticks = [...track.children]
    const xOf = (i) => -(ticks[i].offsetLeft + ticks[i].offsetWidth / 2)
    track.style.transform = `translateX(${xOf(0)}px)`
    ticks[0].classList.add("pbf-on")
    let shown = 0
    const ease = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2)
    await new Promise((res) => {
      const t0 = performance.now()
      const frame = (now) => {
        if (lifted || !root.isConnected) return res()
        const p = Math.min(1, (now - t0) / dur)
        const s = skyAt(ease(p))
        sky.draw(s.t, to, fEnd)
        if (s.i !== shown && s.i < labels.length - 1) {
          shown = s.i
          ticks.forEach((t, j) => t.classList.toggle("pbf-on", j === shown))
          anim(track, [{ transform: track.style.transform }, { transform: `translateX(${xOf(shown)}px)` }], { duration: 380, easing: "cubic-bezier(.3,.7,.3,1)" })
          track.style.transform = `translateX(${xOf(shown)}px)`
          wd.textContent = labels[shown].wd; date.textContent = labels[shown].day
          anim(date, [{ opacity: .35, transform: "translateY(.6cqh)" }, { opacity: 1, transform: "none" }], { duration: 300 })
          if (sound && clock.daySound !== "none") { try { playTick() } catch { /* no audio */ } }
        }
        if (p >= 1) return res()
        raf = requestAnimationFrame(frame)
      }
      raf = requestAnimationFrame(frame)
    })
    if (lifted) return done
    const last = labels.length - 1
    ticks.forEach((t, j) => t.classList.toggle("pbf-on", j === last))
    anim(track, [{ transform: track.style.transform }, { transform: `translateX(${xOf(last)}px)` }], { duration: 380, easing: "cubic-bezier(.3,.7,.3,1)" })
    track.style.transform = `translateX(${xOf(last)}px)`
    sky.draw(to + fEnd, to, fEnd)
  }
  // today writes itself, left to right
  wd.textContent = finalLb.wd; date.textContent = finalLb.day
  anim(wd, [{ opacity: 0, letterSpacing: ".6em" }, { opacity: .85, letterSpacing: ".3em" }], { duration: 1200 })
  anim(date, [{ clipPath: "inset(-50% 100% -50% 0)", opacity: 1 }, { clipPath: "inset(-50% -60% -50% 0)", opacity: 1 }], { duration: 1400, easing: "cubic-bezier(.4,0,.2,1)" })
  if (sound) { try { playDaySound(clock.daySound) } catch { /* no audio */ } }
  await wait(0.9)
  if (lifted) return done
  anim(rule, [{ opacity: 0 }, { opacity: 1 }], { duration: 300 })
  anim(rule.querySelector(".pbf-line"), [{ transform: "scaleX(0)" }, { transform: "scaleX(1)" }], { duration: 1100 })
  anim(rule.querySelector(".pbd-dia"), [{ transform: "rotate(45deg) scale(0)" }, { transform: "rotate(45deg) scale(1)" }], { duration: 500, easing: "cubic-bezier(.3,1.6,.5,1)" })
  anim(under, [{ opacity: 0, transform: "translateX(-1.5cqh)" }, { opacity: 1, transform: "none" }], { duration: 900, delay: 400 })
  await wait(N > 1 ? 3.6 : 3.2)
  lift(false)
  return done
}

function landed() {
  for (const e of document.querySelectorAll("#players .pb-clock, .pb-chatclock")) {
    e.classList.remove("pbd-landed"); void e.offsetWidth; e.classList.add("pbd-landed")
    setTimeout(() => e.classList.remove("pbd-landed"), 2200)
  }
}

// ── Foundry wiring ────────────────────────────────────────────
let calSource = () => null
/** main.js hands over the calendar this user may see (calendar.js myCalendar). */
export function setDayCalendar(fn) { calSource = typeof fn === "function" ? fn : () => null }

let last = null        // the last clock seen on this client
const mode = () => { try { return game.settings.get(MOD, "newDay") || "both" } catch { return "both" } }
const lookKind = () => { try { return game.settings.get(MOD, "newDayLook") || "film" } catch { return "film" } }
const menuUp = () => document.body.classList.contains("pb-menu-on")

/** Every clock change: a forward move into a new day shows the card (exported for the harness). */
export function onClockChanged(c) {
  const prev = last
  last = c ? { campaignId: c.campaignId || null, worldTime: c.worldTime, hoursPerDay: c.hoursPerDay, weekday: c.weekday, dateDay: c.dateDay, dateYear: c.dateYear } : null
  // a step while a card is still up (the GM pressing +1d twice): one card, counted from where the first began
  const from = showing?.from && daysPassed(showing.from, c) > 0 ? showing.from : prev
  const d = daysPassed(from, c)
  if (!d || menuUp()) return
  const m = mode()
  if (m === "off") return
  let cal = null
  try { cal = calSource() } catch { cal = null }
  const show = lookKind() === "film" ? showFilm : showNewDay
  show(c, d, { cal, sound: m === "both", from })
}

Hooks.once("init", () => {
  game.settings.register(MOD, "newDay", {
    name: "New day", hint: "How a new day in the campaign shows on your screen.",
    scope: "client", config: true, type: String, default: "both",
    choices: { both: "Card + sound", card: "Card only", off: "Off" },
  })
  game.settings.register(MOD, "newDayLook", {
    name: "New day look", hint: "How a new day shows for everyone.",
    scope: "world", config: true, type: String, default: "film",
    choices: { film: "Film bars", card: "Title card" },
  })
})
Hooks.on("pendantClockChanged", (c) => onClockChanged(c))
