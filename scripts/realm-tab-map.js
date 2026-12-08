// ──────────────────────────────────────────────────────────────
// Realm Screen tab › Map — the GM's map controls in the sidebar (the user's sketch, 2026-12-08).
//
//   Movement     the big button: the GM's people-movement mode (scripts/movement.js) takes the screen over
//   top row      Views (Grid / Borders / Roads — this account only, scripts/my-view.js) + Resync (trips.js)
//   Map views    a category that folds: which view players see, Show me everything, the three Off / DM / All
//                switches (light & weather, town cards, nested-map zoom), name sizes (+ each nation's, folded),
//                scene doors. Same settings and rules as the old Map views window (mapviews-ui.js), remade:
//                labels above, one click per choice (no dropdowns), reset arrows only where a value moved.
//
// Plain Foundry markup + variables, scoped under `.pb-rs` (styles/profiles.css). profiles.js owns the tab and
// calls html() / wire(); this file only draws the Map page. Which categories are open is kept per browser.
// ──────────────────────────────────────────────────────────────

import { setMapPage, redrawRealmTab } from "./profiles.js"
import { viewsOf, mapViewsState, mapViewsSet, showEverything, setShowEverything, realmRecords, setNationNameScale } from "./mapviews.js"
import { nameScale, nameGap, nationScale } from "./realm-layer.js"
import { skyMode } from "./realm-sky.js"
import { nestMode } from "./realm-nest.js"
import { cardMode } from "./town-cards.js"
import { doorSize, doorLock, previewDoorLook, endDoorPreview } from "./scene-doors.js"
import { SEE, seeing, toggleSee } from "./my-view.js"
import { resync } from "./trips.js"
import { realmLive } from "./live.js"
import { setMovement } from "./movement.js"

const MOD = "pendant-bridge"
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]))
const warn = (e) => ui.notifications?.warn(e?.message || String(e))
const viewedScene = () => canvas?.scene || game.scenes?.viewed || null

// ── which categories are open (per browser) ───────────────────
const OPEN_DEFAULT = { mapviews: true, nations: false }
const openKey = (k) => `${MOD}.rs-open.${k}`
function isOpen(k) {
  try { const v = globalThis.localStorage?.getItem(openKey(k)); return v == null ? !!OPEN_DEFAULT[k] : v === "1" } catch { return !!OPEN_DEFAULT[k] }
}
function setOpen(k, on) { try { globalThis.localStorage?.setItem(openKey(k), on ? "1" : "0") } catch { /* private mode */ } }

// ── the sliders: one list, so the text, the default and the reset all agree ──
const SLIDERS = {
  realmNameScale: { label: "Town names", min: 0.5, max: 1.5, step: 0.05, def: 0.85, get: nameScale, fmt: (v) => `${Math.round(v * 100)}%` },
  realmNameGap: { label: "Name gap", min: 0, max: 20, step: 1, def: 2, get: nameGap, fmt: (v) => `${Math.round(v)} px` },
  realmNationScale: { label: "Nation names", min: 0.3, max: 2, step: 0.05, def: 0.85, get: nationScale, fmt: (v) => `${Math.round(v * 100)}%` },
  doorSize: { label: "Size", min: 0.5, max: 2, step: 0.05, def: 1, get: doorSize, fmt: (v) => `${Math.round(v * 100)}%` },
  doorLock: { label: "Stop growing at", min: 0.2, max: 18, step: 0.1, def: 1, get: doorLock, fmt: (v) => `${Number(v).toFixed(2)}×` },
}
const same = (a, b) => Math.abs(Number(a) - Number(b)) < 1e-6

function sliderHtml(key) {
  const s = SLIDERS[key], v = Number(s.get())
  return `<div class="pb-rs-slider" data-key="${key}">
    <div class="pb-rs-slider-top">
      <label for="pb-rs-${key}">${esc(s.label)}</label>
      <output>${esc(s.fmt(v))}</output>
      <button type="button" class="pb-rs-reset" data-rs="reset" data-key="${key}" data-tooltip="Back to ${esc(s.fmt(s.def))}" aria-label="Reset ${esc(s.label)}" ${same(v, s.def) ? "hidden" : ""}><i class="fa-solid fa-rotate-left"></i></button>
    </div>
    <input type="range" id="pb-rs-${key}" name="${key}" min="${s.min}" max="${s.max}" step="${s.step}" value="${v}">
  </div>`
}

