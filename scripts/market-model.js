// ──────────────────────────────────────────────────────────────
// Local markets — pure parts (tests/market.test.mjs). scripts/market.js draws them.
//
// RealmScreen sends the markets (relay "markets.set"): each with its rows already priced for today
// in BRONZE (Albuna money: 100 bronze = 1 silver, 25 silver = 1 gold). Players pay with their
// character's gold / silver / bronze (dnd5e gp / sp / cp — albuna-model.js); platinum and electrum
// are never touched. Paying takes the smallest coins first and gives change in Albuna coins, so a
// purse is disturbed as little as possible.
// ──────────────────────────────────────────────────────────────

import { RATES, toBronze, fromBronze } from "./albuna-model.js"
import { isMundane, CATEGORY_LABEL } from "./item-import-model.js"

const whole = (v) => { const n = Math.floor(Number(v)); return Number.isFinite(n) && n > 0 ? n : 0 }
const ORDER = ["cp", "sp", "gp"]   // smallest first

export const PRICE_RATES = { pp: 25000, gp: 2500, ep: 1250, sp: 100, cp: 1 }
/** dnd5e { value, denomination } → bronze (Albuna rates). */
export const priceBronze = (p) => whole((Number(p?.value) || 0) * (PRICE_RATES[p?.denomination] || PRICE_RATES.gp))

/** "18g" · "1g 4s" — short coins for small boxes. */
export function moneyShort(bronze) {
  const c = fromBronze(bronze)
  const out = [c.gp && `${c.gp}g`, c.sp && `${c.sp}s`, c.cp && `${c.cp}b`].filter(Boolean)
  return out.length ? out.join(" ") : "free"
}
/** "3 gold 4 silver" — 0 → "free". */
export function moneyText(bronze) {
  const c = fromBronze(bronze)
  const out = [c.gp && `${c.gp} gold`, c.sp && `${c.sp} silver`, c.cp && `${c.cp} bronze`].filter(Boolean)
  return out.length ? out.join(" ") : "free"
}

/** Bronze → the coins to show, biggest first: [{ key: "gp"|"sp"|"cp", n }] (0 → []). */
export function moneyCoins(bronze) {
  const c = fromBronze(bronze)
  return ["gp", "sp", "cp"].filter(k => c[k]).map(k => ({ key: k, n: c[k] }))
}

/**
 * Pay `cost` bronze out of a dnd5e currency object. → the new { gp, sp, cp } (only those three),
 * or null when the purse can't cover it.
 */
export function pay(currency, cost) {
  const want = whole(cost)
  const have = { gp: whole(currency?.gp), sp: whole(currency?.sp), cp: whole(currency?.cp) }
  if (toBronze(have) < want) return null
  if (!want) return have
  let left = want
  for (const k of ORDER) {
    if (left <= 0) break
    const take = Math.min(have[k], Math.ceil(left / RATES[k]))
    have[k] -= take
    left -= take * RATES[k]
  }
  if (left < 0) { const ch = fromBronze(-left); for (const k of ORDER) have[k] += ch[k] }
  return have
}
/** Add `amount` bronze (as the fewest Albuna coins). */
export function receive(currency, amount) {
  const add = fromBronze(amount)
  return { gp: whole(currency?.gp) + add.gp, sp: whole(currency?.sp) + add.sp, cp: whole(currency?.cp) + add.cp }
}
/** What a market pays for one: the row's own regional sell price (RealmScreen, bronze) when set, else bronze × its sell rate. */
export const sellFor = (market, bronze, own = null) => (own != null && Number.isFinite(Number(own)) ? whole(own) : Math.floor(whole(bronze) * (Number.isFinite(market?.sellRate) ? market.sellRate : 0.5)))

/** Clean a market as RealmScreen sent it. */
export function normalizeMarket(m) {
  if (!m || typeof m !== "object" || !m.id) return null
  return {
    id: String(m.id), name: String(m.name || "Market"), area: String(m.area || ""), note: String(m.note || ""),
    limited: m.limited !== false, buys: m.buys !== false, sellRate: Number.isFinite(m.sellRate) ? Math.min(1, Math.max(0, m.sellRate)) : 0.5,
    rows: (Array.isArray(m.rows) ? m.rows : []).filter(r => r && r.itemId).map(r => ({
      itemId: String(r.itemId), name: String(r.name || "Item"), img: String(r.img || ""), bronze: whole(r.bronze),
      stock: r.stock == null ? null : whole(r.stock), marks: Array.isArray(r.marks) ? r.marks.map(String) : [], rarity: String(r.rarity || ""),
      sell: r.sell == null || !Number.isFinite(Number(r.sell)) ? null : whole(r.sell), used: r.used == null || !Number.isFinite(Number(r.used)) ? null : whole(r.used),
    })),
  }
}
export function normalizeMarkets(raw) {
  return { markets: (Array.isArray(raw?.markets) ? raw.markets : []).map(normalizeMarket).filter(Boolean), open: typeof raw?.open === "string" ? raw.open : null, rateText: String(raw?.rateText || "") }
}

