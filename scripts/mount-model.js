// ──────────────────────────────────────────────────────────────
// MOUNT / VEHICLE — the pure parts (no Foundry globals; node-tested in tests/mount.test.mjs).
//
// Our own actor type `pendant-bridge.mount` (the user, 2026-11-18): a horse, mule, cart, wagon or boat a player
// can own, open from their character, and store things on. One type; "Start from" a 5e stat block.
//   • carry limit in POUNDS (5e: Str × 15 × size; Beast of Burden counts one size up; drawn = 5 × what pulls it)
//   • Anti-Hammer side: TACK goes on SLOTS around the animal (Head, Body, Back, Flanks, sides, Rear, Harness);
//     each piece of tack that is ON gives its BAGS (saddlebags → two 8-space bags…). Carts/boats have a built-in bed.
//   • moving things between a character and a mount MOVES them (never a copy), a stack can be split.
// Plan + answers: pendant-home graphify-out/obsidian/_handoffs/mount-actor-plan.md
// ──────────────────────────────────────────────────────────────

export const MOD = "pendant-bridge"
export const MOUNT_TYPE = `${MOD}.mount`
export const ABILITIES = ["str", "dex", "con", "int", "wis", "cha"]
export const SIZES = { tiny: "Tiny", sm: "Small", med: "Medium", lg: "Large", huge: "Huge", grg: "Gargantuan" }
export const SIZE_MULT = { tiny: 0.5, sm: 1, med: 1, lg: 2, huge: 4, grg: 8 }
const SIZE_ORDER = ["tiny", "sm", "med", "lg", "huge", "grg"]
export const DRAFT_MULT = 5

// "Start from" — the 5e (2014 SRD) stat blocks for mounts, plus vehicles. `bins` = built-in storage (no tack).
export const KINDS = {
  ridingHorse: { label: "Riding Horse", group: "Mounts", icon: "fa-horse", size: "lg", ac: 10, hp: 13, walk: 60, abil: [16, 10, 12, 2, 11, 7], attacks: [["Hooves", "+5", "2d4 + 3", "bludgeoning"]], tack: true },
  warhorse:    { label: "Warhorse",     group: "Mounts", icon: "fa-horse-head", size: "lg", ac: 11, hp: 19, walk: 60, abil: [18, 12, 13, 2, 12, 7], attacks: [["Hooves", "+6", "2d6 + 4", "bludgeoning"]], tack: true },
  draftHorse:  { label: "Draft Horse",  group: "Mounts", icon: "fa-horse", size: "lg", ac: 10, hp: 19, walk: 40, abil: [18, 10, 12, 2, 11, 7], attacks: [["Hooves", "+6", "2d4 + 4", "bludgeoning"]], tack: true },
  pony:        { label: "Pony",         group: "Mounts", icon: "fa-horse", size: "med", ac: 10, hp: 11, walk: 40, abil: [15, 10, 13, 2, 11, 7], attacks: [["Hooves", "+4", "2d4 + 2", "bludgeoning"]], tack: true },
  mule:        { label: "Mule",         group: "Mounts", icon: "fa-horse", size: "med", burden: true, ac: 10, hp: 11, walk: 40, abil: [14, 10, 13, 2, 10, 5], attacks: [["Hooves", "+4", "1d4 + 2", "bludgeoning"]], tack: true },
  camel:       { label: "Camel",        group: "Mounts", icon: "fa-horse", size: "lg", ac: 9, hp: 15, walk: 50, abil: [16, 8, 14, 2, 8, 5], attacks: [["Bite", "+5", "1d4", "bludgeoning"]], tack: true },
  elephant:    { label: "Elephant",     group: "Mounts", icon: "fa-horse-head", size: "huge", ac: 12, hp: 76, walk: 40, abil: [22, 9, 17, 3, 11, 6], attacks: [["Gore", "+8", "3d8 + 6", "piercing"], ["Stomp", "+8", "3d10 + 6", "bludgeoning"]], tack: true },
  mastiff:     { label: "Mastiff",      group: "Mounts", icon: "fa-dog", size: "med", ac: 12, hp: 5, walk: 40, abil: [13, 14, 12, 3, 12, 7], attacks: [["Bite", "+3", "1d6 + 1", "piercing"]], tack: true },
  cart:        { label: "Cart",         group: "Vehicles", icon: "fa-cart-flatbed", size: "lg", ac: 15, hp: 25, walk: 0, drawn: true, bins: [["bed", "Cart Bed", 100]] },
  wagon:       { label: "Wagon",        group: "Vehicles", icon: "fa-trailer", size: "lg", ac: 15, hp: 40, walk: 0, drawn: true, bins: [["bed", "Wagon Bed", 200]] },
  coveredWagon:{ label: "Covered Wagon", group: "Vehicles", icon: "fa-trailer", size: "lg", ac: 15, hp: 45, walk: 0, drawn: true, bins: [["bed", "Wagon Bed", 250]] },
  canoe:       { label: "Canoe",        group: "Vehicles", icon: "fa-sailboat", size: "lg", ac: 11, hp: 20, walk: 0, swim: 20, fixedCarry: 600, bins: [["hull", "Hull", 80]] },
  rowboat:     { label: "Rowboat",      group: "Vehicles", icon: "fa-sailboat", size: "lg", ac: 11, hp: 50, walk: 0, swim: 15, fixedCarry: 1000, bins: [["hull", "Hull", 120]] },
}
export const kindOf = (key) => KINDS[key] || KINDS.ridingHorse

