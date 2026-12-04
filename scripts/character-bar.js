// ──────────────────────────────────────────────────────────────
// Character bar, a macro of type "Character" (pick one of your actors in the macro's
// settings). Running it swaps the hotbar's ten macro boxes for one character's bar:
//
//   [B]  [art + AC] [weapon + spare] [pick] [pick] [pick] [DEX/STR/CON]
//   [A]  ─────────────── health bar (click to edit) ───────────────
//   [CK]
//
//  • art: double-click opens the sheet; the circle is the Armor Class.
//  • weapon: left-click uses it; right-click (or a click on the small box) swaps primary ⇄ spare.
//  • picks: a spell / feature / item; greys out with no spell slots or charges left.
//  • fill a box by dragging from the character's sheet, or click an empty box (right-click a full
//    one to change it).
//  • Back sits where the menu + mute buttons were and returns the normal macros. The page /
//    lock / trash buttons on the right stay.
//
// Native-first like realm-menu.js: Foundry's own hotbar stays; its stock parts are only hidden.
// The macro stays a plain chat macro carrying flags.pendant-bridge.character, the "Character"
// choice in the Type list is ours (it submits as "chat"), so players need no script permission.
// Checked against Foundry v14.368 (Hotbar, MacroConfig, Macro#execute) and dnd5e 6.0.5.
// ──────────────────────────────────────────────────────────────

import { MOD, NOT_USABLE, savedBar, barView, barHtml, parseHp, esc } from "./character-bar-model.js"
import { closeRealm } from "./realm-menu.js"

const OPEN = "pb-char-open"
const FLAG = "character"          // macro flag: the actor id
const DEFAULT_ICON = "icons/svg/dice-target.svg"
let current = null                // the actor whose bar is showing

const hotbar = () => document.getElementById("hotbar")
const notify = (m, t = "warn") => ui.notifications?.[t]?.(m)
const memKey = () => `${MOD}.charBar.${game.user?.id}`
const remember = () => { try { current ? localStorage.setItem(memKey(), current) : localStorage.removeItem(memKey()) } catch {} }

/** Actors a user may put on a bar: their own player characters (the GM: every player-owned or PC-typed actor). */
const barActors = () => (game.actors?.contents ?? [])
  .filter(a => a.isOwner && (a.hasPlayerOwner || a.type === "character"))
  .sort((a, b) => a.name.localeCompare(b.name))

// ── Macro settings: a "Character" choice in the Type list ───────────────────
Hooks.on("renderMacroConfig", (app, html) => {
  const root = html instanceof HTMLElement ? html : html?.[0] ?? app.element
  const doc = app.document ?? app.object
  const type = root?.querySelector('select[name="type"]')
  if (!root || !type || root.querySelector(".pb-cb-pick")) return
  const opt = document.createElement("option")
  opt.value = "chat"                      // submits as a chat macro; the flag is what makes it a character
  opt.dataset.pbChar = "1"
  opt.textContent = "Character"
  type.append(opt)
  const saved = doc?.getFlag?.(MOD, FLAG) || ""
  const list = barActors()
  const group = document.createElement("div")
  group.className = "form-group pb-cb-pick"
  group.innerHTML = `<label>Character</label><div class="form-fields"><select name="flags.${MOD}.${FLAG}"><option value="">None</option>${
    list.map(a => `<option value="${a.id}"${a.id === saved ? " selected" : ""}>${esc(a.name)}</option>`).join("")
  }</select></div><p class="hint">${list.length ? "Running this macro shows this character's bar in place of the macro boxes." : "You don't own a character yet."}</p>`
  type.closest(".form-group")?.after(group)
  const pick = group.querySelector("select")
  const command = root.querySelector('[name="command"]')?.closest(".form-group")
  const sync = () => {
    const on = !!type.selectedOptions[0]?.dataset.pbChar
    group.hidden = !on
    if (command) command.hidden = on
    if (!on) pick.value = ""               // saved as "no character", the flag clears
    else if (!pick.value && list.length === 1) pick.value = list[0].id
  }
  if (saved) type.selectedIndex = [...type.options].indexOf(opt)
  type.addEventListener("change", sync)
  sync()
})

