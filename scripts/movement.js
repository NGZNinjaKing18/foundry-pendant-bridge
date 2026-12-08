// ──────────────────────────────────────────────────────────────
// Movement — the GM's people-movement mode (the user's sketch, 2026-12-08). It replaced the "Plan a trip"
// switch and "Theorize a trip": one place to find anyone, send them somewhere, and look at any day.
//
// Realm Screen tab › Map › Movement turns it on. While it is on, Foundry's left column (controls, scenes,
// clock, players) and its whole right sidebar are hidden, and ONE bar stands on the right instead:
//
//   Back                  out of the mode; everything comes back as it was
//   the list              everyone + every campaign group, those on this scene's map first; a search box.
//                         click = pick them and centre the map on them · drag onto the map = (on the map) where
//                         their next trip goes, (not on it) they appear there · double-click = their card
//   the card              a movable window, like an actor sheet: what they're doing and what comes next; with
//                         somewhere to go — by what, which way (roads / straight / a line you draw, snapping to
//                         roads), hours a day, when they leave, how long it takes (worked out, or set by hand),
//                         and Plan this trip. RealmScreen prices every choice (scripts/trips.js askRealm).
//   the calendar          a button at the bar's top left slides it out beside the bar: the month in its real
//                         boxes, day numbers small; days nobody arrived anywhere are darker (with someone
//                         picked: days THEY didn't arrive). Click a day = see where everyone stood that day —
//                         this window only, nothing moves for anyone else. Click it again (or Today) = now.
//   on the map            in the mode, dropping one of RealmScreen's tokens opens their card for that spot too.
//
// GM only. Nothing is kept in Foundry: the list, the arrivals and a day's positions are asked for while the
// mode is on. Styles: styles/movement.css (`.pb-move`, Foundry's own variables); the card reuses `.pb-trip`.
// ──────────────────────────────────────────────────────────────

import { realmLive } from "./live.js"
import { askRealm, resync } from "./trips.js"
import { drawRoute, cancel as cancelDraw, drawingRoute } from "./route-draw.js"
import { myCalendar } from "./calendar.js"
import { daysOf, monthAt, dayLabel } from "./calendar-model.js"

const MOD = "pendant-bridge"
const SYNC = "pendantPartySync"              // (party.js tags its own moves with this)
const DRAG_PX = 6
const OFF_SHOWN = 60                         // people not on the map shown before a search narrows them
const HOURS = [8, 9, 10, 12]

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]))
const fold = (s) => String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
const isGM = () => !!globalThis.game?.user?.isGM
const warn = (e) => globalThis.ui?.notifications?.warn(e?.message || String(e))
const arr = (v) => (Array.isArray(v) ? v : [])

// ── pure (exported for tests) ─────────────────────────────────
/** Rows whose name holds every word of `q`; those on the map stay first. Off-map people are capped until searched. */
export function shownRows(rows, q, cap = OFF_SHOWN) {
  const words = fold(q).split(/\s+/).filter(Boolean)
  const hit = arr(rows).filter(r => r && (!words.length || words.every(w => fold(r.name).includes(w))))
  const on = hit.filter(r => r.onMap), off = hit.filter(r => !r.onMap)
  const lim = words.length ? 200 : cap
  return { on, off: off.slice(0, lim), more: Math.max(0, off.length - lim) }
}
/**
 * One month as the calendar draws it. m: a month from RealmScreen's calendar · weekLen: boxes per row
 * · arrivals: { [k]: [charKey] } · members: the picked row's people (null = anyone).
 * → { lead, cells: [{ k, n, fest?, hit }] } — hit = someone (picked: one of them) arrived that day.
 */
export function monthCells(m, weekLen, arrivals = {}, members = null) {
  const days = daysOf(m)
  const want = members && members.length ? new Set(members) : null
  const cells = days.map(d => {
    const who = arr(arrivals?.[d.k])
    return { k: d.k, n: d.n, ...(d.fest ? { fest: d.fest } : {}), hit: want ? who.some(x => want.has(x)) : who.length > 0 }
  })
  const lead = m?.festival ? 0 : ((days[0]?.w || 0) % Math.max(1, weekLen))
  return { lead, cells }
}
/** How many boxes a week has: the calendar's own day names, else the highest weekday it uses. */
export function weekLenOf(cal) {
  const n = arr(cal?.dayNames).length
  if (n) return n
  let max = 0
  for (const m of arr(cal?.months)) for (const ch of String(m.wd || "")) max = Math.max(max, parseInt(ch, 36) || 0)
  return max + 1
}

// ── state (this window only, never saved) ─────────────────────
const S = {
  on: false, rows: null, loading: false, error: "", query: "", sel: null, today: null, when: "",
  arrivals: {}, calOpen: false, mi: null,
  view: null,                      // { k, label, tokens } — the day being looked at (null = now)
  viewBusy: false, gen: 0,
}
const rowOf = (key) => arr(S.rows).find(r => r.key === key) || null
const sceneId = () => globalThis.canvas?.scene?.id || null

export const movementOn = () => S.on

// ── geometry ──────────────────────────────────────────────────
function dims() {
  const d = canvas?.scene?.dimensions
  return d ? { x: d.sceneX, y: d.sceneY, w: d.sceneWidth, h: d.sceneHeight, size: d.size || 100 } : null
}
const toScene = (nx, ny, d = dims()) => (d ? [d.x + nx * d.w, d.y + ny * d.h] : null)
const toNorm = (x, y, d = dims()) => (d ? [(x - d.x) / d.w, (y - d.y) / d.h] : null)
const partyKey = (doc) => doc?.getFlag?.(MOD, "party")?.key || null