// Tack spots on an animal — two columns that line up like the Anti-Hammer body ([label, side, row, hint]).
export const SLOTS = {
  head:  ["Head", "l", 1, "bridle"],              body:    ["Body", "r", 1, "barding"],
  back:  ["Back", "l", 2, "saddle, pack saddle"], flanks:  ["Flanks", "r", 2, "saddlebags, panniers"],
  lside: ["Left side", "l", 3, "side harness"],   rside:   ["Right side", "r", 3, "side harness"],
  rear:  ["Rear", "l", 4, "bedroll straps"],      harness: ["Harness", "r", 4, "draft harness"],
}
export const SLOT_KEYS = Object.keys(SLOTS)

// Tack, recognised by NAME (dnd5e's own "Saddlebags", "Saddle, Riding", "Bit and bridle"… and ours). A per-item
// flag `flags.pendant-bridge.tack = { fits, bags, note }` wins over the name. bags: [key, label, spaces, longOnly].
export const TACK_RULES = [
  { re: /\bbit and bridle\b|\bbridle\b/i, fits: ["head"], bags: [] },
  { re: /barding/i, fits: ["body"], bags: [] },
  { re: /saddle,?\s*pack|pack\s*saddle/i, fits: ["back"], bags: [["frame", "Pack Frame", 16]], note: "no rider" },
  { re: /saddlebags?/i, large: /large|big/i, fits: ["flanks"], bags: [["L", "Left Saddlebag", 8], ["R", "Right Saddlebag", 8]] },
  { re: /panniers?/i, fits: ["flanks"], bags: [["L", "Left Pannier", 12], ["R", "Right Pannier", 12]] },
  { re: /saddle/i, fits: ["back"], bags: [], rider: true },
  { re: /bedroll straps?|rear pack/i, fits: ["rear"], bags: [["rear", "Rear Cargo", 6]] },
  { re: /side harness/i, fits: ["lside", "rside"], bags: [["side", "Side Harness", 4, true]], note: "long things" },
  { re: /draft harness|harness,?\s*draft|\byoke\b/i, fits: ["harness"], bags: [], note: "can pull a cart" },
]

/** Tack info for an item-ish `{ name, flags }` → { fits, bags, rider, note } or null (not tack). */
export function tackOf(item) {
  const f = item?.flags?.[MOD]?.tack
  if (f && Array.isArray(f.fits) && f.fits.length) return { fits: f.fits.filter(s => SLOTS[s]), bags: Array.isArray(f.bags) ? f.bags : [], rider: !!f.rider, note: f.note || "" }
  const name = String(item?.name || "")
  for (const r of TACK_RULES) if (r.re.test(name)) {
    let bags = r.bags
    if (r.large && r.large.test(name)) bags = bags.map(([k, l, n, lo]) => [k, l, Math.round(n * 1.5), lo])
    return { fits: r.fits.slice(), bags, rider: !!r.rider, note: r.note || (r.rider ? "rider seat" : "") }
  }
  return null
}

