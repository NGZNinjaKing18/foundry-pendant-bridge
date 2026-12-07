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
// Dressing: ornaments on buttons and words, an engraved frame + vignette, layers that follow the mouse,
// the view leaning toward the hovered button, and a way out after Play (fade / zoom / fog).
// Buttons: Play (into the world) · Settings (Foundry's own settings window) · Bypass (DM only:
// this account skips the menu from now on — "Skip the main menu" in Configure Settings turns it
// back) · My character · Calendar · Web link · Log out.
//
// Model: scripts/main-menu-model.js (a copy of pendant-home src/shared/mainMenu.mjs).
// ──────────────────────────────────────────────────────────────

import { normalizeMenus, menuAt, entryFrames, motionFrames, isVideo, startEffects, textWords, textCss, GM_ONLY_ACTIONS, buttonDecoStyle, buttonDecoSides, textDecoStyle, startFrame, startReact, leaveMenu, startSounds, onlineRows, lockAt, clockLabel, buildSlides } from "./main-menu-model.js"
import { openCalendar } from "./calendar.js"
import { askMenuStart, openCampaignById, campaignFor } from "./campaigns.js"
import { openSoundLevels, level as audioLevel } from "./audio-calibrator.js"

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
let textTimer = null   // the live note (next session / last time) kept current
let stopFx = null      // the running fog / rain / sun-and-moon light
let stopDress = null   // the frame + the mouse reactions
let shownMenu = null   // the menu object on screen
let leaving = false
let userHook = null    // the Players-here words, redrawn when someone logs in or out
let lockNow = null     // the shown menu's lock (a campaign night before its start time), or null

const cfg = () => { try { return normalizeMenus(game.settings.get(MOD, "mainMenu")) } catch { return normalizeMenus(null) } }
const openKey = () => { try { return String(game.settings.get(MOD, "mainMenuOpen") || "") } catch { return "" } }
/** The lock on `menu` right now: only the menu a locked time window is showing. The DM opening it early saves this
 *  night's key, so next week it locks again. → null or { …lockAt, locked, early } */
function lockFor(menu, c) {
  const lk = lockAt(c)
  if (!lk || !menu) return null
  const t = c.times.find(x => x.id === lk.time)
  if (!t || t.menu !== menu.id) return null
  const early = lk.locked && openKey() === lk.key
  return { ...lk, early, locked: lk.locked && !early }
}
const lockSig = (lk) => (lk ? `${lk.key}|${lk.locked}|${lk.early}` : "")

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
async function run(btn) {
  switch (btn.action) {
    case "play": {
      if (lockNow?.locked && !game.user?.isGM) {
        ui.notifications?.info(`The table opens at ${clockLabel(lockNow.unlockMin)}.`)
        return
      }
      if (leaving) return
      if (lockNow?.campaign) {
        const campaign = lockNow.campaign
        const ask = () => { try { askMenuStart(campaign) } catch (e) { console.warn("[pendant-bridge] main menu: start session", e) } }
        if (game.ready) ask(); else Hooks.once("ready", ask)   // Play pressed while Foundry is still loading
      }
      leaving = true
      const root = document.getElementById(ROOT), stage = root?.querySelector(".pbm-stage")
      try { if (root && stage && shownMenu) await leaveMenu(root, stage, shownMenu) } catch (e) { console.warn("[pendant-bridge] main menu: leave", e) }
      leaving = false
      return closeMainMenu()
    }
    case "settings": return openSoundLevels()   // Sound levels (scripts/audio-calibrator.js)
    case "bypass":
      if (!game.user?.isGM) return
      return closeMainMenu()   // this login only: nobody can turn the menu off for themselves
    case "character": return toggleHand()
    case "campaign": try { openCampaignById(btn.campaign) } catch (e) { console.warn("[pendant-bridge] main menu: campaign page", e) } return
    case "calendar": try { openCalendar() } catch (e) { console.warn("[pendant-bridge] main menu: calendar", e) } return
    case "link": if (btn.href) window.open(btn.href, "_blank", "noopener"); return
    case "logout": try { game.logOut() } catch (e) { console.warn("[pendant-bridge] main menu: log out", e) } return
  }
}

// ── drawing ───────────────────────────────────────────────────
// ── My characters: a fanned hand of cards, one per actor this account owns ──
let hand = null   // { el, close } while the hand is out

/** The actors to deal: the player's own that RealmScreen links to a character (their assigned one first); the DM gets
 *  the players' linked characters. */