// ── asking RealmScreen ────────────────────────────────────────
async function load() {
  if (!S.on) return
  const sid = sceneId()
  if (!realmLive()) { S.rows = null; S.error = "RealmScreen isn’t connected."; paint(); return }
  if (!sid) { S.rows = null; S.error = "No scene is open."; paint(); return }
  const gen = ++S.gen
  S.loading = true; S.error = ""
  paintList()
  try {
    const r = await askRealm("people", { sceneId: sid })
    if (gen !== S.gen) return
    S.rows = arr(r.rows); S.today = Number.isFinite(r.today) ? r.today : null; S.when = r.when || ""
    if (S.sel && !rowOf(S.sel)) S.sel = null
  } catch (e) {
    if (gen !== S.gen) return
    S.rows = null; S.error = e?.message || String(e)
  }
  S.loading = false
  paint()
  try {
    const a = await askRealm("arrivals", { sceneId: sid }, 45000)
    if (gen !== S.gen) return
    S.arrivals = a.days && typeof a.days === "object" ? a.days : {}
    paintCal()
  } catch { /* the calendar just shows no arrivals */ }
}
let loadT = 0
const reload = (ms = 500) => { clearTimeout(loadT); loadT = setTimeout(load, ms) }

// ── the bar ───────────────────────────────────────────────────
let bar = null
function thumbOf(r) {
  let src = ""
  try {
    if (r.onMap) src = canvas?.scene?.tokens?.find?.(t => partyKey(t) === r.key)?.texture?.src || ""
    if (!src && r.actorId) { const a = game.actors?.get?.(r.actorId); src = a?.prototypeToken?.texture?.src || a?.img || "" }
    if (!src && r.src) src = r.src
  } catch { src = "" }
  return src && !/mystery-man/.test(src)
    ? `<img class="pb-move-thumb" src="${esc(src)}" alt="" draggable="false">`
    : `<span class="pb-move-thumb pb-move-none"><i class="fa-solid ${r.kind === "group" ? "fa-users" : "fa-user"}"></i></span>`
}
function rowHtml(r) {
  const sub = r.status || (r.kind === "group" ? `${r.members.length} ${r.members.length === 1 ? "person" : "people"}` : "")
  return `<li class="pb-move-row${S.sel === r.key ? " sel" : ""}${r.onMap ? "" : " off"}" data-key="${esc(r.key)}">
    ${thumbOf(r)}
    <span class="pb-move-txt"><b>${esc(r.name)}</b>${sub ? `<small>${esc(sub)}</small>` : ""}</span>
    ${r.hidden ? `<i class="fa-solid fa-eye-slash pb-move-hid" data-tooltip="Players don’t see them"></i>` : ""}
  </li>`
}
/** Other scenes that already hold RealmScreen's people (so an unlinked scene isn't a dead end). */
function peopleScenes() {
  const out = []
  for (const sc of game.scenes ?? []) {
    if (sc.id === sceneId()) continue
    const n = sc.tokens?.filter?.(t => partyKey(t))?.length || 0
    if (n) out.push({ id: sc.id, name: sc.name, n })
  }
  return out.sort((a, b) => b.n - a.n).slice(0, 8)
}
function listHtml() {
  if (S.error) {
    const there = /linked/.test(S.error) ? peopleScenes() : []
    return `<p class="pb-move-empty">${esc(S.error)}</p>${there.length ? `<h4>Scenes with RealmScreen people</h4><ol class="pb-move-list">${there.map(sc => `<li class="pb-move-scene" data-mv="scene" data-scene="${esc(sc.id)}"><span class="pb-move-thumb pb-move-none"><i class="fa-solid fa-map"></i></span><span class="pb-move-txt"><b>${esc(sc.name)}</b><small>${sc.n} on it · click to open</small></span></li>`).join("")}</ol>` : ""}`
  }
  if (!S.rows) return `<p class="pb-move-empty">${S.loading ? `<i class="fa-solid fa-spinner fa-spin"></i> Asking RealmScreen…` : ""}</p>`
  const { on, off, more } = shownRows(S.rows, S.query)
  if (!on.length && !off.length) return `<p class="pb-move-empty">No one matches.</p>`
  return `
    ${on.length ? `<h4>On this map <span>${on.length}</span></h4><ol class="pb-move-list">${on.map(rowHtml).join("")}</ol>` : `<p class="pb-move-empty">No one is on this map yet. Drag someone onto it.</p>`}
    ${off.length ? `<h4>Not on it <span>${off.length + more}</span></h4><ol class="pb-move-list">${off.map(rowHtml).join("")}</ol>` : ""}
    ${more ? `<p class="pb-move-empty">Search to find the other ${more}.</p>` : ""}`
}
function viewHtml() {
  if (!S.view && !S.viewBusy) return S.when && !S.error ? `<p class="pb-move-when"><i class="fa-regular fa-clock"></i> ${esc(S.when)}</p>` : ""
  return `<div class="pb-move-view"><i class="fa-solid fa-clock-rotate-left"></i>
    <span>${S.viewBusy && !S.view ? "Asking RealmScreen…" : `Looking at <b>${esc(S.view.label || "that day")}</b><small>only you see this · nothing has moved</small>`}</span>
    <button type="button" data-mv="today" data-tooltip="Back to now"><i class="fa-solid fa-xmark"></i></button></div>`
}
function barHtml() {
  return `
    <header class="pb-move-top">
      <button type="button" class="pb-move-back" data-mv="back"><i class="fa-solid fa-arrow-left"></i><span>Back</span></button>
      <span class="pb-move-title"><i class="fa-solid fa-route"></i> Movement</span>
    </header>
    <div class="pb-move-find">
      <button type="button" class="pb-move-calbtn${S.calOpen ? " active" : ""}" data-mv="cal" data-tooltip="Calendar" aria-label="Calendar" aria-expanded="${S.calOpen}"><i class="fa-solid fa-calendar-days"></i></button>
      <input type="search" name="pbMoveSearch" placeholder="Search people and groups" autocomplete="off" value="${esc(S.query)}">
    </div>
    <div class="pb-move-viewbox">${viewHtml()}</div>
    <div class="pb-move-body">${listHtml()}</div>
    <footer class="pb-move-foot"><span><b>Click</b> go to</span><span><b>Drag</b> onto map</span><span><b>Double-click</b> card</span></footer>`
}
function paintList() { const b = bar?.querySelector(".pb-move-body"); if (b) { const top = b.scrollTop; b.innerHTML = listHtml(); b.scrollTop = top } }
function paintView() { const b = bar?.querySelector(".pb-move-viewbox"); if (b) b.innerHTML = viewHtml() }
function paint() { paintList(); paintView(); paintCal(); drawMarks() }

