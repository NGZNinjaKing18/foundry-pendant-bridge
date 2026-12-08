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

const whole = (v) => { const n = Math.floor(Number(v)); return Number.isFinite(n) && n > 0 ? n : 0 }
const ORDER = ["cp", "sp", "gp"]   // smallest first

export const PRICE_RATES = { pp: 25000, gp: 2500, ep: 1250, sp: 100, cp: 1 }
/** dnd5e { value, denomination } → bronze (Albuna rates). */
export const priceBronze = (p) => whole((Number(p?.value) || 0) * (PRICE_RATES[p?.denomination] || PRICE_RATES.gp))

/** "3 gold 4 silver" — 0 → "free". */
export function moneyText(bronze) {
  const c = fromBronze(bronze)
  const out = [c.gp && `${c.gp} gold`, c.sp && `${c.sp} silver`, c.cp && `${c.cp} bronze`].filter(Boolean)
  return out.length ? out.join(" ") : "free"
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
export const sellFor = (market, bronze) => Math.floor(whole(bronze) * (Number.isFinite(market?.sellRate) ? market.sellRate : 0.5))

/** Clean a market as RealmScreen sent it. */
export function normalizeMarket(m) {
  if (!m || typeof m !== "object" || !m.id) return null
  return {
    id: String(m.id), name: String(m.name || "Market"), area: String(m.area || ""), note: String(m.note || ""),
    limited: m.limited !== false, buys: m.buys !== false, sellRate: Number.isFinite(m.sellRate) ? Math.min(1, Math.max(0, m.sellRate)) : 0.5,
    rows: (Array.isArray(m.rows) ? m.rows : []).filter(r => r && r.itemId).map(r => ({
      itemId: String(r.itemId), name: String(r.name || "Item"), img: String(r.img || ""), bronze: whole(r.bronze),
      stock: r.stock == null ? null : whole(r.stock), marks: Array.isArray(r.marks) ? r.marks.map(String) : [], rarity: String(r.rarity || ""),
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
/** Stack onto what they already carry? Consumables and loot stack; gear doesn't. */
export const stacks = (type) => type === "consumable" || type === "loot"
