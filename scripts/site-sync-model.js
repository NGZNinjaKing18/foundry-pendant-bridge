// Pure: a Foundry (dnd5e) actor + its Anti-Hammer layout → what the player site draws (2026-12-13).
// No Foundry globals here, so it is tested in Node (test/site-sync-model.test.mjs). site-sync.js feeds it.
//
// SHEET  { cls, level, prof, speed, ac, hp:{value,max,temp}, ab:{str…}, saves:[k], saveTot:{k:n},
//          skills:[[label, ability, proficiency×, total]], slots:[[level, max, left]], hitDice, hdLeft,
//          features:[[name, note]], conditions:[], death:[ok, fail] }
// INV    { bronze, cap, bags:[{id,name,on,spaces,note,only?,always?}], storage:[{name,n}],
//          items:[{id,name,kind,type,img,qty,lb,size,bronze,eq,attuned,at,bag?,props}] }
//          at = "slot:<site slot>" | "bag:<bin id>" | "stored" (a chest, a mount) | "" (carried loose)

export const PRICE_RATES = { pp: 25000, gp: 2500, ep: 1250, sp: 100, cp: 1 }   // Albuna: 100 bronze = 1 silver, 25 silver = 1 gold
export const coinsToBronze = (c) => Object.entries(PRICE_RATES).reduce((n, [k, r]) => n + Math.max(0, Math.floor(Number(c?.[k]) || 0)) * r, 0)
const priceBronze = (p) => {
  if (p == null) return 0
  if (typeof p === "number") return Math.round(p * PRICE_RATES.gp)
  return Math.round((Number(p.value) || 0) * (PRICE_RATES[p.denomination] || PRICE_RATES.gp))
}

// Anti-Hammer body spots → the site's (same places on the figure: left column, right column).
export const SITE_SLOT = { Head: "head", Face: "face", Neck: "neck", Chest: "armour", Clothes: "clothes", Back: "back", Belt: "belt",
  LHip: "lhip", RHip: "rhip", LHand: "main", RHand: "off", Feet: "feet", LRing: "lring", RRing: "rring" }
const KIND = { Weapon: "weapon", Armor: "armour", Clothing: "armour", Tool: "tool", Consumable: "consumable", Container: "bag", Cargo: "bag" }

const SKILL_LABEL = { acr: "Acrobatics", ani: "Animal Handling", arc: "Arcana", ath: "Athletics", dec: "Deception", his: "History",
  ins: "Insight", itm: "Intimidation", inv: "Investigation", med: "Medicine", nat: "Nature", prc: "Perception", prf: "Performance",
  per: "Persuasion", rel: "Religion", slt: "Sleight of Hand", ste: "Stealth", sur: "Survival" }
const ABS = ["str", "dex", "con", "int", "wis", "cha"]
const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d)
const text = (v, max = 120) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max)

/** Max HP as the dnd5e sheet shows it: the prepared max plus temporary max HP (dnd5e 3+ has it as effectiveMax). */
export function hpMax(hp = {}) {
  if (Number.isFinite(Number(hp.effectiveMax))) return Math.max(0, Number(hp.effectiveMax))
  return Math.max(0, num(hp.max) + num(hp.tempmax))
}

/** `system` = the actor's PREPARED system data; `items` = [{ name, type, system }]; `statuses` = condition ids. */
export function sheetFrom({ system: s = {}, items = [], statuses = [], skillLabels = {} }) {
  const a = s.attributes || {}
  const classes = items.filter(i => i.type === "class")
  const lv = classes.reduce((n, c) => n + num(c.system?.levels), 0) || num(s.details?.level)
  let hdMax = 0, hdLeft = 0; const dice = []
  for (const c of classes) {
    const n = num(c.system?.levels), den = c.system?.hd?.denomination || c.system?.hitDice || ""
    const spent = num(c.system?.hd?.spent ?? c.system?.hitDiceUsed)
    hdMax += n; hdLeft += Math.max(0, n - spent); if (den) dice.push(n + den)
  }
  const ab = {}, saves = [], saveTot = {}
  for (const k of ABS) {
    const x = s.abilities?.[k] || {}
    ab[k] = num(x.value, 10)
    if (num(x.proficient) > 0) saves.push(k)
    const t = x.save?.value ?? x.save
    if (Number.isFinite(Number(t))) saveTot[k] = Number(t)
  }
  const skills = Object.entries(s.skills || {}).map(([k, x]) => [skillLabels[k] || SKILL_LABEL[k] || k, x?.ability || "", num(x?.value), num(x?.total, NaN)])
    .map(r => (Number.isFinite(r[3]) ? r : r.slice(0, 3))).sort((x, y) => String(x[0]).localeCompare(String(y[0])))
  const slots = []
  for (let l = 1; l <= 9; l++) { const x = s.spells?.["spell" + l]; const max = num(x?.max); if (max > 0) slots.push([l, max, Math.min(max, num(x?.value))]) }
  const pact = s.spells?.pact
  if (num(pact?.max) > 0) slots.push(["pact " + num(pact.level, 1), num(pact.max), Math.min(num(pact.max), num(pact.value))])
  const features = items.filter(i => i.type === "feat").slice(0, 60).map(i => {
    const u = i.system?.uses || {}, max = num(u.max)
    const left = u.value != null ? num(u.value) : max - num(u.spent)
    return [text(i.name, 80), max > 0 ? `${left}/${max}` : ""]
  })
  const walk = a.movement?.walk
  return {
    cls: classes.map(c => `${text(c.name, 40)} ${num(c.system?.levels)}`).join(" / ") || "",
    level: lv, prof: num(a.prof, 2), speed: walk ? `${walk} ${a.movement?.units || "ft"}` : "",
    ac: num(a.ac?.value, 10), hp: { value: num(a.hp?.value), max: hpMax(a.hp), temp: num(a.hp?.temp) },
    ab, saves, saveTot, skills, slots, hitDice: dice.join(" + "), hdMax, hdLeft, features,
    conditions: Array.from(statuses || []).map(x => text(x, 30)).slice(0, 30),
    death: [num(a.death?.success), num(a.death?.failure)],
  }
}

