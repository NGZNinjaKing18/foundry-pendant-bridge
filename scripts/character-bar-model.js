// ──────────────────────────────────────────────────────────────
// Character bar, the pure half (no Foundry globals; tested in tests/character-bar.test.mjs).
// Reads a dnd5e actor (checked against dnd5e 6.0.5) into what the bar draws, and works out
// what greys out. The Foundry half is character-bar.js.
// ──────────────────────────────────────────────────────────────

export const MOD = "pendant-bridge"
export const PIN_COUNT = 3
/** The three tiny save buttons on the right, top to bottom. */
export const SAVES = [{ key: "dex", label: "DEX" }, { key: "str", label: "STR" }, { key: "con", label: "CON" }]
/** Spell methods (dnd5e `system.method`) that never spend a slot. */
const FREE_METHODS = new Set(["atwill", "innate", "ritual"])
/** Item types that can't go in a box. */
export const NOT_USABLE = new Set(["class", "subclass", "background", "race", "container", "loot"])

const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d }
export const esc = (s) => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]))

/** Uses left on an item (charges): null when it has none. dnd5e 4+ derives `value` = max − spent. */
export function usesLeft(item) {
  const u = item?.system?.uses
  const max = num(u?.max)
  if (!max) return null
  if (u.value !== undefined && u.value !== null) return num(u.value)
  return max - num(u.spent)
}

/** The spell's casting method: dnd5e 5+ `system.method`, older `preparation.mode`. */
const methodOf = (sys) => sys.method ?? (sys.preparation?.mode === "prepared" || sys.preparation?.mode === "always" ? "spell" : sys.preparation?.mode) ?? "spell"

/** Spell slots left that could cast a spell of this level (any higher slot can upcast; pact slots too). */
export function slotsFor(lvl, actor, method = "spell") {
  const sp = actor?.system?.spells || {}
  const pact = num(sp.pact?.level) >= lvl ? num(sp.pact?.value) : 0
  if (method === "pact") return pact
  let n = 0
  for (let l = lvl; l <= 9; l++) n += num(sp[`spell${l}`]?.value)
  return n + pact
}

/**
 * Can this item be used right now? → { ok, left, why }.
 * ok = false turns the box grey; left = a number to show in the corner (charges), or null.
 */
export function status(item, actor) {
  if (!item) return { ok: false, left: null, why: "" }
  const sys = item.system || {}
  const left = usesLeft(item)
  if (item.type === "spell") {
    const lvl = num(sys.level)
    const method = methodOf(sys)
    if (lvl === 0 || FREE_METHODS.has(method)) {
      return left === null ? { ok: true, left: null, why: "" } : { ok: left > 0, left, why: left > 0 ? "" : "no uses" }
    }
    const slots = slotsFor(lvl, actor, method)
    return { ok: slots > 0, left: null, why: slots > 0 ? "" : "no slots" }
  }
  if (item.type === "consumable" && sys.quantity !== undefined && num(sys.quantity) <= 0) return { ok: false, left: 0, why: "none left" }
  if (left === null) return { ok: true, left: null, why: "" }
  return { ok: left > 0, left, why: left > 0 ? "" : "no charges" }
}
export const available = (item, actor) => status(item, actor).ok

// ── What a box can hold ──────────────────────────────────────────────────────
// A box holds a "ref": "item:<id>" (or a bare item id, as v0.159.11–12 saved them), "skill:<key>",
// "save:<ability>" or "check:<ability>". Keys are dnd5e's (checked against 6.0.5).
export const SKILLS = {
  acr: ["Acrobatics", "fa-person-falling"], ani: ["Animal Handling", "fa-paw"], arc: ["Arcana", "fa-wand-sparkles"],
  ath: ["Athletics", "fa-person-running"], dec: ["Deception", "fa-masks-theater"], his: ["History", "fa-landmark"],
  ins: ["Insight", "fa-face-meh"], itm: ["Intimidation", "fa-face-angry"], inv: ["Investigation", "fa-magnifying-glass"],
  med: ["Medicine", "fa-kit-medical"], nat: ["Nature", "fa-leaf"], prc: ["Perception", "fa-eye"],
  prf: ["Performance", "fa-music"], per: ["Persuasion", "fa-comments"], rel: ["Religion", "fa-hands-praying"],
  slt: ["Sleight of Hand", "fa-hand-sparkles"], ste: ["Stealth", "fa-user-ninja"], sur: ["Survival", "fa-compass"],
}
export const ABILITIES = { str: "Strength", dex: "Dexterity", con: "Constitution", int: "Intelligence", wis: "Wisdom", cha: "Charisma" }
const SHORT = { acr: "ACR", ani: "ANI", arc: "ARC", ath: "ATH", dec: "DEC", his: "HIS", ins: "INS", itm: "ITM", inv: "INV", med: "MED",
  nat: "NAT", prc: "PRC", prf: "PRF", per: "PER", rel: "REL", slt: "SLT", ste: "STE", sur: "SUR" }

