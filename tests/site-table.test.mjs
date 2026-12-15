// The site at the table (2026-12-14): HP changes and rolls made on albuna.net.
import { test } from "node:test"
import assert from "node:assert/strict"
import { hpAfter, rollJson, rollIsFresh, ROLL_FRESH_MS } from "../scripts/site-sync-model.js"

test("damage takes temp HP first, never below 0", () => {
  assert.deepEqual(hpAfter({ value: 20, max: 30, temp: 5 }, -3), { value: 20, temp: 2 })
  assert.deepEqual(hpAfter({ value: 20, max: 30, temp: 5 }, -8), { value: 17, temp: 0 })
  assert.deepEqual(hpAfter({ value: 4, max: 30, temp: 0 }, -10), { value: 0, temp: 0 })
})
test("healing stops at max and leaves temp alone", () => {
  assert.deepEqual(hpAfter({ value: 25, max: 30, temp: 3 }, 10), { value: 30, temp: 3 })
  assert.deepEqual(hpAfter({ value: 25, max: 30 }, 0), { value: 25, temp: 0 })
})
test("roll JSON carries the server's die", () => {
  const r = rollJson({ d: 17, mod: -2 })
  assert.equal(r.formula, "1d20 - 2"); assert.equal(r.total, 15)
  assert.equal(r.terms[0].results[0].result, 17); assert.equal(r.terms[1].operator, "-"); assert.equal(r.terms[2].number, 2)
  const z = rollJson({ d: 99, mod: 0 })
  assert.equal(z.formula, "1d20"); assert.equal(z.total, 20); assert.equal(z.terms.length, 1)
})
test("stale rolls are not posted", () => {
  assert.equal(rollIsFresh({ at: 1000 }, 1000 + ROLL_FRESH_MS), true)
  assert.equal(rollIsFresh({ at: 1000 }, 1001 + ROLL_FRESH_MS), false)
})

import { hpMax, sheetFrom } from "../scripts/site-sync-model.js"
test("max HP is the sheet's: prepared max plus temporary max", () => {
  assert.equal(hpMax({ max: 30, tempmax: 5 }), 35)
  assert.equal(hpMax({ max: 30, tempmax: -4, effectiveMax: 26 }), 26)
  assert.equal(hpMax({}), 0)
  const s = sheetFrom({ system: { attributes: { hp: { value: 12, max: 20, temp: 3, tempmax: 2 }, ac: { value: 17 } } } })
  assert.deepEqual(s.hp, { value: 12, max: 22, temp: 3 }); assert.equal(s.ac, 17)
})
