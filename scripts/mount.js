// ──────────────────────────────────────────────────────────────
// MOUNT / VEHICLE — our own actor type `pendant-bridge.mount` (module.json documentTypes), built ON dnd5e's
// vehicle: the data model extends dnd5e's VehicleData and the sheet extends dnd5e's VehicleActorSheet, so it
// looks and behaves like every other dnd5e sheet (Play/Edit, Cargo inventory + weight bar, draft animals,
// crew, Effects, Description, limited/observer views, party "primary vehicle"). Works with RealmScreen off.
//
//   • who it belongs to = Foundry's own ownership (Configure Ownership). A character and a mount belong
//     together when one player explicitly owns both — nothing here ever rewrites ownership.
//   • animals carry Str × 15 × size (5e; Beast of Burden a size up); carts use dnd5e's draft-animal rule
//   • kinds start from dnd5e's own stat blocks (actors24 / monsters packs) — Hooves etc. are real items
//   • "Tack & Bags" tab = the Anti-Hammer panel itself (main.js) with a tack body instead of a person
//   • the character's Inventory shows its mounts in dnd5e's container strip: click = open, drop = store
//   • moving things between a character and a mount MOVES them (asks how many; Shift = all); not owning
//     both → the active GM does it (core queries) after checking the player may
//   • Actors list right-click: "Make it a Mount" (from an NPC / dnd5e vehicle) and "Copy as a dnd5e vehicle"
// Pure parts: mount-model.js (tested). Hooks are added by installMounts() (main.js calls it), so this file can
// also be imported on its own for a live preview.
// ──────────────────────────────────────────────────────────────

import { MOD, MOUNT_TYPE, KINDS, SLOTS, SIZES, kindOf, tackOf, bagsOf, planMove, planEquip, planTackUp, mayRelay,
  isAnimal, animalThresholds, kindVehicleSystem, mountSystemFrom, migrateOldMount, sharesPlayer, guessKind, SRD, SRD_PACKS, fitsMount } from "./mount-model.js"
import { marketSources, marketSource, buyFrom, showMarket, cellHTML, findHTML, applyFind, flashPurse, regionHTML, wireRegion } from "./market.js"
import { ownedFor } from "./market-model.js"
import { purseText } from "./albuna-model.js"

const QUERY = `${MOD}.mountMove`
const DEFAULT_IMG = `modules/${MOD}/assets/mount.svg`
const NON_PHYSICAL = new Set(["feat", "spell", "class", "subclass", "background", "race", "species", "facility"])

export const isMount = (a) => a?.type === MOUNT_TYPE
const physical = (it) => !!it && !NON_PHYSICAL.has(it.type) && it.system?.quantity != null && !(it.type === "weapon" && it.system?.type?.value === "natural")
const qtyOf = (it) => { const n = Number(it?.system?.quantity ?? 1); return Number.isFinite(n) ? n : 1 }
const slotOf = (it) => it?.flags?.[MOD]?.mountSlot || null
const amActiveGM = () => !!game.user?.isGM && (game.users?.activeGM ? game.users.activeGM.isSelf : true)
const say = (t, kind = "info") => { try { ui.notifications?.[kind]?.(t) } catch { /* no ui */ } }
const esc = (x) => String(x ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]))
const isGMId = (id) => !!game.users?.get(id)?.isGM
const kindLabel = (a) => kindOf(a?.system?.kind).label

/** Tack & Bags tab (world setting, on by default). Off = dnd5e's Cargo tab only. */
export function ahInUse() { try { return game.settings.get(MOD, "mountAH") !== false } catch { return true } }
export function tackTabShown(actor) { const k = kindOf(actor?.system?.kind); return ahInUse() && (isAnimal(actor?.system?.kind) || !!k.bins) }
/** Market tab: whoever owns the mount (buying puts things on it). */
export const marketTabShown = (actor) => !!actor?.isOwner

// ══ who it belongs to ══════════════════════════════════════════
/** The mounts that go with a character (one player explicitly owns both) and this user may see. */
export function mountsOf(actor) {
  if (!actor || isMount(actor)) return []
  return (game.actors?.contents || []).filter(m => isMount(m) && sharesPlayer(actor.ownership, m.ownership, isGMId) && m.testUserPermission(game.user, "LIMITED"))
}
/** The player characters that go with a mount. */
export function ridersOf(mount) {
  return (game.actors?.contents || []).filter(a => !isMount(a) && a.type === "character" && sharesPlayer(a.ownership, mount.ownership, isGMId))
}

