// ──────────────────────────────────────────────────────────────
// Anti-Hammer carry rules that don't need Foundry (plain functions, tested in
// tests/ah-carry.test.mjs):
//
//   • what KIND of bag a real container item is. Before this every worn container was a
//     20-space backpack, so a pouch held a bedroll and a quiver held a longsword. Now a pouch
//     is small and sits on the belt, a quiver takes arrows and bolts, a scroll case scrolls.
//     Anything not recognised stays a full pack (no change for it).
//   • where an item's carry settings come from: the item's own flag first, then the
//     RealmScreen library item it was handed out / bought from (so one edit in RealmScreen's
//     Items page reaches every copy already in a bag).
// ──────────────────────────────────────────────────────────────

const MOD = "pendant-bridge"

/** Bag kinds read from an item's name. `cap` = spaces it holds; `types` = the only item tags it takes
 *  (null = anything its class allows); `slots` = where it is worn, first choice first. */
export const BAG_KINDS = [
  { id: "purse", re: /\b(coin\s?purse|purse|money\s?(bag|pouch))\b/, cap: 1, class: "Pocket", types: null, slots: ["Belt", "Left Hip", "Right Hip", "Back"], takes: "coins, gems & tiny things" },
  { id: "quiver", re: /\b(quiver|bolt\s?case|case,?\s*crossbow\s*bolts?|crossbow\s*bolt\s*case)\b/, cap: 4, class: "Quiver", types: ["ammo"], slots: ["Back", "Left Hip", "Right Hip", "Belt"], takes: "arrows & bolts" },
  { id: "scrollCase", re: /\b((scroll|map)\s*(case|tube)|case,?\s*map\s*or\s*scroll)\b/, cap: 6, class: "ScrollCase", types: ["scroll"], slots: ["Belt", "Left Hip", "Right Hip", "Back"], takes: "scrolls & papers" },
  { id: "bandolier", re: /\b(bandolier|potion\s*belt|vial\s*(case|belt))\b/, cap: 4, class: "Pouch", types: ["potion", "scroll", "ammo", "tool"], slots: ["Back"], takes: "potions, scrolls, ammo, small tools" },
  { id: "satchel", re: /\b(satchel|haversack|shoulder\s?bag)\b/, cap: 8, class: "Pack", types: null, slots: ["Back", "Left Hip", "Right Hip"], takes: "" },
  { id: "sack", re: /\bsack\b/, cap: 8, class: "Chest", types: null, slots: ["Back"], takes: "" },
  { id: "bigPouch", re: /\b(large|big)\s+(belt\s+)?pouch\b/, cap: 4, class: "Pouch", types: null, slots: ["Belt", "Left Hip", "Right Hip", "Back"], takes: "small things" },
  { id: "pouch", re: /\bpouch\b/, cap: 2, class: "Pouch", types: null, slots: ["Belt", "Left Hip", "Right Hip", "Back"], takes: "small things" },
]

/** The bag kind a container's name says it is, or null (= an ordinary pack). */
export function bagKindFor(name) {
  const n = String(name || "").toLowerCase()
  for (const k of BAG_KINDS) if (k.re.test(n)) return k
  return null
}

export const BAG_CLASSES = ["Pack", "Pouch", "Pocket", "Quiver", "ScrollCase", "Chest"]
export const BAG_TAGS = ["general", "tool", "potion", "scroll", "ammo"]
const TAKES = { Pack: "", Pouch: "small things", Pocket: "coins, gems & tiny things", Quiver: "arrows & bolts", ScrollCase: "scrolls & papers", Chest: "" }
const TAG_WORDS = { general: "everyday things", tool: "tools", potion: "potions", scroll: "scrolls & papers", ammo: "arrows & bolts" }

/** What a container item is as a bag: `{ cap, class, types, slots, takes }`.
 *  `saved` = the item's own setting (`flags.pendant-bridge.meta.bag`: { cap?, class?, types? }), which wins over
 *  the name; `cap` null means "the world's spaces per bag" (the DM's number). */
