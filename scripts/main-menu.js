// ──────────────────────────────────────────────────────────────
// Main menu — the screen every account sees after logging in (pendant-home: Main menu page).
//
// RealmScreen builds the menus (pictures, looping videos, a button stack in the GM's fonts) and the
// times of the week when a different menu takes over, and sends them once (relay "mainmenu.set").
// They live in the world setting "mainMenu", so the menu shows with or without RealmScreen running.
//
// While it shows, every piece of Foundry's interface is hidden except the hotbar, which sits at
// the GM's chosen faintness (default 90 % see-through) until hovered, and fades back slowly.
//
// Effects: drifting fog, rain, and the sun and moons lighting the menu on the world planet's own cycles (sped up by the GM).
// Buttons: Play (into the world) · Settings (Foundry's own settings window) · Bypass (DM only:
// this account skips the menu from now on — "Skip the main menu" in Configure Settings turns it
// back) · My character · Calendar · Web link · Log out.
//
// Model: scripts/main-menu-model.js (a copy of pendant-home src/shared/mainMenu.mjs).
// ──────────────────────────────────────────────────────────────

import { normalizeMenus, menuAt, entryFrames, motionFrames, isVideo, startEffects, GM_ONLY_ACTIONS } from "./main-menu-model.js"
import { openCalendar } from "./calendar.js"

const MOD = "pendant-bridge"
const ROOT = "pb-main-menu"
const FONT_FILES = {
  garineldo: ["PB Garineldo", "Garineldo.otf"],
  garineldo1: ["PB Garineldo No1", "GarineldoNo01.otf"],
  garineldo2: ["PB Garineldo No2", "GarineldoNo02.otf"],
  prida: ["PB Prida65", "Prida65.otf"],
}

let shownId = null      // the menu on screen, or null
let ticker = null
let stopFx = null      // the running fog / rain / sun-and-moon light

const cfg = () => { try { return normalizeMenus(game.settings.get(MOD, "mainMenu")) } catch { return normalizeMenus(null) } }
const skipping = () => { try { return !!game.settings.get(MOD, "mainMenuSkip") } catch { return false } }

/** Fonts: one @font-face per font, from the module's own assets. */
function ensureFonts() {
  if (document.getElementById(ROOT + "-fonts")) return
  const base = `modules/${MOD}/assets/fonts/`
  const css = Object.values(FONT_FILES).map(([fam, file]) => `@font-face{font-family:"${fam}";src:url("${base}${file}") format("opentype");font-display:block}`).join("")
  const st = document.createElement("style")
  st.id = ROOT + "-fonts"
  st.textContent = css
  document.head.appendChild(st)
}
const fontStack = (f) => (FONT_FILES[f] ? `"${FONT_FILES[f][0]}", var(--font-primary, serif)` : "var(--font-primary, sans-serif)")

// ── actions ───────────────────────────────────────────────────
function openSettings() {
  try {
    const S = foundry.applications?.settings?.SettingsConfig
    if (S) { new S().render({ force: true }); return }
  } catch (e) { console.warn("[pendant-bridge] main menu: settings", e) }
  try { game.settings.sheet.render(true) } catch (e) { console.warn("[pendant-bridge] main menu: settings", e) }
}

async function run(btn) {
  switch (btn.action) {
    case "play": return closeMainMenu()
    case "settings": return openSettings()
    case "bypass":
      if (!game.user?.isGM) return
      try { await game.settings.set(MOD, "mainMenuSkip", true) } catch (e) { console.warn("[pendant-bridge] main menu: bypass", e) }
      ui.notifications?.info("You'll skip the main menu from now on. Configure Settings › Pendant Bridge › Skip the main menu turns it back on.")
      return closeMainMenu()
    case "character": {
      const a = game.user?.character
      if (a?.sheet) a.sheet.render(true)
      else ui.notifications?.info("No character is assigned to your account yet.")
      return
    }
    case "calendar": try { openCalendar() } catch (e) { console.warn("[pendant-bridge] main menu: calendar", e) } return
    case "link": if (btn.href) window.open(btn.href, "_blank", "noopener"); return
    case "logout": try { game.logOut() } catch (e) { console.warn("[pendant-bridge] main menu: log out", e) } return
  }
}

// ── drawing ───────────────────────────────────────────────────
function layerEl(l, z) {
  const outer = document.createElement("div")
  outer.className = "pbm-layer"
  Object.assign(outer.style, { left: `${l.x}%`, top: `${l.y}%`, width: `${l.w}%`, zIndex: String(z), opacity: String(l.o / 100) })
  if (l.r) outer.style.transform = `rotate(${l.r}deg)`
  const enter = document.createElement("div"); enter.className = "pbm-enter"
  const move = document.createElement("div"); move.className = "pbm-move"
  let media
  if (isVideo(l.src)) {
    media = document.createElement("video")
    Object.assign(media, { muted: true, autoplay: true, loop: true, playsInline: true, preload: "auto" })
    media.setAttribute("muted", "")
  } else {
    media = document.createElement("img")
    media.alt = ""; media.decoding = "async"
  }
  media.src = l.src
  media.draggable = false
  move.appendChild(media); enter.appendChild(move); outer.appendChild(enter)
  const still = matchMedia?.("(prefers-reduced-motion: reduce)").matches
  if (!still && typeof enter.animate === "function") {
    const ef = entryFrames(l)
    if (ef) enter.animate(ef, { duration: l.enter.dur * 1000, delay: l.enter.delay * 1000, easing: "cubic-bezier(.2,.7,.2,1)", fill: "backwards" })
    const mf = motionFrames(l)
    if (mf) move.animate(mf.frames, mf.timing)
  }
  return outer
}