// ══ tack (Anti-Hammer side) ════════════════════════════════════
const tackItems = (actor) => actor.items.filter(physical).map(it => ({ id: it.id, name: it.name, flags: it.flags, slot: slotOf(it) }))
/** The bags the mount has right now (tack that is ON + a cart's built-in bed). Anti-Hammer packs into these. */
export function mountBags(actor) { return isMount(actor) ? bagsOf(actor.system.kind, tackItems(actor)) : [] }
/** Items sitting on a tack slot (they're "worn" — never packed). */
export function tackOnIds(actor) {
  const out = new Set()
  for (const it of actor?.items || []) { const s = slotOf(it), t = s && tackOf(it); if (t && t.fits.includes(s)) out.add(it.id) }
  return out
}
const FIG = { horse: "fa-horse", dog: "fa-dog", cart: "fa-cart-flatbed", boat: "fa-sailboat" }
/** The tack "body": Anti-Hammer's figure-between-two-columns, with the animal (or cart) in the middle. */
export function tackDollHTML(actor) {
  const k = kindOf(actor.system.kind), on = {}
  for (const it of actor.items) { const s = slotOf(it), t = s && tackOf(it); if (t && t.fits.includes(s) && !on[s]) on[s] = it }
  const fig = k.bins ? (k.swim ? FIG.boat : FIG.cart) : (actor.system.kind === "mastiff" ? FIG.dog : FIG.horse)
  let h = '<div class="ahc-doll pbm-doll"><div class="ahc-fig pbm-fig"><i class="fa-solid ' + fig + '" aria-hidden="true"></i></div>'
  if (k.bins) {
    k.bins.forEach(([key, label, cap], i) => { h += '<div class="ahc-slot l filled pbm-built" style="grid-row:' + (i + 1) + '"><span class="ahc-k">Built in</span><span class="ahc-v">' + esc(label) + " · " + cap + " spaces</span></div>" })
    return h + "</div>"
  }
  for (const [key, [label, side, row, hint]] of Object.entries(SLOTS)) {
    const it = on[key]
    if (it) {
      const t = tackOf(it), sub = t.bags.length ? (t.bags.length === 1 ? "+1 bag" : "+" + t.bags.length + " bags") : (t.rider ? "rider" : (t.note || ""))
      h += '<div class="ahc-slot ' + side + ' filled" style="grid-row:' + row + '" data-pbm-slot="' + key + '" data-pbm-it="' + it.id + '" tabindex="0" role="button" aria-label="' + esc(label + ": " + it.name) + '"><span class="ahc-k">' + esc(label) + (sub ? "<i>" + esc(sub) + "</i>" : "") + '</span><span class="ahc-v">' + esc(it.name) + "</span></div>"
    } else {
      h += '<div class="ahc-slot ' + side + ' empty" style="grid-row:' + row + '" data-pbm-slot="' + key + '" tabindex="0" role="button" aria-label="' + esc(label) + '"><span class="ahc-k">' + esc(label) + '</span><span class="ahc-v">+ ' + esc(hint) + "</span></div>"
    }
  }
  return h + "</div>"
}
/** Menu groups for a tack slot (Anti-Hammer draws them with its own menu). → { head, groups } */
export function tackMenu(actor, slot) {
  const [label, , , hint] = SLOTS[slot] || [slot, "", 0, ""]
  const head = esc(label)
  if (!actor.isOwner) return { head, groups: [{ title: "", rows: [{ label: actor.name + " isn't yours", off: true, fn: () => {} }] }] }
  const onIt = actor.items.find(it => slotOf(it) === slot && tackOf(it)?.fits.includes(slot))
  const here = { title: "", rows: [] }, carried = { title: "Carried on " + actor.name, rows: [] }, rider = { title: "", rows: [] }
  if (onIt) here.rows.push({ label: "Take off " + onIt.name, sub: tackOf(onIt).bags.length ? "its bags empty out" : "", fn: () => takeOff(actor, onIt.id) })
  for (const it of actor.items) { if (it.id === onIt?.id) continue; const t = tackOf(it); if (t?.fits.includes(slot)) carried.rows.push({ label: it.name, sub: slotOf(it) ? "on " + SLOTS[slotOf(it)][0] : "", fn: () => equipOn(actor, it.id, slot) }) }
  for (const pc of ridersOf(actor)) if (pc.isOwner) for (const it of pc.items) { const t = tackOf(it); if (t?.fits.includes(slot)) rider.rows.push({ label: it.name, sub: "from " + pc.name, fn: () => moveItem(it, actor, qtyOf(it), { slot }) }) }
  const groups = [here, carried, rider].filter(g => g.rows.length)
  if (!groups.length) groups.push({ title: "", rows: [{ label: "Nothing that fits", sub: "drag " + hint + " onto " + actor.name, off: true, fn: () => {} }] })
  return { head, groups }
}

// ══ moving things ══════════════════════════════════════════════
const queues = new Map()
const queued = (key, fn) => { const p = (queues.get(key) || Promise.resolve()).then(fn, fn); queues.set(key, p.catch(() => {})); return p }

/** Ask how many of a stack (number + slider, all filled in). → n | null */
export async function askHowMany(item, verb, where) {
  const have = qtyOf(item)
  if (have <= 1) return have || 1
  const D = foundry?.applications?.api?.DialogV2
  if (!D?.prompt) return have
  try {
    return await D.prompt({
      window: { title: verb + " " + where }, classes: ["pb-mount-qty"],
      content: '<p>How many <b>' + esc(item.name) + "</b>? <span class=\"hint\">(has " + have + ')</span></p><div class="form-group"><input type="range" name="r" min="1" max="' + have + '" value="' + have + '"><input type="number" name="n" min="1" max="' + have + '" value="' + have + '" autofocus></div>',
      render: (ev, dialog) => { const el = dialog?.element || ev?.target?.element; const r = el?.querySelector('[name="r"]'), n = el?.querySelector('[name="n"]'); if (r && n) { r.addEventListener("input", () => { n.value = r.value }); n.addEventListener("input", () => { r.value = n.value }); n.select?.() } },
      ok: { label: verb, icon: "fa-solid fa-check", callback: (e, btn) => Math.max(1, Math.min(have, Math.floor(Number(btn.form.elements.n.value) || have))) },
      rejectClose: false,
    })
  } catch { return null }
}

