// ──────────────────────────────────────────────────────────────
// Character bar, a macro of type "Character" (pick one of your actors in the macro's
// settings). Running it swaps the hotbar's ten macro boxes for one character's bar. It has
// two faces:
//
//  Combat:          [B] [art + AC] [big box + spare] [pick] [pick] [pick] [3 small]
//                   [A] ───────────────────── health ─────────────────────
//  Out of combat:   [B] [art + passive Perception tab] [2 × 2 tiles] [3 check rows]
//                   [K] ───────────────── health ───────────────── [Short] [Long]
//
//  • the face follows the combat tracker: a fight with this character in it → Combat; it ends →
//    Out of combat. The hotbar's page arrows flip it by hand (up = Combat, down = Out of combat);
//    a hand flip holds until the next fight starts or ends.
//  • every box (big box, its spare, the 3 picks) holds anything: an item / spell / feature, a
//    skill check, a saving throw or an ability check. The small ones hold checks and saves.
//    Each face keeps its own boxes (actor flags charBar / charBarOut).
//  • left-click rolls or uses; the small spare box swaps; right-click any box changes it;
//    dragging an item from the sheet onto a box puts it there.
//  • art: double-click opens the sheet. Health: click and type (12, +4, -3).
//  • Back sits where the menu + mute buttons were and returns the normal macros.
//  • when a session of one of your campaigns starts (RealmScreen's roster, your private slice),
//    the bar opens by itself on the character you play there: the campaign's party group member
//    you own, else your name on its party list, else your assigned character. Once per session
//    per browser tab: Back after that stays Back.
//
// Native-first like realm-menu.js: Foundry's own hotbar stays; its stock parts are only hidden.
// The macro stays a plain chat macro carrying flags.pendant-bridge.character, the "Character"
// choice in the Type list is ours (it submits as "chat"), so players need no script permission.
// Checked against Foundry v14.368 (Hotbar, MacroConfig, Macro#execute) and dnd5e 6.0.5.
// ──────────────────────────────────────────────────────────────

import { MOD, NOT_USABLE, FACES, SKILLS, ABILITIES, savedBar, barView, barHtml, outView, outHtml, parseRef, parseHp, inFight, esc, signed, sessionActor, mySession } from "./character-bar-model.js"
import { closeRealm } from "./realm-menu.js"
import { mySlice, onSlice } from "./private.js"
import { groupMemberActors, OWNER } from "./campaign-page.js"

const OPEN = "pb-char-open"
const FLAG = "character"          // macro flag: the actor id
const DEFAULT_ICON = "icons/svg/dice-target.svg"
let current = null                // the actor whose bar is showing
let face = "out"                  // which face shows: "combat" | "out"
let autoFace = null               // what the combat tracker last said (a hand flip holds until this changes)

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
    if (id && game.actors?.get(id)?.isOwner) { current = id; followCombat(true); paint() }
  } catch {}
  onSessionStart()
  onSlice(onSessionStart)
})

// ── A session starts: open the bar on the character you play in that campaign ──
const sesKey = () => `${MOD}.charBarSession.${game.user?.id}`
function onSessionStart() {
  if (!game.user || game.user.isGM) return
  const slice = mySlice()
  const cid = mySession(slice?.roster)
  let seen = null
  try { seen = sessionStorage.getItem(sesKey()) } catch {}
  if (!cid) { if (seen) try { sessionStorage.removeItem(sesKey()) } catch {} ; return }
  if (seen === cid) return                       // already opened for this session (a reload, or they pressed Back)
  try { sessionStorage.setItem(sesKey(), cid) } catch {}
  const page = slice?.pages?.[cid]
  const uid = game.user.id
  const owned = (game.actors?.contents ?? []).filter(a => a.type === "character" && Number(a.ownership?.[uid]) >= OWNER)
  const group = page?.group?.actorId ? game.actors?.get(page.group.actorId) : null
  const id = sessionActor({
    owned: owned.map(a => ({ id: a.id, name: a.name })),
    groupIds: groupMemberActors(group).map(a => a.id),
    partyNames: (page?.overview?.party ?? []).map(c => c?.name),
    assignedId: game.user.character?.id ?? null,
  })
  if (!id || current === id) return
  current = id
  followCombat(true)
  remember()
  paint()
}

/** Show this actor's bar (running the same macro again closes it). */
export function openBar(actorId) {
  const a = game.actors?.get(actorId)
  if (!a) return notify("That character no longer exists.")
  if (!a.isOwner) return notify(`You don't own ${a.name}.`)
  current = current === actorId ? null : actorId
  if (current) followCombat(true)
  remember()
  paint()
}
export function closeBar() { current = null; remember(); paint() }