export function bagSpec(name, saved) {
  const k = bagKindFor(name)
  const s = saved && typeof saved === "object" ? saved : {}
  const cls = BAG_CLASSES.includes(s.class) ? s.class : (k ? k.class : "Pack")
  const capN = Number(s.cap)
  const cap = s.cap != null && s.cap !== "" && Number.isFinite(capN) && capN >= 0 ? Math.floor(capN) : (k && (!s.class || s.class === k.class) ? k.cap : null)
  const types = Array.isArray(s.types) ? (s.types.filter(t => BAG_TAGS.includes(t)).length ? s.types.filter(t => BAG_TAGS.includes(t)) : null)
    : (k && (!s.class || s.class === k.class) ? k.types : null)
  const takes = types ? types.map(t => TAG_WORDS[t] || t).join(", ") : (k && cls === k.class ? k.takes : TAKES[cls] || "")
  return { cap, class: cls, types, slots: k ? k.slots.slice() : null, takes, kind: k ? k.id : null }
}

/** Spaces a bag holds: its own number, else the world's spaces-per-bag. */
export function bagCap(spec, capEach) {
  const each = Math.max(0, Number(capEach) || 0)
  if (each <= 0) return 0                       // the DM turned bags off (0 spaces) → no bag at all, as before
  return spec && spec.cap != null ? Math.max(0, Number(spec.cap) || 0) : each
}

/** The id of the world (library) item an actor's item came from: our `defId` flag (bought at a market),
 *  else Foundry's own "came from" stamp when it points at a world item ("Item.<id>"). */
export function libraryIdOf(item) {
  if (!item) return null
  const def = item.flags?.[MOD]?.defId
  if (def) return String(def)
  const src = item._stats?.compendiumSource || item.flags?.core?.sourceId || ""
  const m = /^Item\.([A-Za-z0-9]+)$/.exec(String(src))
  return m ? m[1] : null
}

/** An owned item's library definition (never itself, never for a world item). `getItem(id)` = game.items.get. */
export function libraryDefOf(item, getItem) {
  try {
    if (!item || !item.parent || typeof getItem !== "function") return null
    const id = libraryIdOf(item)
    const def = id ? getItem(id) : null
    return def && def !== item ? def : null
  } catch { return null }
}

/** Carry settings for an item: the library definition's, with the item's own laid over them key by key. */
export function carryOverride(item, def) {
  const own = item?.flags?.[MOD]?.meta
  const lib = def?.flags?.[MOD]?.meta
  const a = lib && typeof lib === "object" ? lib : null, b = own && typeof own === "object" ? own : null
  if (!a && !b) return null
  return { ...(a || {}), ...(b || {}) }
}

/** The spaces override for an item: its own `spaces` flag, else the library definition's. null = none. */
export function spacesOverride(item, def) {
  const read = (d) => { const v = d?.flags?.[MOD]?.spaces; return v == null || v === "" || Number.isNaN(Number(v)) ? null : Number(v) }
  const own = read(item)
  return own != null ? own : read(def)
}

// ── the name written on an item's shape in a bag ──
/** The short name for a shape: no brackets, no ", qualifier" ("Rope, Hempen (50 feet)" → "Rope"). */
export function shortName(name) {
  const full = String(name || "").trim()
  const s = full.replace(/\s*\([^)]*\)/g, "").split(",")[0].trim()
  return s || full
}
/** Fit a name on a shape `span` px wide: `{ lines: [1 or 2 strings], small }`. Tries the normal size on one
 *  line, then two lines, then the small size; only then cuts with "…". "Potion of Healing" → Potion / Healing. */