// The mount's Market tab: what in a market this kind can actually use. Animals → tack (a tack flag or a
// tack name) and anything the library tags "Mounts & tack" (feed, horseshoes, grooming…). Carts and
// boats → vehicle parts (dnd5e equipment of type "vehicle" that isn't tack) and siege weapons.
const TAGGED_TACK = /mounts?\s*(&|and)\s*tack/i
const ANIMAL_CARE = /\b(feed|fodder|oats|horseshoes?|grooming|horse blanket|nosebag)\b/i
const VEHICLE_TAG = /\b(vehicle|ship|boat|wagon|cart)\b/i
/** Item data (market row's item) → what it's for on a mount of `kind` ("Back", "Vehicle part"…) or null. */
export function fitsMount(kind, item) {
  const tags = [].concat(item?.flags?.[MOD]?.tags || []).map(String)
  const tack = tackOf(item)
  if (isAnimal(kind)) {
    if (tack?.fits.length) return [...new Set(tack.fits.map(s => SLOTS[s][0].replace(/^(Left|Right) side$/, "Side")))].join(" / ")
    if (tags.some(t => TAGGED_TACK.test(t)) || ANIMAL_CARE.test(String(item?.name || ""))) return "For the animal"
    return null
  }
  if (!KINDS[kind] || tack || tags.some(t => TAGGED_TACK.test(t))) return null
  const sub = item?.system?.type?.value
  if (item?.type === "equipment" && sub === "vehicle") return "Vehicle part"
  if (item?.type === "weapon" && sub === "siege") return "Mounted weapon"
  if (tags.some(t => VEHICLE_TAG.test(t))) return "Vehicle part"
  return null
}

export const abilityMod = (score) => Math.floor(((Number(score) || 10) - 10) / 2)

/** The size one step up (Beast of Burden / Powerful Build). */
export const sizeUp = (size) => SIZE_ORDER[Math.min(SIZE_ORDER.length - 1, Math.max(0, SIZE_ORDER.indexOf(size)) + 1)] || size

/**
 * Carry limit in pounds.
 * { kind, str, size, burden, override, pullerMaxes: [lb…] } → { max, rule }
 */
export function carryMax({ kind, str, size, burden, override, pullerMaxes }) {
  const k = kindOf(kind)
  if (override != null && override !== "" && Number.isFinite(Number(override)) && Number(override) > 0) return { max: Number(override), rule: "set by hand" }
  if (k.drawn) {
    const sum = (pullerMaxes || []).reduce((s, n) => s + (Number(n) || 0), 0)
    return { max: sum * DRAFT_MULT, rule: sum ? DRAFT_MULT + " × what pulls it" : "nothing pulling it" }
  }
  if (k.fixedCarry) return { max: k.fixedCarry, rule: "set by its kind" }
  const sz = (burden ?? k.burden) ? sizeUp(size || k.size) : (size || k.size)
  const s = Number(str) || 10
  return { max: s * 15 * (SIZE_MULT[sz] || 1), rule: "Str " + s + " × 15 × " + (SIZE_MULT[sz] || 1) + ((burden ?? k.burden) ? " (Beast of Burden)" : "") }
}

/** Pounds an item list weighs (items: { weight, qty }). */
export const totalWeight = (items) => Math.round(items.reduce((s, i) => s + (Number(i.weight) || 0) * (Number(i.qty) || 0), 0) * 100) / 100

/**
 * The bags a mount has right now.
 * items: [{ id, name, flags, slot }] (slot = the tack spot it is ON, or null) · kind key
 * → [{ id, label, cap, longOnly, where }]
 */
export function bagsOf(kind, items) {
  const k = kindOf(kind)
  if (k.bins) return k.bins.map(([key, label, cap]) => ({ id: key, label, cap, longOnly: false, where: "built in" }))
  const out = []
  for (const it of items) {
    if (!it.slot) continue
    const t = tackOf(it); if (!t || !t.fits.includes(it.slot)) continue
    for (const [key, label, cap, longOnly] of t.bags) {
      const side = key === "side" ? (it.slot === "lside" ? "Left " : "Right ") : ""
      out.push({ id: it.id + ":" + key, label: side + label, cap: Number(cap) || 0, longOnly: !!longOnly, where: "on " + SLOTS[it.slot][0] })
    }
  }
  return out
}

/**
 * Put things into bags: pinned first (when it fits), then biggest first into the first bag that takes it.
 * bags from bagsOf · units: [{ id, spaces, long }] · pins: { itemId: bagId }
 * → { bags: [{ ...bag, used, items: [unit] }], where: { itemId: bagId }, notPacked: [unit] }
 */