function handActors() {
  let all = [...(game.actors ?? [])]
  // only actors RealmScreen has linked to one of its characters (the list comes with the menus)
  const linked = cfg().linked
  if (Array.isArray(linked)) { const ok = new Set(linked); all = all.filter(a => ok.has(a.id)) }
  const gm = !!game.user?.isGM
  let list = gm ? all.filter(a => a.hasPlayerOwner && a.type === "character") : all.filter(a => a.isOwner)
  if (!gm && list.some(a => a.type === "character")) list = list.filter(a => a.type === "character")
  const mine = game.user?.character?.id
  return list.sort((a, b) => (b.id === mine) - (a.id === mine) || String(a.name).localeCompare(String(b.name))).slice(0, 12)
}
const MYSTERY = /mystery-man|icons\/svg\/(mystery|cowled)/i
const actorPic = (a) => { const p = a.img, t = a.prototypeToken?.texture?.src; return p && !MYSTERY.test(p) ? p : t || p || "" }
/** "Level 5 · Rogue" where the system says it (dnd5e), else nothing. */
function actorLine(a) {
  try {
    const lvl = a.system?.details?.level
    const cls = a.items?.filter?.(i => i.type === "class").map(i => i.name).join(" / ")
    return [Number.isFinite(lvl) && lvl > 0 ? `Level ${lvl}` : "", cls || ""].filter(Boolean).join(" · ")
  } catch { return "" }
}

/** Right-click a card = the Actors tab's own right-click menu (Foundry's entries + every module's), on that actor. */
function actorMenu(fan) {
  const CM = foundry?.applications?.ux?.ContextMenu?.implementation || foundry?.applications?.ux?.ContextMenu || globalThis.ContextMenu
  const dir = ui?.actors
  if (!CM || !dir) return
  const entries = () => {
    let opts = []
    try { opts = dir._getEntryContextOptions?.() ?? [] } catch (e) { console.warn("[pendant-bridge] main menu: actor menu", e) }
    for (const hook of ["getActorContextOptions", "getActorDirectoryEntryContext"]) {
      try { Hooks.call(hook, dir, opts) } catch (e) { console.warn("[pendant-bridge] main menu: " + hook, e) }
    }
    return opts
  }
  try {
    const m = new CM(fan, ".pbm-card[data-entry-id]", entries(), { jQuery: false, fixed: true, onOpen: () => { m.menuItems = entries() } })
  } catch (e) { console.warn("[pendant-bridge] main menu: actor menu", e) }
}

function toggleHand() { if (hand) hand.close(); else openHand() }