/** A character macro still on the stock dice icon takes the character's picture. */
function iconFor(data, doc) {
  const id = foundry.utils.getProperty(data, `flags.${MOD}.${FLAG}`)
  if (!id) return
  const img = data.img ?? doc?.img
  if (img && img !== DEFAULT_ICON) return
  const a = game.actors?.get(id)
  if (a?.img) data.img = a.img
}
Hooks.on("preCreateMacro", (doc, data) => { iconFor(data, doc); if (data.img) doc.updateSource({ img: data.img }) })
Hooks.on("preUpdateMacro", (doc, changes) => iconFor(changes, doc))

// ── Running the macro opens the bar ─────────────────────────────────────────
Hooks.once("ready", () => {
  const M = CONFIG.Macro?.documentClass
  if (M && !M.prototype.__pbChar) {
    const orig = M.prototype.execute
    M.prototype.__pbChar = true
    M.prototype.execute = function (...args) {
      const id = this.getFlag?.(MOD, FLAG)
      if (!id) return orig.apply(this, args)
      if (!this.canExecute) return notify(`You do not have permission to run "${this.name}".`)
      return openBar(id)
    }
  }
  // Back where you were after a reload.
  try {
    const id = localStorage.getItem(memKey())
    if (id && game.actors?.get(id)?.isOwner) { current = id; paint() }
  } catch {}
})

/** Show this actor's bar (running the same macro again closes it). */
export function openBar(actorId) {
  const a = game.actors?.get(actorId)
  if (!a) return notify("That character no longer exists.")
  if (!a.isOwner) return notify(`You don't own ${a.name}.`)
  current = current === actorId ? null : actorId
  remember()
  paint()
}
export function closeBar() { current = null; remember(); paint() }

// ── Drawing ─────────────────────────────────────────────────────────────────
function paint(el = hotbar()) {
  if (!el) return
  el.querySelectorAll(".pb-cb-bar, .pb-cb-back").forEach(n => n.remove())
  const actor = current ? game.actors?.get(current) : null
  if (!actor?.isOwner) { if (current) { current = null; remember() } el.classList.remove(OPEN); return }
  closeRealm(el)
  el.querySelector("#action-bar")?.insertAdjacentHTML("afterend", barHtml(barView(actor)))
  el.insertAdjacentHTML("afterbegin", '<button type="button" class="pb-cb-back" data-tooltip="Back" data-tooltip-class="pb-cb-tip" aria-label="Back to the macros"><span>BACK</span></button>')
  el.classList.add(OPEN)
  el.querySelector(".pb-cb-back")?.addEventListener("click", e => { e.preventDefault(); e.stopPropagation(); closeBar() })
  wire(el.querySelector(".pb-cb-bar"), actor)
}
let queued = false
const repaint = (actorId) => {
  if (!current || (actorId && actorId !== current) || queued) return
  if (document.activeElement?.classList?.contains("pb-cb-hp-input")) return   // don't wipe a number being typed
  queued = true
  requestAnimationFrame(() => { queued = false; paint() })
}
Hooks.on("renderHotbar", (_app, html) => paint(html instanceof HTMLElement ? html : html?.[0]))
Hooks.on("updateActor", a => repaint(a.id))
Hooks.on("deleteActor", a => { if (a.id === current) closeBar() })
for (const h of ["createItem", "updateItem", "deleteItem", "createActiveEffect", "updateActiveEffect", "deleteActiveEffect"])
  Hooks.on(h, d => repaint((d.parent?.documentName === "Actor" ? d.parent : d.parent?.parent)?.id))

