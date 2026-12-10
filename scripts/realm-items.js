// ──────────────────────────────────────────────────────────────
// RealmScreen's items in Foundry.
//
//   • Which items are RealmScreen's: the world Items in the Item folder named after the world (the
//     RealmScreen Items page's home folder) and its sub-folders.
//   • The mark (the user, 2026-12-08): a small green d20 outline, quiet, next to the name of every
//     item that IS one of those, COMES from one (dropped / bought onto a sheet: our defId flag or
//     its source), or is the compendium entry one was brought in from. Shown in the Items sidebar,
//     compendium windows, character / NPC sheet inventories and the Item panel.
//   • items.importCore (relay): the dnd5e system's own non-magical items → that folder, one
//     sub-folder per RealmScreen category (item-import-model.js).
// ──────────────────────────────────────────────────────────────

import { isMundane, categoryFor, pickOne, isModernPack, isGearPack, CATEGORY_LABEL } from "./item-import-model.js"
import { kindFor, isFeatSource, pickFeats, sourceCounts, featsFolderName, KIND_FOLDER } from "./feat-import-model.js"

const MOD = "pendant-bridge"
const D20 = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.2 20.6 7.1v9.8L12 21.8 3.4 16.9V7.1Z M12 2.2 7.4 9.9h9.2Z M7.4 9.9 3.4 16.9 M16.6 9.9 20.6 16.9 M7.4 9.9 12 21.8 16.6 9.9"/></svg>`

// ── which items are RealmScreen's (cached; rebuilt when items / folders change) ──
let cache = null
const dirty = () => { cache = null; schedulePaint() }
function home() {
  const want = String(game.world?.title || "").trim().toLowerCase()
  if (!want) return null
  return game.folders?.find(f => f.type === "Item" && String(f.name).trim().toLowerCase() === want && !(f.folder && String(f.folder.name).trim().toLowerCase() === want)) || null
}
// The Feats page's folder "<world> Feats" (RealmScreen lib/featModel.mjs) — its feats get the mark too.
function featsHome() {
  const want = featsFolderName(game.world?.title).toLowerCase()
  return game.folders?.find(f => f.type === "Item" && !f.folder && String(f.name).trim().toLowerCase() === want) || null
}
function sets() {
  if (cache) return cache
  const top = home(), feats = featsHome()
  const ids = new Set(), uuids = new Set(), sources = new Set()
  const tops = [top, feats].filter(Boolean)
  if (tops.length) {
    const inside = (f) => { while (f) { if (tops.some(t => t.id === f.id)) return true; f = f.folder } return false }
    for (const it of game.items ?? []) {
      if (!it.folder || !inside(it.folder)) continue
      ids.add(it.id); uuids.add(it.uuid)
      const src = it._stats?.compendiumSource || it.flags?.core?.sourceId
      if (src) sources.add(src)
    }
  }
  return (cache = { ids, uuids, sources, home: top, featsHome: feats })
}
/** Is this item (world, compendium or on an actor) RealmScreen's / from RealmScreen? */
/** The item library: every world Item in RealmScreen's home folder tree (players' browsers hold them too —
 *  Foundry only hides them in the sidebar). The General market sells from this. */
export function libraryItems() {
  const { ids } = sets()
  return [...ids].map(id => game.items?.get(id)).filter(it => it && it.type !== "feat")
}
export function isRealmItem(doc) {
  if (!doc) return false
  const s = sets()
  if (!doc.parent && !doc.pack) return s.ids.has(doc.id)
  if (doc.pack) return s.sources.has(doc.uuid)
  const def = doc.flags?.[MOD]?.defId
  const src = doc._stats?.compendiumSource || doc.flags?.core?.sourceId
  return (def && s.ids.has(def)) || (src && (s.uuids.has(src) || s.sources.has(src))) || false
}
/** Same, for a uuid string (Item panel rows, compendium index entries). */
export function isRealmUuid(uuid) {
  if (!uuid) return false
  const s = sets()
  return s.uuids.has(uuid) || s.sources.has(uuid)
}
export function realmMark(kind = "linked") {
  const el = document.createElement("span")
  el.className = "pb-rs-mark"
  el.dataset.tooltip = kind === "home" ? "A RealmScreen item" : "From RealmScreen"
  el.setAttribute("aria-label", el.dataset.tooltip)
  el.innerHTML = D20
  return el
}
export const realmMarkHtml = (kind = "linked") => `<span class="pb-rs-mark" data-tooltip="${kind === "home" ? "A RealmScreen item" : "From RealmScreen"}" aria-label="From RealmScreen">${D20}</span>`