/** Move `n` of `item` onto actor `to` (optionally straight onto a tack slot). */
export async function moveItem(item, to, n, { slot = null } = {}) {
  const from = item?.parent
  if (!from || !to || from.uuid === to.uuid) return null
  const payload = { itemUuid: item.uuid, toUuid: to.uuid, n, slot }
  if (from.isOwner && to.isOwner) return applyMove(payload, game.user)
  const gm = game.users?.activeGM
  if (!gm || typeof gm.query !== "function") { say("A GM must be online to move things " + (isMount(to) ? "onto " + to.name : "off " + from.name) + ".", "warn"); return null }
  try { return await gm.query(QUERY, payload, { timeout: 10000 }) }
  catch (e) { say("Couldn't move " + item.name + ": " + (e?.message || e), "error"); return null }
}
/** Store / take with the how-many prompt (Shift = all). */
export async function moveWithPrompt(item, to, { shift = false, slot = null } = {}) {
  const from = item?.parent; if (!from) return null
  const verb = isMount(to) ? "Store" : "Take", where = isMount(to) ? "on " + to.name : "from " + from.name
  const n = shift || tackOf(item) ? qtyOf(item) : await askHowMany(item, verb, where)
  if (!n) return null
  const r = await moveItem(item, to, n, { slot })
  if (r) say((isMount(to) ? "Stored " : "Took ") + (n > 1 ? n + " × " : "") + item.name + " " + where)
  return r
}

/** The actual move (on a client that owns both, or the active GM). Create first, then take from the source. */
export async function applyMove({ itemUuid, toUuid, n, slot }, user) {
  const item = await fromUuid(itemUuid), to = await fromUuid(toUuid), from = item?.parent
  if (!item || !from || !to || to.documentName !== "Actor" || from.documentName !== "Actor") throw new Error("it isn't there any more")
  if (!physical(item)) throw new Error(item.name + " can't be stored")
  if (!(from.testUserPermission(user, "OWNER") && to.testUserPermission(user, "OWNER"))) {
    const side = (a) => ({ isMount: isMount(a), userLevel: a.getUserLevel ? a.getUserLevel(user) : (a.testUserPermission(user, "OWNER") ? 3 : a.testUserPermission(user, "OBSERVER") ? 2 : 0) })
    if (!user.isGM && !mayRelay(side(from), side(to))) throw new Error("you can only move things between your character and a mount you can see")
  }
  return queued(from.uuid + ">" + to.uuid, async () => {
    const isTack = !!tackOf(item), have = qtyOf(item)
    const plan = planMove({ id: item.id, name: item.name, type: item.type, qty: have, tack: isTack },
      to.items.filter(physical).filter(t => !t.system?.container).map(t => ({ id: t.id, name: t.name, type: t.type, qty: qtyOf(t), tack: !!tackOf(t) })), n)
    const onMount = isMount(to)
    const clean = (data) => {
      data.flags = data.flags || {}; data.flags[MOD] = { ...(data.flags[MOD] || {}) }
      delete data.flags[MOD].mountSlot
      if (data.system) { if ("equipped" in data.system) data.system.equipped = false; if (onMount && "attuned" in data.system) data.system.attuned = false }
      return data
    }
    let landedId = null
    const contents = item.type === "container" && plan.sourceLeft === 0 ? (item.system?.contents?.size ?? 0) : 0
    if (contents && typeof CONFIG.Item.documentClass.createWithContents === "function") {
      // a container moves with everything in it (dnd5e's own helper keeps the nesting)
      const data = await CONFIG.Item.documentClass.createWithContents([item], { keepId: !to.items.has(item.id) })
      const top = data.find(d => !d.system?.container) || data[0]
      clean(top)
      const made = await CONFIG.Item.documentClass.createDocuments(data, { parent: to, keepId: true })
      landedId = (made.find(d => !d.system?.container) || made[0])?.id
      await item.delete({ deleteContents: true })
    } else {
      if (plan.mergeInto) {
        const t = to.items.get(plan.mergeInto)
        await t.update({ "system.quantity": qtyOf(t) + plan.n }); landedId = t.id
      } else {
        const data = clean(item.toObject())
        const keepId = plan.sourceLeft === 0 && !to.items.has(item.id)
        if (!keepId) delete data._id
        data.system = { ...(data.system || {}), quantity: plan.n, container: null }
        const [made] = await to.createEmbeddedDocuments("Item", [data], { keepId })
        landedId = made?.id
      }
      if (plan.sourceLeft <= 0) await item.delete()
      else await item.update({ "system.quantity": plan.sourceLeft })
    }
    if (onMount && slot && landedId) await equipOn(to, landedId, slot)
    return { id: landedId, n: plan.n }
  })
}

/** Put a piece of tack on a slot (whatever was there comes off). */
export async function equipOn(actor, itemId, slot) {
  const it = actor.items.get(itemId); if (!it) return false
  const p = planEquip({ id: it.id, name: it.name, flags: it.flags }, slot, tackItems(actor))
  if (!p.ok) { say(p.why, "warn"); return false }
  await actor.updateEmbeddedDocuments("Item", [{ _id: it.id, [`flags.${MOD}.mountSlot`]: slot }, ...p.off.map(id => ({ _id: id, [`flags.${MOD}.mountSlot`]: null }))])
  return true
}
export const takeOff = (actor, itemId) => actor.updateEmbeddedDocuments("Item", [{ _id: itemId, [`flags.${MOD}.mountSlot`]: null }])
export async function tackUp(actor) {
  const plan = planTackUp(tackItems(actor)), ups = Object.entries(plan).map(([_id, s]) => ({ _id, [`flags.${MOD}.mountSlot`]: s }))
  if (ups.length) await actor.updateEmbeddedDocuments("Item", ups); else say("Nothing more to put on " + actor.name)
}
export const strip = (actor) => actor.updateEmbeddedDocuments("Item", actor.items.filter(it => slotOf(it)).map(it => ({ _id: it.id, [`flags.${MOD}.mountSlot`]: null })))

