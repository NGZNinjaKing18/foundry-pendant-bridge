import test from "node:test"
import assert from "node:assert/strict"
import { bagKindFor, bagSpec, bagCap, libraryIdOf, libraryDefOf, carryOverride, spacesOverride } from "../scripts/ah-carry-model.js"

test("names say what kind of bag a container is", () => {
  assert.equal(bagKindFor("Pouch").id, "pouch")
  assert.equal(bagKindFor("Large Belt Pouch").id, "bigPouch")
  assert.equal(bagKindFor("Quiver").id, "quiver")
  assert.equal(bagKindFor("Case, Crossbow Bolt").id, "quiver")
  assert.equal(bagKindFor("Case, Map or Scroll").id, "scrollCase")
  assert.equal(bagKindFor("Coin Purse").id, "purse")
  assert.equal(bagKindFor("Backpack"), null)
  assert.equal(bagKindFor("Chest"), null)
  assert.equal(bagKindFor("Sack").class, "Chest")
  assert.equal(bagKindFor("Backpack"), null)
})

test("a plain pack keeps the world's spaces per bag", () => {
  const s = bagSpec("Backpack", null)
  assert.equal(s.class, "Pack"); assert.equal(s.cap, null); assert.equal(s.types, null); assert.equal(s.slots, null)
  assert.equal(bagCap(s, 20), 20)
  assert.equal(bagCap(s, 0), 0)
})

test("a quiver is small, takes ammo, and can hang at the hip", () => {
  const s = bagSpec("Quiver", null)
  assert.deepEqual([s.class, s.cap, s.types], ["Quiver", 4, ["ammo"]])
  assert.ok(s.slots.includes("Back") && s.slots.includes("Left Hip"))
  assert.equal(bagCap(s, 20), 4)
  assert.equal(bagCap(s, 0), 0, "bags turned off stay off")
})

test("the item's own setting beats its name", () => {
  const s = bagSpec("Pouch", { cap: 9, class: "Pack" })
  assert.deepEqual([s.class, s.cap, s.types], ["Pack", 9, null])
  const t = bagSpec("Odd Tube", { class: "ScrollCase", types: ["scroll", "nonsense"] })
  assert.deepEqual([t.class, t.cap, t.types, t.takes], ["ScrollCase", null, ["scroll"], "scrolls & papers"])
  assert.equal(bagSpec("Pouch", { cap: "" }).cap, 2, "an empty number falls back to the name")
})

test("library link: defId flag, else a world-item source", () => {
  assert.equal(libraryIdOf({ flags: { "pendant-bridge": { defId: "abc" } } }), "abc")
  assert.equal(libraryIdOf({ _stats: { compendiumSource: "Item.q1W2" } }), "q1W2")
  assert.equal(libraryIdOf({ _stats: { compendiumSource: "Compendium.dnd5e.items.Item.x" } }), null)
  const lib = { id: "abc" }
  assert.equal(libraryDefOf({ parent: {}, flags: { "pendant-bridge": { defId: "abc" } } }, () => lib), lib)
  assert.equal(libraryDefOf({ flags: { "pendant-bridge": { defId: "abc" } } }, () => lib), null, "world items have no definition above them")
})

test("carry settings: library under, the item's own over", () => {
  const def = { flags: { "pendant-bridge": { meta: { size: "Large", equipSlots: ["Back"] }, spaces: 4 } } }
  const own = { flags: { "pendant-bridge": { meta: { size: "Small" } } } }
  assert.deepEqual(carryOverride(own, def), { size: "Small", equipSlots: ["Back"] })
  assert.equal(carryOverride({}, null), null)
  assert.equal(spacesOverride(own, def), 4)
  assert.equal(spacesOverride({ flags: { "pendant-bridge": { spaces: 0 } } }, def), 0)
  assert.equal(spacesOverride({}, null), null)
})