// Off / DM only / Everyone as three buttons side by side (one click, the choice always in sight).
const SWITCHES = [
  { key: "realmSky", label: "Light & weather", get: skyMode, opts: [["off", "Off"], ["gm", "DM only"], ["all", "Everyone"]] },
  { key: "townCards", label: "Town cards", get: cardMode, opts: [["off", "Off"], ["gm", "DM only"], ["all", "On"]] },
  { key: "realmNest", label: "Zoom into nested maps", get: nestMode, opts: [["off", "Off"], ["gm", "DM only"], ["all", "Everyone"]] },
]
function switchHtml(s) {
  const cur = s.get()
  return `<div class="pb-rs-field">
    <span class="pb-rs-label">${esc(s.label)}</span>
    <div class="pb-rs-seg" role="radiogroup" aria-label="${esc(s.label)}">${s.opts.map(([v, t]) =>
      `<button type="button" role="radio" aria-checked="${cur === v}" class="${cur === v ? "active" : ""}" data-rs="mode" data-key="${s.key}" data-val="${v}">${esc(t)}</button>`).join("")}</div>
  </div>`
}

// ── the views players see ─────────────────────────────────────
function viewsHtml(scene) {
  const st = mapViewsState({ sceneId: scene.id })
  const count = (id) => st.items.filter(it => id === "all" || (it.views || []).includes(id)).length
  const row = (id, name, i) => {
    const on = st.current === id
    return `<li class="pb-rs-view${on ? " active" : ""}">
      <button type="button" class="pb-rs-view-pick" data-rs="pick" data-id="${esc(id)}" role="radio" aria-checked="${on}">
        <i class="fa-${on ? "solid fa-circle-dot" : "regular fa-circle"}"></i>
        <span class="pb-rs-view-name">${esc(name)}</span>
        <span class="pb-rs-count" data-tooltip="Things in this view">${count(id)}</span>
      </button>
      ${id === "all" ? `<span class="pb-rs-view-acts" aria-hidden="true"></span>` : `<span class="pb-rs-view-acts">
        <button type="button" data-rs="rename" data-id="${esc(id)}" data-tooltip="Rename" aria-label="Rename"><i class="fa-solid fa-pen"></i></button>
        <button type="button" data-rs="move" data-delta="-1" data-id="${esc(id)}" data-tooltip="Move up" aria-label="Move up" ${i === 0 ? "disabled" : ""}><i class="fa-solid fa-caret-up"></i></button>
        <button type="button" data-rs="move" data-delta="1" data-id="${esc(id)}" data-tooltip="Move down" aria-label="Move down" ${i === st.views.length - 1 ? "disabled" : ""}><i class="fa-solid fa-caret-down"></i></button>
        <button type="button" data-rs="remove" data-id="${esc(id)}" data-tooltip="Delete view" aria-label="Delete view"><i class="fa-solid fa-trash"></i></button>
      </span>`}
    </li>`
  }
  return `<ul class="pb-rs-views" role="radiogroup" aria-label="Players see">${row("all", "All")}${st.views.map((v, i) => row(v.id, v.name, i)).join("")}</ul>
    ${st.views.length ? "" : `<p class="pb-rs-hint">Make views in RealmScreen — the Foundry chip on its map.</p>`}`
}

function nationsHtml(scene) {
  const rows = realmRecords(scene).filter(r => r.kind === "nation" && (r.labels || []).length)
    .sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")))
  if (!rows.length) return ""
  const open = isOpen("nations")
  return `<div class="pb-rs-sub${open ? " open" : ""}">
    <button type="button" class="pb-rs-sub-head" data-rs="fold" data-cat="nations" aria-expanded="${open}">
      <i class="fa-solid fa-chevron-right pb-rs-chev"></i><span>Each nation's name</span><span class="pb-rs-count">${rows.length}</span>
    </button>
    ${open ? `<div class="pb-rs-sub-body">${rows.map(r => {
      const v = r.nameScale || 1
      return `<div class="pb-rs-slider pb-rs-nation" data-id="${esc(r.id)}">
        <div class="pb-rs-slider-top">
          <label title="${esc(r.name || "")}">${esc(r.name || r.labels[0].text)}</label>
          <output>${Math.round(v * 100)}%</output>
          <button type="button" class="pb-rs-reset" data-rs="resetNation" data-id="${esc(r.id)}" data-tooltip="Back to 100%" aria-label="Reset" ${v === 1 ? "hidden" : ""}><i class="fa-solid fa-rotate-left"></i></button>
        </div>
        <input type="range" min="0.3" max="3" step="0.05" value="${v}" data-id="${esc(r.id)}" aria-label="${esc(r.name || "")} name size">
      </div>`
    }).join("")}<p class="pb-rs-hint">On top of Nation names. Sending a nation again keeps its size.</p></div>` : ""}
  </div>`
}