function openHand() {
  const stage = document.querySelector(`#${ROOT} .pbm-stage`), nav = stage?.querySelector(".pbm-buttons")
  if (!stage) return
  const still = matchMedia?.("(prefers-reduced-motion: reduce)").matches || typeof Element.prototype.animate !== "function"
  const actors = handActors()
  const wrap = document.createElement("div")
  wrap.className = "pbm-hand"
  wrap.style.zIndex = "3000"   // over every box of the menu
  // the cards wear the menu's own button look
  for (const k of ["--pbm-color", "--pbm-hover", "--pbm-glow"]) wrap.style.setProperty(k, nav?.style.getPropertyValue(k) || "")
  wrap.style.fontFamily = nav?.style.fontFamily || ""
  const veil = document.createElement("div")
  veil.className = "pbm-hand-veil"
  wrap.appendChild(veil)
  const fan = document.createElement("div")
  fan.className = "pbm-fan"
  wrap.appendChild(fan)
  const n = Math.max(1, actors.length), step = n > 1 ? Math.min(7, 40 / (n - 1)) : 0, spread = n > 1 ? Math.min(5, 30 / (n - 1)) : 0
  const cards = []
  const place = (i) => ({ r: (i - (n - 1) / 2) * step, x: (i - (n - 1) / 2) * spread })
  ;(actors.length ? actors : [null]).forEach((a, i) => {
    const c = document.createElement(a ? "button" : "div")
    if (a) c.type = "button"
    c.className = "pbm-card" + (a ? "" : " pbm-card-empty")
    if (a) { c.dataset.entryId = a.id; c.dataset.documentId = a.id }   // what the Actors tab's own menu reads
    const { r, x } = place(i)
    c.style.setProperty("--r", `${r}deg`); c.style.setProperty("--x", `${x}cqh`); c.style.zIndex = String(i + 1)
    if (a) {
      const pic = document.createElement("img"); pic.className = "pbm-card-pic"; pic.alt = ""; pic.draggable = false
      pic.src = actorPic(a)
      const plate = document.createElement("div"); plate.className = "pbm-card-plate"
      const nm = document.createElement("div"); nm.className = "pbm-card-name"; nm.textContent = a.name
      const ln = document.createElement("div"); ln.className = "pbm-card-line"; ln.textContent = actorLine(a)
      plate.append(nm, ln)
      const face = document.createElement("div"); face.className = "pbm-card-face"; face.append(pic, plate)
      c.appendChild(face)
      c.title = a.name
      c.addEventListener("click", (e) => {
        e.stopPropagation()
        const open = () => { try { a.sheet?.render(true) } catch (err) { console.warn("[pendant-bridge] main menu: sheet", err) } }
        if (game.ready === false) Hooks.once("ready", open); else open()   // picked while Foundry is still loading
      })
    } else {
      const t = document.createElement("div"); t.className = "pbm-card-name"; t.textContent = "No characters yet"
      const face = document.createElement("div"); face.className = "pbm-card-face"; face.appendChild(t)
      c.appendChild(face)
    }
    fan.appendChild(c)
    cards.push(c)
  })
  stage.appendChild(wrap)
  actorMenu(fan)
  document.body.classList.add("pb-hand-on")   // the hotbar steps out of the cards' way
  // deal: each card slides up out of the bottom and swings into its place
  if (!still) {
    veil.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 450, easing: "ease-out", fill: "backwards" })
    cards.forEach((c, i) => c.animate(
      [{ transform: "translateX(0) translateY(70cqh) rotate(0deg)", opacity: 0 }, { opacity: 1, offset: .35 },
       { transform: "translateX(var(--x)) translateY(0) rotate(var(--r))", opacity: 1 }],
      { duration: 620, delay: 90 + i * 75, easing: "cubic-bezier(.2,.8,.2,1.05)", fill: "backwards" }))
  }
  const onKey = (e) => { if (e.key === "Escape") { e.preventDefault(); close() } }
  let closing = false
  const close = () => {
    if (closing) return
    closing = true
    document.removeEventListener("keydown", onKey, true)
    document.body.classList.remove("pb-hand-on")
    if (hand?.el === wrap) hand = null
    if (still) return wrap.remove()
    veil.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 380, easing: "ease-in", fill: "forwards" })
    const last = cards.map((c, i) => c.animate(
      [{ transform: "translateX(var(--x)) translateY(0) rotate(var(--r))" }, { transform: "translateX(0) translateY(75cqh) rotate(0deg)" }],
      { duration: 380, delay: (cards.length - 1 - i) * 45, easing: "cubic-bezier(.5,0,.8,.4)", fill: "forwards" })).pop()
    last.finished.then(() => wrap.remove(), () => wrap.remove())
  }
  veil.addEventListener("click", close)
  document.addEventListener("keydown", onKey, true)
  hand = { el: wrap, close }
}