function build() {
  bar = document.createElement("aside")
  bar.id = "pb-move"; bar.className = "pb-move themed theme-dark"
  bar.innerHTML = `<div class="pb-move-cal" hidden></div><div class="pb-move-bar">${barHtml()}</div>`
  document.body.appendChild(bar)
  const input = bar.querySelector("input[name=pbMoveSearch]")
  input.addEventListener("input", () => { S.query = input.value; paintList() })
  bar.addEventListener("click", onBarClick)
  bar.addEventListener("pointerdown", onRowDown)
  for (const type of ["wheel", "contextmenu"]) bar.addEventListener(type, (ev) => ev.stopPropagation())
}

function onBarClick(ev) {
  const b = ev.target.closest?.("[data-mv]")
  if (!b) return
  const mv = b.dataset.mv
  if (mv === "back") return setMovement(false)
  if (mv === "cal") { S.calOpen = !S.calOpen; b.classList.toggle("active", S.calOpen); b.setAttribute("aria-expanded", String(S.calOpen)); return paintCal() }
  if (mv === "today") return lookAt(null)
  if (mv === "scene") { game.scenes?.get?.(b.dataset.scene)?.view?.(); return }
  if (mv === "month") { stepMonth(Number(b.dataset.step) || 0); return }
  if (mv === "nowmonth") { S.mi = null; return paintCal() }
  if (mv === "day") return lookAt(Number(b.dataset.k))
}

// ── click · drag · double-click on a row ──────────────────────
let press = null, ghost = null, lastClick = { key: null, at: 0 }
function onRowDown(ev) {
  const li = ev.target.closest?.(".pb-move-row")
  if (!li || ev.button !== 0) return
  press = { key: li.dataset.key, x: ev.clientX, y: ev.clientY, drag: false }
}
function onMove(ev) {
  if (!press) return
  if (!press.drag) {
    if (Math.hypot(ev.clientX - press.x, ev.clientY - press.y) < DRAG_PX) return
    if (S.view) { press = null; warn("You’re looking at another day. Go back to now to move people."); return }
    press.drag = true
    const r = rowOf(press.key)
    ghost = document.createElement("div")
    ghost.className = "pb-move-ghost"
    ghost.innerHTML = `${r ? thumbOf(r) : ""}<span>${esc(r?.name || "")}</span>`
    document.body.appendChild(ghost)
    document.body.classList.add("pb-move-dragging")
  }
  ghost.style.left = `${ev.clientX}px`; ghost.style.top = `${ev.clientY}px`
  ghost.classList.toggle("ok", overCanvas(ev))
}
const overCanvas = (ev) => !!canvas?.ready && document.elementFromPoint(ev.clientX, ev.clientY) === canvas.app?.view
function onUp(ev) {
  if (!press) return
  const p = press
  press = null
  if (!p.drag) {
    // A double-click is counted here, not by the browser: the first click redraws the list, so the browser
    // sees the second land on a new element and never fires dblclick. The second must not un-pick them.
    if (ev.target.closest?.(".pb-move-row")?.dataset.key !== p.key) return
    const again = lastClick.key === p.key && Date.now() - lastClick.at < 500
    lastClick = again ? { key: null, at: 0 } : { key: p.key, at: Date.now() }
    pick(p.key, again)
    if (again) { const r = rowOf(p.key); if (r) openCard(r) }
    return
  }
  ghost?.remove(); ghost = null
  document.body.classList.remove("pb-move-dragging")
  const r = rowOf(p.key)
  if (!r || !overCanvas(ev)) return
  const pt = canvas.canvasCoordinatesFromClient ? canvas.canvasCoordinatesFromClient({ x: ev.clientX, y: ev.clientY }) : canvas.stage.toLocal({ x: ev.clientX, y: ev.clientY })
  const n = toNorm(pt.x, pt.y)
  if (!n || n[0] < 0 || n[0] > 1 || n[1] < 0 || n[1] > 1) { warn("Drop them on the map."); return }
  S.sel = r.key; paintList(); paintCal()
  if (r.onMap) openCard(r, { nx: n[0], ny: n[1] })
  else placeHere(r, n[0], n[1])
}

function pick(key, keep = false) {
  const r = rowOf(key)
  if (!r) return
  S.sel = S.sel === key && !keep ? null : key
  paintList(); paintCal(); drawMarks()
  if (S.sel && r.onMap) {
    // (while looking at another day: where they stood THAT day)
    const at = S.view ? arr(S.view.tokens).find(t => t.key === key || arr(t.members).some(m => r.members.includes(m))) : r
    const p = at && Number.isFinite(at.nx) ? toScene(at.nx, at.ny) : null
    if (p) canvas.animatePan?.({ x: p[0], y: p[1], duration: 450 })
  }
}