// ══ kinds: dnd5e's own stat blocks ═════════════════════════════
async function srdActor(key) {
  for (const [i, packId] of SRD_PACKS.entries()) {
    const id = SRD[key]?.[i], pack = id && game.packs?.get(packId)
    if (!pack) continue
    try { const a = await pack.getDocument(id); if (a) return a } catch { /* next pack */ }
  }
  return null
}
/** Set the kind; with `stats`, take that kind's numbers (and, for animals, dnd5e's stat block: Hooves & co). */
export async function applyKind(actor, key, { stats = true } = {}) {
  const sys = kindVehicleSystem(key), up = { "system.kind": sys.kind }
  if (stats) {
    Object.assign(up, { "system.abilities": sys.abilities, "system.traits.size": sys.traits.size, "system.details.type": sys.details.type,
      "system.attributes.ac.flat": sys.attributes.ac.flat, "system.attributes.ac.calc": "flat", "system.attributes.hp.value": sys.attributes.hp.value, "system.attributes.hp.max": sys.attributes.hp.max,
      "system.attributes.movement.speeds.walk": sys.attributes.movement.speeds.walk, "system.attributes.movement.speeds.swim": sys.attributes.movement.speeds.swim, "system.attributes.capacity.cargo.value": sys.attributes.capacity.cargo.value,
      "system.attributes.travel.time": sys.attributes.travel.time,
      "flags.dnd5e.showVehicleAbilities": isAnimal(sys.kind) })
  }
  const src = stats && isAnimal(sys.kind) ? await srdActor(sys.kind) : null
  if (src) {
    const s = src.system
    for (const a of Object.keys(sys.abilities)) if (s.abilities?.[a]?.value != null) up["system.abilities"][a] = { value: s.abilities[a].value }
    up["system.attributes.ac.flat"] = s.attributes?.ac?.value ?? sys.attributes.ac.flat
    const hp = Number(s.attributes?.hp?.max) || sys.attributes.hp.max
    up["system.attributes.hp.value"] = hp; up["system.attributes.hp.max"] = hp
    const mv = src._source?.system?.attributes?.movement || {}, sp = mv.speeds || mv   // dnd5e 6: movement.speeds.walk
    for (const k of ["walk", "swim", "fly", "climb"]) if (sp[k] != null && sp[k] !== "") up["system.attributes.movement.speeds." + k] = sp[k]
    up["system.traits.size"] = s.traits?.size || sys.traits.size
  }
  await actor.update(up)
  if (!stats) return
  // swap the stat-block items (attacks, traits) — physical gear the mount carries is never touched
  const old = actor.items.filter(it => it.getFlag(MOD, "statBlock")).map(it => it.id)
  if (old.length) await actor.deleteEmbeddedDocuments("Item", old)
  if (src) {
    const add = src.items.filter(it => it.type === "feat" || (it.type === "weapon" && it.system?.type?.value === "natural")).map(it => {
      const d = it.toObject(); delete d._id; foundry.utils.setProperty(d, `flags.${MOD}.statBlock`, true); return d
    })
    if (add.length) await actor.createEmbeddedDocuments("Item", add)
  }
}