/** "skill:prc" → { t: "skill", k: "prc" }; a bare id → an item. null = empty. */
export function parseRef(ref) {
  if (!ref || typeof ref !== "string") return null
  const i = ref.indexOf(":")
  if (i < 0) return { t: "item", k: ref }
  const t = ref.slice(0, i), k = ref.slice(i + 1)
  if (t === "item" && k) return { t, k }
  if (t === "skill" && SKILLS[k]) return { t, k }
  if ((t === "save" || t === "check") && ABILITIES[k]) return { t, k }
  return null
}

/** A ref read off the actor: what the box shows. null = empty (or the item is gone). */
export function resolve(ref, actor) {
  const r = parseRef(ref)
  if (!r) return null
  const ab = actor?.system?.abilities?.[r.k] || {}
  if (r.t === "item") {
    const item = actor?.items?.get?.(r.k)
    if (!item) return null
    return { ref, t: "item", id: item.id, name: item.name, img: item.img || "icons/svg/item-bag.svg",
      kind: item.type === "spell" ? (num(item.system?.level) ? `Level ${item.system.level}` : "Cantrip") : item.type === "weapon" ? "Weapon" : "Item",
      abbr: item.name.slice(0, 3).toUpperCase(), mod: null, ...status(item, actor) }
  }
  const base = { ref, t: r.t, key: r.k, ok: true, left: null, why: "" }
  if (r.t === "skill") {
    const sk = actor?.system?.skills?.[r.k] || {}
    return { ...base, name: SKILLS[r.k][0], icon: SKILLS[r.k][1], kind: "Skill", abbr: SHORT[r.k], mod: num(sk.total ?? sk.mod) }
  }
  if (r.t === "save") {
    const mod = ab.save?.value ?? (typeof ab.save === "number" ? ab.save : ab.mod)
    return { ...base, name: `${r.k.toUpperCase()} save`, icon: "fa-shield-halved", kind: "Save", abbr: r.k.toUpperCase(), label: r.k.toUpperCase(), mod: num(mod) }
  }
  return { ...base, name: ABILITIES[r.k], icon: "fa-dice-d20", kind: "Check", abbr: r.k.toUpperCase(), mod: num(ab.mod) }
}

/** Is this actor in a running fight? (combats = game.combats.contents) */
export function inFight(actorId, combats = []) {
  return combats.some(c => c.started && [...(c.combatants ?? [])].some(cb => cb.actorId === actorId || cb.actor?.id === actorId))
}

// ── What's saved (on the actor) ──────────────────────────────────────────────
/** Each face keeps its own boxes: { primary, secondary, pins: [×3], small: [×3] } of refs. */
export const FACES = {
  combat: { flag: "charBar", primary: null, secondary: null, pins: [null, null, null], small: ["save:dex", "save:str", "save:con"] },
  out: { flag: "charBarOut", primary: "skill:prc", secondary: "skill:inv", pins: [null, null, null], small: ["skill:ste", "skill:ins", "skill:sur"] },
}
export function savedBar(actor, face = "combat") {
  const d = FACES[face] || FACES.combat
  const f = actor?.getFlag?.(MOD, d.flag) || {}
  const has = (k) => Object.prototype.hasOwnProperty.call(f, k)
  const list = (k) => Array.from({ length: PIN_COUNT }, (_, i) => (Array.isArray(f[k]) && i < f[k].length ? f[k][i] : d[k][i]) || null)
  return { primary: has("primary") ? f.primary || null : d.primary, secondary: has("secondary") ? f.secondary || null : d.secondary,
    pins: list("pins"), small: list("small") }
}

function vitals(actor) {
  const hp = actor?.system?.attributes?.hp || {}
  const max = hp.effectiveMax !== undefined ? num(hp.effectiveMax) : num(hp.max) + num(hp.tempmax)
  const value = num(hp.value), temp = num(hp.temp)
  return { id: actor?.id, name: actor?.name || "", img: actor?.img || "icons/svg/mystery-man.svg",
    hp: { value, max, temp, pct: max > 0 ? Math.max(0, Math.min(100, Math.round(value / max * 100))) : 0 } }
}