function buttonsEl(b) {
  const nav = document.createElement("nav")
  nav.className = `pbm-buttons pbm-${b.align}${b.shadow ? " pbm-shadow" : ""}`
  Object.assign(nav.style, { left: `${b.x}%`, top: `${b.y}%`, gap: `${b.gap}cqh`, fontFamily: fontStack(b.font) })
  nav.style.setProperty("--pbm-size", `${b.size}cqh`)
  nav.style.setProperty("--pbm-color", b.color)
  nav.style.setProperty("--pbm-hover", b.hover)
  for (const item of b.items) {
    if (GM_ONLY_ACTIONS.has(item.action) && !game.user?.isGM) continue
    if (item.action === "link" && !item.href) continue
    const el = document.createElement("button")
    el.type = "button"
    el.className = "pbm-button"
    el.textContent = item.label
    el.addEventListener("click", (e) => { e.preventDefault(); run(item) })
    nav.appendChild(el)
  }
  return nav
}

function draw(menu, c) {
  let root = document.getElementById(ROOT)
  if (!root) {
    root = document.createElement("section")
    root.id = ROOT
    const ui = document.getElementById("interface")
    if (ui?.parentNode) ui.parentNode.insertBefore(root, ui)
    else document.body.appendChild(root)
  }
  // Under Foundry's interface (so the hotbar stays on top), over the canvas.
  const ui = document.getElementById("interface")
  if (ui) {
    const cs = getComputedStyle(ui)
    if (cs.position === "static") ui.style.position = "relative"
    root.style.zIndex = /^-?\d+$/.test(cs.zIndex) ? cs.zIndex : "auto"
  }
  stopFx?.(); stopFx = null
  root.replaceChildren()
  root.style.setProperty("--pbm-bg", menu.bg)
  document.body.style.setProperty("--pbm-idle", String(c.bar.idle / 100))
  document.body.style.setProperty("--pbm-fade", `${c.bar.fade}s`)
  const stage = document.createElement("div")
  stage.className = "pbm-stage"
  menu.layers.forEach((l, i) => stage.appendChild(layerEl(l, i + 1)))
  // Fog, rain and the light cycles (sun + each moon, from RealmScreen's planet, baked into c.sky): over the
  // pictures, under the buttons. The same code draws them on RealmScreen's Main menu page.
  try { stopFx = startEffects(stage, menu, c.sky, menu.layers.length + 1) } catch (e) { console.warn("[pendant-bridge] main menu effects", e) }
  const nav = buttonsEl(menu.buttons)
  nav.style.zIndex = String(menu.layers.length + 10)
  stage.appendChild(nav)
  root.appendChild(stage)
  document.body.classList.add("pb-menu-on")
  shownId = menu.id
}

// ── show / close ──────────────────────────────────────────────
/** Show the menu for now (or a given one, for the GM's preview). */
export function showMainMenu(id = null) {
  const c = cfg()
  const menu = (id && c.menus.find(m => m.id === id)) || menuAt(c)
  if (!menu) return false
  ensureFonts()
  draw(menu, c)
  clearInterval(ticker)
  // A time window opening or closing swaps the menu under you.
  if (!id) ticker = setInterval(() => {
    const now = menuAt(cfg())
    if (!now) closeMainMenu()
    else if (now.id !== shownId) draw(now, cfg())
  }, 30_000)
  return true
}

export function closeMainMenu() {
  clearInterval(ticker); ticker = null
  stopFx?.(); stopFx = null
  shownId = null
  document.getElementById(ROOT)?.remove()
  document.body.classList.remove("pb-menu-on")
}

export const mainMenuShowing = () => shownId != null

/** Relay: RealmScreen sends the menus. */
export async function setMainMenu(msg) {
  if (!game.user?.isGM) return { ok: false, error: "GM only" }
  const next = normalizeMenus(msg?.menus)
  await game.settings.set(MOD, "mainMenu", next)
  if (msg?.preview) showMainMenu(msg.preview)
  return { ok: true, menus: next.menus.length, on: next.on }
}

Hooks.once("init", () => {
  game.settings.register(MOD, "mainMenu", {
    scope: "world", config: false, type: Object, default: {},
    onChange: () => {
      if (!mainMenuShowing()) return
      const c = cfg()
      if (!c.on) return closeMainMenu()
      const now = menuAt(c)
      if (now) draw(now, c); else closeMainMenu()
    },
  })
  // Per account where Foundry can (V13+), per browser before that.
  const userScope = (game.release?.generation || 0) >= 13
  game.settings.register(MOD, "mainMenuSkip", {
    name: "Skip the main menu",
    hint: "Go straight into the world after logging in, without RealmScreen's main menu.",
    scope: userScope ? "user" : "client", config: true, type: Boolean, default: false,
  })
})

Hooks.once("ready", () => {
  const c = cfg()
  if (c.on && !skipping()) showMainMenu()
  try {
    const mod = game.modules.get(MOD)
    if (mod) mod.api = Object.assign(mod.api || {}, { mainMenu: { show: showMainMenu, close: closeMainMenu } })
  } catch { /* */ }
})