// ══ the sheet: dnd5e's vehicle sheet + a Tack & Bags tab ═══════
function defineSheet() {
  const VS = globalThis.dnd5e?.applications?.actor?.VehicleActorSheet
  if (!VS) return null
  const parts = {}
  for (const [k, v] of Object.entries(VS.PARTS)) {
    if (k === "effects") {
      parts.tack = { container: { classes: ["tab-body"], id: "tabs" }, template: `modules/${MOD}/templates/mount-tack.hbs`, scrollable: [""] }
      parts.market = { container: { classes: ["tab-body"], id: "tabs" }, template: `modules/${MOD}/templates/mount-market.hbs`, scrollable: [""] }
    }
    parts[k] = v
  }
  const tabs = []
  for (const t of VS.TABS) {
    if (t.tab === "effects") {
      tabs.push({ tab: "tack", label: "Tack & Bags", icon: "fa-solid fa-horse", condition: tackTabShown })
      tabs.push({ tab: "market", label: "Market", icon: "fa-solid fa-scale-balanced", condition: marketTabShown })
    }
    tabs.push(t)
  }
  return class MountSheet extends VS {
    static DEFAULT_OPTIONS = { classes: ["pb-mount"] }
    static PARTS = parts
    static TABS = tabs

    /** an animal's natural weapons (Hooves…) sit with its features, not in the cargo */
    _assignItemCategories(item) {
      if (item.type === "weapon" && item.system?.type?.value === "natural") return new Set(["features"])
      return super._assignItemCategories(item)
    }
    async _onRender(context, options) {
      await super._onRender(context, options)
      try { this._pbKindUI(context) } catch (e) { console.warn("[pendant-bridge] mount kind UI", e) }
      this.element.classList.toggle("pb-animal", isAnimal(this.actor.system.kind))   // an animal pulls, it isn't pulled: no "Drop draft animal"
      try { this._pbMarket() } catch (e) { console.warn("[pendant-bridge] mount market", e) }
    }
    /** who pays in the Market tab: the riders this user owns, then the mount's own coins */
    _pbPayers() {
      const riders = ridersOf(this.actor).filter(a => a.isOwner)
      const mine = game.user?.character
      if (mine && riders.includes(mine)) riders.splice(riders.indexOf(mine), 1), riders.unshift(mine)
      return this.actor.system?.currency ? [...riders, this.actor] : riders
    }
    /** Market tab: the markets (General + the GM's open local one), only what this mount / vehicle can use.
     *  Buy = the chosen rider (or the mount's own coins) pays; it goes straight onto the mount. */
    _pbMarket() {
      const sec = this.element.querySelector('section.pb-mount-market[data-tab="market"]'); if (!sec) return
      const kind = this.actor.system.kind, kl = kindLabel(this.actor), all = marketSources()
      const src = all.find(x => x.id === this._pbSrc) || all[0]; this._pbSrc = src?.id
      const payers = this._pbPayers()
      const payer = payers.find(a => a.id === this._pbPayerId) || payers[0] || null
      this._pbPayerId = payer?.id || null
      const person = payers.find(a => a !== this.actor) || null
      const nameOf = (a) => (a === this.actor ? this.actor.name + "'s own coins" : a.name)
      const items = [...this.actor.items]
      const rows = (src?.rows || []).map(r => ({ ...r, fit: fitsMount(kind, src.data(r.itemId) || { name: r.name }) })).filter(r => r.fit)
      const cells = rows.map(r => cellHTML(r, { buy: !!payer, actions: false, extra: '<div class="pb-mk-fit">' + esc(r.fit) + (ownedFor(items, r, MOD) ? " · has one" : "") + "</div>" })).join("")
      const pick = payers.length > 1
        ? '<select name="pbPayer" aria-label="Paying">' + payers.map(a => '<option value="' + a.id + '"' + (a === payer ? " selected" : "") + ">" + esc(nameOf(a)) + "</option>").join("") + "</select>"
        : "<b>" + esc(payer ? nameOf(payer) : "Nobody to pay") + "</b>"
      sec.innerHTML = '<div class="pb-market pb-mount-mk"><header class="pb-mk-head">' + pick + (src?.local ? "" : regionHTML()) +
        '<span class="pb-mk-purse"><i class="fa-solid fa-coins" inert></i> ' + esc(payer ? purseText(payer.system?.currency || {}) : "—") + "</span>" +
        (person ? '<button type="button" class="pb-mk-whole" data-tooltip="Everything, for ' + esc(person.name) + '"><i class="fa-solid fa-scale-balanced" inert></i> Whole market</button>' : "") + "</header>" +
        (all.length > 1 ? '<nav class="pb-mk-src" aria-label="Markets">' + all.map(x => '<a class="pb-mk-srcitem' + (x === src ? " active" : "") + '" data-pb-src="' + esc(x.id) + '"><i class="fa-solid ' + (x.local ? "fa-store" : "fa-scale-balanced") + '" inert></i> ' + esc(x.name) + "</a>").join("") + "</nav>" : "") +
        '<p class="hint">Only what a ' + esc(kl) + " can use — it goes straight onto " + esc(this.actor.name) + ".</p>" +
        (!payer ? '<p class="hint">Buying needs a character who shares ' + esc(this.actor.name) + " (Configure Ownership).</p>" : "") +
        (rows.length > 8 ? findHTML(rows, this._pbQ || "", this._pbCat || "") : "") +
        '<div class="pb-mk-grid">' + cells + '<p class="hint pb-mk-none"' + (rows.length ? " hidden" : "") + ">" + (rows.length ? "Nothing matches." : "Nothing in " + esc(src?.name || "the market") + " fits a " + esc(kl) + ".") + "</p></div></div>"
      const q = sec.querySelector("input[name=pbq]"), cat = sec.querySelector("select[name=pbcat]")
      const find = () => { this._pbQ = q?.value || ""; this._pbCat = cat?.value || ""; applyFind(sec, this._pbQ, this._pbCat) }
      q?.addEventListener("input", find); cat?.addEventListener("change", (e) => { e.stopPropagation(); find() })
      if (q || cat) applyFind(sec, this._pbQ, this._pbCat)
      wireRegion(sec)
      sec.querySelector("select[name=pbPayer]")?.addEventListener("change", (e) => { e.stopPropagation(); this._pbPayerId = e.target.value; this._pbMarket() })
      for (const t of sec.querySelectorAll("[data-pb-src]")) t.addEventListener("click", (e) => { e.preventDefault(); this._pbSrc = t.dataset.pbSrc; this._pbMarket() })
      sec.querySelector(".pb-mk-whole")?.addEventListener("click", (e) => { e.preventDefault(); showMarket(payer && payer !== this.actor ? payer : person, src?.id) })
      for (const btn of sec.querySelectorAll(".pb-mk-buy")) btn.addEventListener("click", async (e) => {
        e.preventDefault(); e.stopPropagation()
        const r = await buyFrom(marketSource(this._pbSrc), btn.closest("[data-item]")?.dataset.item, game.actors.get(this._pbPayerId), this.actor)
        if (r === "poor") flashPurse(sec)
      })
    }
    /** the kind under the name: a label in Play, a picker in Edit */
    _pbKindUI(context) {
      const box = this.element.querySelector(".sheet-sidebar .name"); if (!box) return
      box.querySelectorAll(".pb-mount-kind").forEach(n => n.remove())
      const k = kindOf(this.actor.system.kind)
      if (!context.editable) {
        const em = box.querySelector("em")
        if (em) em.textContent = isAnimal(this.actor.system.kind) ? k.label : k.label + " · " + em.textContent
        return
      }
      const opts = Object.entries(KINDS).map(([key, v]) => '<option value="' + key + '"' + (key === this.actor.system.kind ? " selected" : "") + ">" + esc(v.label) + "</option>").join("")
      const row = document.createElement("div"); row.className = "pb-mount-kind"
      row.innerHTML = '<select class="unselect" aria-label="Kind">' + opts + '</select><button type="button" class="unbutton" data-tooltip="Use dnd5e\'s stats for this kind" aria-label="Use dnd5e\'s stats"><i class="fa-solid fa-rotate" inert></i></button>'
      box.appendChild(row)
      const sel = row.querySelector("select")
      sel.addEventListener("change", async (e) => {
        e.stopPropagation()
        const key = sel.value, D = foundry?.applications?.api?.DialogV2
        const stats = D?.confirm ? await D.confirm({ window: { title: "Change kind" }, content: "<p>Also use the " + esc(KINDS[key].label) + "'s stats (abilities, HP, AC, speed" + (isAnimal(key) ? ", attacks" : "") + ")?</p>", rejectClose: false }) : true
        applyKind(this.actor, key, { stats: !!stats })
      })
      row.querySelector("button").addEventListener("click", (e) => { e.stopPropagation(); applyKind(this.actor, this.actor.system.kind, { stats: true }) })
    }
    // drops: a player who can only see a shared wagon may still drop onto it — the GM does the move
    _canDragDrop() { return true }
    async _onDropItem(event, item) {
      const from = item?.parent
      if (from?.documentName === "Actor" && from.uuid !== this.actor.uuid) {
        if (this.constructor.unsupportedItemTypes?.has(item.type) || !physical(item)) { say(item.name + " can't be stored on " + this.actor.name, "warn"); return }
        const slot = event.target?.closest?.("[data-pbm-slot]")?.dataset.pbmSlot || null
        return moveWithPrompt(item, this.actor, { shift: !!event.shiftKey, slot: slot && tackOf(item)?.fits.includes(slot) ? slot : null })
      }
      if (!this.actor.isOwner) return
      return super._onDropItem(event, item)
    }
    /** our own animals can pull our carts (dnd5e's draft area only takes creatures) */
    async _onDropActor(event, actor) {
      if (isMount(actor) && isAnimal(actor.system.kind) && actor.id !== this.actor.id) {
        if (!this.isEditable || !kindOf(this.actor.system.kind).drawn) return
        return this._onAdjustCrew(actor, "draft")
      }
      return super._onDropActor(event, actor)
    }
  }
}