// ── Using things ────────────────────────────────────────────────────────────
async function use(item, ev) {
  try { await item.use({ event: ev }) }
  catch (e) { console.warn("pendant-bridge | character bar: use failed", e); notify(`Couldn't use ${item.name}.`) }
}
async function rollSave(actor, key, ev) {
  try {
    if (actor.rollSavingThrow) await actor.rollSavingThrow({ ability: key, event: ev })
    else await actor.rollAbilitySave?.(key, { event: ev })
  } catch (e) { console.warn("pendant-bridge | character bar: save failed", e) }
}

async function setBar(actor, patch) {
  await actor.update({ [`flags.${MOD}.charBar`]: { ...savedBar(actor), ...patch } })
}

/** A small "choose one" window. kind "weapon" lists weapons, else anything usable. → item id | "" (clear) | null (cancel). */
async function choose(actor, kind, title, currentId) {
  const D = foundry.applications?.api?.DialogV2
  if (!D) return null
  const items = actor.items.contents
    .filter(i => kind === "weapon" ? i.type === "weapon" : !NOT_USABLE.has(i.type))
    .sort((a, b) => ((a.type === "spell") - (b.type === "spell"))                                // features + items first,
      || ((Number(a.system?.level) || 0) - (Number(b.system?.level) || 0)) * (a.type === "spell") // then spells by level,
      || a.name.localeCompare(b.name))
  if (!items.length) { notify(kind === "weapon" ? `${actor.name} has no weapons.` : `${actor.name} has nothing to put here.`, "info"); return null }
  const lab = i => i.type === "spell" ? `${i.name} (${Number(i.system?.level) ? `level ${i.system.level}` : "cantrip"})` : i.name
  const content = `<div class="form-group"><label>${kind === "weapon" ? "Weapon" : "Spell, feature or item"}</label><div class="form-fields"><select name="v"><option value="">Empty</option>${
    items.map(i => `<option value="${i.id}"${i.id === currentId ? " selected" : ""}>${esc(lab(i))}</option>`).join("")}</select></div></div>`
  return D.prompt({
    window: { title, icon: "fa-solid fa-hand-pointer" }, content, rejectClose: false, position: { width: 360 },
    ok: { label: "Set", icon: "fa-solid fa-check", callback: (_e, btn) => btn.form.elements.v.value },
  }).catch(() => null)
}

/** Dropped data → one of this actor's own items, or null. */
async function droppedItem(ev, actor) {
  let data
  try { data = (foundry.applications?.ux?.TextEditor?.implementation ?? globalThis.TextEditor).getDragEventData(ev) } catch { return null }
  if (data?.type !== "Item" || !data.uuid) return null
  const it = fromUuidSync(data.uuid) ?? await fromUuid(data.uuid).catch(() => null)
  if (!it || it.parent?.id !== actor.id) { notify(`Drag it from ${actor.name}'s own sheet.`); return null }
  return it
}