// ── Which face: the combat tracker, or the page arrows ──────────────────────
/** Follow the tracker when its answer changes (or always, with force). → true if the face moved. */
function followCombat(force = false) {
  if (!current) return false
  const now = inFight(current, game.combats?.contents ?? []) ? "combat" : "out"
  if (!force && now === autoFace) return false
  autoFace = now
  if (face === now) return false
  face = now
  return true
}
const onCombat = () => { if (followCombat()) paint() }
for (const h of ["combatStart", "updateCombat", "deleteCombat", "createCombatant", "deleteCombatant"]) Hooks.on(h, onCombat)

/** The page arrows, while the bar is open: up = Combat, down = Out of combat. */
function wireArrows(el) {
  if (el.dataset.pbCbArrows) return
  el.dataset.pbCbArrows = "1"
  // Capture on the hotbar: runs before ApplicationV2's delegated "page" action.
  el.addEventListener("click", ev => {
    if (!current || !el.classList.contains(OPEN)) return
    const b = ev.target.closest?.('[data-action="page"]')
    if (!b) return
    ev.preventDefault(); ev.stopPropagation()
    const next = Number(b.dataset.direction) < 0 ? "combat" : "out"
    if (next !== face) { face = next; paint() }
  }, { capture: true })
}
function labelArrows(el, open) {
  for (const b of el.querySelectorAll('[data-action="page"]')) {
    if (!("pbTip" in b.dataset)) b.dataset.pbTip = b.dataset.tooltip ?? ""
    const up = Number(b.dataset.direction) < 0
    b.dataset.tooltip = open ? (up ? "Combat" : "Out of combat") : b.dataset.pbTip
    b.classList.toggle("pb-cb-here", open && (up ? face === "combat" : face === "out"))
  }
  const box = el.querySelector("#hotbar-page-controls")
  box?.querySelector(".pb-cb-face")?.remove()
  if (open) box?.insertAdjacentHTML("beforeend", `<span class="pb-cb-face" data-tooltip="${face === "combat" ? "Combat" : "Out of combat"}"><i class="fa-solid ${face === "combat" ? "fa-shield-halved" : "fa-campground"}"></i></span>`)
}

