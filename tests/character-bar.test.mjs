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
  assert.deepEqual(savedBar(mk()), { primary: null, secondary: null, pins: [null, null, null], small: ["save:dex", "save:str", "save:con"] })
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
  assert.deepEqual([out.ok, out.why], [false, "no slots"])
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
  assert.match(barHtml(barView(mk())), /data-tooltip="Spell or feature"/)
})

import { parseRef, resolve, outView, outHtml, inFight, FACES } from "../scripts/character-bar-model.js"

const pc = (items = [], flags = {}) => {
  const a = mk(items, {}, {})
  a.system.skills = { prc: { total: 4, passive: 14 }, inv: { total: 2 }, ste: { total: 5 }, ins: { total: 1 }, sur: { total: 1 }, ath: { total: 6 } }
  a.system.attributes.hd = { value: 3, max: 5 }
  a.getFlag = (_m, k) => flags[k]
  return a
}

test("a box holds an item, a skill, a save or an ability check (old bare ids still read as items)", () => {
  assert.deepEqual(parseRef("skill:prc"), { t: "skill", k: "prc" })
  assert.deepEqual(parseRef("save:wis"), { t: "save", k: "wis" })
  assert.deepEqual(parseRef("check:str"), { t: "check", k: "str" })
  assert.deepEqual(parseRef("abc123"), { t: "item", k: "abc123" })
  assert.equal(parseRef("skill:nope"), null)
  assert.equal(parseRef(""), null)
  const a = pc([{ id: "kit", name: "Healer's Kit", type: "consumable", img: "k.png", system: { quantity: 1, uses: { max: 10, value: 7 } } }])
  assert.deepEqual([resolve("skill:prc", a).name, resolve("skill:prc", a).mod], ["Perception", 4])
  assert.deepEqual([resolve("save:dex", a).name, resolve("save:dex", a).mod], ["DEX save", 5])
  assert.equal(resolve("item:kit", a).left, 7)
  assert.equal(resolve("item:gone", a), null)
})

test("each face keeps its own boxes; out of combat starts on Perception / Investigation and Stealth, Insight, Survival", () => {
  const v = outView(pc())
  assert.equal(v.primary.name, "Perception"); assert.equal(v.secondary.name, "Investigation")
  assert.deepEqual(v.small.map(s => s.name), ["Stealth", "Insight", "Survival"])
  assert.equal(v.passive, 14)
  assert.deepEqual(v.hd, { value: 3, max: 5 })
  assert.notEqual(FACES.out.flag, FACES.combat.flag)
  const set = outView(pc([], { charBarOut: { primary: "skill:ath", pins: ["save:wis", null, "check:str"] } }))
  assert.equal(set.primary.name, "Athletics")
  assert.equal(set.secondary.name, "Investigation", "a box never set keeps its default")
  assert.deepEqual(set.pins.map(p => p?.name ?? null), ["WIS save", null, "Strength"])
})

test("out-of-combat markup: passive tab (not the AC coin), 4 tiles, 3 rows, rests with hit dice", () => {
  const html = outHtml(outView(pc()))
  assert.match(html, /pb-cb-pp/); assert.doesNotMatch(html, /pb-cb-ac/)
  assert.equal((html.match(/class="pb-cb-tile[" ]/g) || []).length, 4)
  assert.equal((html.match(/class="pb-cb-row[" ]/g) || []).length, 3)
  assert.match(html, /data-rest="short"[^>]*>.*3\/5/s)
  assert.match(html, /data-rest="long"/)
  assert.doesNotMatch(html, /—/)
})

test("the combat face can hold a skill too: the box shows the number and the name", () => {
  const html = barHtml(barView(pc([], { charBar: { pins: ["skill:prc", null, null] } })))
  assert.match(html, /data-ref="skill:prc"/)
  assert.match(html, /<b>\+4<\/b><small>Perception<\/small>/)
})

test("in a fight = a started combat with this actor in it", () => {
  const c = (started, ids) => ({ started, combatants: ids.map(id => ({ actorId: id })) })
  assert.equal(inFight("A1", [c(true, ["A1", "B"])]), true)
  assert.equal(inFight("A1", [c(false, ["A1"])]), false, "set up but not started")
  assert.equal(inFight("A1", [c(true, ["B"])]), false)
  assert.equal(inFight("A1", []), false)
})

test("session start: the party group's member, then the party list, then the assigned character", async () => {
  const { sessionActor, mySession } = await import("../scripts/character-bar-model.js")
  const owned = [{ id: "a", name: "Ayla" }, { id: "b", name: "Bram" }, { id: "c", name: "Cora" }]
  assert.equal(sessionActor({ owned, groupIds: ["x", "b"], partyNames: ["Ayla"], assignedId: "a" }), "b")
  assert.equal(sessionActor({ owned, groupIds: ["a", "b"], assignedId: "a" }), "a")       // several fit → assigned
  assert.equal(sessionActor({ owned, partyNames: [" cora "], assignedId: "a" }), "c")
  assert.equal(sessionActor({ owned, assignedId: "a" }), "a")
  assert.equal(sessionActor({ owned, assignedId: "z" }), null)                            // not theirs
  assert.equal(sessionActor({ owned: [] , groupIds: ["a"] }), null)
  assert.equal(mySession({ active: { id: "c1" } }), "c1")
  assert.equal(mySession({ active: { id: "_other" } }), null)
  assert.equal(mySession({ active: null }), null)
  assert.equal(mySession(null), null)
})