// ── the page ──────────────────────────────────────────────────
function toolsHtml() {
  const live = realmLive()
  return `<div class="pb-rs-tools">
    <button type="button" class="pb-rs-btn pb-rs-move" data-rs="movement" data-tooltip="Find anyone, send them somewhere, look at any day" ${live ? "" : "disabled"}><i class="fa-solid fa-route"></i><span>Movement</span><i class="fa-solid fa-chevron-right pb-rs-move-go"></i></button>
    <h4>Views <em>only you</em></h4>
    <div class="pb-rs-row">
        <div class="pb-rs-see" role="group" aria-label="Views">${SEE.map(s => {
          const on = seeing(s.key)
          return `<button type="button" class="pb-rs-tog${on ? " active" : ""}" data-rs="see" data-key="${s.key}" aria-pressed="${on}" data-tooltip="${esc(s.label)}: ${on ? "shown" : "hidden"}"><i class="${s.icon}"></i><span>${esc(s.key === "borders" ? "Borders" : s.key === "roads" ? "Roads" : s.label)}</span></button>`
        }).join("")}</div>
    </div>
    <button type="button" class="pb-rs-btn" data-rs="resync" data-tooltip="Put everyone back where RealmScreen has them" ${live ? "" : "disabled"}><i class="fa-solid fa-arrows-rotate"></i><span>Resync tokens</span></button>
  </div>`
}

function mapViewsHtml() {
  const open = isOpen("mapviews")
  const scene = viewedScene()
  const body = !scene ? `<p class="pb-rs-hint">No scene is open.</p>` : `
    <div class="pb-rs-group">
      <h4>Players see</h4>
      ${viewsHtml(scene)}
      <label class="pb-rs-check"><input type="checkbox" data-rs="everything" ${showEverything() ? "checked" : ""}><span>Show me everything</span><em>only you</em></label>
    </div>
    <div class="pb-rs-group">
      <h4>On the map</h4>
      ${SWITCHES.map(switchHtml).join("")}
    </div>
    <div class="pb-rs-group">
      <h4>Names</h4>
      ${sliderHtml("realmNameScale")}${sliderHtml("realmNameGap")}${sliderHtml("realmNationScale")}
      ${nationsHtml(scene)}
    </div>
    <div class="pb-rs-group">
      <h4>Scene doors <em>only you see them</em></h4>
      ${sliderHtml("doorSize")}${sliderHtml("doorLock")}
      <p class="pb-rs-hint">Zoomed in past this, doors keep their size on screen; zoomed out, they shrink with the map.</p>
    </div>`
  return `<section class="pb-rs-cat${open ? " open" : ""}" data-cat="mapviews">
    <button type="button" class="pb-rs-cat-head" data-rs="fold" data-cat="mapviews" aria-expanded="${open}">
      <i class="fa-solid fa-chevron-right pb-rs-chev"></i><i class="fa-solid fa-layer-group"></i><span>Map views</span>
      ${scene ? `<span class="pb-rs-cat-note">${esc(scene.name)}</span>` : ""}
    </button>
    ${open ? `<div class="pb-rs-cat-body">${body}</div>` : ""}
  </section>`
}

export function mapPageHtml() { return `${toolsHtml()}${mapViewsHtml()}` }

// ── clicks + sliders (wired on each draw; the old element is thrown away) ──
const run = async (op, extra = {}) => {
  const scene = viewedScene()
  if (!scene) return
  try { await mapViewsSet({ sceneId: scene.id, op, ...extra }) } catch (e) { warn(e) }
}

