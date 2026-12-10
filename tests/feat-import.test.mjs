// scripts/feat-import-model.js — which feats come in, and where they go.
import { test } from "node:test"
import assert from "node:assert/strict"
import { kindFor, isFeatSource, pickFeats, sourceCounts, featsFolderName, KIND_FOLDER } from "../scripts/feat-import-model.js"

test("kinds match RealmScreen's", () => {
  assert.equal(kindFor({ system: { type: { value: "feat", subtype: "origin" } } }), "origin")
  assert.equal(kindFor({ system: { type: { value: "feat", subtype: "" } } }), "feat")
  assert.equal(kindFor({ system: { type: { value: "class", subtype: "maneuver" } } }), "class")
  assert.equal(kindFor({ system: { type: { value: "race" } } }), "race")
  assert.equal(kindFor({ system: { type: { value: "vehicle" } } }), "other")
  for (const k of ["origin", "general", "fightingStyle", "epicBoon", "feat", "class", "race", "background", "monster", "supernaturalGift", "other"]) assert.ok(KIND_FOLDER[k], k)
  assert.equal(featsFolderName("Albuna"), "Albuna Feats")
})

test("sources: system and modules, never the world's own packs", () => {
  assert.equal(isFeatSource({ documentName: "Item", packageType: "system" }), true)
  assert.equal(isFeatSource({ documentName: "Item", packageType: "module" }), true)
  assert.equal(isFeatSource({ documentName: "Item", packageType: "world" }), false)
  assert.equal(isFeatSource({ documentName: "Actor", packageType: "system" }), false)
})

test("one per feat; the world's rules pick between 2014 and 2024", () => {
  const c = [
    { name: "Alert", kind: "origin", modern: true, uuid: "a24" }, { name: "Alert", kind: "origin", modern: false, uuid: "a14" },
    { name: "Darkvision", kind: "race", requirements: "Elf", modern: true, uuid: "d1" }, { name: "Darkvision", kind: "race", requirements: "Dwarf", modern: true, uuid: "d2" },
    { name: "Ability Score Improvement", kind: "general", modern: true, uuid: "g" }, { name: "Ability Score Improvement", kind: "class", requirements: "Fighter 4", modern: true, uuid: "c" },
  ]
  assert.deepEqual(pickFeats(c, true).map(x => x.uuid).sort(), ["a24", "c", "d1", "d2", "g"])
  assert.ok(pickFeats(c, false).some(x => x.uuid === "a14"))
})

test("counts per source", () => {
  const kept = [{ source: "phb", sourceLabel: "Player’s Handbook", uuid: "1" }, { source: "dnd5e", sourceLabel: "D&D 5e", uuid: "2" }, { source: "dnd5e", sourceLabel: "D&D 5e", uuid: "3" }]
  assert.deepEqual(sourceCounts(kept, new Set(["2"])), [{ id: "dnd5e", label: "D&D 5e", found: 2, new: 1 }, { id: "phb", label: "Player’s Handbook", found: 1, new: 1 }])
})