export function packBags(bags, units, pins) {
  const bs = bags.map(b => ({ ...b, used: 0, items: [] })), where = {}, notPacked = []
  const put = (u, b) => { const s = Math.max(0, Number(u.spaces) || 0); if (b.longOnly && !u.long) return false; if (b.used + s > b.cap) return false; b.used += s; b.items.push(u); where[u.id] = b.id; return true }
  const order = units.slice().sort((a, b) => (Number(b.spaces) || 0) - (Number(a.spaces) || 0) || String(a.id).localeCompare(String(b.id)))
  for (const u of order) {
    const pin = pins && pins[u.id], pb = pin && bs.find(b => b.id === pin)
    if (pb && put(u, pb)) continue
    // long things try the long-only bags first, everything else skips them
    const cands = bs.filter(b => !b.longOnly || u.long).sort((x, y) => (u.long ? Number(y.longOnly) - Number(x.longOnly) : 0))
    if (!cands.some(b => put(u, b))) notPacked.push(u)
  }
  return { bags: bs, where, notPacked }
}

/** Fallback spaces when Anti-Hammer's own rule isn't available: 1 space per 5 lb, at least 1. */
export const spacesByWeight = (weight, qty) => Math.max(1, Math.ceil(((Number(weight) || 0) * (Number(qty) || 1)) / 5))

/**
 * Lay a bag out as hexes (4 rows, column-major, biggest first — the Anti-Hammer bag look).
 * → { cols, rows, cells: [[itemId, [[c, r]…]]…] }
 */
const SHAPES = { 1: [[0, 0]], 2: [[0, 0], [1, 0]], 3: [[0, 0], [1, 0], [2, 0]], 4: [[0, 0], [1, 0], [0, 1], [1, 1]], 6: [[0, 0], [1, 0], [0, 1], [1, 1], [0, 2], [1, 2]] }
export function hexLayout(cap, units) {
  const rows = 4, cols = Math.max(1, Math.ceil(cap / rows)), valid = new Set(), occ = new Set(), cells = []
  for (let i = 0; i < cap; i++) valid.add(Math.floor(i / rows) + "," + (i % rows))
  for (const u of units.slice().sort((a, b) => (Number(b.spaces) || 0) - (Number(a.spaces) || 0) || String(a.id).localeCompare(String(b.id)))) {
    const n = Math.max(1, Math.ceil(Number(u.spaces) || 1)), sh = SHAPES[n] || Array.from({ length: n }, (_, i) => [Math.floor(i / rows), i % rows])
    let got = null
    for (let c = 0; c < cols && !got; c++) for (let r = 0; r < rows && !got; r++) {
      const cs = sh.map(([dc, dr]) => [c + dc, r + dr])
      if (cs.every(([x, y]) => valid.has(x + "," + y) && !occ.has(x + "," + y))) got = cs
    }
    if (!got) got = [...valid].filter(k => !occ.has(k)).slice(0, n).map(k => k.split(",").map(Number))
    got.forEach(([x, y]) => occ.add(x + "," + y)); cells.push([u.id, got])
  }
  return { cols, rows, cells }
}

/**
 * How a move of `n` from a stack lands.
 * src: { id, name, type, qty, tack } · target: [{ id, name, type, qty, tack }] · n
 * → { n, sourceLeft (0 = the source item goes), mergeInto: targetItemId | null }
 * Tack never merges (each saddle is its own thing); otherwise same name + same type stacks.
 */
export function planMove(src, target, n) {
  const have = Math.max(0, Math.floor(Number(src.qty) || 0)) || 1
  const take = Math.max(1, Math.min(have, Math.floor(Number(n) || have)))
  const norm = (s) => String(s || "").trim().toLowerCase()
  const same = src.tack ? null : (target || []).find(t => !t.tack && t.type === src.type && norm(t.name) === norm(src.name))
  return { n: take, sourceLeft: have - take, mergeInto: same ? same.id : null }
}

/** Put on: the slot must be one the tack fits; whatever else is on that slot comes off. → { ok, off: [itemId], why } */
export function planEquip(item, slot, items) {
  const t = tackOf(item)
  if (!t) return { ok: false, off: [], why: (item?.name || "That") + " isn't tack" }
  if (!t.fits.includes(slot)) return { ok: false, off: [], why: item.name + " goes on " + t.fits.map(s => SLOTS[s][0]).join(" or ") }
  return { ok: true, off: (items || []).filter(o => o.id !== item.id && o.slot === slot).map(o => o.id), why: "" }
}