// ══ the data: dnd5e's vehicle + a kind ═════════════════════════
function defineModel() {
  const VD = globalThis.dnd5e?.dataModels?.actor?.VehicleData, f = foundry?.data?.fields
  if (!VD || !f) return null
  return class MountData extends VD {
    static defineSchema() {
      return { ...super.defineSchema(), kind: new f.StringField({ required: true, blank: false, initial: "ridingHorse" }) }
    }
    static migrateData(source) {
      const m = migrateOldMount(source)
      if (m !== source) { for (const k of Object.keys(source)) delete source[k]; Object.assign(source, m) }
      return super.migrateData(source)
    }
    /** dnd5e's party sheet lists members by section — without this a mount silently vanishes from Members */
    get groupSection() { return "vehicle" }
    prepareDerivedData() {
      super.prepareDerivedData()
      // an animal carries by Strength (5e), not by a cargo number — unless a cargo number is set by hand
      const t = animalThresholds({ kind: this.kind, str: this.abilities?.str?.value, size: this.traits?.size })
      const e = this.attributes?.encumbrance
      if (!t || !e || this.attributes.capacity?.cargo?.value) return
      e.thresholds = { encumbered: t.encumbered, heavilyEncumbered: t.heavilyEncumbered, maximum: t.maximum }
      e.max = t.maximum; e.mod = t.mod
      e.stops = { encumbered: (t.encumbered * 100) / t.maximum, heavilyEncumbered: (t.heavilyEncumbered * 100) / t.maximum }
      e.pct = Math.max(0, Math.min(100, ((e.value || 0) * 100) / t.maximum))
      e.encumbered = (e.value || 0) > t.heavilyEncumbered
    }
    async _preCreate(data, options, user) {
      if ((await super._preCreate(data, options, user)) === false) return false
      const up = {}
      // someone's own horse: one linked token that IS this actor (so what it carries is the same on every scene)
      if (!foundry.utils.hasProperty(data, "prototypeToken.actorLink")) up["prototypeToken.actorLink"] = true
      if (!foundry.utils.hasProperty(data, "prototypeToken.disposition")) up["prototypeToken.disposition"] = CONST.TOKEN_DISPOSITIONS?.FRIENDLY ?? 1
      // a brand-new mount gets its kind's stats after it exists (needs the compendium → createActor hook)
      if (!foundry.utils.hasProperty(data, "system.abilities")) up[`flags.${MOD}.fresh`] = true
      if (isAnimal(this.kind) && !foundry.utils.hasProperty(data, "flags.dnd5e.showVehicleAbilities")) up["flags.dnd5e.showVehicleAbilities"] = true
      this.parent.updateSource(up)
    }
  }
}