function layerEl(l, z) {
  if (l.kind === "slides") return slidesEl(l, z)
  const outer = document.createElement("div")
  outer.className = "pbm-layer"
  outer.dataset.layer = l.id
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

// A slideshow: one layer, its pictures take turns (each with its own caption) — drawn by the shared model.
function slidesEl(l, z) {
  const outer = document.createElement("div")
  outer.className = "pbm-layer pbm-slides"
  outer.dataset.layer = l.id
  Object.assign(outer.style, { left: "0", top: "0", width: "100%", height: "100%", zIndex: String(z), opacity: String(l.o / 100) })
  const still = matchMedia?.("(prefers-reduced-motion: reduce)").matches
  if (!still && typeof outer.animate === "function") {
    const ef = entryFrames(l)
    if (ef) outer.animate(ef, { duration: l.enter.dur * 1000, delay: l.enter.delay * 1000, easing: "cubic-bezier(.2,.7,.2,1)", fill: "backwards" })
  }
  buildSlides(outer, l, { family: fontStack(l.caption.font) })
  return outer
}

function buttonsEl(b) {
  const nav = document.createElement("nav")
  nav.className = `pbm-buttons pbm-${b.align}${b.shadow ? " pbm-shadow" : ""}`
  Object.assign(nav.style, { left: `${b.x}%`, top: `${b.y}%`, gap: `${b.gap}cqh`, fontFamily: fontStack(b.font) })
  nav.style.setProperty("--pbm-size", `${b.size}cqh`)
  nav.style.setProperty("--pbm-color", b.color)
  nav.style.setProperty("--pbm-hover", b.hover)
  nav.style.setProperty("--pbm-glow", String(b.glow / 100))
  if (b.deco !== "none") nav.classList.add(`pbm-deco-${b.deco}`)
  if (b.decoAlways) nav.classList.add("pbm-deco-always")
  for (const item of b.items) {
    if (GM_ONLY_ACTIONS.has(item.action) && !game.user?.isGM) continue
    if (item.action === "link" && !item.href) continue
    if (item.action === "campaign" && !game.user?.isGM && !campaignFor(item.campaign)) continue   // only its players see it
    const el = document.createElement("button")
    el.type = "button"
    el.className = "pbm-button"
    el.textContent = item.label
    for (const side of buttonDecoSides(b)) {
      const d = document.createElement("span")
      d.className = "pbm-deco"
      Object.assign(d.style, buttonDecoStyle(b, side))
      el.appendChild(d)
    }
    if (item.size !== 100) el.style.fontSize = `calc(var(--pbm-size) * ${item.size / 100})`
    el.addEventListener("click", (e) => { e.preventDefault(); run(item) })
    nav.appendChild(el)
    // A campaign night before its start: Play is shut, with when it opens under it (the DM can still press it).
    if (item.action === "play" && lockNow?.locked) {
      el.classList.add("pbm-locked")
      if (!game.user?.isGM) el.setAttribute("aria-disabled", "true")
      const line = document.createElement("div")
      line.className = "pbm-lockline"
      line.innerHTML = `<i class="fa-solid fa-lock"></i> <span></span>`
      line.querySelector("span").textContent = `Opens at ${clockLabel(lockNow.unlockMin)}`
      nav.appendChild(line)
    }
  }
  return nav
}

/** Words on the menu. Next / last notes fill from c.live and refresh every half minute. */
function textsEl(menu, c, stage, z) {
  const out = []
  menu.texts.forEach((t, i) => {
    const el = document.createElement("div")
    el.className = "pbm-text"
    Object.assign(el.style, textCss(t, fontStack(t.font)), { zIndex: String(z + i) })
    const words = document.createElement("span")
    el.appendChild(words)
    const ds = textDecoStyle(t)
    if (ds) { const d = document.createElement("span"); Object.assign(d.style, ds); el.appendChild(d) }
    const still = matchMedia?.("(prefers-reduced-motion: reduce)").matches
    if (!still && typeof el.animate === "function") {
      const ef = entryFrames(t)
      if (ef) el.animate(ef, { duration: t.enter.dur * 1000, delay: t.enter.delay * 1000, easing: "cubic-bezier(.2,.7,.2,1)", fill: "backwards" })
    }
    stage.appendChild(el)
    out.push({ el, t, words })
  })
  const players = () => (game.users?.contents || [...(game.users || [])]).filter(u => u.active)
    .map(u => ({ name: u.name, color: u.color?.css || String(u.color || ""), gm: !!u.isGM }))
  const justify = { left: "flex-start", center: "center", right: "flex-end" }
  const fillAll = () => {
    for (const { el, t, words } of out) {
      if (t.fill === "online") {
        const { head, rows } = onlineRows(t, players())
        words.replaceChildren()
        if (head) { const h = document.createElement("div"); h.className = "pbm-head"; h.textContent = head; words.appendChild(h) }
        for (const r of rows) {
          const row = document.createElement("div"); row.className = "pbm-row"; row.style.justifyContent = justify[t.align]
          const dot = document.createElement("i"); dot.className = "pbm-dot"; dot.style.background = r.color; dot.style.boxShadow = `0 0 .5em ${r.color}`
          const name = document.createElement("span"); name.textContent = r.name
          row.append(dot, name); words.appendChild(row)
        }
        words.style.display = "block"
        el.style.display = rows.length ? "" : "none"
        continue
      }
      const w = textWords(t, c.live, Date.now(), c.tz); words.textContent = w; el.style.display = w ? "" : "none"
    }
  }
  fillAll()
  clearInterval(textTimer)
  if (out.some(x => x.t.fill !== "none")) textTimer = setInterval(fillAll, 30_000)
  if (userHook != null) { Hooks.off("userConnected", userHook); userHook = null }
  if (out.some(x => x.t.fill === "online")) userHook = Hooks.on("userConnected", () => setTimeout(fillAll, 50))
}

/** Click areas: invisible boxes over the art that do what a button does. */
function spotsEl(menu, stage, z) {
  for (const sp of menu.spots) {
    if (GM_ONLY_ACTIONS.has(sp.action) && !game.user?.isGM) continue
    if (sp.action === "link" && !sp.href) continue
    if (sp.action === "campaign" && !game.user?.isGM && !campaignFor(sp.campaign)) continue
    const el = document.createElement("button")
    el.type = "button"
    el.className = "pbm-spot" + (sp.glow ? " pbm-glow" : "")
    Object.assign(el.style, { left: `${sp.x}%`, top: `${sp.y}%`, width: `${sp.w}%`, height: `${sp.h}%`, zIndex: String(z) })
    if (sp.label) { el.title = sp.label; el.setAttribute("aria-label", sp.label) }
    el.addEventListener("click", (e) => { e.preventDefault(); run(sp) })
    stage.appendChild(el)
  }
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
  // Over the canvas (canvas#board, z --z-index-canvas 0 — in V13+ it can come after us in the page, so "auto"
  // lost to it), under Foundry's interface panels (--z-index-app 30: the hotbar stays on top) and windows (100).
  root.style.zIndex = "calc(var(--z-index-app, 30) - 1)"
  stopFx?.(); stopFx = null
  stopDress?.(); stopDress = null
  hand?.close(); hand = null   // a redraw drops the hand
  root.replaceChildren()
  root.style.opacity = ""; root.style.pointerEvents = ""
  root.style.setProperty("--pbm-bg", menu.bg)
  document.body.style.setProperty("--pbm-idle", String(c.bar.idle / 100))
  document.body.style.setProperty("--pbm-fade", `${c.bar.fade}s`)
  // The menu is made on a 16:9 board. On the player's screen the whole board scales to FIT (nothing cut off,
  // whatever the screen's shape); the backdrop (the full-board pictures under everything) and the fog/rain/light
  // scale to COVER, so the spare strips at the sides or top are still the menu. Boxes, back to front:
  // back (cover: backdrop) · front (fit: the other pictures) · fx (cover) · ui (fit: words, click spots, buttons).
  const stage = document.createElement("div")
  stage.className = "pbm-stage"
  const box = (cls) => { const b = document.createElement("div"); b.className = cls; stage.appendChild(b); return b }
  const back = box("pbm-art pbm-back"), front = box("pbm-fit pbm-front"), fxBox = box("pbm-art pbm-fx"), uiBox = box("pbm-fit pbm-ui")
  const fullBoard = (l) => l.kind !== "slides" && l.x <= 0.5 && l.y <= 0.5 && l.w >= 99.5
  let backdrop = true   // only the leading run of full-board pictures goes behind; anything after them stays in order
  const layerEls = menu.layers.map((l, i) => {
    const el = layerEl(l, i + 1)
    backdrop = backdrop && fullBoard(l)
    ;(backdrop ? back : front).appendChild(el)
    return { el, depth: l.depth }
  })
  // Fog, rain and the light cycles (sun + each moon, from RealmScreen's planet, baked into c.sky): over the
  // pictures, under the buttons. The same code draws them on RealmScreen's Main menu page.
  try { stopFx = startEffects(fxBox, menu, c.sky, menu.layers.length + 1) } catch (e) { console.warn("[pendant-bridge] main menu effects", e) }
  textsEl(menu, c, uiBox, menu.layers.length + 10)
  spotsEl(menu, uiBox, menu.layers.length + 40)
  lockNow = lockFor(menu, c)
  const nav = buttonsEl(menu.buttons)
  nav.style.zIndex = String(menu.layers.length + 50)
  uiBox.appendChild(nav)
  root.appendChild(stage)
  // The DM's lock: shut until the campaign's start time; pressing it opens Play for everyone now (and back).
  if (game.user?.isGM && lockNow && (lockNow.locked || lockNow.early)) {
    const b = document.createElement("button")
    b.type = "button"
    b.className = "pbm-lockbtn" + (lockNow.early ? " is-open" : "")
    const label = lockNow.early ? `Opened early. Lock it again until ${clockLabel(lockNow.unlockMin)}` : `Locked until ${clockLabel(lockNow.unlockMin)}. Open Play for everyone now`
    b.title = label; b.setAttribute("aria-label", label)
    b.innerHTML = `<i class="fa-solid ${lockNow.early ? "fa-lock-open" : "fa-lock"}"></i>`
    b.style.zIndex = "2000"
    b.addEventListener("click", async (e) => {
      e.preventDefault()
      const key = lockNow?.key
      if (!key) return
      try { await game.settings.set(MOD, "mainMenuOpen", lockNow.early ? "" : key) } catch (err) { console.warn("[pendant-bridge] main menu: lock", err) }
    })
    stage.appendChild(b)
  }
  // The frame over the art (under the words), and the menu answering the mouse.
  try {
    const stopFrame = startFrame(stage, menu, menu.layers.length + 6)
    const stopReact = startReact(stage, menu, { layers: layerEls, buttons: [...nav.querySelectorAll(".pbm-button")], z: menu.layers.length + 8 })
    const uiVolume = () => { try { const v = Number(game.settings.get("core", "globalInterfaceVolume")); return Number.isFinite(v) ? v : 1 } catch { return 1 } }
    const stopSounds = startSounds(menu, [...nav.querySelectorAll(".pbm-button"), ...stage.querySelectorAll(".pbm-spot")], { volume: uiVolume })
    stopDress = () => { stopFrame(); stopReact(); stopSounds() }
  } catch (e) { console.warn("[pendant-bridge] main menu dressing", e) }
  shownMenu = menu
  document.body.classList.add("pb-menu-on")
  shownId = menu.id
  announceMenu(true)
  document.body.dataset.pbMenuMusic = menu.music?.src ? "1" : ""
  Hooks.callAll("pendantBridgeMainMenu", { on: true, music: !!menu.music?.src })   // Hear it here makes way for the menu's music
  try { playMusic(menu.music) } catch (e) { console.warn("[pendant-bridge] main menu music", e) }
}

// ── music: one track per menu, faded in; scaled by the player's own Foundry music volume ──
let tune = null   // { src, el, fade }
const musicVolume = () => { try { const v = Number(game.settings.get("core", "globalPlaylistVolume")); return Number.isFinite(v) ? v : 1 } catch { return 1 } }
function fadeTo(t, to, secs, done) {
  clearInterval(t.fade)
  const from = t.el.volume, start = performance.now(), ms = Math.max(1, secs * 1000)
  t.fade = setInterval(() => {
    const k = Math.min(1, (performance.now() - start) / ms)
    t.el.volume = Math.max(0, Math.min(1, from + (to - from) * k))
    if (k >= 1) { clearInterval(t.fade); done?.() }
  }, 50)
}
let lastPlay = ""   // what the last play() said: "playing", or why not (NotAllowedError = the browser wants a click first)
/** Relay "mainmenu.status": what the menu's music is doing on this screen (for RealmScreen to check). */
export function menuMusicStatus() {
  const el = tune?.el
  return {
    ok: true, showing: shownId, previewing, playlistVolume: musicVolume(), lastPlay,
    clicked: navigator.userActivation ? navigator.userActivation.hasBeenActive : null,
    tune: el ? { src: tune.src, paused: el.paused, time: Math.round(el.currentTime * 10) / 10, volume: Math.round(el.volume * 100) / 100,
      readyState: el.readyState, networkState: el.networkState, done: tune.done, log: tune.log, error: el.error ? el.error.code + " " + (el.error.message || "") : null } : null,
  }
}
function playMusic(mu) {
  if (!mu?.src) return stopMusic()
  // The menu's own volume only: it plays whatever the account has set for Foundry's music.
  const target = Math.max(0, Math.min(1, audioLevel(mu.volume / 100)))   // the player's own Sound levels (unset = as made)
  if (tune && tune.src === mu.src) { tune.el.loop = mu.loop; tune.target = target; if (!tune.el.paused) fadeTo(tune, target, 1); else tune.start(); return }   // same track: keep playing
  stopMusic()
  const el = new Audio(mu.src)
  el.loop = mu.loop; el.volume = 0; el.preload = "auto"
  const t = tune = { src: mu.src, el, fade: null, target, done: false, ours: false, log: [] }
  const note = (w) => { t.log.push(`${Math.round(performance.now() / 100) / 10}s ${w}`); if (t.log.length > 30) t.log.shift() }
  // who pauses it: our own stop, or someone else (another script calling pause(), or the browser itself)
  const pause0 = el.pause.bind(el)
  el.pause = () => { note("pause() by " + (t.ours ? "the menu" : (new Error().stack || "").split(String.fromCharCode(10)).slice(2, 5).map(x => x.trim()).join(" < "))); return pause0() }
  for (const ev of ["play", "playing", "pause", "ended", "stalled", "error", "abort", "emptied"]) el.addEventListener(ev, () => note(ev))
  el.addEventListener("ended", () => { if (!el.loop) t.done = true })   // a play-once track stays finished
  // paused by anyone but the menu while it's up: start it again
  el.addEventListener("pause", () => { if (tune === t && !t.ours && !t.done) setTimeout(() => { if (tune === t && el.paused && !t.done) start() }, 400) })
  const start = t.start = (ev) => {
    if (tune !== t || t.done || !el.paused) return
    // No click or key on this page yet: ask at full volume, not faded up from silence — Chrome lets a silent start
    // through and then pauses it as it fades up. At full volume it's a clean yes (sound allowed for the site, or
    // after Foundry's Join / a reload by key) or no (then the first click or key starts it).
    const fresh = !ev && navigator.userActivation && !navigator.userActivation.hasBeenActive
    if (fresh) el.volume = t.target
    el.play().then(() => { lastPlay = "playing"; fadeTo(t, t.target, mu.fade) }).catch((e) => { lastPlay = String(e?.name || e) /* NotAllowedError = waits for a click or key */ })
  }
  // Browsers only start sound once the player has clicked or pressed a key; while the menu is up every click or
  // key (re)starts it if it isn't playing — the listeners stay until the music stops.
  const EVENTS = ["pointerdown", "pointerup", "keydown", "contextmenu", "auxclick"]
  const off = () => { for (const ev of EVENTS) document.removeEventListener(ev, start, true) }
  t.off = off
  for (const ev of EVENTS) document.addEventListener(ev, start, true)
  start()
}
// Sound levels open: hush the menu music while its test sound plays; saved: move to the player's new level.
Hooks.on("pendantBridgeSoundCheck", (on) => { if (tune) fadeTo(tune, on ? 0 : tune.target, on ? 0.6 : 1.5) })
Hooks.on("pendantBridgeAudioProfile", () => {
  if (tune && shownMenu?.music) { tune.target = Math.max(0, Math.min(1, audioLevel(shownMenu.music.volume / 100))); if (!tune.el.paused) fadeTo(tune, tune.target, 1) }
})
function stopMusic(secs = 1.5) {
  const t = tune
  tune = null
  if (!t) return
  t.off?.()
  t.ours = true
  fadeTo(t, 0, secs, () => { t.el.pause(); t.el.removeAttribute("src"); t.el.load() })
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
    const c2 = cfg(), now = menuAt(c2)
    if (!now) closeMainMenu()
    else if (now.id !== shownId || lockSig(lockFor(now, c2)) !== lockSig(lockNow)) draw(now, c2)   // a new menu, or the lock opening at its time
  }, 30_000)
  return true
}