// ── painting the mark ─────────────────────────────────────────
const rootOf = (html) => (html instanceof HTMLElement ? html : html?.[0]) || null
const nameIn = (row) => row.querySelector(".entry-name, .document-name, .item-name .title, .item-name h4, .item-name, .name, a") || row
function markRow(row, on, kind) {
  row.querySelectorAll(":scope .pb-rs-mark").forEach(n => n.remove())
  if (!on) return
  const name = nameIn(row)
  name.append(realmMark(kind))
}
function paintDirectory(root) {
  if (!root) return
  for (const row of root.querySelectorAll("[data-entry-id]")) {
    const it = game.items?.get(row.dataset.entryId)
    if (it) markRow(row, isRealmItem(it), "home")
  }
}
function paintCompendium(app, root) {
  const pack = app?.collection
  if (!root || pack?.documentName !== "Item") return
  for (const row of root.querySelectorAll("[data-entry-id]")) {
    markRow(row, isRealmUuid(`Compendium.${pack.collection}.Item.${row.dataset.entryId}`), "linked")
  }
}
function paintSheet(app, root) {
  const actor = app?.actor || (app?.document?.documentName === "Actor" ? app.document : null)
  if (!actor || !root) return
  for (const row of root.querySelectorAll("li[data-item-id], tr[data-item-id], .item-row[data-item-id]")) {
    const it = actor.items?.get(row.dataset.itemId)
    if (it) markRow(row, isRealmItem(it), "linked")
  }
}
let paintT = 0
function schedulePaint() {
  clearTimeout(paintT)
  paintT = setTimeout(() => {
    try { paintDirectory(document.querySelector("#items, .directory.items-sidebar, section[data-tab=items]")) } catch { /* not rendered */ }
  }, 60)
}

Hooks.on("renderItemDirectory", (_app, html) => paintDirectory(rootOf(html)))
Hooks.on("renderCompendium", (app, html) => paintCompendium(app, rootOf(html)))
Hooks.on("renderActorSheetV2", (app, html) => paintSheet(app, rootOf(html)))
Hooks.on("renderActorSheet", (app, html) => paintSheet(app, rootOf(html)))
for (const h of ["createItem", "updateItem", "deleteItem"]) Hooks.on(h, (item) => { if (!item.parent) dirty() })
for (const h of ["createFolder", "updateFolder", "deleteFolder"]) Hooks.on(h, (f) => { if (f.type === "Item") dirty() })

// ── items.importCore (GM) ─────────────────────────────────────
async function folderNamed(name, parent = null) {
  const found = game.folders.find(f => f.type === "Item" && f.name === name && (f.folder?.id || null) === (parent?.id || null))
  return found || Folder.create({ name, type: "Item", folder: parent?.id || null, sorting: "a" })
}
export async function importCoreItems({ dryRun = false } = {}) {
  if (!game.user?.isGM) throw new Error("Only the GM can do that")
  if (game.system?.id !== "dnd5e") throw new Error("This world isn't dnd5e")
  let modern = true
  try { modern = game.settings.get("dnd5e", "rulesVersion") !== "legacy" } catch { /* older dnd5e */ }
  const packs = [...game.packs].filter(p => p.documentName === "Item" && p.metadata?.packageType === "system" && (p.metadata?.packageName || p.metadata?.system) === "dnd5e" && isGearPack({ id: p.collection, label: p.metadata?.label }))
  const cands = []
  for (const p of packs) {
    const idx = await p.getIndex({ fields: ["system.properties", "system.rarity", "system.attunement", "system.type.value"] })
    const modernPack = isModernPack({ id: p.collection, label: p.metadata?.label })
    for (const e of idx) if (isMundane(e)) cands.push({ name: e.name, type: e.type, uuid: `Compendium.${p.collection}.Item.${e._id}`, modern: modernPack, pack: p, id: e._id })
  }
  const keep = pickOne(cands, modern)
  cache = null
  const have = sets().sources
  const todo = keep.filter(c => !have.has(c.uuid))
  if (dryRun) return { packs: packs.map(p => p.collection), found: keep.length, new: todo.length }

  const top = sets().home || await folderNamed(game.world.title)
  const subs = {}
  const byPack = new Map()
  for (const c of todo) { if (!byPack.has(c.pack)) byPack.set(c.pack, []); byPack.get(c.pack).push(c.id) }
  const data = []
  for (const [p, ids] of byPack) {
    const docs = await p.getDocuments({ _id__in: ids })
    for (const d of docs) {
      const cat = categoryFor(d)
      subs[cat] ||= await folderNamed(CATEGORY_LABEL[cat] || "Custom", top)
      const x = game.items.fromCompendium(d)
      x.folder = subs[cat].id
      x.flags = { ...(x.flags || {}), [MOD]: { ...(x.flags?.[MOD] || {}), category: cat } }
      data.push(x)
    }
  }
  let made = 0
  for (let i = 0; i < data.length; i += 100) { const r = await Item.createDocuments(data.slice(i, i + 100)); made += r.length }
  dirty()
  return { packs: packs.map(p => p.collection), found: keep.length, made, skipped: keep.length - todo.length, folders: Object.keys(subs).map(k => CATEGORY_LABEL[k]) }
}

