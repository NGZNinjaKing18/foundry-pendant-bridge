// scripts/market-model.js — local markets: Albuna money in, change out.
import { test } from "node:test"
import assert from "node:assert/strict"
import { pay, receive, moneyText, priceBronze, sellFor, normalizeMarkets, ownedFor, stacks } from "../scripts/market-model.js"

test("paying takes small coins first and gives change in Albuna coins", () => {
  assert.deepEqual(pay({ gp: 1, sp: 0, cp: 50 }, 30), { gp: 1, sp: 0, cp: 20 })
  assert.deepEqual(pay({ gp: 1, sp: 2, cp: 0 }, 150), { gp: 1, sp: 0, cp: 50 })
  assert.deepEqual(pay({ gp: 2, sp: 0, cp: 0 }, 2600), { gp: 0, sp: 24, cp: 0 })
  assert.equal(pay({ gp: 0, sp: 1, cp: 0 }, 101), null)
  assert.deepEqual(pay({ gp: 3, pp: 9 }, 0), { gp: 3, sp: 0, cp: 0 })
})

test("receiving and labels", () => {
  assert.deepEqual(receive({ gp: 1, sp: 2, cp: 3 }, 2500 + 150), { gp: 2, sp: 3, cp: 53 })
  assert.equal(moneyText(3 * 2500 + 400), "3 gold 4 silver")
  assert.equal(moneyText(0), "free")
  assert.equal(priceBronze({ value: 15, denomination: "gp" }), 37500)
  assert.equal(sellFor({ sellRate: 0.5 }, 101), 50)
})

test("markets from RealmScreen are cleaned; owned items found by our flag, then by name", () => {
  const s = normalizeMarkets({ markets: [{ id: "a", rows: [{ itemId: "i1", bronze: -5, stock: 2 }, { name: "no id" }] }, null], open: "a" })
  assert.equal(s.markets.length, 1); assert.equal(s.markets[0].rows.length, 1); assert.equal(s.markets[0].rows[0].bronze, 0); assert.equal(s.open, "a")
  const row = { itemId: "i1", name: "Rope" }
  assert.equal(ownedFor([{ name: "Rope", id: "x" }, { name: "Cord", flags: { "pendant-bridge": { defId: "i1" } }, id: "y" }], row).id, "y")
  assert.equal(ownedFor([{ name: "Rope", id: "x" }], row).id, "x")
  assert.equal(stacks("consumable"), true); assert.equal(stacks("weapon"), false)
})

import { generalRows, filterRows, GENERAL_SELL_RATE } from "../scripts/market-model.js"
test("General market: the library's mundane, priced items, by name; search + category", () => {
  const lib = [
    { id: "a", name: "Rope, Hempen", type: "loot", img: "r.webp", system: { price: { value: 1, denomination: "gp" } }, flags: { "pendant-bridge": { category: "gear" } } },
    { id: "b", name: "Longsword", type: "weapon", system: { type: { value: "martialM" }, price: { value: 15, denomination: "gp" } }, flags: { "pendant-bridge": { category: "weapons" } } },
    { id: "c", name: "Flame Tongue", type: "weapon", system: { rarity: "rare", price: { value: 5000, denomination: "gp" } } },
    { id: "d", name: "Free Pebble", type: "loot", system: { price: { value: 0, denomination: "gp" } } },
    { id: "e", name: "Hooves", type: "weapon", system: { type: { value: "natural" }, price: { value: 1, denomination: "gp" } } },
    { id: "f", name: "Fireball", type: "spell", system: { price: { value: 1, denomination: "gp" } } },
  ]
  const rows = generalRows(lib)
  assert.deepEqual(rows.map(r => r.itemId), ["b", "a"])
  assert.equal(rows[0].bronze, 15 * 2500)
  assert.equal(rows[1].catLabel, "Adventuring Gear")
  assert.equal(rows[0].stock, null)
  assert.deepEqual(filterRows(rows, "rope").map(r => r.itemId), ["a"])
  assert.deepEqual(filterRows(rows, "", "weapons").map(r => r.itemId), ["b"])
  assert.deepEqual(filterRows(rows, "long sw").map(r => r.itemId), ["b"])
  assert.equal(GENERAL_SELL_RATE, 0.5)
})

import { sellBronze } from "../scripts/market-model.js"
test("General market sell price: the item's own sell flag, else half", () => {
  const g = { sellRate: 0.5 }
  assert.equal(sellBronze(g, 2500), 1250)
  assert.equal(sellBronze(g, 2500, { value: 7 }), 7 * 2500)
  assert.equal(sellBronze(g, 2500, { value: 3, denomination: "sp" }), 300)
})

