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