export function hexLabel(name, span) {
  const short = shortName(name)
  const of = /^(\S+)\s+of\s+(.+)$/i.exec(short)
  const words = (of ? [of[1], ...of[2].split(/\s+/)] : short.split(/\s+/)).filter(Boolean)
  const big = Math.max(3, Math.floor(span / 5.4)), small = Math.max(4, Math.floor(span / 4.2))
  const wrap = (n) => {
    const lines = [""]
    for (const w of words) {
      const cur = lines[lines.length - 1]
      if (!cur) lines[lines.length - 1] = w
      else if ((cur + " " + w).length <= n) lines[lines.length - 1] = cur + " " + w
      else lines.push(w)
    }
    return lines.length <= 2 && lines.every(l => l.length <= n) ? lines : null
  }
  if (short.length <= big) return { lines: [short], small: false }
  const a = words.length > 1 ? wrap(big) : null
  if (a) return { lines: a, small: false }
  if (short.length <= small) return { lines: [short], small: true }
  const b = words.length > 1 ? wrap(small) : null
  if (b) return { lines: b, small: true }
  const cut = (t) => (t.length > small ? t.slice(0, small - 1) + "…" : t)
  if (words.length === 1) return { lines: [cut(short)], small: true }
  return { lines: [cut(words[0]), cut(words.slice(1).join(" "))], small: true }
}

// ── an item's FORM: how long or bulky it is, which sets its least size and its shape in a bag ──
const STICK_RE = /\b(torch|crowbar|pole|rod|wand|shovel|spade|pick(axe)?|hammer|oar|fishing|spyglass|flute|pipe|club|mace|axe|sword|rapier|scimitar|bow|crossbow|javelin|whip|flail|morningstar|maul)\b/i
const SMALL_WEAPON_RE = /\b(dagger|knife|dart|sling|blowgun|shuriken|hand crossbow)\b/i
/** `{ min, style }` for one item. `min` = the fewest spaces one of it takes (a sword is never one hex);
 *  `style` = "line" (long thin things lie straight) or "blob" (everything else packs into a clump).
 *  `props` = a Set of dnd5e weapon property codes (lgt, hvy, two, fin...). */
export function itemForm({ type, name, props } = {}) {
  const nm = String(name || ""), p = props instanceof Set ? props : new Set(props || [])
  if (type === "weapon") {
    if (SMALL_WEAPON_RE.test(nm)) return { min: 1, style: "line" }
    if (p.has("hvy") || p.has("two")) return { min: 3, style: "line" }
    if (p.has("lgt")) return { min: 1, style: "line" }
    return { min: 2, style: "line" }
  }
  if (STICK_RE.test(nm)) return { min: 1, style: "line" }
  return { min: 0, style: "blob" }
}
/** Cube-coordinate cells for a form: a straight line up to 4 long, else a tight clump (null = caller's default). */
export function formShape(style, n) {
  n = Math.max(1, n | 0)
  if (style === "line" && n <= 4) return Array.from({ length: n }, (_, i) => [i, i ? -i : 0, 0])
  if (n === 2) return [[0, 0, 0], [1, -1, 0]]
  if (n === 3) return [[0, 0, 0], [1, -1, 0], [1, 0, -1]]
  if (n === 4) return [[0, 0, 0], [1, -1, 0], [1, 0, -1], [2, -1, -1]]
  return null
}

// ── WHAT GOES IN WHAT: the one table of container rules ──
// A container has a CLASS (what kind of thing it is) and sometimes TYPES (the only item tags it takes).
// An item lists the classes it may go in (`storageFor`), has a tag (`typeTag`) and a length.
//   Pocket      coin purse                         coins, gems, tiny trinkets; one-space things only
//   Pouch       belt pouch, holster, bandolier     small one-space things
//   Quiver      quiver, bolt case                  arrows, bolts, other ammunition
//   ScrollCase  scroll or map case                 scrolls, maps, letters, papers
//   Pack        satchel, backpack, saddlebag       everyday gear and spare clothes; no armour, no long things
//   Chest       sack, basket, crate, chest, trunk  all of the above plus armour, bulky cargo, empty bags
//   Vehicle     cart, wagon, pack frame, cargo     everything, any length
//   Ship        canoe, cargo hold                  everything, any length
//   Rack        side harness on a mount            weapons and long things
export const STORE_CLASSES = ["Pocket", "Pouch", "Quiver", "ScrollCase", "Pack", "Chest", "Vehicle", "Ship", "Rack"]
export const CLASS_TAKES = { Pocket: "coins, gems & tiny things", Pouch: "small things", Quiver: "arrows & bolts", ScrollCase: "scrolls & papers", Pack: "", Chest: "", Vehicle: "", Ship: "", Rack: "weapons & long things" }
/** A long thing (spear, staff, bow) fits a chest-kind container only when it holds at least this many spaces
 *  (crate, chest, barrel, trunk: yes; sack, basket, bucket: no). */