export function closeMainMenu() {
  previewing = false
  hand?.close(); hand = null
  clearInterval(ticker); ticker = null
  clearInterval(textTimer); textTimer = null
  stopFx?.(); stopFx = null
  stopDress?.(); stopDress = null
  if (userHook != null) { Hooks.off("userConnected", userHook); userHook = null }
  shownMenu = null
  stopMusic()
  shownId = null
  document.getElementById(ROOT)?.remove()
  document.body.classList.remove("pb-menu-on")
  announceMenu(false)
  delete document.body.dataset.pbMenuMusic
  Hooks.callAll("pendantBridgeMainMenu", { on: false, music: false })
}

export const mainMenuShowing = () => shownId != null

/** Relay: RealmScreen's "Preview in Foundry" — one menu, on this GM's screen only. Nothing is saved, nobody else
 *  sees it, and a send of the real menus meanwhile doesn't swap it out; Play / Bypass close it as usual. */
let previewing = false
export function previewMainMenu(msg) {
  if (!game.user?.isGM) return { ok: false, error: "GM only" }
  const c = normalizeMenus(msg?.menus)
  const menu = c.menus.find(m => m.id === msg?.id) || c.menus[0]
  if (!menu) return { ok: false, error: "no menu" }
  ensureFonts()
  clearInterval(ticker); ticker = null
  previewing = true
  draw(menu, c)
  return { ok: true }
}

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
      if (!mainMenuShowing() || previewing) return
      const c = cfg()
      if (!c.on) return closeMainMenu()
      const now = menuAt(c)
      if (now) draw(now, c); else closeMainMenu()
    },
  })
  // The DM opening a locked campaign night early: this night's key (scripts/main-menu-model.js lockAt).
  game.settings.register(MOD, "mainMenuOpen", {
    scope: "world", config: false, type: String, default: "",
    onChange: () => { if (mainMenuShowing()) { const c = cfg(); const now = shownMenu && c.menus.find(m => m.id === shownMenu.id); if (now) draw(now, c) } },
  })
})