/**
 * The Anti-Hammer layout as the bridge builds it for the sheet (read-only parts of ahBuildPanel):
 * items [{id,name,type,img,qty,spaces}], metaById {id:{carryType}}, worn {itemId: spot}, back [itemId],
 * bins [{binId,label,kind,cap,types,zone,location}], placed Map|{uid:{bin,of?}}, units [{uid,itemId}],
 * raw {itemId: {system}} for weight/price/equipped, currency, cap (lb).
 */
export function invFrom({ items = [], metaById = {}, worn = {}, back = [], bins = [], placed = {}, units = [], raw = {}, currency = {}, cap = 0 }) {
  const P = placed instanceof Map ? Object.fromEntries(placed) : (placed || {})
  const binOfItem = {}, storeIds = new Set(bins.filter(b => b.zone === "storage").map(b => b.binId))
  for (const u of units) { const p = P[u.uid]; if (p && !p.of && p.bin && !binOfItem[u.itemId]) binOfItem[u.itemId] = p.bin }
  const backSet = new Set(back)
  const onOf = (itemId) => (worn[itemId] ? SITE_SLOT[worn[itemId]] || "" : backSet.has(itemId) ? "back" : "")
  const bags = [], storage = []
  for (const b of bins) {
    if (b.zone === "storage") {
      const n = units.filter(u => { const p = P[u.uid]; return p && !p.of && p.bin === b.binId }).length
      storage.push({ name: text(b.label + (b.location ? " at " + b.location : ""), 120), n })
      continue
    }
    const itemId = b.binId.startsWith("it:") ? b.binId.slice(3) : null
    const on = itemId ? onOf(itemId) : ""
    bags.push({ id: b.binId, name: text(b.label, 60), on, spaces: Math.max(0, Math.round(num(b.cap))),
      note: on ? "on " + on[0].toUpperCase() + on.slice(1) : b.kind === "str" ? "raw strength" : "",
      ...(Array.isArray(b.types) && b.types.length ? { only: b.types.slice(0, 6) } : {}), ...(itemId ? {} : { always: true }) })
  }
  const bagIds = new Set(bags.map(b => b.id))
  const out = items.map(it => {
    const sys = raw[it.id]?.system || {}, m = metaById[it.id] || {}
    const on = onOf(it.id)
    const at = on ? "slot:" + on : binOfItem[it.id] && bagIds.has(binOfItem[it.id]) ? "bag:" + binOfItem[it.id] : storeIds.has(binOfItem[it.id]) ? "stored" : ""
    const props = Array.isArray(sys.properties) ? sys.properties : sys.properties && typeof sys.properties === "object" ? Object.keys(sys.properties).filter(k => sys.properties[k]) : []
    return {
      id: it.id, name: text(it.name, 80), kind: KIND[m.carryType] || "other", type: it.type, img: typeof it.img === "string" ? it.img : "",
      qty: Math.max(1, num(it.qty, 1)), lb: num(sys.weight?.value ?? sys.weight), size: Math.max(1, Math.ceil(num(it.spaces, 1))),
      bronze: priceBronze(sys.price), eq: !!on || !!sys.equipped, attuned: sys.attuned === true || num(sys.attunement) === 2,
      at, ...(bagIds.has("it:" + it.id) ? { bag: "it:" + it.id } : {}), props: props.slice(0, 12).map(String),
    }
  })
  return { bronze: coinsToBronze(currency), cap: Math.round(num(cap)), bags, storage, items: out }
}

// ── At the table (2026-12-14): HP changes and rolls made on the site ──────────────────────────────

/** HP after a change from the site. `delta` < 0 = damage (temp HP first), > 0 = healing (never past max). */
export function hpAfter(hp = {}, delta = 0) {
  const max = Math.max(0, num(hp.max)), d = Math.trunc(num(delta))
  let value = Math.max(0, num(hp.value)), temp = Math.max(0, num(hp.temp))
  if (d < 0) { const off = Math.min(temp, -d); temp -= off; value = Math.max(0, value - (-d - off)) }
  else if (d > 0) value = max > 0 ? Math.min(max, value + d) : value + d
  return { value, temp }
}

/** A site roll (the site server rolled the die) as Foundry's Roll JSON, so the chat card shows that same die. */
export function rollJson(op = {}) {
  const d = Math.min(20, Math.max(1, Math.trunc(num(op.d, 1)))), mod = Math.trunc(num(op.mod))
  const terms = [{ class: "Die", options: {}, evaluated: true, number: 1, faces: 20, modifiers: [], results: [{ result: d, active: true }] }]
  if (mod) terms.push({ class: "OperatorTerm", options: {}, evaluated: true, operator: mod < 0 ? "-" : "+" },
    { class: "NumericTerm", options: {}, evaluated: true, number: Math.abs(mod) })
  return { class: "Roll", options: {}, dice: [], formula: mod ? `1d20 ${mod < 0 ? "-" : "+"} ${Math.abs(mod)}` : "1d20", terms, total: d + mod, evaluated: true }
}

/** Old rolls are dropped, not posted late: a roll only means something at the moment it was made. */
export const ROLL_FRESH_MS = 2 * 60_000
export const rollIsFresh = (op, now = Date.now()) => !!op && now - num(op.at) <= ROLL_FRESH_MS