test("local market rows: the region's own sell price wins over the market's rate", () => {
  const m = normalizeMarkets({ markets: [{ id: "m1", sellRate: 0.5, rows: [{ itemId: "a", bronze: 1000, sell: 700, used: 300 }, { itemId: "b", bronze: 1000, sell: null }] }] }).markets[0]
  assert.equal(m.rows[0].sell, 700); assert.equal(m.rows[0].used, 300); assert.equal(m.rows[1].sell, null)
  assert.equal(sellFor(m, 1000, m.rows[0].sell), 700)
  assert.equal(sellFor(m, 1000, m.rows[1].sell), 500)
})

test("regional prices: the row in force, the choices, and when to ask", async () => {
  const { regionRow, priceChoices, pickChoice, normalizeRegions } = await import("../scripts/market-model.js")
  const prices = [
    { area: "m|central", day: 100, bronze: 45000, sell: 30000, used: 17500 },
    { area: "m|central", day: null, bronze: 40000 },
    { area: "m|south", day: 500, bronze: 50000 },
  ]
  assert.deepEqual(regionRow(prices, "m|central", 50), { bronze: 40000, sell: null, used: null })
  assert.deepEqual(regionRow(prices, "m|central", 200), { bronze: 45000, sell: 30000, used: 17500 })
  assert.equal(regionRow(prices, "m|south", 200), null)
  const regions = normalizeRegions([{ ref: "m|central", name: "Central" }, { ref: "m|south", name: "South" }, { ref: "bad", name: "x" }])
  const ch = priceChoices(prices, 37500, regions, 200)
  assert.deepEqual(ch.map(c => [c.name, c.bronze]), [["List price", 37500], ["Central", 45000]])
  assert.equal(pickChoice(ch, ""), null)                       // two prices, no region → ask
  assert.equal(pickChoice(ch, "m|central").bronze, 45000)
  assert.equal(pickChoice(ch, "m|south").bronze, 37500)        // a region without its own price → list price
  assert.equal(pickChoice(priceChoices([], 100, regions, 200), "").bronze, 100)   // one price → no question
})

import { moneyCoins } from "../scripts/market-model.js"
test("moneyCoins: biggest first, only the coins used", () => {
  assert.deepEqual(moneyCoins(2500 * 18 + 400 + 7), [{ key: "gp", n: 18 }, { key: "sp", n: 4 }, { key: "cp", n: 7 }])
  assert.deepEqual(moneyCoins(1500), [{ key: "sp", n: 15 }])
  assert.deepEqual(moneyCoins(0), [])
})

test("regions carry their outline (only clean path text) into the price choices", async () => {
  const { normalizeRegions, priceChoices, moneyShort } = await import("../scripts/market-model.js")
  const regs = normalizeRegions([{ ref: "m|c", name: "Central", path: "M10 10L90 10L50 90Z" }, { ref: "m|x", name: "Bad", path: "<script>" }])
  assert.equal(regs[0].path, "M10 10L90 10L50 90Z")
  assert.equal(regs[1].path, "")
  const ch = priceChoices([{ area: "m|c", day: 5, bronze: 45000 }], 37500, regs, 10)
  assert.equal(ch[1].path, "M10 10L90 10L50 90Z")
  assert.equal(moneyShort(2500 + 400), "1g 4s")
})

test("only real items sell: no Unarmed Strike, natural weapons or worthless things", async () => {
  const { sellable } = await import("../scripts/market-model.js")
  const price = { value: 15, denomination: "gp" }
  assert.equal(sellable({ type: "weapon", name: "Longsword", system: { type: { value: "martialM" }, price } }), true)
  assert.equal(sellable({ type: "weapon", name: "Unarmed Strike", system: { type: { value: "simpleM" }, price: { value: 0 } } }), false)
  assert.equal(sellable({ type: "weapon", name: "Unarmed Strike", system: { identifier: "unarmed-strike", price } }), false)
  assert.equal(sellable({ type: "weapon", name: "Bite", system: { type: { value: "natural" }, price } }), false)
  assert.equal(sellable({ type: "loot", name: "Pebble", system: { price: { value: 0, denomination: "gp" } } }), false)
  assert.equal(sellable({ type: "feat", name: "Second Wind", system: { price } }), false)
})
