// The player-site snapshot converter (scripts/site-sync-model.js): dnd5e actor + Anti-Hammer layout → site shapes.
import { test } from "node:test"
import assert from "node:assert/strict"
import { sheetFrom, invFrom, coinsToBronze } from "../scripts/site-sync-model.js"

const system = {
  abilities: { str: { value: 8, proficient: 0, save: { value: -1 } }, dex: { value: 14 }, con: { value: 14, proficient: 1, save: { value: 5 } }, int: { value: 12 }, wis: { value: 10 }, cha: { value: 18, proficient: 1 } },
  skills: { arc: { value: 1, ability: "int", total: 4 }, per: { value: 2, ability: "cha", total: 10 }, ath: { value: 0, ability: "str" } },
  attributes: { prof: 3, ac: { value: 16 }, hp: { value: 30, max: 44, temp: 2 }, movement: { walk: 30, units: "ft" }, death: { success: 1, failure: 0 } },
  spells: { spell1: { value: 3, max: 4 }, spell2: { value: 3, max: 3 }, spell5: { value: 0, max: 0 }, pact: { value: 1, max: 2, level: 3 } },
  currency: { gp: 16, sp: 3, cp: 7 },
}
const items = [
  { name: "Sorcerer", type: "class", system: { levels: 7, hd: { denomination: "d6", spent: 2 } } },
  { name: "Font of Magic", type: "feat", system: { uses: { max: 7, spent: 2 } } },
  { name: "Royal Bearing", type: "feat", system: {} },
]

test("sheet: classes, hit dice, saves, skills, slots, features", () => {
  const s = sheetFrom({ system, items, statuses: new Set(["prone"]) })
  assert.equal(s.cls, "Sorcerer 7"); assert.equal(s.level, 7); assert.equal(s.hitDice, "7d6"); assert.equal(s.hdLeft, 5)
  assert.deepEqual(s.ab, { str: 8, dex: 14, con: 14, int: 12, wis: 10, cha: 18 })
  assert.deepEqual(s.saves, ["con", "cha"]); assert.equal(s.saveTot.con, 5)
  assert.deepEqual(s.skills[0], ["Arcana", "int", 1, 4]); assert.deepEqual(s.skills.find(r => r[0] === "Athletics"), ["Athletics", "str", 0])
  assert.deepEqual(s.slots, [[1, 4, 3], [2, 3, 3], ["pact 3", 2, 1]])
  assert.deepEqual(s.features, [["Font of Magic", "5/7"], ["Royal Bearing", ""]])
  assert.deepEqual(s.hp, { value: 30, max: 44, temp: 2 }); assert.equal(s.speed, "30 ft"); assert.deepEqual(s.conditions, ["prone"]); assert.deepEqual(s.death, [1, 0])
})

test("Albuna coins: 100 bronze a silver, 25 silver a gold", () => {
  assert.equal(coinsToBronze({ gp: 16, sp: 3, cp: 7 }), 16 * 2500 + 307)
  assert.equal(coinsToBronze({ gp: -4, sp: "x" }), 0)
})

test("inventory: worn → body spot, packed → its bag, the rest loose; storage counted", () => {
  const inv = invFrom({
    items: [{ id: "pack", name: "Backpack", type: "container", img: "a.webp", qty: 1, spaces: 1 }, { id: "sword", name: "Longsword", type: "weapon", qty: 1, spaces: 3 },
      { id: "rope", name: "Rope", type: "loot", qty: 1, spaces: 2 }, { id: "gem", name: "Gem", type: "loot", qty: 3, spaces: 1 }, { id: "x", name: "Lantern", type: "loot", qty: 1, spaces: 1 }],
    metaById: { pack: { carryType: "Container" }, sword: { carryType: "Weapon" }, rope: { carryType: "Cargo" } },
    worn: { sword: "LHand" }, back: ["pack"],
    bins: [{ binId: "it:pack", label: "Backpack", kind: "container", cap: 16, zone: "bag" }, { binId: "str", label: "Raw strength", kind: "str", cap: 2, zone: "bag" },
      { binId: "world:c1", label: "Chest", kind: "world", cap: 24, zone: "storage", location: "Pindle" }],
    placed: new Map([["rope", { bin: "it:pack" }], ["gem", { bin: "world:c1" }], ["x", { bin: "it:pack", of: true }]]),
    units: [{ uid: "rope", itemId: "rope" }, { uid: "gem", itemId: "gem" }, { uid: "x", itemId: "x" }],
    raw: { sword: { system: { weight: { value: 3 }, price: { value: 15, denomination: "gp" }, properties: ["ver"] } } },
    currency: { gp: 1 }, cap: 150,
  })
  const by = Object.fromEntries(inv.items.map(i => [i.id, i]))
  assert.equal(inv.bronze, 2500); assert.equal(inv.cap, 150)
  assert.deepEqual(inv.bags.map(b => [b.id, b.on, b.spaces, !!b.always]), [["it:pack", "back", 16, false], ["str", "", 2, true]])
  assert.deepEqual(inv.storage, [{ name: "Chest at Pindle", n: 1 }])
  assert.equal(by.sword.at, "slot:main"); assert.equal(by.sword.bronze, 37500); assert.equal(by.sword.lb, 3); assert.equal(by.sword.kind, "weapon"); assert.deepEqual(by.sword.props, ["ver"])
  assert.equal(by.pack.at, "slot:back"); assert.equal(by.pack.bag, "it:pack")
  assert.equal(by.rope.at, "bag:it:pack"); assert.equal(by.rope.kind, "bag")
  assert.equal(by.gem.at, "stored", "in a chest, not carried"); assert.equal(by.x.at, "", "didn't fit: carried loose")
})