/** Which of the actor's items is this market row (bought here before → our flag; else same name). */
export function ownedFor(items, row, mod = "pendant-bridge") {
  const list = Array.isArray(items) ? items : []
  return list.find(i => i?.flags?.[mod]?.defId === row.itemId) || list.find(i => i?.name === row.name) || null
}
export const SELLABLE = ["weapon", "equipment", "consumable", "tool", "loot", "container"]
/**
 * Can this owned thing be sold? Only real items: not body parts / attacks (Unarmed Strike, claws, bites —
 * dnd5e "natural" weapons), not siege gear, not anything worth nothing (`needPrice: false` = a market
 * square sets the price, so a copy with no price of its own still sells there).
 */
export function sellable(it, { needPrice = true } = {}) {
  if (!it || !SELLABLE.includes(it.type)) return false
  const sys = it.system || {}
  const kind = String(sys.type?.value ?? sys.weaponType ?? "").toLowerCase()
  if (it.type === "weapon" && (kind === "natural" || kind === "siege")) return false
  const id = String(sys.identifier || "").toLowerCase(), name = String(it.name || "").toLowerCase()
  if (/^unarmed[- ]strike/.test(id) || /^unarmed strike\b/.test(name)) return false
  return !needPrice || priceBronze(sys.price) > 0
}
/** Stack onto what they already carry? Consumables and loot stack; gear doesn't. */
export const stacks = (type) => type === "consumable" || type === "loot"

// ── the General market: the whole item library, any time, at list price ──
export const GENERAL = "general"
export const GENERAL_SELL_RATE = 0.5   // 5e: sell for half
/**
 * Library items (plain { id, name, img, type, system, flags }) → market rows: mundane, priced, by name.
 * A row: { itemId, name, img, bronze, stock: null, marks: [], cat, catLabel, sellFlag }.
 */
export function generalRows(items, mod = "pendant-bridge") {
  const rows = []
  for (const it of Array.isArray(items) ? items : []) {
    if (!it?.id || !SELLABLE.includes(it.type) || !isMundane(it)) continue
    const bronze = priceBronze(it.system?.price)
    if (!bronze) continue
    const cat = String(it.flags?.[mod]?.category || "custom")
    rows.push({ itemId: it.id, name: String(it.name || ""), img: it.img || "", bronze, stock: null, marks: [], cat, catLabel: CATEGORY_LABEL[cat] || "Other", sellFlag: it.flags?.[mod]?.sell || null })
  }
  return rows.sort((a, b) => a.name.localeCompare(b.name))
}
/** What the General market pays: the item's own saved sell price (RealmScreen's flags.pendant-bridge.sell), else half. */
export function sellBronze(market, bronze, sellFlag) {
  if (sellFlag && Number.isFinite(Number(sellFlag.value))) return priceBronze({ value: sellFlag.value, denomination: sellFlag.denomination || "gp" })
  return sellFor(market, bronze)
}
/** Rows matching a search + a category ("" = all). */
export function filterRows(rows, q = "", cat = "") {
  const words = String(q || "").toLowerCase().split(/\s+/).filter(Boolean)
  return rows.filter(r => (!cat || r.cat === cat) && words.every(w => r.name.toLowerCase().includes(w)))
}

// ── regions (RealmScreen "Prices by region": flags.pendant-bridge.prices rows) ──
// A row = { area: "<mapId>|<areaId>", day: worldDay|null, bronze, sell, used }; it holds from its day
// on, the latest one in force wins. RealmScreen sends the region names + today's world day.
export const normalizeRegions = (list) => (Array.isArray(list) ? list : [])
  .filter(r => r && typeof r.ref === "string" && r.ref.includes("|") && r.name)
  .map(r => ({ ref: r.ref, name: String(r.name), path: cleanPath(r.path) }))
/** An outline from RealmScreen ("M10 20L…Z", 100×100 box) — only path letters and numbers, or "". */
export const cleanPath = (p) => (typeof p === "string" && p.length <= 20000 && /^[MLZ0-9 .\-]+$/.test(p) ? p : "")
const optWhole = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : whole(v))
/** The row in force for `ref` on `day` (null day = any time), or null. */
export function regionRow(prices, ref, day = null) {
  const d = Number.isFinite(day) ? day : Infinity
  const hits = (Array.isArray(prices) ? prices : []).filter(r => r && r.area === ref && (r.day == null || r.day <= d))
  hits.sort((a, b) => (a.day ?? -Infinity) - (b.day ?? -Infinity))
  const r = hits.pop()
  return r ? { bronze: whole(r.bronze), sell: optWhole(r.sell), used: optWhole(r.used) } : null
}
/** Every price an item has today: the list price first, then one per known region with a row in force. */
export function priceChoices(prices, baseBronze, regions = [], day = null) {
  const out = [{ ref: "", name: "List price", bronze: whole(baseBronze), sell: null, used: null }]
  for (const g of regions) { const r = regionRow(prices, g.ref, day); if (r) out.push({ ref: g.ref, name: g.name, path: g.path || "", ...r }) }
  return out
}
/** The price to use when the shopper is in `here` ("" = not said): that region's, the only one there is,
 *  or null = ask (more than one and no region picked). In a region without its own row = the list price. */
export function pickChoice(choices, here = "") {
  if (here) return choices.find(c => c.ref === here) || choices[0]
  return choices.length === 1 ? choices[0] : null
}