// ── feats.importCore (GM): every feat the world's compendiums hold → "<world> Feats", one folder per kind ──
const packageOf = (p) => p.metadata?.packageName || p.metadata?.system || p.metadata?.module || p.metadata?.package || "?"
const packageLabel = (id, type) => (type === "system" ? game.system?.title : game.modules?.get(id)?.title) || id
function packModern(p) {
  const rv = p.metadata?.flags?.dnd5e?.rulesVersion
  if (rv) return rv !== "legacy"
  return isModernPack({ id: p.collection, label: p.metadata?.label }) || p.metadata?.packageType === "module"
}
export async function importCoreFeats({ dryRun = false, sources = null } = {}) {
  if (!game.user?.isGM) throw new Error("Only the GM can do that")
  if (game.system?.id !== "dnd5e") throw new Error("This world isn't dnd5e")
  let modern = true
  try { modern = game.settings.get("dnd5e", "rulesVersion") !== "legacy" } catch { /* older dnd5e */ }
  const packs = [...game.packs].filter(p => isFeatSource({ documentName: p.documentName, packageType: p.metadata?.packageType }))
  const cands = []
  for (const p of packs) {
    const types = p.metadata?.flags?.dnd5e?.types
    if (Array.isArray(types) && types.length && !types.includes("feat")) continue
    let idx
    try { idx = await p.getIndex({ fields: ["system.type", "system.requirements"] }) } catch { continue }
    const src = packageOf(p), m = packModern(p)
    for (const e of idx) {
      if (e.type !== "feat") continue
      cands.push({ name: e.name, kind: kindFor(e), requirements: e.system?.requirements || "", modern: m, uuid: `Compendium.${p.collection}.Item.${e._id}`,
        pack: p, id: e._id, source: src, sourceLabel: packageLabel(src, p.metadata?.packageType) })
    }
  }
  const keep = pickFeats(cands, modern)
  cache = null
  const have = sets().sources
  if (dryRun) return { sources: sourceCounts(keep, have), found: keep.length }

  const want = Array.isArray(sources) ? new Set(sources) : null
  const todo = keep.filter(c => !have.has(c.uuid) && (!want || want.has(c.source)))
  const top = sets().featsHome || await folderNamed(featsFolderName(game.world.title))
  const subs = {}
  const byPack = new Map()
  for (const c of todo) { if (!byPack.has(c.pack)) byPack.set(c.pack, []); byPack.get(c.pack).push(c.id) }
  const data = []
  for (const [p, ids] of byPack) {
    for (let i = 0; i < ids.length; i += 200) {
      const docs = await p.getDocuments({ _id__in: ids.slice(i, i + 200) })
      for (const d of docs) {
        const kind = kindFor(d)
        subs[kind] ||= await folderNamed(KIND_FOLDER[kind] || KIND_FOLDER.other, top)
        const x = game.items.fromCompendium(d)
        x.folder = subs[kind].id
        x.flags = { ...(x.flags || {}), [MOD]: { ...(x.flags?.[MOD] || {}), featKind: kind } }
        data.push(x)
      }
    }
  }
  let made = 0
  for (let i = 0; i < data.length; i += 100) { const r = await Item.createDocuments(data.slice(i, i + 100)); made += r.length }
  dirty()
  return { found: keep.length, made, skipped: keep.length - todo.length, folders: Object.keys(subs).map(k => KIND_FOLDER[k]) }
}

globalThis.PendantBridgeRealmItems = { isRealmItem, isRealmUuid, importCoreItems, importCoreFeats }