// Someone not on the map, dropped on it: they appear there in RealmScreen at the date + hour Foundry shows.
async function placeHere(r, nx, ny) {
  const sid = sceneId()
  let last = null
  for (const charKey of r.members) {
    try { last = await askRealm("place", { sceneId: sid, charKey, nx, ny }) } catch (e) { warn(e); break }
  }
  if (last?.done) ui.notifications?.info(r.members.length > 1 ? `${r.name} are on the map in RealmScreen.` : last.text || "Placed in RealmScreen.")
  else if (last?.ignore) warn("This scene isn’t linked to a RealmScreen map.")
  reload(900)
}

// In the mode, dropping one of RealmScreen's tokens on the map is the same as dragging them from the list.
Hooks.on("updateToken", (doc, changes, options, userId) => {
  if (options?.[SYNC]) { if (S.on && partyKey(doc)) reload(700); return }
  if (!S.on || !changes || (!("x" in changes) && !("y" in changes)) || userId !== game.user?.id || !realmLive()) return
  const key = partyKey(doc), scene = doc.parent
  if (!key || !scene || scene.id !== sceneId()) return
  if (S.view) { resync(); warn("You’re looking at another day. Go back to now to move people."); return }
  const d = dims()
  const n = toNorm((changes.x ?? doc.x) + ((doc.width || 1) * d.size) / 2, (changes.y ?? doc.y) + ((doc.height || 1) * d.size) / 2, d)
  const r = rowOf(key) || { key, name: doc.name, kind: "person", onMap: true, members: [] }
  openCard(r, { nx: n[0], ny: n[1] }, { moved: true })
})
for (const h of ["createToken", "deleteToken"]) Hooks.on(h, (doc) => { if (S.on && partyKey(doc)) reload(700) })

// ── the calendar (slides out beside the bar) ──────────────────
function calMonth(cal) {
  const ms = arr(cal?.months)
  if (!ms.length) return -1
  if (S.mi != null && ms[S.mi]) return S.mi
  const k = S.view?.k ?? S.today ?? cal.world
  const i = Number.isFinite(k) ? monthAt(cal, k) : -1
  return i >= 0 ? i : 0
}
function stepMonth(step) {
  const cal = myCalendar(), ms = arr(cal?.months)
  if (!ms.length) return
  let i = calMonth(cal)
  if (Math.abs(step) === 12) {            // a year: the same month of the next / last year (else as far as it goes)
    const m = ms[i], y = m.year + Math.sign(step)
    const j = ms.findIndex(x => x.year === y && x.id === m.id)
    i = j >= 0 ? j : step > 0 ? ms.length - 1 : 0
  } else i = Math.max(0, Math.min(ms.length - 1, i + step))
  S.mi = i
  paintCal()
}
function calHtml() {
  const cal = myCalendar(), ms = arr(cal?.months)
  if (!ms.length) return `<p class="pb-move-empty">RealmScreen hasn’t sent the calendar yet.</p>`
  const i = calMonth(cal), m = ms[i], W = weekLenOf(cal)
  const sel = S.sel ? rowOf(S.sel) : null
  const { lead, cells } = monthCells(m, W, S.arrivals, sel ? sel.members : null)
  const names = arr(cal.dayNames)
  const box = (c) => {
    const cls = ["pb-move-day", c.hit ? "hit" : "quiet", c.k === S.today ? "today" : "", S.view?.k === c.k ? "viewing" : ""].filter(Boolean).join(" ")
    return `<button type="button" class="${cls}" data-mv="day" data-k="${c.k}" data-tooltip="${esc(dayLabel(cal, c.k))}${c.hit ? " — someone arrived" : ""}"><span>${c.n ?? "✦"}</span></button>`
  }
  return `
    <header class="pb-move-calhead">
      <button type="button" data-mv="month" data-step="-12" data-tooltip="Last year" ${i === 0 ? "disabled" : ""}><i class="fa-solid fa-angles-left"></i></button>
      <button type="button" data-mv="month" data-step="-1" data-tooltip="Last month" ${i === 0 ? "disabled" : ""}><i class="fa-solid fa-angle-left"></i></button>
      <button type="button" class="pb-move-calname" data-mv="nowmonth" data-tooltip="Back to this month"><b>${esc(m.name)}</b><small>${esc(m.yl || m.year)}</small></button>
      <button type="button" data-mv="month" data-step="1" data-tooltip="Next month" ${i === ms.length - 1 ? "disabled" : ""}><i class="fa-solid fa-angle-right"></i></button>
      <button type="button" data-mv="month" data-step="12" data-tooltip="Next year" ${i === ms.length - 1 ? "disabled" : ""}><i class="fa-solid fa-angles-right"></i></button>
    </header>
    ${names.length && !m.festival ? `<div class="pb-move-week" style="--w:${W}">${names.slice(0, W).map(n => `<span data-tooltip="${esc(n)}">${esc(String(n).slice(0, 2))}</span>`).join("")}</div>` : ""}
    <div class="pb-move-grid" style="--w:${W}">${"<i></i>".repeat(lead)}${cells.map(box).join("")}</div>
    <p class="pb-move-calhint">${sel ? `Lit: days <b>${esc(sel.name)}</b> arrived somewhere.` : "Lit: days someone arrived somewhere."} Click a day to see it.</p>`
}
function paintCal() {
  const el = bar?.querySelector(".pb-move-cal")
  if (!el) return
  if (S.calOpen) { el.hidden = false; el.innerHTML = calHtml(); requestAnimationFrame(() => el.classList.add("open")) }
  else { el.classList.remove("open"); setTimeout(() => { if (!S.calOpen) el.hidden = true }, 220) }
}

// ── looking at a day (this window only) ───────────────────────
async function lookAt(k) {
  // now: no day, today itself, or the day already shown (a second click)
  if (k == null || !Number.isFinite(k) || k === S.today || (S.view && S.view.k === k)) {
    if (!S.view && !S.viewBusy) return
    S.view = null; S.viewBusy = false
    paintView(); paintCal(); applyView()
    return
  }
  S.viewBusy = true; paintView()
  const gen = S.gen
  try {
    const r = await askRealm("at", { sceneId: sceneId(), k }, 45000)
    if (gen !== S.gen || !S.on) return
    S.view = { k, label: r.label || dayLabel(myCalendar(), k), tokens: arr(r.tokens) }
  } catch (e) { warn(e) }
  S.viewBusy = false
  paintView(); paintCal(); applyView()
}