// ══ the character sheet: mounts in dnd5e's container strip ═════
let lastDropShift = false
export function injectCharacter(app, html) {
  const actor = app?.actor || app?.document
  if (!actor || actor.documentName !== "Actor" || isMount(actor) || actor.type === "vehicle" || actor.type === "group") return
  const root = html instanceof HTMLElement ? html : html?.[0]
  if (!root?.querySelectorAll) return
  root.querySelectorAll(".pb-mount-tile").forEach(n => n.remove())
  const strip = root.querySelector('.tab[data-tab="inventory"] ul.containers')
  if (!strip) return
  for (const m of mountsOf(actor)) {
    const enc = m.system.attributes?.encumbrance || {}
    const pct = Number.isFinite(enc.max) && enc.max > 0 ? Math.round(Math.min(100, (enc.value * 100) / enc.max)) : 0
    const li = document.createElement("li")
    li.className = "container pb-mount-tile"; li.dataset.uuid = m.uuid; li.dataset.pbMount = m.id
    const tip = m.name + " · " + kindLabel(m) + (Number.isFinite(enc.max) && enc.max > 0 ? " · " + Math.round(enc.value) + " / " + Math.round(enc.max) + " lb" : "")
    li.innerHTML = '<a class="item-action" data-action="showDocument" data-tooltip="' + esc(tip) + '" aria-label="' + esc(tip) + '">'
      + (Number.isFinite(enc.max) && enc.max > 0 ? '<div class="meter progress" role="meter" aria-valuemin="0" aria-valuenow="' + pct + '" aria-valuemax="100" style="--bar-percentage: ' + pct + '%"></div>' : "")
      + '<img src="' + esc(m.img || DEFAULT_IMG) + '" alt="' + esc(m.name) + '" draggable="false"><i class="equipped fa-solid fa-horse" inert></i></a>'
    li.addEventListener("dragover", (e) => { e.preventDefault(); e.stopPropagation(); li.classList.add("pb-drop") })
    li.addEventListener("dragleave", () => li.classList.remove("pb-drop"))
    li.addEventListener("drop", async (e) => {
      e.preventDefault(); e.stopPropagation(); li.classList.remove("pb-drop")
      let data = null; try { data = JSON.parse(e.dataTransfer.getData("text/plain")) } catch { return }
      if (data?.type !== "Item" || !data.uuid) return
      const item = await fromUuid(data.uuid)
      if (!item || item.parent?.uuid !== actor.uuid) { say("Drag things from " + actor.name + "'s own inventory onto " + m.name, "warn"); return }
      moveWithPrompt(item, m, { shift: e.shiftKey })
    })
    strip.appendChild(li)
  }
}

// ══ Actors list: Make it a Mount / Copy as a dnd5e vehicle ════
async function makeMount(src) {
  const kind = guessKind(src.name)
  const system = mountSystemFrom({ type: src.type, name: src.name, system: src.toObject().system, prepared: { ac: src.system?.attributes?.ac?.value, hpMax: src.system?.attributes?.hp?.max, size: src.system?.traits?.size } }, kind)
  const keep = src.items.filter(it => it.type !== "spell" && it.type !== "class" && it.type !== "subclass" && it.type !== "background" && it.type !== "race").map(it => it.toObject())
  const d = src.toObject()
  const made = await Actor.implementation.create({ name: d.name, img: d.img, folder: d.folder, ownership: d.ownership, prototypeToken: { ...d.prototypeToken, actorLink: true },
    type: MOUNT_TYPE, system, items: keep, flags: { dnd5e: { showVehicleAbilities: isAnimal(kind) }, [MOD]: { madeFrom: src.uuid } } })
  if (made) { say(made.name + " is now a Mount / Vehicle (" + KINDS[kind].label + "). The original " + src.type + " is still there."); made.sheet?.render(true) }
}
async function copyAsVehicle(src) {
  const d = src.toObject(), system = { ...d.system }; delete system.kind
  const made = await Actor.implementation.create({ name: d.name, img: d.img, folder: d.folder, ownership: d.ownership, prototypeToken: d.prototypeToken, type: "vehicle", system, items: d.items, flags: d.flags })
  if (made) { say("Copied " + made.name + " as a dnd5e vehicle. The Mount is still there."); made.sheet?.render(true) }
}

// ══ registration ═══════════════════════════════════════════════
let MountSheetClass = null
const rerenderOwners = (mount) => { for (const a of ridersOf(mount)) if (a.sheet?.rendered) a.sheet.render(false) }
const rerenderMounts = () => { for (const a of game.actors?.contents || []) if (isMount(a) && a.sheet?.rendered) a.sheet.render(true) }
const setTrackable = () => { try { CONFIG.Actor.trackableAttributes ??= {}; CONFIG.Actor.trackableAttributes[MOUNT_TYPE] ??= foundry.utils.deepClone(CONFIG.Actor.trackableAttributes.vehicle || { bar: ["attributes.hp"], value: [] }) } catch { /* older core */ } }

/** Registers the type's model + sheet (init) — exported so a preview can re-run it on a live client. */
export function registerMountType() {
  const Model = defineModel()
  if (!Model) return false
  CONFIG.Actor.dataModels[MOUNT_TYPE] = Model
  try { CONFIG.Actor.typeIcons ??= {}; CONFIG.Actor.typeIcons[MOUNT_TYPE] = "fa-solid fa-horse" } catch { /* older core */ }
  try { if (CONFIG.DND5E?.defaultArtwork?.Actor) CONFIG.DND5E.defaultArtwork.Actor[MOUNT_TYPE] = DEFAULT_IMG } catch { /* not dnd5e */ }
  setTrackable()
  MountSheetClass = defineSheet()
  if (MountSheetClass) foundry.applications.apps.DocumentSheetConfig.registerSheet(Actor, MOD, MountSheetClass, { types: [MOUNT_TYPE], makeDefault: true, label: "Mount / Vehicle" })
  return true
}