/** Tack up: every carried piece of tack onto its first free slot. items: [{ id, name, flags, slot }] → { itemId: slot } */
export function planTackUp(items) {
  const taken = new Set(items.filter(i => i.slot).map(i => i.slot)), out = {}
  for (const i of items) {
    if (i.slot) continue
    const t = tackOf(i); if (!t) continue
    const s = t.fits.find(f => !taken.has(f)); if (s) { taken.add(s); out[i.id] = s }
  }
  return out
}

/**
 * Who may move things between two actors through the GM (the requester doesn't own both).
 * a, b: { isMount, ownerId (mount's owner character id), id, userLevel (requester's ownership level 0–3) }
 * Rule: one side must be the requester's (OWNER), the other a MOUNT they can at least see (OBSERVER) —
 * or a character that owns that mount (taking things back from a horse you can see).
 */
export function mayRelay(from, to) {
  const OWNER = 3, OBSERVER = 2
  const ok = (mine, other) => mine.userLevel >= OWNER && other.isMount && other.userLevel >= OBSERVER
  return ok(from, to) || ok(to, from)
}

// ── v0.160: the Mount is built ON dnd5e's vehicle (data + sheet) and uses Foundry's own ownership ──

/** dnd5e's own stat blocks for each animal kind (2024 "actors24" first, 2014 SRD "monsters" second). */
export const SRD = {
  ridingHorse: ["mmRidingHorse000", "rz8UTUnFT87BsAFR"], warhorse: ["mmWarhorse000000", "T1xZTDCGuvMBSq8d"],
  draftHorse: ["mmDraftHorse0000", "Bupo3E9X5Ptx6XeT"], pony: ["mmPony0000000000", "PHO4J98zK2p4KNyc"],
  mule: ["mmMule0000000000", "Vk7uHVkJ5b26gaTh"], camel: ["mmCamel000000000", "FQMFuzzSh73d0Nrd"],
  elephant: ["mmElephant000000", "jLPhaBnMtAbB5dp1"], mastiff: ["mmMastiff0000000", "YTpL2c3NO4sOn2UA"],
}
export const SRD_PACKS = ["dnd5e.actors24", "dnd5e.monsters"]
export const isAnimal = (key) => { const k = KINDS[key]; return !!k && !k.drawn && !k.bins }

/** dnd5e vehicle-shaped system data for a kind (stats from our table; animals get real 5e stats from SRD on top). */
export function kindVehicleSystem(key) {
  const kk = KINDS[key] ? key : "ridingHorse", k = KINDS[kk]
  const abilities = {}
  ABILITIES.forEach((a, i) => { abilities[a] = { value: k.abil ? k.abil[i] : (a === "str" || a === "dex" || a === "con" ? 10 : 0) } })
  return {
    kind: kk,
    abilities,
    traits: { size: k.size },
    details: { type: k.swim && !k.walk ? "water" : "land" },
    attributes: {
      ac: { flat: k.ac, calc: "flat" },
      hp: { value: k.hp, max: k.hp },
      movement: { speeds: { walk: k.walk || 0, swim: k.swim || 0 }, units: "ft" },   // dnd5e 6 keeps speeds under movement.speeds
      capacity: { cargo: { value: k.fixedCarry || null, units: "lb" } },
      travel: { time: isAnimal(kk) ? 8 : 24 },   // an animal travels a creature's 8-hour day, a boat can go all day
    },
  }
}

/**
 * An animal's carry thresholds in lb (5e: Str × 5 / 10 / 15 × size; Beast of Burden counts a size up).
 * Drawn vehicles and boats → null (dnd5e's own cargo / draft-animal rule applies).
 */
export function animalThresholds({ kind, str, size }) {
  if (!isAnimal(kind)) return null
  const k = KINDS[kind], sz = k.burden ? sizeUp(size || k.size) : (size || k.size), m = SIZE_MULT[sz] || 1, s = Number(str) || 10
  return { encumbered: s * 5 * m, heavilyEncumbered: s * 10 * m, maximum: s * 15 * m, mod: m }
}