let G = null
function layer() {
  if (G && !G.destroyed && G.parent) return G
  const host = canvas.interface || canvas.controls || canvas.stage
  G = new PIXI.Container()
  G.eventMode = "none"
  G.ghosts = G.addChild(new PIXI.Container())
  G.marks = G.addChild(new PIXI.Graphics())
  host.addChild(G)
  return G
}
const loadTex = (src) => (foundry?.canvas?.loadTexture || globalThis.loadTexture)?.(src)
// RealmScreen's own tokens + their trails step aside while another day is shown (only here — no document changes).
function hideReal(hide) {
  for (const t of canvas?.tokens?.placeables || []) if (partyKey(t.document)) t.renderable = !hide
  for (const d of canvas?.drawings?.placeables || []) if (d.document?.getFlag?.(MOD, "trail")) d.renderable = !hide
}
Hooks.on("refreshToken", (t) => { if (S.on && S.view && partyKey(t.document)) t.renderable = false })
function applyView() {
  if (!canvas?.ready) return
  const L = layer()
  for (const c of L.ghosts.removeChildren()) c.destroy({ children: true })
  hideReal(!!S.view)
  drawMarks()
  if (!S.view) return
  const d = dims()
  const sizeOf = (key) => { const t = canvas.tokens.placeables.find(p => partyKey(p.document) === key); return t ? Math.max(t.w, t.h) : d.size }
  for (const t of S.view.tokens) {
    const p = toScene(t.nx, t.ny, d)
    if (!p) continue
    const size = sizeOf(t.key), c = new PIXI.Container()
    c.position.set(p[0], p[1]); c.alpha = t.hidden ? 0.6 : 1
    const ring = new PIXI.Graphics()
    ring.beginFill(0x1b1a1f, 0.9).lineStyle(Math.max(2, size * 0.05), 0xe6c98a, 1).drawCircle(0, 0, size / 2).endFill()
    c.addChild(ring)
    const src = t.src || (t.actorId ? game.actors?.get?.(t.actorId)?.prototypeToken?.texture?.src : "") || ""
    if (src) Promise.resolve(loadTex(src)).then((tex) => {
      if (!tex || c.destroyed) return
      const sp = new PIXI.Sprite(tex), mask = new PIXI.Graphics()
      sp.anchor.set(0.5); const s = (size * 0.92) / Math.max(tex.width, tex.height); sp.scale.set(s)
      mask.beginFill(0xffffff).drawCircle(0, 0, size * 0.46).endFill()
      c.addChild(mask); sp.mask = mask; c.addChild(sp)
    }).catch(() => {})
    const label = new PIXI.Text(t.name || "", { fontFamily: "Signika", fontSize: 28, fontWeight: "600", fill: 0xffffff, stroke: 0x000000, strokeThickness: 5 })
    label.anchor.set(0.5, 0); label.position.set(0, size / 2 + 4); label.scale.set(Math.max(0.3, (size / 100) * 0.55))
    c.addChild(label)
    L.ghosts.addChild(c)
  }
}
// A ring around whoever is picked.
function drawMarks() {
  if (!canvas?.ready || (!S.on && !G)) return
  const g = layer().marks
  g.clear()
  const r = S.on && S.sel ? rowOf(S.sel) : null
  if (!r) return
  const at = S.view ? arr(S.view.tokens).find(t => t.key === r.key || arr(t.members).some(m => r.members.includes(m))) : (r.onMap ? r : null)
  const p = at && Number.isFinite(at.nx) ? toScene(at.nx, at.ny) : null
  if (!p) return
  const k = 1 / (canvas.stage?.scale?.x || 1)
  g.lineStyle({ width: 3 * k, color: 0xffb347, alpha: 0.95 }).drawCircle(p[0], p[1], 26 * k)
  g.lineStyle({ width: 1.5 * k, color: 0x111111, alpha: 0.6 }).drawCircle(p[0], p[1], 29 * k)
}
Hooks.on("canvasPan", () => { if (S.on && S.sel) drawMarks() })
Hooks.on("canvasReady", () => {
  G = null
  if (!S.on) return
  S.view = null; S.viewBusy = false; S.sel = null; S.arrivals = {}
  for (const c of cards.values()) c.close()
  load()
})

// ── the card (a movable window, like an actor sheet) ──────────
let CardClass = null
const cards = new Map()                      // row key → card
const mi = (x) => (!Number.isFinite(x) ? "" : x < 1 ? `${Math.round(x * 10) / 10} mi` : `${Math.round(x)} mi`)

