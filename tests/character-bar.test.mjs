import { test } from "node:test"
import assert from "node:assert/strict"
import { available, usesLeft, barView, barHtml, parseHp, savedBar } from "../scripts/character-bar-model.js"

const mk = (items = [], flag = {}, sys = {}) => ({
  id: "A1", name: "Ayla", img: "a.png",
  system: { attributes: { ac: { value: 17 }, hp: { value: 20, max: 40, temp: 3 } },
    abilities: { dex: { save: { value: 5 } }, str: { save: { value: -1 } }, con: { save: { value: 2 } } },
    spells: { spell1: { value: 0 }, spell2: { value: 1 } }, ...sys },
  items: new Map(items.map(i => [i.id, i])),
  getFlag: (_m, k) => k === "charBar" ? flag : undefined,
})

test("charges and slots grey a box out", () => {
  const a = mk()
  assert.equal(usesLeft({ system: { uses: { max: 3, spent: 3 } } }), 0)
  assert.equal(available({ type: "feat", system: { uses: { max: 3, spent: 3 } } }, a), false)
  assert.equal(available({ type: "feat", system: {} }, a), true)
  assert.equal(available({ type: "spell", system: { level: 0 } }, a), true, "cantrips are free")
  assert.equal(available({ type: "spell", system: { level: 1 } }, a), true, "a level-2 slot can upcast it")
  assert.equal(available({ type: "spell", system: { level: 3 } }, a), false)
  assert.equal(available({ type: "spell", system: { level: 1, method: "innate", uses: { max: 1, value: 0 } } }, a), false)
})

test("the view reads AC, health, saves, and the saved boxes", () => {
  const w = { id: "w1", name: "Sword", img: "s.png", type: "weapon", system: {} }
  const b = { id: "w2", name: "Bow", img: "b.png", type: "weapon", system: {} }
  const v = barView(mk([w, b], { primary: "w1", secondary: "w2", pins: ["gone"] }))
  assert.equal(v.ac, 17)
  assert.deepEqual(v.hp, { value: 20, max: 40, temp: 3, pct: 50 })
  assert.equal(v.primary.name, "Sword"); assert.equal(v.secondary.name, "Bow")
  assert.deepEqual(v.pins, [null, null, null], "a deleted item just leaves an empty box")
  assert.deepEqual(v.saves.map(s => [s.key, s.mod]), [["dex", 5], ["str", -1], ["con", 2]])
})

test("the markup has every box from the sketch", () => {
  const html = barHtml(barView(mk()))
  assert.equal((html.match(/data-slot="pin"/g) || []).length, 3)
  for (const s of ['data-slot="art"', 'data-slot="primary"', 'data-slot="secondary"', 'data-slot="hp"', 'data-save="dex"', 'data-save="str"', 'data-save="con"', "pb-cb-ac"])
    assert.ok(html.includes(s), s)
})

test("health box: set, nudge, clamp, ignore junk", () => {
  assert.equal(parseHp("12", 20, 40), 12)
  assert.equal(parseHp("+4", 20, 40), 24)
  assert.equal(parseHp("-3", 20, 40), 17)
  assert.equal(parseHp("−30", 20, 40), 0)
  assert.equal(parseHp("99", 20, 40), 40)
  assert.equal(parseHp("abc", 20, 40), null)
})

test("savedBar pads to three picks", () => {
  assert.deepEqual(savedBar(mk()), { primary: null, secondary: null, pins: [null, null, null] })
})

import { status, slotsFor, hpBand } from "../scripts/character-bar-model.js"

test("dnd5e 6 spell methods: ritual / at-will / innate never spend a slot; pact uses pact slots", () => {
  const a = mk([], {}, { spells: { spell1: { value: 0 }, pact: { value: 1, level: 3 } } })
  assert.equal(status({ type: "spell", system: { level: 3, method: "ritual" } }, a).ok, true)
  assert.equal(status({ type: "spell", system: { level: 5, method: "atwill" } }, a).ok, true)
  assert.equal(status({ type: "spell", system: { level: 2, method: "pact" } }, a).ok, true)
  assert.equal(status({ type: "spell", system: { level: 1, method: "spell" } }, a).ok, true, "a pact slot can cast it")
  assert.equal(slotsFor(4, a), 0)
  const out = status({ type: "spell", system: { level: 4, method: "spell" } }, a)
  assert.deepEqual([out.ok, out.why], [false, "no spell slots left"])
  assert.equal(status({ type: "spell", system: { level: 1, preparation: { mode: "prepared" } } }, mk()).ok, true, "pre-5.1 data still reads")
})

test("charges show as a count; an empty consumable is grey", () => {
  assert.deepEqual(status({ type: "feat", system: { uses: { max: 2, spent: 1, value: 1 } } }, mk()), { ok: true, left: 1, why: "" })
  assert.equal(status({ type: "consumable", system: { quantity: 0 } }, mk()).ok, false)
})

test("health uses dnd5e's effectiveMax when it's there; bands match the token bar", () => {
  const a = mk(); a.system.attributes.hp.effectiveMax = 50
  assert.equal(barView(a).hp.max, 50)
  assert.deepEqual([hpBand(80), hpBand(40), hpBand(10)], ["high", "mid", "low"])
})

test("names in the markup are escaped; empty boxes say how to fill them", () => {
  const evil = { id: "x", name: '<img onerror=1>"', img: "i.png", type: "feat", system: {} }
  const html = barHtml(barView(mk([evil], { pins: ["x"] })))
  assert.doesNotMatch(html, /<img onerror/)
  assert.match(barHtml(barView(mk())), /drop one here, or click to choose/)
})