export const LONG_CHEST_MIN = 24
const PAPER_RE = /\b(scroll|map|chart|letter|parchment|paper|document|deed|missive|writ|contract)\b/i
const VIAL_RE = /\b(potion|vial|flask|elixir|philter|antitoxin|acid|alchemist'?s fire|holy water|poison|oil)\b/i
const POUCH_WEAPON_RE = /\b(dagger|knife|dart|sling|blowgun|shuriken)\b/i
const BIG_WEAR = new Set(["Head", "Feet", "Back", "Clothes", "Chest", "Left Hand", "Right Hand", "Belt"])

// The item GROUPS the rules are written in (the rows of the "what goes in what" table), and the default table.
// The GM can change the table from RealmScreen (Foundry › Settings › Bags & containers): setStoreRules().
export const ITEM_GROUPS = [
  { id: "treasure", label: "Coins, gems, jewellery" },
  { id: "tiny", label: "Rings, trinkets, wands" },
  { id: "potion", label: "Potions, vials, flasks, oil" },
  { id: "consumable", label: "Food and other supplies" },
  { id: "ammo", label: "Arrows, bolts, ammunition" },
  { id: "scroll", label: "Scrolls, maps, letters" },
  { id: "tool", label: "Tools" },
  { id: "general", label: "Everyday gear" },
  { id: "smallWeapon", label: "Daggers, darts, slings" },
  { id: "weapon", label: "Swords, axes, other weapons" },
  { id: "clothing", label: "Spare clothes" },
  { id: "wearable", label: "Hats, boots, cloaks, gloves" },
  { id: "armor", label: "Armour and shields" },
  { id: "cargo", label: "Bulky cargo" },
  { id: "container", label: "Empty bags and packs" },
]
const BIGS = ["Pack", "Chest", "Vehicle", "Ship"]
export const DEFAULT_STORE_RULES = {
  goes: {
    treasure: ["Pocket", "Pouch", ...BIGS], tiny: ["Pocket", "Pouch", ...BIGS],
    potion: ["Pouch", ...BIGS], consumable: ["Pouch", ...BIGS], ammo: ["Pouch", "Quiver", ...BIGS], scroll: ["Pouch", "ScrollCase", ...BIGS],
    tool: ["Pouch", ...BIGS], general: ["Pouch", ...BIGS],
    smallWeapon: ["Pouch", ...BIGS, "Rack"], weapon: [...BIGS, "Rack"],
    clothing: [...BIGS], wearable: [...BIGS],
    armor: ["Chest", "Vehicle", "Ship"], cargo: ["Chest", "Vehicle", "Ship"], container: ["Chest", "Vehicle", "Ship"],
  },
  long: ["Chest", "Vehicle", "Ship", "Rack"],        // spear, staff, bow, pole
  oversized: ["Vehicle", "Ship", "Rack"],            // pike, halberd, lance
  longChestMin: LONG_CHEST_MIN,                       // a long thing needs a chest-kind container at least this big
  oneSpace: ["Pocket", "Pouch"],                      // these take one-space things only
}
const classList = (v, d) => (Array.isArray(v) ? v.filter(k => STORE_CLASSES.includes(k)) : d.slice())
/** The saved table laid over the defaults (anything missing or malformed falls back). */
export function mergeStoreRules(saved) {
  const s = saved && typeof saved === "object" ? saved : {}, d = DEFAULT_STORE_RULES, goes = {}
  for (const g of ITEM_GROUPS) goes[g.id] = classList(s.goes && s.goes[g.id], d.goes[g.id])
  const min = Number(s.longChestMin)
  return { goes, long: classList(s.long, d.long), oversized: classList(s.oversized, d.oversized), longChestMin: Number.isFinite(min) && min >= 0 ? Math.floor(min) : d.longChestMin, oneSpace: classList(s.oneSpace, d.oneSpace) }
}
let RULES = mergeStoreRules(null)
export function setStoreRules(saved) { RULES = mergeStoreRules(saved); return RULES }
export function storeRules() { return RULES }

/** Can a thing of this length go in a container of this class at all? */
export function lengthAllows(length, klass) {
  if (!klass || klass === "Saddle") return true
  if (length === "Oversized") return RULES.oversized.includes(klass)
  if (length === "Long") return RULES.long.includes(klass)
  return true
}
/** The tag typed bags look at: "tool" | "potion" | "scroll" | "ammo" | "general". `sub` = dnd5e system.type.value. */
export function typeTag({ type, sub, name } = {}) {
  const t = String(type || "").toLowerCase(), s = String(sub || "").toLowerCase(), n = String(name || "")
  if (t === "tool") return "tool"
  if (t === "consumable") {
    if (s === "potion") return "potion"
    if (s === "scroll") return "scroll"
    if (s === "ammo" || s === "ammunition") return "ammo"
  }
  if (t === "consumable" || t === "loot") {
    if (PAPER_RE.test(n)) return "scroll"
    if (VIAL_RE.test(n)) return "potion"
  }
  return "general"
}
/** Which row of the table an item is. `slots` = where it can be worn (a hat or boots is not pouch-sized). */
export function groupOf({ carryType, type, sub, size, name, slots } = {}) {
  if (carryType === "Container") return "container"
  if (carryType === "Armor") return "armor"
  if (carryType === "Cargo") return "cargo"
  if (carryType === "Clothing") return "clothing"
  if (carryType === "Weapon") return POUCH_WEAPON_RE.test(String(name || "")) ? "smallWeapon" : "weapon"
  if (carryType === "Treasure") return "treasure"
  if ((slots || []).some(s => BIG_WEAR.has(s))) return "wearable"
  const tag = typeTag({ type, sub, name })
  if (tag !== "general") return tag
  if (String(type || "").toLowerCase() === "consumable") return "consumable"
  if (size === "Tiny") return "tiny"
  return "general"
}
/** The container classes an item may go in: its row of the table, then the length rule. */
export function storageFor(o = {}) {
  const base = (RULES.goes[groupOf(o)] || []).slice()
  if ((o.length === "Long" || o.length === "Oversized") && !base.includes("Rack")) base.push("Rack")
  return base.filter(k => lengthAllows(o.length, k))
}
/** What a bag says it takes, for its card and menus ("arrows & bolts only", "small things", ""). */
export function takesLabel(bin) {
  if (!bin) return ""
  if (bin.takes) return bin.takes + (bin.types ? " only" : "")
  if (bin.types) return bin.types.map(t => TAG_WORDS[t] || t).join(", ") + " only"
  return CLASS_TAKES[bin.class] || ""
}
/** Why an item can't go in a container ("" = it can, room aside). `meta` = { storageTypes, length, carryType };
 *  `bin` = { class, types, cap, takes }. The ONE fit rule: every drag, menu and Tidy asks this. */
export function fitReason(meta, tag, spaces, bin) {
  const m = meta, c = bin || {}
  if (c.class) {
    if (!m) return "can't hold this"
    if (!lengthAllows(m.length, c.class)) return "too long for this"
    if ((m.storageTypes || []).indexOf(c.class) < 0) {
      if (m.carryType === "Armor") return "armour is worn, or kept in a chest or wagon"
      if (m.carryType === "Cargo") return "too bulky: needs a chest or wagon"
      if (m.carryType === "Container") return "bags are worn, or kept in a chest or wagon"
      return takesLabel(c) || "can't hold this"
    }
    if (m.length === "Long" && c.class === "Chest" && Number(c.cap) < RULES.longChestMin) return "too long for this"
  } else if (m && (m.carryType === "Container" || m.carryType === "Armor" || m.carryType === "Clothing")) return "can't hold this"
  if (c.types && c.types.indexOf(tag) < 0) return takesLabel(c)
  if (RULES.oneSpace.includes(c.class) && (Number(spaces) || 1) > 1) return "too big: one-space things only"
  return ""
}
