// scripts/movement.js — the GM's Movement mode: what the list shows and how the calendar shades its days.
import { test } from "node:test"
import assert from "node:assert/strict"

globalThis.setInterval = () => 0
globalThis.clearInterval = () => {}
const hooks = {}
globalThis.Hooks = { on(n, f) { (hooks[n] ||= []).push(f) }, once(n, f) { (hooks[n] ||= []).push(f) }, callAll() {}, call() {} }
globalThis.game = {
  user: { id: "gm1", isGM: true, name: "GM" },
  users: { some: () => true, get: () => ({ active: true, isGM: true }), filter: () => [] },
  settings: { register() {}, get() { return false }, async set() {} },
  socket: { emit() {}, on() {} }, keybindings: { register() {} },
}
globalThis.ui = { notifications: { warn() {}, info() {} } }
globalThis.window = { addEventListener() {} }
globalThis.document = { body: { classList: { toggle() {}, add() {}, remove() {} } }, createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], appendChild() {}, setAttribute() {} }), getElementById: () => null, addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], head: { appendChild() {} } }
globalThis.foundry = {}
globalThis.CONFIG = { ui: {} }

const mv = await import("../scripts/movement.js")

const rows = [
  { key: "party|c1|a,b", name: "Death to Divinity", kind: "group", onMap: true, members: ["a", "b"] },
  { key: "npc|zara", name: "Zara Vélez", kind: "person", onMap: true, members: ["zara"] },
  ...Array.from({ length: 80 }, (_, i) => ({ key: "npc|p" + i, name: "Person " + i, kind: "person", onMap: false, members: ["p" + i] })),
]

test("the list: on the map first; people not on it are capped until a search narrows them", () => {
  const all = mv.shownRows(rows, "")
  assert.deepEqual(all.on.map(r => r.key), ["party|c1|a,b", "npc|zara"])
  assert.equal(all.off.length, 60); assert.equal(all.more, 20)
  const z = mv.shownRows(rows, "  VELEZ zara ")
  assert.deepEqual(z.on.map(r => r.key), ["npc|zara"]); assert.equal(z.off.length, 0)
  const p7 = mv.shownRows(rows, "person 7")
  assert.equal(p7.on.length, 0); assert.equal(p7.off.length, 17); assert.equal(p7.more, 0)
  assert.deepEqual(mv.shownRows(null, "x"), { on: [], off: [], more: 0 })
})

test("the calendar: boxes start under the month's first weekday; a day is lit when someone arrived", () => {
  const m = { name: "BloomTen", year: 98, k0: 100, len: 5, wd: "34560" }
  const arrivals = { 101: ["a"], 103: ["zara", "b"] }
  const any = mv.monthCells(m, 7, arrivals)
  assert.equal(any.lead, 3)
  assert.deepEqual(any.cells.map(c => c.hit), [false, true, false, true, false])
  assert.deepEqual(any.cells.map(c => c.n), [1, 2, 3, 4, 5])
  // someone picked: only THEIR days (a group = any of its people)
  assert.deepEqual(mv.monthCells(m, 7, arrivals, ["zara"]).cells.map(c => c.hit), [false, false, false, true, false])
  assert.deepEqual(mv.monthCells(m, 7, arrivals, ["a", "b"]).cells.map(c => c.hit), [false, true, false, true, false])
  assert.deepEqual(mv.monthCells(m, 7, {}, ["a"]).cells.some(c => c.hit), false)
  // a festival block has no weekday offset
  assert.equal(mv.monthCells({ ...m, festival: true }, 7, {}).lead, 0)
})

test("a week is as long as the calendar's day names (else its highest weekday)", () => {
  assert.equal(mv.weekLenOf({ dayNames: ["a", "b", "c", "d", "e"] }), 5)
  assert.equal(mv.weekLenOf({ months: [{ wd: "0123" }, { wd: "789" }] }), 10)
})

test("Movement is the GM's alone", () => {
  game.user.isGM = false
  mv.setMovement(true)
  assert.equal(mv.movementOn(), false)
  game.user.isGM = true
})