import { shortName, hexLabel } from "../scripts/ah-carry-model.js"
test("names on shapes: short, two lines before cutting", () => {
  assert.equal(shortName("Rope, Hempen (50 feet)"), "Rope")
  assert.equal(shortName("Rations (1 day)"), "Rations")
  assert.equal(shortName("Lantern, Hooded"), "Lantern")
  const one = 38   // one hex wide
  assert.deepEqual(hexLabel("Dagger", one), { lines: ["Dagger"], small: false })
  assert.deepEqual(hexLabel("Longsword", one), { lines: ["Longsword"], small: true })
  assert.deepEqual(hexLabel("Potion of Healing", one), { lines: ["Potion", "Healing"], small: false })
  assert.deepEqual(hexLabel("Rations (1 day)", one), { lines: ["Rations"], small: false })
  assert.deepEqual(hexLabel("Thieves' Tools", one), { lines: ["Thieves'", "Tools"], small: true })
  assert.equal(hexLabel("Extraordinarily", one).lines[0].endsWith("…"), true)
  assert.deepEqual(hexLabel("Rope, Hempen (50 feet)", 76), { lines: ["Rope"], small: false })
})

import { itemForm, formShape } from "../scripts/ah-carry-model.js"
test("forms: swords are lines and never one hex", () => {
  assert.deepEqual(itemForm({ type: "weapon", name: "Longsword", props: new Set(["ver"]) }), { min: 2, style: "line" })
  assert.deepEqual(itemForm({ type: "weapon", name: "Greatsword", props: ["hvy", "two"] }), { min: 3, style: "line" })
  assert.equal(itemForm({ type: "weapon", name: "Dagger", props: ["lgt", "fin"] }).min, 1)
  assert.equal(itemForm({ type: "weapon", name: "Shortsword", props: ["lgt"] }).min, 1)
  assert.deepEqual(itemForm({ type: "loot", name: "Crowbar" }), { min: 1, style: "line" })
  assert.deepEqual(itemForm({ type: "loot", name: "Bedroll" }), { min: 0, style: "blob" })
  assert.deepEqual(formShape("line", 3), [[0, 0, 0], [1, -1, 0], [2, -2, 0]])
  assert.equal(formShape("blob", 3).length, 3)
  assert.equal(formShape("line", 6), null)
})