/** Everything the combat face draws. */
export function barView(actor) {
  const saved = savedBar(actor, "combat")
  const small = saved.small.map(r => resolve(r, actor))
  return {
    ...vitals(actor), face: "combat",
    ac: actor?.system?.attributes?.ac?.value ?? "-",
    primary: resolve(saved.primary, actor), secondary: resolve(saved.secondary, actor),
    pins: saved.pins.map(r => resolve(r, actor)),
    small,
    saves: small.map(e => e ? { key: e.key, label: e.abbr, mod: e.mod } : null),   // older name, kept for callers
  }
}

/** Everything the out-of-combat face draws. */
export function outView(actor) {
  const saved = savedBar(actor, "out")
  const hd = actor?.system?.attributes?.hd || {}
  return {
    ...vitals(actor), face: "out",
    passive: actor?.system?.skills?.prc?.passive ?? "-",
    hd: hd.max ? { value: num(hd.value), max: num(hd.max) } : null,
    primary: resolve(saved.primary, actor), secondary: resolve(saved.secondary, actor),
    pins: saved.pins.map(r => resolve(r, actor)),
    small: saved.small.map(r => resolve(r, actor)),
  }
}

export const signed = (n) => (n >= 0 ? "+" : "−") + Math.abs(n)

/** Typed into the health box: "12" sets it, "+4" / "-3" move it. null = not a number. Clamped to 0..max. */
export function parseHp(text, current, max) {
  const t = String(text ?? "").trim().replace(/[−–]/g, "-").replace(/\s+/g, "")
  if (!/^[+-]?\d+$/.test(t)) return null
  const n = /^[+-]/.test(t) ? current + parseInt(t, 10) : parseInt(t, 10)
  return Math.max(0, max > 0 ? Math.min(max, n) : n)
}

/** Health bar colour band, like the token bar: high / mid / low. */
export const hpBand = (pct) => (pct > 50 ? "high" : pct > 25 ? "mid" : "low")

// ── Markup ───────────────────────────────────────────────────────────────────
const tip = (e, empty) => e ? `${e.name}${e.mod !== null && e.mod !== undefined ? ` ${signed(e.mod)}` : ""}${e.why ? ` (${e.why})` : ""}` : empty
const cls = (e) => e ? (e.ok ? "" : " unavailable") : " empty"
const count = (e) => e && e.left !== null && e.left !== undefined ? `<span class="pb-cb-count">${e.left}</span>` : ""
const attrs = (slot, i, e, empty) => `data-slot="${slot}"${i !== undefined ? ` data-i="${i}"` : ""}${e ? ` data-ref="${esc(e.ref)}"` : ""} data-tooltip="${esc(tip(e, empty))}"`
/** A square box's face: the picture, or the number and the name. */
const face = (e) => !e ? "" : e.t === "item"
  ? `<img src="${esc(e.img)}" alt="" draggable="false">${count(e)}`
  : `<span class="pb-cb-text"><b>${signed(e.mod)}</b><small>${esc(e.name)}</small></span>`
const spare = (e, empty) => `<div class="pb-cb-spare${cls(e)}${e && e.t !== "item" ? " pb-cb-spare-text" : ""}" ${attrs("secondary", undefined, e, empty)}>${
  !e ? "" : e.t === "item" ? `<img src="${esc(e.img)}" alt="" draggable="false">` : esc(e.abbr)}</div>`
const hpStrip = (v) => `<div class="pb-cb-hp ${hpBand(v.hp.pct)}" data-slot="hp" role="button" tabindex="0" data-tooltip="Hit points">
    <div class="pb-cb-hp-fill" style="width:${v.hp.pct}%"></div>
    <span class="pb-cb-hp-text">${v.hp.value} / ${v.hp.max}${v.hp.temp ? ` <span class="pb-cb-hp-temp">+${v.hp.temp}</span>` : ""}</span>
  </div>`