function cardClass() {
  const AppV2 = globalThis.foundry?.applications?.api?.ApplicationV2
  if (!AppV2) return null
  if (CardClass) return CardClass
  CardClass = class MoveCard extends AppV2 {
    static DEFAULT_OPTIONS = {
      classes: ["pb-trip", "pb-movecard"],
      window: { title: "Movement", icon: "fa-solid fa-route" },
      position: { width: 440, height: "auto" },
      actions: { cancel: MoveCard.onCancel, commit: MoveCard.onCommit, draw: MoveCard.onDraw, nodest: MoveCard.onNoDest },
    }
    constructor(row, dest, extra = {}, options = {}) {
      super({ ...options, id: `pb-move-${String(row.key).replace(/[^\w-]/g, "_").slice(0, 60)}` })
      this.row = row
      this.sceneId = sceneId()
      this.dest = dest || null
      this.moved = !!extra.moved                // their token was dragged on the canvas: not planned → put it back
      this.opts = { by: "foot", hpd: 8, route: "roads", hour: null, mode: "insert" }
      this.hand = false; this.handD = 1; this.handH = 0; this.otherHour = false
      this.info = null; this.quote = null; this.error = null; this.busy = true; this.done = false
      this.refresh()
    }
    get title() { return `${this.quote?.who?.join(" & ") || this.info?.who?.join(" & ") || this.row.name || "Movement"}` }

    refresh() { return this.dest ? this.requote() : this.readInfo() }
    setDest(dest, extra = {}) {
      this.dest = dest
      if (extra.moved) this.moved = true
      if (!extra.path && this.opts.route === "drawn") { this.opts.route = "roads"; delete this.opts.path; this.picked = false }
      return this.requote()
    }
    async readInfo() {
      const n = (this.n = (this.n || 0) + 1)
      this.busy = true
      try {
        const r = await askRealm("card", { sceneId: this.sceneId, key: this.row.key })
        if (n !== this.n) return
        this.info = r.card || null; this.error = null
      } catch (e) { if (n === this.n) this.error = e.message || String(e) }
      if (n !== this.n) return
      this.busy = false
      this.render({ force: true })
    }
    payload() {
      const o = { ...this.opts }
      if (this.hand) o.days = Math.max(0, Number(this.handD) || 0) + Math.max(0, Number(this.handH) || 0) / (this.quote?.dayHours || 24)
      return { sceneId: this.sceneId, key: this.row.key, nx: this.dest.nx, ny: this.dest.ny, opts: o }
    }
    async requote() {
      const n = (this.n = (this.n || 0) + 1)
      this.busy = true
      if (this.rendered) this.render()
      try {
        const r = await askRealm("quote", this.payload())
        if (n !== this.n) return
        this.quote = r.quote || null
        this.error = null
        // RealmScreen picks the way when it isn't chosen yet: the quicker one (never "Roads" when no road goes there).
        const q = this.quote, o = this.opts
        const noRoad = q && o.route === "roads" && !q.warn && !q.viaRoads
        if (!this.picked && q && q.other && !q.other.warn && q.other.route !== o.route
          && (noRoad || (q.other.elapsed != null && q.elapsed != null && q.other.elapsed < q.elapsed - 1e-6))) {
          this.picked = true
          o.route = q.other.route
          return this.requote()
        }
      } catch (e) { if (n === this.n) { this.error = e.message || String(e); this.quote = null } }
      if (n !== this.n) return
      this.busy = false
      this.render({ force: true })
    }

    infoHtml() {
      const c = this.info
      if (this.error && !c) return `<p class="pb-trip-bad">${esc(this.error)}</p>`
      if (!c) return `<p class="hint"><i class="fa-solid fa-spinner fa-spin"></i> Asking RealmScreen…</p>`
      return `
        <p class="pb-trip-head"><strong>${esc(arr(c.who).join(" & "))}</strong></p>
        <p class="pb-move-status">${esc(c.status || "")}${c.next ? ` <span>${esc(c.next)}</span>` : ""}</p>
        ${c.now ? `<p class="pb-move-cardnow"><i class="fa-regular fa-clock"></i> ${c.campaign ? `${esc(c.campaign)} is at ` : ""}${esc(c.now)}</p>` : ""}
        ${arr(c.lines).length ? `<h4 class="pb-move-h">What comes next</h4><ol class="pb-move-lines">${c.lines.map(l => `<li><small>${esc(l.when)}</small><span>${esc(l.text)}</span></li>`).join("")}</ol>` : `<p class="hint">Nothing planned after this.</p>`}
        <p class="hint">${c.onMap ? "To send them somewhere: drag them (from the list, or their token) to where they should go — or draw the route." : "Drag them from the list onto the map to place them."}</p>
        <footer class="form-footer">
          <button type="button" data-action="cancel"><i class="fa-solid fa-xmark"></i> Close</button>
          <button type="button" data-action="draw" ${c.onMap && !S.view ? "" : "disabled"}><i class="fa-solid fa-draw-polygon"></i> Draw a route</button>
        </footer>`
    }
    quoteHtml() {
      const q = this.quote, o = this.opts
      if (this.error && !q) return `<p class="pb-trip-bad">${esc(this.error)}</p>
        <footer class="form-footer"><button type="button" data-action="nodest"><i class="fa-solid fa-rotate-left"></i> Put them back</button></footer>`
      if (!q) return `<p class="hint"><i class="fa-solid fa-spinner fa-spin"></i> Asking RealmScreen…</p>`
      const other = q.other || {}
      const label = (route) => (route === "roads" ? "Roads" : route === "drawn" ? "Your line" : "Straight")
      const wayTime = (route) => (route === o.route ? (q.warn ? "no way" : q.days) : route !== other.route ? "" : (other.warn ? (other.warn === "noRoute" ? "no way" : "—") : other.days))
      const noRoad = (route) => route === "roads" && (route === o.route ? (!q.warn && !q.viaRoads) : route === other.route && (!other.warn && !other.viaRoads))
      const ways = o.path ? ["drawn", "roads", "straight"] : ["roads", "straight"]
      const radio = (name, value, cur, text, extra = "") => `<label class="pb-trip-opt${String(value) === String(cur) ? " active" : ""}"><input type="radio" name="${name}" value="${esc(value)}" ${String(value) === String(cur) ? "checked" : ""} ${extra}> ${text}</label>`
      const saves = (h) => (q.saves && q.saves[h]) || 0
      const legs = arr(q.legs)
      const moving = legs.reduce((s, l) => s + (l.hours || 0), 0) || 1
      let acc = 0
      const strip = legs.map(l => {
        const a = acc / moving, w = (l.hours || 0) / moving
        acc += l.hours || 0
        const cls = l.kind === "road" ? (/poor|ruined/.test(l.condition || "") ? "bad" : "road") : "open"
        const words = l.kind === "walk" ? `${mi(l.miles)} of open ground where the roads don’t meet` : l.kind === "open" ? `${mi(l.miles)} straight across country` : `${mi(l.miles)} along ${l.name || "an unnamed road"}${l.tierLabel ? ` (${l.tierLabel}${l.condition && l.condition !== "good" ? `, ${l.condition}` : ""})` : ""}${l.through && l.through.length ? `, through ${l.through.join(", ")}` : ""}`
        const dots = arr(l.through).map((t, i, all) => `<span class="pb-trip-town" style="left:${(a + w * ((i + 1) / (all.length + 1))) * 100}%" data-tooltip="${esc(t)} — they pass through"></span>`).join("")
        return `<span class="pb-trip-seg ${cls}" style="left:${a * 100}%;width:${Math.max(0.5, w * 100)}%" data-tooltip="${esc(words)}"></span>${dots}`
      }).join("") + arr(q.nights).map((nt, i) => `<i class="fa-solid fa-campground pb-trip-camp" style="left:${nt.frac * 100}%" data-tooltip="Night ${i + 1}: camps ${esc(nt.at)} until ${esc(nt.until)}"></i>`).join("")
      const walk = legs.filter(l => l.kind === "walk").reduce((s, l) => s + (l.miles || 0), 0)
      const H = q.dayHours || 24
      const leaves = arr(q.leaves)
      const known = leaves.some(l => String(l.id ?? "") === String(o.hour ?? ""))
      const custom = this.otherHour || !known
      return `
        <p class="pb-trip-head"><strong>${esc(arr(q.who).join(" & "))}</strong> <i class="fa-solid fa-arrow-right"></i> <strong>${esc(q.toName || "open country")}</strong></p>
        ${this.error ? `<p class="pb-trip-bad">${esc(this.error)}</p>` : ""}
        <div class="form-group"><label>By</label><div class="form-fields"><select name="by">${arr(q.paces).map(p => `<option value="${esc(p.key)}" ${p.key === o.by ? "selected" : ""}>${esc(p.label)}</option>`).join("")}</select></div></div>
        <div class="form-group"><label>Way</label><div class="form-fields pb-trip-radios">
          ${ways.map(r => { const t = noRoad(r) ? "no road" : wayTime(r); return radio("route", r, o.route, `${label(r)}${t ? ` · ${esc(t)}` : ""}`, noRoad(r) ? "disabled" : "") }).join("")}
          <button type="button" class="pb-move-drawbtn" data-action="draw" data-tooltip="Draw the route on the map — it snaps to roads you click"><i class="fa-solid fa-draw-polygon"></i> ${o.path ? "Redraw" : "Draw"}</button></div></div>
        <div class="form-group"><label>Hours a day</label><div class="form-fields pb-trip-radios">
          ${HOURS.map(h => radio("hpd", h, o.hpd, `${h} h`)).join("")}</div>
          <p class="hint">${o.hpd > 8 ? `<i class="fa-solid fa-triangle-exclamation"></i> Over 8 hours: ${saves(o.hpd)} Constitution save${saves(o.hpd) === 1 ? "" : "s"} a day, or exhaustion.` : "A normal day’s travel — no saves."}</p></div>
        <div class="form-group"><label>Leaves</label><div class="form-fields">
          <select name="hour">${leaves.map(l => `<option value="${l.id == null ? "" : l.id}" ${!custom && String(l.id ?? "") === String(o.hour ?? "") ? "selected" : ""}>${esc(l.label)}</option>`).join("")}<option value="other" ${custom ? "selected" : ""}>Another hour…</option></select>
          ${custom ? `<input type="number" name="hourOther" min="0" max="${H - 1}" step="1" value="${Number.isFinite(Number(o.hour)) && o.hour != null ? Number(o.hour) : 6}" data-tooltip="Hour of the day (0–${H - 1})">` : ""}</div></div>
        <div class="form-group"><label>Takes</label><div class="form-fields pb-trip-radios">
          ${radio("hand", "0", this.hand ? "1" : "0", "Worked out")}${radio("hand", "1", this.hand ? "1" : "0", "Set by hand")}
          ${this.hand ? `<span class="pb-move-hand"><input type="number" name="handD" min="0" step="1" value="${Number(this.handD) || 0}"> d <input type="number" name="handH" min="0" max="${H - 1}" step="1" value="${Number(this.handH) || 0}"> h</span>` : ""}</div>
          ${this.hand ? `<p class="hint">Door to door, exactly this long — RealmScreen won’t work it out.</p>` : ""}</div>
        ${q.hasRest ? `<div class="form-group"><label>Afterwards</label><div class="form-fields pb-trip-radios">${radio("mode", "insert", o.mode, "Back to their plan")}${radio("mode", "replace", o.mode, "Stay there")}</div></div>` : ""}
        ${q.warn ? `<p class="pb-trip-bad">${esc(q.warnText || "That trip can’t be planned.")}</p>` : `
        <div class="pb-trip-strip">
          <span class="pb-trip-end">${esc(q.fromName || "Here")}<small>${esc(q.go)}</small></span>
          <div class="pb-trip-bar">${strip}</div>
          <span class="pb-trip-end to">${esc(q.toName || "open country")}<small>${esc(q.arrive)}</small></span>
        </div>
        <div class="pb-trip-facts">
          <div><strong>${esc(q.days)}</strong><span>door to door</span></div>
          <div><strong>${esc(mi(q.miles) || "—")}</strong><span>${walk > 0 ? `${esc(mi(walk))} over gaps between roads` : q.viaRoads ? "on roads" : "across country"}</span></div>
          <div><strong>${arr(q.nights).length}</strong><span>night${arr(q.nights).length === 1 ? "" : "s"} camped</span></div>
          <div><strong>${saves(o.hpd) || "No"}</strong><span>Con save${saves(o.hpd) === 1 ? "" : "s"} a day</span></div>
        </div>
        <p class="hint">Arrives <strong>${esc(q.arrive)}</strong>.${arr(q.who).length > 1 ? " Everyone in this group goes." : ""} Mid-trip, they stop where they are now and set off from there.</p>`}
        <footer class="form-footer">
          <button type="button" data-action="cancel"><i class="fa-solid fa-xmark"></i> Cancel</button>
          <button type="button" data-action="commit" ${this.busy || q.warn || !q.ok ? "disabled" : ""}><i class="fa-solid fa-route"></i> Plan this trip</button>
        </footer>`
    }
    async _renderHTML() {
      const el = document.createElement("div")
      el.innerHTML = this.dest ? this.quoteHtml() : this.infoHtml()
      return el
    }
    _replaceHTML(result, content) { content.replaceChildren(result) }
    _onRender() {
      for (const input of this.element.querySelectorAll("select, input[type=radio], input[type=number]")) {
        input.addEventListener("change", () => {
          const v = input.value, o = this.opts
          if (input.name === "hpd") o.hpd = Number(v)
          else if (input.name === "hour") { this.otherHour = v === "other"; o.hour = v === "other" ? (Number.isFinite(Number(o.hour)) && o.hour != null ? Number(o.hour) : 6) : v === "" ? null : Number(v) }
          else if (input.name === "hourOther") o.hour = Math.max(0, Math.round(Number(v) || 0))
          else if (input.name === "route") { o.route = v; this.picked = true }
          else if (input.name === "hand") this.hand = v === "1"
          else if (input.name === "handD") this.handD = Math.max(0, Number(v) || 0)
          else if (input.name === "handH") this.handH = Math.max(0, Number(v) || 0)
          else o[input.name] = v
          this.requote()
        })
      }
    }
    static onCancel() { this.close() }
    static onNoDest() { this.dest = null; if (this.moved) { resync(); this.moved = false } this.refresh() }
    static onDraw() {
      if (S.view) return warn("You’re looking at another day. Go back to now to move people.")
      const r = rowOf(this.row.key) || this.row
      const from = Number.isFinite(r.nx) ? toScene(r.nx, r.ny) : null
      if (!from) return warn("RealmScreen doesn’t have them on this map yet.")
      if (this.moved) { resync(); this.moved = false }      // (their token goes back to where the line starts)
      this.minimize?.()
      drawRoute({
        origin: from, sceneId: this.sceneId, key: this.row.key, name: this.row.name, pace: this.opts.by,
        onDone: (out) => {
          this.maximize?.()
          this.opts.route = "drawn"; this.opts.path = out.path; this.opts.by = out.by || this.opts.by
          if (HOURS.includes(out.hpd)) this.opts.hpd = out.hpd
          this.picked = true
          this.setDest({ nx: out.end[0], ny: out.end[1] }, { path: true })
        },
        onCancel: () => { this.maximize?.() },
      })
    }
    static async onCommit() {
      if (this.busy) return
      this.busy = true
      this.render()
      try {
        const r = await askRealm("commit", this.payload())
        this.done = true
        ui.notifications?.info(r.text || "Trip planned in RealmScreen.")
        this.close()
        reload(900)
      } catch (e) { this.busy = false; this.error = e.message || String(e); this.render() }
    }
    async close(options) {
      cards.delete(this.row.key)
      if (drawingRoute()) cancelDraw()
      if (!this.done && this.moved) resync()    // not planned: the token goes back to where RealmScreen has them
      return super.close(options)
    }
  }
  return CardClass
}

