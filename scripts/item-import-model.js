// ──────────────────────────────────────────────────────────────
// Bring the dnd5e system's own (non-magical) items into RealmScreen's Item folder — pure parts
// (tests/item-import.test.mjs). item-import.js runs it.
//
// Which items: physical ones (weapon, equipment, consumable, tool, loot, container) with no
// "Magical" property, no rarity and no attunement. Where: one sub-folder per RealmScreen category
// (src/renderer/src/lib/itemModel.mjs CATEGORIES — same ids), the category saved in our flag.
// The same item in the 2014 and 2024 sets comes in once: the set matching the world's rules wins.
// ──────────────────────────────────────────────────────────────

export const PHYSICAL = ["weapon", "equipment", "consumable", "tool", "loot", "container", "backpack"]
export const CATEGORY_LABEL = {
  weapons: "Weapons", armor: "Armor", gear: "Adventuring Gear", tools: "Tools", consumables: "Consumables",
  clothing: "Clothing", valuables: "Valuables", containers: "Containers", magical: "Magical Implements",
  materials: "Materials", transport: "Transportation", custom: "Custom",
}

const propsOf = (d) => { try { return [...(d?.system?.properties || [])] } catch { return [] } }

/** Mundane = physical, not Magical, no rarity, no attunement. */
export function isMundane(d) {
  if (!d || !PHYSICAL.includes(d.type)) return false
  const s = d.system || {}
  if (propsOf(d).includes("mgc")) return false
  if (d.type === "weapon" && ["natural", "improv"].includes(s.type?.value)) return false   // claws, bites, chair legs
  if (s.rarity && s.rarity !== "") return false
  if (s.attunement && s.attunement !== "" && s.attunement !== 0) return false
  return true
}

/** RealmScreen category id for a dnd5e item. */
export function categoryFor(d) {
  const t = d?.type, sub = d?.system?.type?.value || ""
  if (t === "weapon") return "weapons"
  if (t === "tool") return "tools"
  if (t === "consumable") return "consumables"
  if (t === "container" || t === "backpack") return "containers"
  if (t === "equipment") {
    if (["light", "medium", "heavy", "shield"].includes(sub)) return "armor"
    if (sub === "clothing") return "clothing"
    if (sub === "vehicle") return "transport"
    return "gear"
  }
  if (t === "loot") {
    if (["gem", "art", "treasure"].includes(sub)) return "valuables"
    if (["material", "resource"].includes(sub)) return "materials"
    return "gear"
  }
  return "custom"
}

/** Packs that hold gear — not spells, classes, feats, origins or monster features. */
export const isGearPack = (pack) => !/spell|class|feat|race|origin|background|monster|subclass|rule/i.test(`${pack?.id || ""} ${pack?.label || ""}`)

/** Is this pack the 2024 ("modern") set? */
export const isModernPack = (pack) => /24|2024|srd-?5\.2|modern/i.test(`${pack?.id || ""} ${pack?.label || ""}`)

/**
 * One entry per item name+type. candidates: [{ name, type, uuid, modern }] → the kept ones.
 * `modern` = the world plays the 2024 rules (dnd5e setting rulesVersion "modern").
 */
export function pickOne(candidates, modern = true) {
  const best = new Map()
  for (const c of candidates) {
    const k = `${String(c.name).toLowerCase().trim()}|${c.type}`
    const cur = best.get(k)
    if (!cur || (c.modern === modern && cur.modern !== modern)) best.set(k, c)
  }
  return [...best.values()]
}