export function installMounts() {
  Hooks.once("init", () => {
    // the GM side of a move (a player who doesn't own both actors asks the active GM; core User queries, V13+)
    if (CONFIG.queries) CONFIG.queries[QUERY] = async (data, ctx) => {
      if (!amActiveGM()) throw new Error("not the active GM")
      const user = ctx?.user
      if (!user) throw new Error("unknown user")
      return applyMove(data, user)
    }
    game.settings.register(MOD, "mountAH", {
      name: "Mount / Vehicle: Tack & Bags tab", hint: "Show the Anti-Hammer tack and bags on Mount / Vehicle sheets. Off = dnd5e's Cargo tab only.",
      scope: "world", config: true, type: Boolean, default: true, onChange: rerenderMounts,
    })
    registerMountType()
  })
  Hooks.once("setup", setTrackable)   // dnd5e fills trackableAttributes after init on some versions
  Hooks.once("ready", () => {
    setTrackable()
    document.addEventListener("drop", (e) => { lastDropShift = !!e.shiftKey }, true)
  })

  // a thing dragged OFF a mount onto another sheet MOVES (dnd5e would copy it)
  Hooks.on("dropActorSheetData", (actor, sheet, data) => {
    if (!actor || isMount(actor) || data?.type !== "Item" || !data.uuid) return
    let item = null; try { item = fromUuidSync(data.uuid) } catch { item = null }
    if (!item?.parent || !isMount(item.parent) || item.parent.uuid === actor.uuid) return
    moveWithPrompt(item, actor, { shift: lastDropShift })
    return false
  })

  for (const h of ["renderActorSheetV2", "renderActorSheet"]) Hooks.on(h, (app, html) => { try { injectCharacter(app, html) } catch (e) { console.warn("[pendant-bridge] mount tile failed", e) } })

  // dnd5e's item menu on a character: "Store on <mount>" / "Put on <mount> · <slot>"
  Hooks.on("dnd5e.getItemContextOptions", (item, menuItems) => {
    const actor = item?.parent
    if (!actor || isMount(actor) || !physical(item) || !Array.isArray(menuItems)) return
    for (const m of mountsOf(actor)) {
      const t = tackOf(item)
      if (t && isAnimal(m.system.kind)) for (const s of t.fits) menuItems.push({ label: "Put on " + m.name + " · " + SLOTS[s][0], icon: "fa-solid fa-horse", group: "pendant-mount", onClick: () => moveItem(item, m, qtyOf(item), { slot: s }) })
      else menuItems.push({ label: "Store on " + m.name, icon: "fa-solid fa-horse", group: "pendant-mount", onClick: () => moveWithPrompt(item, m) })
    }
  })

  // Actors list right-click (core hook: getActorContextOptions)
  Hooks.on("getActorContextOptions", (app, menuItems) => {
    if (!Array.isArray(menuItems)) return
    const get = (li) => game.actors.get(li.closest("[data-entry-id]")?.dataset.entryId)
    menuItems.push({ label: "Make it a Mount", icon: "fa-solid fa-horse",
      visible: (li) => { const a = get(li); return !!game.user.isGM && !!a && (a.type === "npc" || a.type === "vehicle") },
      onClick: (e, li) => { const a = get(li); if (a) makeMount(a) } })
    menuItems.push({ label: "Copy as a dnd5e vehicle", icon: "fa-solid fa-cart-flatbed",
      visible: (li) => { const a = get(li); return !!game.user.isGM && isMount(a) },
      onClick: (e, li) => { const a = get(li); if (a) copyAsVehicle(a) } })
  })

  // a brand-new mount takes its kind's stats (dnd5e's own stat block for animals) — on the creating client
  Hooks.on("createActor", (a, options, userId) => {
    if (!isMount(a)) return
    if (userId === game.user.id && a.getFlag(MOD, "fresh")) applyKind(a, a.system.kind, { stats: true }).then(() => a.unsetFlag(MOD, "fresh"))
    rerenderOwners(a)
  })
  // Market tab: follow the open market, and the payer's coins
  const marketMounts = () => (game.actors?.contents || []).filter(m => isMount(m) && m.sheet?.rendered)
  for (const h of ["createSetting", "updateSetting"]) Hooks.on(h, (st) => { if (st?.key === MOD + ".openMarket") for (const m of marketMounts()) m.sheet._pbMarket?.() })
  Hooks.on(`${MOD}.marketRegion`, () => { for (const m of marketMounts()) m.sheet._pbMarket?.() })   // region picked / RealmScreen's regions changed
  Hooks.on("updateActor", (a, changes) => {
    if (isMount(a)) { rerenderOwners(a); return }
    if (changes?.system?.currency) for (const m of marketMounts()) if (m.sheet._pbPayerId === a.id) m.sheet._pbMarket?.()
    if (changes?.ownership) for (const m of game.actors?.contents || []) if (isMount(m) && m.sheet?.rendered) m.sheet.render(false)
  })
  Hooks.on("deleteActor", (a) => { if (isMount(a)) rerenderOwners(a) })
  for (const h of ["createItem", "updateItem", "deleteItem"]) Hooks.on(h, (it) => { const a = it?.parent; if (isMount(a)) rerenderOwners(a) })
}

export { MountSheetClass, SIZES, isAnimal }
