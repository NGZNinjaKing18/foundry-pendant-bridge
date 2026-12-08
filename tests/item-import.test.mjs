// scripts/item-import-model.js — which dnd5e items come in, and where they go.
import { test } from "node:test"
import assert from "node:assert/strict"
import { isMundane, categoryFor, pickOne, isModernPack, isGearPack } from "../scripts/item-import-model.js"

test("only physical, non-magical items", () => {
  assert.equal(isMundane({ type: "weapon", system: { properties: ["ver"], rarity: "" } }), true)
  assert.equal(isMundane({ type: "weapon", system: { properties: new Set(["mgc"]) } }), false)
  assert.equal(isMundane({ type: "consumable", system: { rarity: "common" } }), false)
  assert.equal(isMundane({ type: "equipment", system: { attunement: "required" } }), false)
  assert.equal(isMundane({ type: "spell", system: {} }), false)
  assert.equal(isMundane({ type: "weapon", system: { type: { value: "natural" } } }), false)
})

test("categories match RealmScreen's", () => {
  assert.equal(categoryFor({ type: "equipment", system: { type: { value: "heavy" } } }), "armor")
  assert.equal(categoryFor({ type: "equipment", system: { type: { value: "clothing" } } }), "clothing")
  assert.equal(categoryFor({ type: "equipment", system: { type: { value: "trinket" } } }), "gear")
  assert.equal(categoryFor({ type: "loot", system: { type: { value: "gem" } } }), "valuables")
  assert.equal(categoryFor({ type: "container", system: {} }), "containers")
})

test("the same item from both rule sets comes in once — the world's set wins", () => {
  const c = [{ name: "Longsword", type: "weapon", uuid: "old", modern: false }, { name: "longsword", type: "weapon", uuid: "new", modern: true }, { name: "Rope", type: "loot", uuid: "r", modern: false }]
  assert.deepEqual(pickOne(c, true).map(x => x.uuid).sort(), ["new", "r"])
  assert.deepEqual(pickOne(c, false).map(x => x.uuid).sort(), ["old", "r"])
  assert.equal(isModernPack({ id: "dnd5e.equipment24" }), true)
  assert.equal(isModernPack({ id: "dnd5e.items", label: "Items (SRD)" }), false)
  assert.deepEqual(["dnd5e.items", "dnd5e.tradegoods", "dnd5e.equipment24", "dnd5e.monsterfeatures", "dnd5e.spells24", "dnd5e.classfeatures", "dnd5e.origins24"].filter(id => isGearPack({ id })), ["dnd5e.items", "dnd5e.tradegoods", "dnd5e.equipment24"])
})
