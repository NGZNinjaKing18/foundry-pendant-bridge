// ──────────────────────────────────────────────────────────────
// Character bar — the pure half (no Foundry globals; tested in tests/character-bar.test.mjs).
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
      return left === null ? { ok: true, left: null, why: "" } : { ok: left > 0, left, why: left > 0 ? "" : "no uses left" }
    }
    const slots = slotsFor(lvl, actor, method)
    return { ok: slots > 0, left: null, why: slots > 0 ? "" : "no spell slots left" }
  }
  if (item.type === "consumable" && sys.quantity !== undefined && num(sys.quantity) <= 0) return { ok: false, left: 0, why: "none left" }
  if (left === null) return { ok: true, left: null, why: "" }
  return { ok: left > 0, left, why: left > 0 ? "" : "no charges left" }
}
export const available = (item, actor) => status(item, actor).ok

/** The saved bar choices for an actor: { primary, secondary, pins:[id|null ×3] } (item ids). */
export function savedBar(actor) {
  const f = actor?.getFlag?.(MOD, "charBar") || {}
  const pins = Array.from({ length: PIN_COUNT }, (_, i) => f.pins?.[i] || null)
  return { primary: f.primary || null, secondary: f.secondary || null, pins }
}

const itemById = (actor, id) => (id ? actor?.items?.get?.(id) ?? null : null)
function slot(item, actor) {
  if (!item) return null
  const s = status(item, actor)
  return { id: item.id, name: item.name, img: item.img || "icons/svg/item-bag.svg", ...s }
}

/** Everything the bar draws. */
export function barView(actor) {
  const hp = actor?.system?.attributes?.hp || {}
  const max = hp.effectiveMax !== undefined ? num(hp.effectiveMax) : num(hp.max) + num(hp.tempmax)
  const value = num(hp.value), temp = num(hp.temp)
  const saved = savedBar(actor)
  return {
    id: actor?.id, name: actor?.name || "", img: actor?.img || "icons/svg/mystery-man.svg",
    ac: actor?.system?.attributes?.ac?.value ?? "—",
    hp: { value, max, temp, pct: max > 0 ? Math.max(0, Math.min(100, Math.round(value / max * 100))) : 0 },
    primary: slot(itemById(actor, saved.primary), actor),
    secondary: slot(itemById(actor, saved.secondary), actor),
    pins: saved.pins.map(id => slot(itemById(actor, id), actor)),
    saves: SAVES.map(s => {
      const a = actor?.system?.abilities?.[s.key] || {}
      const mod = a.save?.value ?? (typeof a.save === "number" ? a.save : a.mod) ?? 0
      return { ...s, mod: num(mod) }
    }),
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

const tip = (s, empty) => s ? `${s.name}${s.why ? ` — ${s.why}` : ""}` : empty
const cls = (s) => s ? (s.ok ? "" : " unavailable") : " empty"
const face = (s) => s ? `<img src="${esc(s.img)}" alt="" draggable="false">${s.left !== null && s.left !== undefined ? `<span class="pb-cb-count">${s.left}</span>` : ""}` : ""

/** The bar's markup. Boxes: art (1) + AC (3), weapon (2) + its small spare, three picks (4), saves (5–7), health (8). */
export function barHtml(v) {
  const spareTip = v.secondary ? `Swap to ${v.secondary.name}` : "Spare weapon — drop one here, or right-click to choose"
  const hpTxt = `${v.hp.value} / ${v.hp.max}${v.hp.temp ? ` <span class="pb-cb-hp-temp">+${v.hp.temp}</span>` : ""}`
  return `<div class="pb-cb-bar" data-actor="${esc(v.id)}">
  <div class="pb-cb-main">
    <div class="pb-cb-art" data-slot="art" data-tooltip="${esc(v.name)} — double-click for the sheet"><img src="${esc(v.img)}" alt="" draggable="false"><span class="pb-cb-ac" data-tooltip="Armor Class">${esc(v.ac)}</span></div>
    <div class="pb-cb-weapon-wrap">
      <div class="pb-cb-slot pb-cb-weapon${cls(v.primary)}" data-slot="primary" ${v.primary ? `data-item="${esc(v.primary.id)}"` : ""} data-tooltip="${esc(tip(v.primary, "Weapon — drop one here, or click to choose"))}${v.primary && v.secondary ? " (right-click: swap)" : ""}">${face(v.primary)}</div>
      <div class="pb-cb-spare${cls(v.secondary)}" data-slot="secondary" ${v.secondary ? `data-item="${esc(v.secondary.id)}"` : ""} data-tooltip="${esc(spareTip)}">${face(v.secondary)}</div>
    </div>
    ${v.pins.map((p, i) => `<div class="pb-cb-slot pb-cb-pin${cls(p)}" data-slot="pin" data-i="${i}" ${p ? `data-item="${esc(p.id)}"` : ""} data-tooltip="${esc(tip(p, "Spell or feature — drop one here, or click to choose"))}">${face(p)}</div>`).join("")}
    <div class="pb-cb-saves">${v.saves.map(s => `<button type="button" class="pb-cb-save" data-save="${s.key}" data-tooltip="${s.label} saving throw ${signed(s.mod)}" aria-label="${s.label} save">${s.label}</button>`).join("")}</div>
  </div>
  <div class="pb-cb-hp ${hpBand(v.hp.pct)}" data-slot="hp" role="button" tabindex="0" data-tooltip="Hit points — click and type 12 to set, +4 to heal, -3 to hurt">
    <div class="pb-cb-hp-fill" style="width:${v.hp.pct}%"></div>
    <span class="pb-cb-hp-text">${hpTxt}</span>
  </div>
</div>`
}