// ── Wiring one rendered bar ─────────────────────────────────────────────────
function wire(bar, actor) {
  if (!bar) return
  const item = el => actor.items.get(el?.dataset.item)
  const saved = () => savedBar(actor)
  const swap = () => { const s = saved(); return setBar(actor, { primary: s.secondary, secondary: s.primary }) }
  const put = async (slot, i, id) => {
    if (slot === "pin") { const pins = saved().pins; pins[i] = id || null; return setBar(actor, { pins }) }
    return setBar(actor, { [slot]: id || null })
  }
  const pickFor = async (slot, i) => {
    const s = saved(), cur = slot === "pin" ? s.pins[i] : s[slot]
    const title = slot === "primary" ? "Weapon" : slot === "secondary" ? "Spare weapon" : `Box ${i + 1}`
    const id = await choose(actor, slot === "pin" ? "any" : "weapon", `${actor.name}: ${title}`, cur)
    if (id !== null && id !== undefined) await put(slot, i, id)
  }

  bar.addEventListener("click", async ev => {
    if (ev.target.closest(".pb-cb-hp-input")) return
    const t = ev.target.closest("[data-slot], [data-save]")
    if (!t) return
    ev.preventDefault(); ev.stopPropagation()
    if (t.dataset.save) return rollSave(actor, t.dataset.save, ev)
    const slot = t.dataset.slot, i = Number(t.dataset.i)
    if (slot === "art") return
    if (slot === "hp") return editHp(t, actor)
    if (slot === "secondary") return saved().secondary ? swap() : pickFor("secondary")
    const it = item(t)
    if (it) return use(it, ev)
    pickFor(slot, i)
  })
  bar.addEventListener("dblclick", ev => {
    if (ev.target.closest('[data-slot="art"]')) actor.sheet?.render({ force: true })
  })
  bar.addEventListener("contextmenu", ev => {
    const t = ev.target.closest('[data-slot="primary"], [data-slot="secondary"], [data-slot="pin"]')
    if (!t) return
    ev.preventDefault(); ev.stopPropagation()
    const slot = t.dataset.slot
    if (slot === "primary" && saved().primary && saved().secondary) return swap()   // right-click the weapon = switch
    pickFor(slot, Number(t.dataset.i))
  })
  bar.addEventListener("keydown", ev => {
    const t = ev.target.closest('[data-slot="hp"]')
    if (t && (ev.key === "Enter" || ev.key === " ") && !ev.target.closest("input")) { ev.preventDefault(); editHp(t, actor) }
  })
  const target = ev => ev.target.closest('[data-slot="primary"], [data-slot="secondary"], [data-slot="pin"]')
  bar.addEventListener("dragover", ev => {
    const t = target(ev)
    if (!t) return
    ev.preventDefault()
    bar.querySelectorAll(".drop-target").forEach(n => n !== t && n.classList.remove("drop-target"))
    t.classList.add("drop-target")
  })
  bar.addEventListener("dragleave", ev => target(ev)?.classList.remove("drop-target"))
  bar.addEventListener("drop", async ev => {
    const t = target(ev)
    if (!t) return
    ev.preventDefault(); ev.stopPropagation()
    t.classList.remove("drop-target")
    const it = await droppedItem(ev, actor)
    if (!it) return
    if (t.dataset.slot !== "pin" && it.type !== "weapon") return notify("Only weapons go in the weapon boxes.")
    await put(t.dataset.slot, Number(t.dataset.i), it.id)
  })
}

/** Health bar → a number box, like the sheet's. 12 sets it; +4 heals; -3 hurts. Esc cancels. */
function editHp(box, actor) {
  if (box.querySelector("input")) return
  const hp = actor.system?.attributes?.hp || {}
  const max = Number(hp.effectiveMax ?? (Number(hp.max) || 0) + (Number(hp.tempmax) || 0)) || 0
  const now = Number(hp.value) || 0
  const input = document.createElement("input")
  input.type = "text"; input.className = "pb-cb-hp-input"; input.value = String(now)
  input.setAttribute("aria-label", "Hit points")
  box.classList.add("editing")
  box.append(input)
  input.focus(); input.select()
  let done = false
  const finish = async (commit) => {
    if (done) return; done = true
    const n = commit ? parseHp(input.value, now, max) : null
    input.remove(); box.classList.remove("editing")
    if (commit && n === null && input.value.trim()) notify("Type a number: 12 sets it, +4 heals, -3 hurts.")
    if (n !== null && n !== now) await actor.update({ "system.attributes.hp.value": n })
  }
  input.addEventListener("keydown", e => {
    e.stopPropagation()                    // keep Foundry's hotkeys (1–0 run macros) out of the box
    if (e.key === "Enter") finish(true); else if (e.key === "Escape") finish(false)
  })
  input.addEventListener("blur", () => finish(true))
}
