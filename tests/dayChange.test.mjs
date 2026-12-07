// scripts/day-change.js — the pure parts (which moves show a new day, which days flip past, their words).
import test from "node:test"
import assert from "node:assert/strict"

globalThis.Hooks = { on() {}, once() {}, callAll() {} }
const { dayOf, daysPassed, flipDays, flipBeat, labelOf, passedWords, skyFill, lightOf, dialAngle, phaseOn, phaseAt, litOf, dayFrac, DAY_SOUNDS } = await import("../scripts/day-change.js")

const clk = (day, hour = 0, campaignId = "c1", hpd = 24) => ({ campaignId, hoursPerDay: hpd, worldTime: (day * hpd + hour) * 3600 })

test("dayOf: whole days of the calendar's own length", () => {
  assert.equal(dayOf(clk(100, 23)), 100)
  assert.equal(dayOf(clk(100, 0)), 100)
  assert.equal(dayOf(clk(5, 3, "c1", 30)), 5)
  assert.equal(dayOf({}), null)
})

test("daysPassed: forward only, same campaign, midnight crossings count", () => {
  assert.equal(daysPassed(clk(10, 21), clk(11, 6)), 1)
  assert.equal(daysPassed(clk(10, 23), clk(11, 0)), 1)      // an hour step over midnight
  assert.equal(daysPassed(clk(10, 6), clk(10, 22)), 0)      // same day
  assert.equal(daysPassed(clk(10, 6), clk(9, 6)), 0)        // backwards
  assert.equal(daysPassed(clk(10), clk(16)), 6)
  assert.equal(daysPassed(clk(10, 0, "c1"), clk(20, 0, "c2")), 0)  // another campaign's date
  assert.equal(daysPassed(null, clk(10)), 0)                // first clock after loading
})

test("flipDays: every day up to the cap, then a spread that always ends on today", () => {
  assert.deepEqual(flipDays(20, 1), [20])
  assert.deepEqual(flipDays(20, 3), [18, 19, 20])
  const many = flipDays(500, 40)
  assert.equal(many.length, 12)
  assert.equal(many.at(-1), 500)
  assert.equal(many[0], 461)
  assert.ok(many.every((k, i) => i === 0 || k > many[i - 1]))
})

test("flipBeat: shorter the more days, within bounds", () => {
  assert.equal(flipBeat(1), 0.75)
  assert.ok(flipBeat(12) >= 0.18 && flipBeat(12) < flipBeat(3))
})

test("labelOf: the calendar's words for a day", () => {
  const cal = { dayNames: ["Sunsday", "Moonsday"], months: [
    { k0: 0, len: 30, name: "MistMorn", year: 98, yl: "Year 98 · Age of Ash", wd: "01".repeat(15) },
    { k0: 30, len: 2, name: "Lanternfeast", year: 98, festival: true, wd: "01" },
    { k0: 32, len: 30, name: "Bloomtide", year: 98, fest: { 4: "Greenday" }, wd: "0".repeat(30) },
  ] }
  assert.deepEqual(labelOf(cal, 12), { wd: "Sunsday", day: "13th of MistMorn", year: "Year 98 · Age of Ash" })
  assert.equal(labelOf(cal, 0).day, "1st of MistMorn")
  assert.equal(labelOf(cal, 31).day, "Lanternfeast 2")
  assert.equal(labelOf(cal, 36).day, "Greenday")
  assert.equal(labelOf(cal, 37).day, "5th of Bloomtide")   // the festival day isn't numbered
  assert.equal(labelOf(cal, 999), null)
  assert.equal(labelOf(null, 1), null)
})

test("passedWords", () => {
  assert.equal(passedWords(1), "")
  assert.equal(passedWords(6), "6 days passed")
  assert.equal(passedWords(7), "A week passed")
})

test("lightOf: the hour the day lands on", () => {
  const at = (h) => ({ sun: { angle: 2 * Math.PI * (h / 24 - 0.5) } })
  assert.equal(lightOf(at(6)), "dawn")
  assert.equal(lightOf(at(12)), "day")
  assert.equal(lightOf(at(18)), "dusk")
  assert.equal(lightOf(at(0)), "night")
  assert.equal(lightOf({}), "night")
})

test("skyFill: night under the horizon, day overhead", () => {
  assert.equal(skyFill(180), "rgb(21,26,48)")
  assert.equal(skyFill(0), "rgb(47,74,110)")
  assert.notEqual(skyFill(90), skyFill(0))
})

test("dialAngle: RealmScreen's dial — overhead at midday, horizon at sunrise and sunset", () => {
  const L = { rise: 0.25, set: 0.75 }
  assert.ok(Math.abs(dialAngle(0.5, L)) < 1e-9)
  assert.ok(Math.abs(dialAngle(0.25, L) + Math.PI / 2) < 1e-9)
  assert.ok(Math.abs(dialAngle(0.75, L) - Math.PI / 2) < 1e-9)
  assert.ok(Math.abs(dialAngle(0, L) - Math.PI) < 1e-9)
})

test("phaseOn: RealmScreen's moon rule — whole days of the moon's own cycle", () => {
  const m = { cycle: 10, phase0: 0.2 }
  assert.equal(phaseOn(m, 0, 0), 0.2)
  assert.equal(phaseOn(m, 3, 3), 0.5)
  assert.equal(phaseOn(m, 3.9, 3.9), 0.5)          // an hour fraction doesn't move it
  assert.equal(phaseOn(m, 8, 8), 0)
  assert.ok(Math.abs(phaseOn({ phase: 0.5 }, 9, 10) - (0.5 - 1 / 28)) < 1e-9)   // older RealmScreen: no cycle sent
})

test("dayFrac + DAY_SOUNDS", () => {
  assert.equal(dayFrac({ hoursPerDay: 24, worldTime: (5 * 24 + 6) * 3600 }), 0.25)
  assert.deepEqual(DAY_SOUNDS, ["bells", "horn", "drum", "choir", "chimes", "none"])
})

test("phaseAt: smooth through the hours, exactly the whole-day phase at the hour the card lands on", () => {
  const m = { cycle: 10, phase0: 0.2 }, fEnd = 0.25
  for (const k of [0, 3, 7, 12]) assert.ok(Math.abs(phaseAt(m, k + fEnd, 12, fEnd) - phaseOn(m, k, 12)) < 1e-9)
  const a = phaseAt(m, 5.999, 12, fEnd), b = phaseAt(m, 6.001, 12, fEnd)
  assert.ok(Math.abs(b - a) < 0.001)                 // no jump at midnight
})

test("litOf: new dark, full lit, quarters half", () => {
  assert.equal(litOf(0), 0)
  assert.equal(litOf(0.5), 1)
  assert.ok(Math.abs(litOf(0.25) - 0.5) < 1e-9)
})