import { storageFor, typeTag, fitReason, lengthAllows, takesLabel } from "../scripts/ah-carry-model.js"
test("what goes in what: the whole table", () => {
  const C = { purse: { class: "Pocket", cap: 1 }, pouch: { class: "Pouch", cap: 2 }, holster: { class: "Pouch", cap: 2, types: ["tool"] },
    bandolier: { class: "Pouch", cap: 4, types: ["potion", "scroll", "ammo", "tool"] }, quiver: { class: "Quiver", cap: 4, types: ["ammo"] },
    scrollCase: { class: "ScrollCase", cap: 6, types: ["scroll"] }, backpack: { class: "Pack", cap: 20 }, sack: { class: "Chest", cap: 8 },
    chest: { class: "Chest", cap: 24 }, wagon: { class: "Vehicle", cap: 200 }, hold: { class: "Ship", cap: 500 }, rack: { class: "Rack", cap: 2 } }
  const I = (o, spaces = 1) => { const meta = { carryType: o.carryType, length: o.length || "Compact", storageTypes: storageFor({ length: "Compact", ...o }) }; return (c) => !fitReason(meta, typeTag(o), spaces, C[c]) }
  const goes = (fit, yes) => assert.deepEqual(Object.keys(C).filter(fit), yes)
  goes(I({ carryType: "Treasure", type: "loot", name: "Ruby" }), ["purse", "pouch", "backpack", "sack", "chest", "wagon", "hold"])
  goes(I({ carryType: "Consumable", type: "consumable", sub: "potion", name: "Potion of Healing", size: "Tiny" }), ["pouch", "bandolier", "backpack", "sack", "chest", "wagon", "hold"])
  goes(I({ carryType: "Consumable", type: "consumable", sub: "food", name: "Rations", size: "Tiny" }), ["pouch", "backpack", "sack", "chest", "wagon", "hold"])
  goes(I({ carryType: "Consumable", type: "consumable", sub: "ammo", name: "Arrows", size: "Tiny" }), ["pouch", "bandolier", "quiver", "backpack", "sack", "chest", "wagon", "hold"])
  goes(I({ carryType: "Miscellaneous", type: "loot", name: "Map of the coast", size: "Small" }), ["pouch", "bandolier", "scrollCase", "backpack", "sack", "chest", "wagon", "hold"])
  goes(I({ carryType: "Tool", type: "tool", name: "Thieves' Tools", size: "Small" }), ["pouch", "holster", "bandolier", "backpack", "sack", "chest", "wagon", "hold"])
  goes(I({ carryType: "Tool", type: "tool", name: "Smith's Tools", size: "Small" }, 2), ["backpack", "sack", "chest", "wagon", "hold"])
  goes(I({ carryType: "Weapon", type: "weapon", name: "Dagger" }), ["pouch", "backpack", "sack", "chest", "wagon", "hold", "rack"])
  goes(I({ carryType: "Weapon", type: "weapon", name: "Longsword" }, 2), ["backpack", "sack", "chest", "wagon", "hold", "rack"])
  goes(I({ carryType: "Weapon", type: "weapon", name: "Spear", length: "Long" }, 2), ["chest", "wagon", "hold", "rack"])
  goes(I({ carryType: "Weapon", type: "weapon", name: "Pike", length: "Oversized" }, 3), ["wagon", "hold", "rack"])
  goes(I({ carryType: "Miscellaneous", type: "loot", name: "Pole (10-foot)", length: "Long", size: "Small" }, 2), ["chest", "wagon", "hold", "rack"])
  goes(I({ carryType: "Armor", type: "equipment", name: "Chain Shirt" }, 4), ["sack", "chest", "wagon", "hold"])
  goes(I({ carryType: "Clothing", type: "equipment", name: "Fine Clothes" }, 2), ["backpack", "sack", "chest", "wagon", "hold"])
  goes(I({ carryType: "Miscellaneous", type: "equipment", name: "Boots of Striding", slots: ["Feet"], size: "Small" }), ["backpack", "sack", "chest", "wagon", "hold"])
  goes(I({ carryType: "Miscellaneous", type: "equipment", name: "Ring of Protection", slots: ["Left Ring", "Right Ring"], size: "Tiny" }), ["purse", "pouch", "backpack", "sack", "chest", "wagon", "hold"])
  goes(I({ carryType: "Container", type: "container", name: "Backpack" }), ["sack", "chest", "wagon", "hold"])
  goes(I({ carryType: "Cargo", type: "loot", name: "Anvil" }, 10), ["sack", "chest", "wagon", "hold"])   // by kind; a 10-space anvil then fails on room in an 8-space sack
  assert.equal(lengthAllows("Long", "Pack"), false)
  assert.equal(takesLabel({ class: "Rack" }), "weapons & long things")
  assert.equal(fitReason({ carryType: "Armor", length: "Compact", storageTypes: ["Chest"] }, "general", 4, C.backpack), "armour is worn, or kept in a chest or wagon")
  assert.equal(fitReason({ carryType: "Weapon", length: "Long", storageTypes: ["Chest", "Rack"] }, "general", 2, C.sack), "too long for this")
})

import { setStoreRules, storeRules, groupOf } from "../scripts/ah-carry-model.js"
test("the GM's table replaces the built-in one, row by row", () => {
  assert.equal(groupOf({ carryType: "Armor" }), "armor")
  assert.equal(groupOf({ carryType: "Miscellaneous", type: "equipment", slots: ["Feet"] }), "wearable")
  assert.deepEqual(storageFor({ carryType: "Armor", length: "Compact" }), ["Chest", "Vehicle", "Ship"])
  setStoreRules({ goes: { armor: ["Pack", "Chest", "Bogus"] }, long: ["Pack", "Rack"], longChestMin: 8 })
  try {
    assert.deepEqual(storageFor({ carryType: "Armor", length: "Compact" }), ["Pack", "Chest"])
    assert.deepEqual(storageFor({ carryType: "Weapon", name: "Spear", length: "Long" }), ["Pack", "Rack"])
    assert.equal(storeRules().longChestMin, 8)
    assert.deepEqual(storeRules().goes.weapon, ["Pack", "Chest", "Vehicle", "Ship", "Rack"])   // untouched rows keep the default
  } finally { setStoreRules(null) }
  assert.equal(lengthAllows("Long", "Pack"), false)
})