/** The combat face. Boxes: art (1) + AC (3), weapon (2) + its small spare, three picks (4), small checks (5–7), health (8). */
export function barHtml(v) {
  const small = v.small ?? v.saves.map(s => s && { key: s.key, abbr: s.label, name: `${s.label} save`, mod: s.mod, ref: `save:${s.key}` })
  return `<div class="pb-cb-bar pb-cb-combat" data-actor="${esc(v.id)}" data-tooltip-class="pb-cb-tip">
  <div class="pb-cb-main">
    <div class="pb-cb-art" data-slot="art" data-tooltip="${esc(v.name)}"><img src="${esc(v.img)}" alt="" draggable="false"><span class="pb-cb-ac" data-tooltip="AC">${esc(v.ac)}</span></div>
    <div class="pb-cb-weapon-wrap">
      <div class="pb-cb-slot pb-cb-weapon${cls(v.primary)}" ${attrs("primary", undefined, v.primary, "Weapon")}>${face(v.primary)}</div>
      ${spare(v.secondary, "Spare")}
    </div>
    ${v.pins.map((p, i) => `<div class="pb-cb-slot pb-cb-pin${cls(p)}" ${attrs("pin", i, p, "Spell or feature")}>${face(p)}</div>`).join("")}
    <div class="pb-cb-saves">${small.map((s, i) => `<button type="button" class="pb-cb-save${s ? "" : " empty"}" ${attrs("small", i, s, "Check")} ${s?.key ? `data-save="${esc(s.key)}"` : ""}>${s ? esc(s.abbr) : "+"}</button>`).join("")}</div>
  </div>
  ${hpStrip(v)}
</div>`
}

/** One wide tile (out of combat): picture or icon · name + kind · number. */
const tile = (e, slot, i, empty, extra = "") => `<div class="pb-cb-tile${cls(e)}${extra ? " has-spare" : ""}" ${attrs(slot, i, e, empty)}>
      <span class="pb-cb-ic">${!e ? "" : e.t === "item" ? `<img src="${esc(e.img)}" alt="" draggable="false">` : `<i class="fa-solid ${e.icon}"></i>`}</span>
      <span class="pb-cb-nm"><b>${e ? esc(e.name) : empty}</b>${e ? `<small>${esc(e.kind)}</small>` : ""}</span>${e && e.mod !== null ? `<span class="pb-cb-md">${signed(e.mod)}</span>` : ""}${count(e)}${extra}</div>`

/** The out-of-combat face: art + passive Perception tab, 2 × 2 tiles, one box of small checks, health + rests. */
export function outHtml(v) {
  return `<div class="pb-cb-bar pb-cb-out" data-actor="${esc(v.id)}" data-tooltip-class="pb-cb-tip">
  <div class="pb-cb-main">
    <div class="pb-cb-art" data-slot="art" data-tooltip="${esc(v.name)}"><img src="${esc(v.img)}" alt="" draggable="false"><span class="pb-cb-pp" data-tooltip="Passive Perception"><i class="fa-solid fa-eye"></i>${esc(v.passive)}</span></div>
    <div class="pb-cb-tiles">
      ${tile(v.primary, "primary", undefined, "Choose…", spare(v.secondary, "Spare"))}
      ${v.pins.map((p, i) => tile(p, "pin", i, "Choose…")).join("")}
    </div>
    <div class="pb-cb-rows">${v.small.map((s, i) => `<div class="pb-cb-row${s ? "" : " empty"}" role="button" tabindex="0" ${attrs("small", i, s, "Check")}><span>${s ? esc(s.name) : "+"}</span>${s ? `<b>${signed(s.mod)}</b>` : ""}</div>`).join("")}</div>
  </div>
  <div class="pb-cb-hprow">
    ${hpStrip(v)}
    <button type="button" class="pb-cb-rest" data-rest="short" data-tooltip="Short rest"><i class="fa-solid fa-mug-hot"></i>Short${v.hd ? ` <span>${v.hd.value}/${v.hd.max}</span>` : ""}</button>
    <button type="button" class="pb-cb-rest" data-rest="long" data-tooltip="Long rest"><i class="fa-solid fa-bed"></i>Long</button>
  </div>
</div>`
}

// ── Session start: which of my characters plays this campaign ───────────────
/**
 * The character a player plays in a campaign, from the actors they own:
 *  1. a member of the campaign's linked party group, 2. a name on the campaign's party list,
 *  3. their assigned Foundry character. Where several fit, the assigned one wins.
 * owned = [{ id, name }] (this user's own characters). → an id or null.
 */
export function sessionActor({ owned = [], groupIds = [], partyNames = [], assignedId = null } = {}) {
  const pick = (list) => (list.length ? (list.find(a => a.id === assignedId) || list[0]).id : null)
  const low = (s) => String(s ?? "").trim().toLowerCase()
  const names = new Set(partyNames.map(low).filter(Boolean))
  return pick(owned.filter(a => groupIds.includes(a.id)))
    ?? pick(owned.filter(a => names.has(low(a.name))))
    ?? (owned.some(a => a.id === assignedId) ? assignedId : null)
}

/** The running session this player is in, from their roster slice (another campaign's = none). */
export function mySession(roster) {
  const a = roster?.active
  return a && a.id && a.id !== "_other" ? String(a.id) : null
}