// The music starts at "setup" (world settings in), well before "ready" (which waits for the scene to load);
// showing the menu at "ready" then carries on with the same track.
// ── who is on the main menu, and the DM pulling a player out of it ──
// Each screen says over the module socket when its menu opens or closes ("mainmenu.here"); a DM's screen keeps the
// list (asking everyone when it loads) and adds "Pull out of the main menu" to the right-click on a name in
// Foundry's Players list, like its own "Pull to Scene". The player's screen then closes its menu, as Bypass does.
const CHANNEL = `module.${MOD}`
const onMenu = new Set()        // DM screen: user ids whose menu is up
let lastSaid = null
function announceMenu(on) {
  if (lastSaid === on && on === false) return
  lastSaid = on
  try { game.socket?.emit(CHANNEL, { t: "mainmenu.here", user: game.user?.id, on: !!on }) } catch { /* socket not ready */ }
}
function onMenuSocket(m) {
  if (!m || typeof m !== "object") return
  if (m.t === "mainmenu.here" && game.user?.isGM && typeof m.user === "string") { if (m.on) onMenu.add(m.user); else onMenu.delete(m.user) }
  else if (m.t === "mainmenu.who") { if (mainMenuShowing()) announceMenu(true) }
  else if (m.t === "mainmenu.pull" && m.user === game.user?.id && mainMenuShowing()) {
    const pulledBy = game.users?.get(m.by)
    if (!pulledBy?.isGM) return                        // only a DM can pull someone out
    const root = document.getElementById(ROOT), stage = root?.querySelector(".pbm-stage")
    Promise.resolve(root && stage && shownMenu ? leaveMenu(root, stage, shownMenu) : null).catch(() => {}).finally(() => closeMainMenu())
  }
}
function pullFromMenu(userId) {
  try { game.socket?.emit(CHANNEL, { t: "mainmenu.pull", user: userId, by: game.user?.id }) } catch (e) { console.warn("[pendant-bridge] main menu: pull", e) }
  onMenu.delete(userId)
}
Hooks.once("setup", () => {
  try { game.socket?.on(CHANNEL, onMenuSocket) } catch { /* no socket */ }
})
Hooks.once("ready", () => {
  if (game.user?.isGM) try { game.socket?.emit(CHANNEL, { t: "mainmenu.who" }) } catch { /* */ }
})
Hooks.on("userConnected", (user, connected) => { if (!connected && user?.id) onMenu.delete(user.id) })
Hooks.on("getUserContextOptions", (_app, options) => {
  if (!Array.isArray(options)) return
  options.push({
    label: "Pull out of the main menu", icon: "fa-solid fa-door-open",
    visible: (li) => { const u = game.users?.get(li.dataset.userId); return !!(game.user?.isGM && u?.active && !u.isSelf && onMenu.has(u.id)) },
    onClick: (_ev, li) => pullFromMenu(li.dataset.userId),
  })
})

