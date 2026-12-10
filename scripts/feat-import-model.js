// ──────────────────────────────────────────────────────────────
// Bring every feat the world's compendiums hold into RealmScreen's Feats folder — pure parts
// (tests/feat-import.test.mjs). realm-items.js importCoreFeats runs it.
//
// Which: every Item of type "feat" in any system or module compendium (not the world's own) — feats,
// class features, species traits, background, monster features… (the user wants every real D&D feat).
// Where: the Item folder "<world> Feats", one sub-folder per kind — same ids and names as RealmScreen's
// src/renderer/src/lib/featModel.mjs KINDS. The same feat in the 2014 and 2024 sets comes in once.
// ──────────────────────────────────────────────────────────────

export const KIND_FOLDER = {
  origin: "Origin feats", general: "General feats", fightingStyle: "Fighting styles", epicBoon: "Epic boons", feat: "Other feats",
  class: "Class features", race: "Species traits", background: "Background features", monster: "Monster features",
  supernaturalGift: "Supernatural gifts", other: "Other features",
}
const FEAT_SUBS = ["origin", "general", "fightingStyle", "epicBoon"]
const OWN_KINDS = ["class", "race", "background", "monster", "supernaturalGift"]

export const featsFolderName = (world) => `${String(world || "").trim() || "World"} Feats`

/** RealmScreen kind id for a dnd5e feat (doc or index entry). */
export function kindFor(d) {
  const value = d?.system?.type?.value || "", sub = d?.system?.type?.subtype || ""
  if (value === "feat") return FEAT_SUBS.includes(sub) ? sub : "feat"
  return OWN_KINDS.includes(value) ? value : "other"
}

/** Packs that can hold feats: Item packs from the system or a module, not the world's own. */
export const isFeatSource = (pack) => pack?.documentName === "Item" && pack?.packageType !== "world"

/**
 * One entry per feat. The key keeps "Darkvision" for elves and for dwarves apart (requirements differ)
 * and a general Ability Score Improvement apart from a class's. candidates: [{ name, kind, requirements,
 * modern }]; `modern` = the world plays the 2024 rules.
 */
export function pickFeats(candidates, modern = true) {
  const best = new Map()
  for (const c of candidates) {
    const k = `${String(c.name).toLowerCase().trim()}|${c.kind}|${String(c.requirements || "").toLowerCase().trim()}`
    const cur = best.get(k)
    if (!cur || (c.modern === modern && cur.modern !== modern)) best.set(k, c)
  }
  return [...best.values()]
}

/** Per source package: { id, label, found, new } for the "bring in" window. */
export function sourceCounts(kept, have) {
  const by = new Map()
  for (const c of kept) {
    const s = by.get(c.source) || { id: c.source, label: c.sourceLabel || c.source, found: 0, new: 0 }
    s.found++
    if (!have.has(c.uuid)) s.new++
    by.set(c.source, s)
  }
  return [...by.values()].sort((a, b) => (a.id === "dnd5e" ? -1 : b.id === "dnd5e" ? 1 : a.label.localeCompare(b.label)))
}