// ── Drawing ─────────────────────────────────────────────────────────────────
function paint(el = hotbar()) {
  if (!el) return
  el.querySelectorAll(".pb-cb-bar, .pb-cb-back").forEach(n => n.remove())
  const actor = current ? game.actors?.get(current) : null
  if (!actor?.isOwner) {
    if (current) { current = null; remember() }
    el.classList.remove(OPEN); labelArrows(el, false); return
  }
  closeRealm(el)
  wireArrows(el)
  const html = face === "combat" ? barHtml(barView(actor)) : outHtml(outView(actor))
  el.querySelector("#action-bar")?.insertAdjacentHTML("afterend", html)
  el.insertAdjacentHTML("afterbegin", '<button type="button" class="pb-cb-back" data-tooltip="Back" data-tooltip-class="pb-cb-tip" aria-label="Back to the macros"><span>BACK</span></button>')
  el.classList.add(OPEN)
  labelArrows(el, true)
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
/** Roll or use whatever a box holds. */
async function useRef(actor, ref, ev) {
  const r = parseRef(ref)
  if (!r) return
  try {
    if (r.t === "item") {
      const item = actor.items.get(r.k)
      if (!item) return notify("That item is gone from the sheet.")
      return await item.use({ event: ev })
    }
    if (r.t === "skill") return await actor.rollSkill?.({ skill: r.k, event: ev })
    if (r.t === "save") return actor.rollSavingThrow ? await actor.rollSavingThrow({ ability: r.k, event: ev }) : await actor.rollAbilitySave?.(r.k, { event: ev })
    if (r.t === "check") return actor.rollAbilityCheck ? await actor.rollAbilityCheck({ ability: r.k, event: ev }) : await actor.rollAbilityTest?.(r.k, { event: ev })
  } catch (e) { console.warn("pendant-bridge | character bar: roll failed", e); notify("Couldn't roll that.") }
}
async function rest(actor, kind) {
  try { await (kind === "long" ? actor.longRest?.() : actor.shortRest?.()) }
  catch (e) { console.warn("pendant-bridge | character bar: rest failed", e) }
}

async function setBar(actor, patch, f = face) {
  await actor.update({ [`flags.${MOD}.${FACES[f].flag}`]: { ...savedBar(actor, f), ...patch } })
}

/** The "choose one" window: one list, grouped. small = checks and saves only. → ref | "" (clear) | null (cancel). */
async function choose(actor, title, currentRef, small = false) {
  const D = foundry.applications?.api?.DialogV2
  if (!D) return null
  const opt = (v, label) => `<option value="${esc(v)}"${v === currentRef ? " selected" : ""}>${esc(label)}</option>`
  const group = (label, opts) => opts.length ? `<optgroup label="${label}">${opts.join("")}</optgroup>` : ""
  const sk = actor.system?.skills || {}, ab = actor.system?.abilities || {}
  const mod = (n) => (n === undefined || n === null ? "" : ` ${signed(Number(n) || 0)}`)
  const skills = Object.entries(SKILLS).map(([k, [n]]) => opt(`skill:${k}`, `${n}${mod(sk[k]?.total)}`))
  const saves = Object.keys(ABILITIES).map(k => opt(`save:${k}`, `${k.toUpperCase()} save${mod(ab[k]?.save?.value ?? ab[k]?.mod)}`))
  const checks = Object.entries(ABILITIES).map(([k, n]) => opt(`check:${k}`, `${n}${mod(ab[k]?.mod)}`))
  let items = ""
  if (!small) {
    const all = actor.items.contents.filter(i => !NOT_USABLE.has(i.type))
    const by = (f) => all.filter(f).sort((a, b) => (Number(a.system?.level) || 0) - (Number(b.system?.level) || 0) || a.name.localeCompare(b.name))
    const lab = i => i.type === "spell" ? `${i.name} (${Number(i.system?.level) ? `level ${i.system.level}` : "cantrip"})` : i.name
    items = group("Weapons", by(i => i.type === "weapon").map(i => opt(`item:${i.id}`, lab(i))))
      + group("Spells", by(i => i.type === "spell").map(i => opt(`item:${i.id}`, lab(i))))
      + group("Features & items", by(i => i.type !== "weapon" && i.type !== "spell").map(i => opt(`item:${i.id}`, lab(i))))
  }
  const content = `<div class="form-group"><div class="form-fields"><select name="v"><option value="">Empty</option>${
    items}${group("Skill checks", skills)}${group("Saving throws", saves)}${group("Ability checks", checks)}</select></div></div>`
  return D.prompt({
    window: { title, icon: "fa-solid fa-hand-pointer" }, content, rejectClose: false, position: { width: 340 },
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
const BOX = '[data-slot="primary"], [data-slot="secondary"], [data-slot="pin"], [data-slot="small"]'
function wire(bar, actor) {
  if (!bar) return
  const f = face
  const saved = () => savedBar(actor, f)
  const swap = () => { const s = saved(); return setBar(actor, { primary: s.secondary, secondary: s.primary }, f) }
  const put = (slot, i, ref) => {
    const s = saved()
    if (slot === "pin" || slot === "small") { const key = slot === "pin" ? "pins" : "small"; const list = s[key]; list[i] = ref || null; return setBar(actor, { [key]: list }, f) }
    return setBar(actor, { [slot]: ref || null }, f)
  }
  const refOf = (slot, i) => { const s = saved(); return slot === "pin" ? s.pins[i] : slot === "small" ? s.small[i] : s[slot] }
  const pickFor = async (slot, i) => {
    const title = slot === "primary" ? "Big box" : slot === "secondary" ? "Spare" : slot === "small" ? "Small check" : `Box ${i + 1}`
    const ref = await choose(actor, `${actor.name}: ${title}`, refOf(slot, i), slot === "small")
    if (ref !== null && ref !== undefined) await put(slot, i, ref)
  }

  bar.addEventListener("click", ev => {
    if (ev.target.closest(".pb-cb-hp-input")) return
    const r = ev.target.closest("[data-rest]")
    if (r) { ev.preventDefault(); return rest(actor, r.dataset.rest) }
    const t = ev.target.closest(`${BOX}, [data-slot="hp"]`)
    if (!t) return
    ev.preventDefault(); ev.stopPropagation()
    const slot = t.dataset.slot, i = Number(t.dataset.i)
    if (slot === "hp") return editHp(t, actor)
    if (slot === "secondary") return saved().secondary ? swap() : pickFor("secondary")
    if (t.dataset.ref) return useRef(actor, t.dataset.ref, ev)
    pickFor(slot, i)
  })
  bar.addEventListener("dblclick", ev => {
    if (ev.target.closest('[data-slot="art"]')) actor.sheet?.render({ force: true })
  })
  bar.addEventListener("contextmenu", ev => {
    const t = ev.target.closest(BOX)
    if (!t) return
    ev.preventDefault(); ev.stopPropagation()
    pickFor(t.dataset.slot, Number(t.dataset.i))
  })
  bar.addEventListener("keydown", ev => {
    if (ev.key !== "Enter" && ev.key !== " ") return
    if (ev.target.closest("input")) return
    const t = ev.target.closest('[data-slot="hp"], .pb-cb-row')
    if (!t) return
    ev.preventDefault()
    if (t.dataset.slot === "hp") editHp(t, actor)
    else if (t.dataset.ref) useRef(actor, t.dataset.ref, ev)
    else pickFor("small", Number(t.dataset.i))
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
    if (it) await put(t.dataset.slot, Number(t.dataset.i), `item:${it.id}`)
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
    e.stopPropagation()                    // keep Foundry's hotkeys (1 to 0 run macros) out of the box
    if (e.key === "Enter") finish(true); else if (e.key === "Escape") finish(false)
  })
  input.addEventListener("blur", () => finish(true))
}