// Reloading by key (F5, Ctrl+R, Cmd+R) → the page reloads itself instead of the browser doing it. Same reload, but
// Chrome (142+) then carries the key press over to the new page, so the menu's music may start at once — a reload
// the browser does itself starts the page with no click, and sound waits for one. Hard reloads (Shift / Ctrl+F5)
// and the browser's reload button are left alone.
document.addEventListener("keydown", (e) => {
  const reloadKey = (e.key === "F5" && !e.ctrlKey && !e.metaKey) || ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "r")
  if (!reloadKey || e.shiftKey || e.repeat || e.defaultPrevented) return
  e.preventDefault(); e.stopPropagation()
  location.reload()
}, true)

// The menu (and its music) comes up at "setup": the world's settings, users and messages are in, but the map,
// the sidebar and the rest of Foundry's interface haven't started loading — they load behind the menu.
// "ready" only shows it if setup couldn't (and never again once the player has left it).
let shownAtLogin = false
Hooks.once("setup", () => {
  try { if (cfg().on) shownAtLogin = showMainMenu() } catch (e) { console.warn("[pendant-bridge] main menu: early show", e) }
})

Hooks.once("ready", () => {
  const c = cfg()
  if (c.on && !shownAtLogin) showMainMenu()
  try {
    const mod = game.modules.get(MOD)
    if (mod) mod.api = Object.assign(mod.api || {}, { mainMenu: { show: showMainMenu, close: closeMainMenu } })
  } catch { /* */ }
})