/** Non-GM users who EXPLICITLY own a document (Configure Ownership), not via the "All players" default. */
export function playersOf(ownership, isGM) {
  return Object.entries(ownership || {}).filter(([id, lvl]) => id !== "default" && lvl >= 3 && !isGM(id)).map(([id]) => id)
}
/** A character and a mount belong together when one player explicitly owns both. */
export function sharesPlayer(charOwnership, mountOwnership, isGM) {
  const mine = new Set(playersOf(charOwnership, isGM))
  return playersOf(mountOwnership, isGM).some(id => mine.has(id))
}

/** Best guess of a kind from a name ("Riding Horse", "1 horse cart", "Covered Wagon", "Bull"…). */
export function guessKind(name) {
  const n = String(name || "").toLowerCase()
  if (/covered|roofed/.test(n) && /wagon|cart/.test(n)) return "coveredWagon"
  if (/wagon/.test(n)) return "wagon"
  if (/cart|carriage/.test(n)) return "cart"
  if (/canoe/.test(n)) return "canoe"
  if (/row\s*boat|boat/.test(n)) return "rowboat"
  if (/war\s*horse/.test(n)) return "warhorse"
  if (/draft|bull|\box\b|oxen/.test(n)) return "draftHorse"
  if (/pony/.test(n)) return "pony"
  if (/mule|donkey/.test(n)) return "mule"
  if (/camel/.test(n)) return "camel"
  if (/elephant|mammoth/.test(n)) return "elephant"
  if (/mastiff|dog|hound|wolf/.test(n)) return "mastiff"
  return "ridingHorse"
}

/**
 * "Make it a Mount": system data for our type from an existing dnd5e actor.
 * from: { type: "npc"|"vehicle"|…, name, system (source), prepared: { ac, hpMax, size } }
 * A vehicle's data already IS vehicle-shaped (kept whole); an NPC's stats are carried over.
 */
export function mountSystemFrom(from, kind) {
  const kk = KINDS[kind] ? kind : guessKind(from.name)
  if (from.type === "vehicle") return { ...(from.system || {}), kind: kk }
  const base = kindVehicleSystem(kk), s = from.system || {}, p = from.prepared || {}
  for (const a of ABILITIES) if (s.abilities?.[a]?.value != null) base.abilities[a] = { value: Number(s.abilities[a].value) || 0 }
  if (p.ac != null) base.attributes.ac = { flat: Number(p.ac) || 10, calc: "flat" }
  const hp = Number(s.attributes?.hp?.max ?? p.hpMax)
  if (hp > 0) base.attributes.hp = { value: Math.min(Number(s.attributes?.hp?.value ?? hp) || hp, hp), max: hp }
  const mv = s.attributes?.movement || {}, sp = mv.speeds || mv   // dnd5e 6: movement.speeds.walk (older data: movement.walk)
  base.attributes.movement.speeds = { ...base.attributes.movement.speeds, ...Object.fromEntries(["walk", "swim", "fly", "climb", "burrow"].filter(k => sp[k] != null && sp[k] !== "").map(k => [k, sp[k]])) }
  if (s.traits?.size || p.size) base.traits.size = s.traits?.size || p.size
  if (s.details?.biography) base.details.biography = s.details.biography
  if (s.currency) base.currency = s.currency
  return base
}

/** v0.159.0 mounts (our own little schema) → the dnd5e-vehicle shape. Pure; returns the same object when nothing to do. */
export function migrateOldMount(source) {
  if (!source || typeof source !== "object" || !("owner" in source || "attacks" in source || "pulledBy" in source || typeof source.size === "string" || typeof source.description === "string")) return source
  const s = { ...source }
  if (typeof s.size === "string") { s.traits = { ...(s.traits || {}), size: s.size }; delete s.size }
  const at = s.attributes = { ...(s.attributes || {}) }
  if (at.ac && at.ac.value != null && at.ac.flat == null) at.ac = { flat: at.ac.value, calc: "flat" }
  if (at.carry != null) { at.capacity = { ...(at.capacity || {}), cargo: { value: at.carry, units: "lb" } } }
  if (at.movement && !at.movement.speeds) { const { walk, swim, fly, units } = at.movement; at.movement = { speeds: { walk: walk || 0, swim: swim || 0, fly: fly || 0 }, units: units || "ft" } }
  delete at.carry
  if (typeof s.description === "string") { s.details = { ...(s.details || {}), biography: { value: s.description, public: "" } }; delete s.description }
  delete s.owner; delete s.pulledBy; delete s.attacks
  return s
}