async function onClick(ev) {
  const b = ev.target.closest?.("[data-rs]")
  if (!b || b.disabled || b.tagName === "INPUT") return
  const { rs, key, id } = b.dataset
  if (rs === "fold") { setOpen(b.dataset.cat, !isOpen(b.dataset.cat)); return redrawRealmTab("map") }
  if (rs === "see") { await toggleSee(key).catch(warn); return redrawRealmTab("map") }
  if (rs === "movement") return setMovement(true)
  if (rs === "resync") { resync(); return ui.notifications?.info("Putting everyone back where RealmScreen has them.") }
  if (rs === "mode") return game.settings.set(MOD, key, b.dataset.val).catch(warn)
  if (rs === "reset") { const s = SLIDERS[key]; if (s) return game.settings.set(MOD, key, s.def).catch(warn); return }
  if (rs === "resetNation") return setNationNameScale(viewedScene(), id, 1).catch(warn)
  if (rs === "pick") return run("pick", { id })
  if (rs === "move") return run("move", { id, delta: Number(b.dataset.delta) || 0 })
  if (rs === "rename") {
    const v = viewsOf(viewedScene()).views.find(x => x.id === id)
    if (!v) return
    const name = await foundry.applications.api.DialogV2.prompt({
      window: { title: "Rename view" },
      content: `<div class="form-group"><label>Name</label><input type="text" name="name" value="${esc(v.name)}" autofocus></div>`,
      ok: { label: "Rename", callback: (_e, button) => button.form.elements.name.value },
      rejectClose: false,
    }).catch(() => null)
    if (name && name.trim()) return run("rename", { id, name: name.trim() })
    return
  }
  if (rs === "remove") {
    const v = viewsOf(viewedScene()).views.find(x => x.id === id)
    if (!v) return
    const ok = await foundry.applications.api.DialogV2.confirm({
      window: { title: "Delete view" },
      content: `<p>Delete the view <strong>${esc(v.name)}</strong>? What's in it stays on the scene, under All.</p>`,
      rejectClose: false,
    }).catch(() => false)
    if (ok) return run("delete", { id })
  }
}

export function wireMapPage(root) {
  root.addEventListener("click", onClick)
  root.querySelector('input[data-rs="everything"]')?.addEventListener("change", async (e) => {
    await setShowEverything(!!e.target.checked)
    redrawRealmTab("map")
  })
  // Sliders: the number follows while dragging (doors move live too), saved for everyone when let go.
  for (const box of root.querySelectorAll(".pb-rs-slider")) {
    const input = box.querySelector("input[type=range]"), out = box.querySelector("output")
    if (!input || !out) continue
    const nation = box.classList.contains("pb-rs-nation")
    const s = SLIDERS[input.name]
    const say = () => { out.textContent = nation ? `${Math.round(input.value * 100)}%` : s.fmt(Number(input.value)) }
    const door = input.name === "doorSize" || input.name === "doorLock"
    input.addEventListener("input", () => { say(); if (door) previewDoorLook(input.name, input.value) })
    input.addEventListener("change", () => {
      say()
      if (nation) setNationNameScale(viewedScene(), input.dataset.id, input.value).catch(warn)
      else game.settings.set(MOD, input.name, Number(input.value)).then(() => { if (door) endDoorPreview(input.name) }).catch(warn)
    })
  }
}

setMapPage({ html: mapPageHtml, wire: wireMapPage })

// ── keep it current ───────────────────────────────────────────
const KEYS = new Set(["mapViewsShowAll",...SWITCHES.map(s => s.key), ...Object.keys(SLIDERS)])
const ours = (doc) => !!doc?.flags?.[MOD]?.rs
const again = () => redrawRealmTab("map")
Hooks.on("updateSetting", (s) => { if (KEYS.has(String(s?.key || "").split(".").pop())) again() })
Hooks.on("clientSettingChanged", (key) => { if (KEYS.has(String(key || "").split(".").pop())) again() })
Hooks.on("pendantSeeChanged", again)
Hooks.on("pendantBridgeLive", again)
Hooks.on("canvasReady", again)
Hooks.on("updateScene", (scene, changes) => {
  const f = changes?.flags?.[MOD]
  if (f && ("mapViews" in f || "realm" in f)) again()
})
for (const type of ["Drawing", "Tile", "Note"]) {
  for (const verb of ["create", "update", "delete"]) Hooks.on(`${verb}${type}`, (doc) => { if (ours(doc)) again() })
}
