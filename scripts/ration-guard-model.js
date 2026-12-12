// ──────────────────────────────────────────────────────────────
// D&D Beyond import guard — pure parts (tests/ration-guard.test.mjs).
//
// A sheet's inventory (rations included) and money are the table's own
// bookkeeping; importing from D&D Beyond onto a sheet that already has stuff
// never lowers or changes them, it only tops up: counted by name, if D&D
// Beyond has 3 shortswords and the sheet had 2, one is added; if it has 1 or
// 2, nothing is. Rations and coins are never added either. What Beyond listed
// at the last import is remembered (`counts`), and only an increase since then
// adds anything, so a potion drunk at the table doesn't come back. Before: a snapshot
// of every physical item (full data) and the coins. After the import has
// settled: the plan that puts the sheet back, plus the extras. Feats, spells,
// classes etc. are the import's.
// ──────────────────────────────────────────────────────────────

import { PHYSICAL, isDdbItem } from "./item-watch-model.js"

const idOf = (it) => it?.id ?? it?._id ?? null
const copy = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)))
const plain = (it) => {
  try { return typeof it?.toObject === "function" ? it.toObject() : copy(it) } catch { return null }
}
/** JSON with sorted keys, so two copies of the same data compare equal. */
const stable = (v) => JSON.stringify(v ?? null, (_k, x) =>
  x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map(k => [k, x[k]])) : x)
const FIELDS = ["name", "img", "system", "flags"]
const sameItem = (a, b) => FIELDS.every(k => stable(a?.[k]) === stable(b?.[k]))

/** → { items: [{ id, data }], coins: { pp, gp, … } | null } */
export function snapshotSheet(actor) {
  const items = []
  for (const it of (actor?.items || [])) {
    const id = idOf(it), data = PHYSICAL.has(it?.type) ? plain(it) : null
    if (id && data) items.push({ id, data })
  }
  return { items, coins: copy(actor?.system?.currency ?? null) }
}

/** Anything worth keeping? A blank sheet takes whatever D&D Beyond gives it. */
export const hasStuff = (snap) => !!snap && (snap.items.length > 0 || Object.values(snap.coins || {}).some(n => Number(n) > 0))

const qtyOf = (it) => Math.max(0, Math.floor(Number(it?.system?.quantity ?? 1) || 0))
const nameKey = (it) => String(it?.name || "").trim().replace(/\s+/g, " ").toLowerCase()

/**
 * What the sheet should be after an import: `before`, plus whatever D&D Beyond
 * has more of. Given the actor now:
 * → { deletes: [id], creates: [data], updates: [{ _id, name, img, system, flags }],
 *     adjust: [{ _id, "system.quantity"?, "system.container"? }], coins | null,
 *     added: [{ name, qty }], counts: [[name, qty]] | null, changed }
 * `updates` replace those fields whole (apply with recursive:false), then `adjust`.
 * `restored` = ids this guard just put back (not D&D Beyond's count).
 * `last` = the `counts` of the previous import, null if there wasn't one.
 */
