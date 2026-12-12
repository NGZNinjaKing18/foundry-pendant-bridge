// scripts/ration-guard-model.js — a D&D Beyond import only tops up; never removes or changes.
import { test } from "node:test"
import assert from "node:assert/strict"
import { snapshotSheet, hasStuff, planRestore, isReimport } from "../scripts/ration-guard-model.js"

const it = (id, name, quantity, extra = {}) => ({ id, name, type: extra.type || "consumable", system: { quantity, ...(extra.system || {}) }, flags: extra.flags || {} })
const sheet = (items, currency = { gp: 0 }) => ({ items, system: { currency } })

test("snapshot keeps physical items and coins; feats and spells are the import's", () => {
  const s = snapshotSheet(sheet([it("r", "Rations", 4), it("f", "Sneak Attack", 1, { type: "feat" })], { gp: 7 }))
  assert.deepEqual(s.items.map(x => x.id), ["r"])
  assert.deepEqual(s.coins, { gp: 7 })
  assert.equal(hasStuff(s), true)
  assert.equal(hasStuff(snapshotSheet(sheet([]))), false)
})

test("import removed, added, changed and re-priced → all put back", () => {
  const before = snapshotSheet(sheet([
    it("bag", "Backpack", 1, { type: "container" }),
    it("r", "Rations", 2, { system: { container: "bag" } }),
    it("sw", "Longsword", 1, { type: "weapon", system: { equipped: true } }),
  ], { gp: 50, sp: 3 }))
  const after = sheet([
    it("new", "Rope", 1),
    it("sw", "Longsword", 1, { type: "weapon", system: { equipped: false } }),
    it("f", "Sneak Attack", 1, { type: "feat" }),
  ], { gp: 1, sp: 0 })
  const p = planRestore(before, after)
  assert.deepEqual(p.deletes, [])                           // Rope is new → it stays
  assert.deepEqual(p.creates.map(c => c._id), ["bag", "r"])
  assert.equal(p.creates[1].system.container, "bag")        // its bag comes back with it
  assert.equal(p.updates[0].system.equipped, true)
  assert.deepEqual(p.coins, { gp: 50, sp: 3 })
})

const sword = (id, n = 1, extra = {}) => it(id, "Shortsword", n, { type: "weapon", flags: { ddbimporter: {} }, ...extra })
const own = (id, n = 1) => it(id, "Shortsword", n, { type: "weapon" })

test("swords are topped up to D&D Beyond's count, never duplicated or lowered", () => {
  const before = snapshotSheet(sheet([own("a"), own("b")]))
  const run = (news) => planRestore(before, sheet(news))     // the import replaced the old two
  const same = run([sword("x"), sword("y")])
  assert.deepEqual([same.deletes, same.added, same.creates.length], [["x", "y"], [], 2])
  const more = run([sword("x"), sword("y"), sword("z")])
  assert.deepEqual([more.deletes, more.added], [["y", "z"], [{ name: "Shortsword", qty: 1 }]])
  const fewer = run([sword("x")])
  assert.deepEqual([fewer.deletes, fewer.creates.length, fewer.added], [["x"], 2, []])
  const stack = run([sword("s", 3)])                         // one stack of 3 → cut to 1
  assert.deepEqual([stack.deletes, stack.adjust], [[], [{ _id: "s", "system.quantity": 1 }]])
})

test("a stack raised in place goes to the new total; items put back aren't counted twice", () => {
  const before = snapshotSheet(sheet([sword("a", 2)]))
  const p = planRestore(before, sheet([sword("a", 3)]))
  assert.deepEqual(p.adjust, [{ _id: "a", "system.quantity": 3 }])
  const split = planRestore(before, sheet([sword("a", 2), sword("n", 2)]), { restored: new Set(["a"]) })
  assert.deepEqual([split.deletes, split.added], [["n"], []])
})

test("a used-up item stays used up; only an increase on Beyond adds", () => {
  const potion = (id, n) => it(id, "Potion of Healing", n, { flags: { ddbimporter: {} } })
  const run = (have, beyond, last) => planRestore(snapshotSheet(sheet(have ? [potion("a", have)] : [it("r", "Rope", 1)])), sheet([potion("n", beyond)]), { last })
  const had2 = [["potion of healing", 2]]
  assert.deepEqual(run(1, 2, had2).added, [])                          // drank one, Beyond unchanged
  assert.deepEqual(run(0, 2, had2).deletes, ["n"])                     // drank both
  assert.deepEqual(run(1, 3, had2).added, [{ name: "Potion of Healing", qty: 1 }])   // bought one
  assert.deepEqual(run(3, 3, had2).added, [])                          // already added by hand
  assert.deepEqual(run(0, 2, []).added.length, 1)                      // never on Beyond before
  assert.deepEqual(run(1, 2, null).added.length, 1)                    // first import: no memory yet
  assert.deepEqual(run(1, 3, had2).counts, [["potion of healing", 3]])
})

test("rations are never topped up", () => {
  const before = snapshotSheet(sheet([it("r", "Rations", 2)]))
  const p = planRestore(before, sheet([it("n", "Rations", 10)]), { isRation: (x) => x.name === "Rations" })
  assert.deepEqual([p.deletes, p.added, p.creates.length], [["n"], [], 1])
})

test("an extra item inside a duplicate bag moves to the sheet's own bag", () => {
  const bag = (id) => it(id, "Backpack", 1, { type: "container" })
  const before = snapshotSheet(sheet([bag("old")]))
  const p = planRestore(before, sheet([bag("new"), it("t", "Torch", 1, { system: { container: "new" } })]))
  assert.deepEqual([p.deletes, p.adjust], [["new"], [{ _id: "t", "system.container": "old" }]])
})

test("nothing changed → nothing to do", () => {
  const a = sheet([it("r", "Rations", 3)], { gp: 2 })
  assert.equal(planRestore(snapshotSheet(a), a).changed, false)
})

test("an import is told from ordinary play", () => {
  const c = (n, ddb = true) => Array.from({ length: n }, (_, i) => ({ id: `i${n}${i}`, ddb }))
  const win = (o) => ({ creates: [], deletes: [], updates: [], ...o })
  assert.equal(isReimport(win({ actorDdb: true, creates: c(1) })), true)
  assert.equal(isReimport(win({ actorDdb: true, coins: true })), true)
  assert.equal(isReimport(win({ deletes: c(4), creates: c(5) })), true)      // replace
  assert.equal(isReimport(win({ deletes: c(2) }), { flagged: true }), true)  // import split in two
  assert.equal(isReimport(win({ creates: c(9) })), false)                    // a dropped pack
  assert.equal(isReimport(win({ updates: c(9) })), false)                    // a long rest
  assert.equal(isReimport(win({ coins: true })), false)
})