function openCard(row, dest = null, extra = {}) {
  if (!isGM()) return
  const Cls = cardClass()
  if (!Cls) { warn("Movement needs Foundry V12 or newer."); if (extra.moved) resync(); return }
  const had = cards.get(row.key)
  if (had) { if (dest) had.setDest(dest, extra); had.bringToFront?.(); return }
  const card = new Cls(row, dest, extra)
  cards.set(row.key, card)
  card.render({ force: true })
}

// ── on / off ──────────────────────────────────────────────────
export function setMovement(on) {
  on = !!on && isGM()
  if (on === S.on) return
  S.on = on
  document.body.classList.toggle("pb-move-on", on)
  if (on) {
    Object.assign(S, { rows: null, error: "", query: "", sel: null, view: null, viewBusy: false, arrivals: {}, calOpen: false, mi: null })
    if (!bar) build()
    bar.querySelector(".pb-move-bar").innerHTML = barHtml()
    const input = bar.querySelector("input[name=pbMoveSearch]")
    input.addEventListener("input", () => { S.query = input.value; paintList() })
    bar.hidden = false
    paintCal()
    load()
  } else {
    S.gen++
    clearTimeout(loadT)
    if (drawingRoute()) cancelDraw()
    for (const c of [...cards.values()]) c.close()
    S.view = null; S.sel = null
    try { applyView() } catch { /* no canvas */ }
    if (bar) bar.hidden = true
    press = null; ghost?.remove(); ghost = null
    document.body.classList.remove("pb-move-dragging")
  }
  Hooks.callAll("pendantMovement", on)
}

Hooks.once("ready", () => {
  window.addEventListener("pointermove", onMove, true)
  window.addEventListener("pointerup", onUp, true)
})
Hooks.on("pendantBridgeLive", () => { if (S.on) { if (realmLive()) load(); else { S.rows = null; S.error = "RealmScreen isn’t connected."; S.view = null; paint(); try { applyView() } catch { /* */ } } } })

// For a render harness / tests outside Foundry (no effect in Foundry).
export const _test = { S, barHtml, listHtml, calHtml, load, lookAt, pick, openCard, cards }