export function planRestore(before, actor, { isRation = () => false, restored = new Set(), last = null } = {}) {
  const was = new Map(before.items.map(s => [s.id, s.data]))
  const byId = new Map()
  for (const it of (actor?.items || [])) { const id = idOf(it); if (id && (PHYSICAL.has(it.type) || was.has(id))) byId.set(id, it) }

  const had = new Map(), got = new Map(), fresh = new Map()
  const add = (map, k, n) => map.set(k, (map.get(k) || 0) + n)
  for (const data of was.values()) add(had, nameKey(data), qtyOf(data))
  for (const [id, it] of byId) {
    if (!was.has(id)) {
      const k = nameKey(it)
      if (!fresh.has(k)) fresh.set(k, [])
      fresh.get(k).push(it)
      add(got, k, qtyOf(it))
    } else if (isDdbItem(it) && !restored.has(id)) add(got, nameKey(was.get(id)), qtyOf(it))
  }

  const deletes = [], creates = [], updates = [], adjust = [], added = []
  const kept = new Map()     // new item id → { qty } it stays with
  const bump = new Map()     // old item id → extra quantity (D&D Beyond raised a stack in place)
  const then = last && new Map(last)
  for (const [k, total] of got) {
    let extra = total - (had.get(k) || 0)
    if (then) extra = Math.min(extra, total - (then.get(k) || 0))
    const news = fresh.get(k) || []
    if (extra <= 0 || (news[0] && isRation(news[0]))) continue
    const old = [...was].find(([, d]) => nameKey(d) === k)
    if (old && isRation({ ...old[1], id: old[0] })) continue
    added.push({ name: String((news[0] || old[1]).name), qty: extra })
    for (const it of news) {
      if (extra <= 0) break
      const take = Math.min(qtyOf(it), extra)
      if (take > 0) { kept.set(idOf(it), take); extra -= take }
    }
    if (extra > 0 && old) bump.set(old[0], extra)
  }
  for (const list of fresh.values()) for (const it of list) if (!kept.has(idOf(it))) deletes.push(idOf(it))

  for (const [id, data] of was) {
    const cur = byId.get(id)
    if (!cur) { creates.push({ ...data, _id: id }); continue }
    const now = plain(cur)
    if (now && !sameItem(data, now)) updates.push({ _id: id, ...Object.fromEntries(FIELDS.filter(k => data[k] !== undefined).map(k => [k, data[k]])) })
  }

  // A container that won't be there → loose in the inventory rather than lost.
  const there = new Set([...was.keys(), ...kept.keys()])
  for (const c of creates) if (c.system?.container && !there.has(c.system.container)) c.system = { ...c.system, container: null }
  for (const [id, n] of bump) adjust.push({ _id: id, "system.quantity": qtyOf(was.get(id)) + n })
  for (const [id, take] of kept) {
    const it = byId.get(id), change = { _id: id }
    if (take !== qtyOf(it)) change["system.quantity"] = take
    const parent = it.system?.container
    if (parent && !there.has(parent)) {
      // Its container was a duplicate → into the one the sheet already had.
      const dup = byId.get(parent)
      const same = dup && [...was].find(([, d]) => d.type === dup.type && nameKey(d) === nameKey(dup))
      change["system.container"] = same ? same[0] : null
    }
    if (Object.keys(change).length > 1) adjust.push(change)
  }

  const coins = before.coins && stable(before.coins) !== stable(actor?.system?.currency ?? null) ? before.coins : null
  const counts = got.size ? [...got] : null
  return { deletes, creates, updates, adjust, coins, added, counts, changed: !!(deletes.length || creates.length || updates.length || adjust.length || coins) }
}

/** `counts` for a blank sheet that took D&D Beyond's inventory as given. */
export function beyondCounts(actor) {
  const n = new Map()
  for (const it of (actor?.items || [])) if (PHYSICAL.has(it.type) && isDdbItem(it)) n.set(nameKey(it), (n.get(nameKey(it)) || 0) + qtyOf(it))
  return n.size ? [...n] : null
}

/**
 * Was this closed window a D&D Beyond import? Stricter than `isImport`, because
 * being wrong here undoes real play (a dropped pack, a long rest):
 *   · the actor's ddbimporter flags changed (now, or just before → `flagged`)
 *     along with D&D Beyond items or the coins; or
 *   · D&D Beyond items were both removed and added in bulk (a replace).
 */
export function isReimport(win, { flagged = false, swap = 3 } = {}) {
  if (!win) return false
  const ids = (list) => new Set(list.filter(c => !c.skip && (c.ddb ?? isDdbItem(c.item))).map(c => c.id)).size
  const made = ids(win.creates), gone = ids(win.deletes)
  if (win.itemsReplaced) return true
  if (win.actorDdb && (made + gone + ids(win.updates) > 0 || win.coins)) return true
  if (flagged && made + gone > 0) return true
  return made >= swap && gone >= swap
}
