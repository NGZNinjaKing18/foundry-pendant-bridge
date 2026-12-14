// ──────────────────────────────────────────────────────────────
// Markets in Foundry (RealmScreen Items page, 2026-12-08 — the user's notebook).
//
//   • The General market (the user, 2026-12-08): always open, from any character sheet's Inventory
//     ("Market") or the money readout. It sells the whole item library (realm-items.js libraryItems():
//     mundane, priced) at its list price and buys back at the item's own sell price, else half. Can't
//     pay → nothing happens, the money readout flashes red. Bought → into the inventory; sold → out.
//   • A local market the GM opened shows as a second tab (its own prices, stock and sell rate).
//   • The mount sheet's Market tab (mount.js) draws the same squares, only what that mount can use.
//
//   • RealmScreen sends its markets, priced for today in Albuna bronze (relay "markets.set"); the
//     GM's browser keeps that copy (client setting), so the GM can open one from Foundry too:
//     Items sidebar → "Local markets".
//   • Opening one (relay "market.open" or the GM's window) puts it in the world setting
//     "openMarket" — the items' own data included, so players never need the world Items — and
//     pops it up on every screen. Closing clears it.
//   • The window: the user's sketch — square picture, marks top-left, the title, the price, and a
//     Buy (green) | Sell (red) bar. Players buy with their character's gold / silver / bronze
//     (market-model.js); selling something the market doesn't list pays its own price × the rate.
//   • Reached from a character sheet's Inventory tab ("Market") and from the money readout above
//     the hotbar (players): their character's coins, always on screen.
//   • A deal is told to the GM's browser (socket), which keeps stock, whispers the GM, and tells
//     RealmScreen (market.stock / market.opened).
// Native: ApplicationV2, Foundry's CSS variables (styles/market.css, scoped to .pb-market).
// ──────────────────────────────────────────────────────────────

import { isAlbuna, purseText } from "./albuna-model.js"
import { pay, receive, moneyText, priceBronze, sellFor, normalizeMarkets, normalizeMarket, ownedFor, sellable, stacks, GENERAL, GENERAL_SELL_RATE, generalRows, sellBronze, normalizeRegions, priceChoices, pickChoice, moneyCoins } from "./market-model.js"
import { libraryItems } from "./realm-items.js"

const MOD = "pendant-bridge"
const CHANNEL = `module.${MOD}`
const APP_ID = "pb-market"
const LIST_ID = "pb-markets"
const ICON = "fa-solid fa-scale-balanced"
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]))
const emit = (msg) => { try { game.socket?.emit(CHANNEL, msg) } catch { /* socket not ready */ } }
let sender = null
export function setMarketSender(fn) { sender = typeof fn === "function" ? fn : null }
const toRealm = (m) => { try { sender?.(m) } catch { /* RealmScreen gone */ } }

const synced = () => { try { return normalizeMarkets(game.settings.get(MOD, "markets")) } catch { return normalizeMarkets(null) } }
// where the shopper is: RealmScreen's regions (world setting, names only) + this browser's pick
const regionWorld = () => { try { const w = game.settings.get(MOD, "marketWorld"); return { regions: normalizeRegions(w?.regions), day: Number.isFinite(w?.day) ? w.day : null } } catch { return { regions: [], day: null } } }
export const marketRegions = () => regionWorld().regions
export function hereNow() { try { const h = game.settings.get(MOD, "marketRegion") || ""; return marketRegions().some(r => r.ref === h) ? h : "" } catch { return "" } }
export async function setHere(ref) { await game.settings.set(MOD, "marketRegion", String(ref || "")) }
/** The "You're in" picker for the top of a market (General market and the mount tab). */
export function regionHTML() {
  const regs = marketRegions(), here = hereNow()
  if (!regs.length) return ""
  return `<label class="pb-mk-region"><i class="fa-solid fa-location-dot" inert></i><select name="pbRegion" aria-label="You're in" data-tooltip="Prices follow the region you're in; items with no price there cost their list price">
    <option value="" ${here ? "" : "selected"}>Region: not set</option>${regs.map(r => `<option value="${esc(r.ref)}" ${r.ref === here ? "selected" : ""}>In ${esc(r.name)}</option>`).join("")}</select></label>`
}
/** Wire a region picker (anywhere) to the saved choice. */
export function wireRegion(root) {
  root?.querySelector("select[name=pbRegion]")?.addEventListener("change", (e) => { e.stopPropagation(); setHere(e.target.value) })
}
/** More than one price and no region picked: ask which. → the choice, or null (cancelled). */
async function askPrice(row, verb = "Buy") {
  const D = foundry.applications.api.DialogV2
  const res = await D.wait({
    window: { title: `${verb} ${row.name} — where are you?` },
    content: `<p>${esc(row.name)} costs different amounts by region.</p><label class="checkbox"><input type="checkbox" name="remember" checked> Remember the region I pick</label>`,
    buttons: row.choices.map((c, i) => ({ action: "c" + i, label: `${c.name} · ${verb === "Sell" ? moneyText(c.sell ?? Math.floor(c.bronze / 2)) : moneyText(c.bronze)}`, default: i === 0,
      callback: (_ev, btn) => ({ i, remember: !!btn.form?.elements?.remember?.checked }) })),
    rejectClose: false,
  }).catch(() => null)
  if (!res || typeof res !== "object") return null
  const c = row.choices[res.i]
  if (res.remember && c?.ref) await setHere(c.ref)
  return c || null
}
const openNow = () => { try { const o = game.settings.get(MOD, "openMarket"); return o && o.market ? o : null } catch { return null } }

// ── relay (GM's browser) ──────────────────────────────────────
export async function marketsSet(msg) {
  const next = normalizeMarkets(msg)
  await game.settings.set(MOD, "markets", next)
  const world = { regions: normalizeRegions(msg.regions), day: Number.isFinite(msg.day) ? Math.floor(msg.day) : null }
  if (JSON.stringify(world) !== JSON.stringify(regionWorld())) await game.settings.set(MOD, "marketWorld", world)
  // The open market's prices / rows follow RealmScreen while it stays open.
  const o = openNow()
  if (o) { const m = next.markets.find(x => x.id === o.market.id); if (m) await openMarket(m.id, { quiet: true }) }
  foundry.applications.instances?.get?.(LIST_ID)?.render()
  return { ok: true, markets: next.markets.length }
}
/** Open a market for everyone (GM). `quiet` = refresh what is already open, no pop-up. */
export async function openMarket(id, { quiet = false } = {}) {
  if (!game.user?.isGM) throw new Error("Only the GM can open a market")
  const m = synced().markets.find(x => x.id === id)
  if (!m) throw new Error("That market hasn't reached Foundry yet")
  const items = {}
  for (const r of m.rows) {
    const it = game.items.get(r.itemId)
    if (!it) continue
    const d = it.toObject()
    delete d._id; delete d.folder; delete d.ownership; delete d.sort
    items[r.itemId] = d
  }
  await game.settings.set(MOD, "openMarket", { market: m, items, rateText: synced().rateText || "", at: Date.now() })
  if (!quiet) { emit({ t: "market.show", id }); showMarket(null, id); toRealm({ type: "market.opened", id }) }
  return { ok: true, id, rows: m.rows.length }
}
export async function closeMarket() {
  if (!game.user?.isGM) throw new Error("Only the GM can close a market")
  await game.settings.set(MOD, "openMarket", {})
  emit({ t: "market.hide" }); hideMarket(); toRealm({ type: "market.opened", id: null })
  return { ok: true }
}

// ── a deal → the GM's browser keeps stock, whispers the GM, tells RealmScreen ──
async function onDeal(m) {
  if (!game.user?.isGM || game.users?.activeGM?.id !== game.user.id) return
  const o = openNow()
  if (!o || o.market.id !== m.marketId) return
  const row = o.market.rows.find(r => r.itemId === m.itemId)
  if (row && row.stock != null) {
    const delta = m.kind === "buy" ? -1 : 1
    const rows = o.market.rows.map(r => (r === row ? { ...r, stock: Math.max(0, r.stock + delta) } : r))
    await game.settings.set(MOD, "openMarket", { ...o, market: { ...o.market, rows } })
    toRealm({ type: "market.stock", marketId: m.marketId, itemId: m.itemId, delta })
  }
  const gms = game.users.filter(u => u.isGM).map(u => u.id)
  ChatMessage.create({ whisper: gms, speaker: { alias: o.market.name }, content: `<p><b>${esc(m.actor)}</b> ${m.kind === "buy" ? "bought" : "sold"} <b>${esc(m.name)}</b> for ${esc(moneyText(m.bronze))}.</p>` }).catch(() => {})
}
const tellDeal = (deal) => { if (game.user?.isGM) onDeal(deal); else emit({ t: "market.deal", ...deal }) }

// ── where you can shop: the General market (the item library, any time) + the local one the GM opened ──
const shopCopy = (it) => { const d = it.toObject(); delete d._id; delete d.folder; delete d.ownership; delete d.sort; return d }
function generalSource(here = hereNow()) {
  const lib = libraryItems()
  const byId = new Map(lib.map(i => [i.id, i]))
  const { regions, day } = regionWorld()
  const rows = generalRows(lib, MOD).map(r => {
    const choices = priceChoices(byId.get(r.itemId)?.flags?.[MOD]?.prices, r.bronze, regions, day)
    const c = pickChoice(choices, here)
    return { ...r, choices, here: c?.ref || "", ask: !c, bronze: c ? c.bronze : r.bronze, sell: c?.sell ?? null, used: c?.used ?? null }
  })
  return {
    id: GENERAL, name: "General market", area: "", note: "", local: false, buys: true, sellRate: GENERAL_SELL_RATE,
    rows, data: (id) => (byId.has(id) ? shopCopy(byId.get(id)) : null),
  }
}
function localSource() {
  const o = openNow()
  return o ? { ...o.market, local: true, rateText: o.rateText || "", data: (id) => o.items?.[id] || null } : null
}
/** Every market a player can shop in right now: the GM's open local market first, then the General market. */
export function marketSources(here) { return [localSource(), here === undefined ? generalSource() : generalSource(here)].filter(Boolean) }
export const marketSource = (id) => { const all = marketSources(); return all.find(s => s.id === id) || all[0] }

/** The purse flashes red for a second (can't afford — nothing else happens). */
export function flashPurse(root) {
  for (const el of root?.querySelectorAll?.(".pb-mk-purse") || []) {
    el.classList.remove("pb-mk-poor"); void el.offsetWidth; el.classList.add("pb-mk-poor")
    setTimeout(() => el.classList.remove("pb-mk-poor"), 1000)
  }
}

/**
 * Buy one row of a market: `payer` pays (gold / silver / bronze), it lands on `into` (the payer, or e.g.
 * their mount — the mount sheet's Market tab). → "ok" | "poor" (can't pay: nothing happens) | "out" | null.
 */
export async function buyFrom(src, itemId, payer, into = payer) {
  const row = src?.rows.find(r => r.itemId === itemId)
  const data = row && src.data(itemId)
  if (!row || !data || !payer?.isOwner || !into?.isOwner) return null
  if (row.stock === 0) return "out"
  let bronze = row.bronze
  if (row.ask) { const c = await askPrice(row); if (!c) return null; bronze = c.bronze }
  const next = pay(payer.system?.currency, bronze)
  if (!next) return "poor"
  const have = stacks(data.type) ? ownedFor([...into.items], row, MOD) : null
  await payer.update({ "system.currency.gp": next.gp, "system.currency.sp": next.sp, "system.currency.cp": next.cp })
  if (have) await have.update({ "system.quantity": (have.system?.quantity ?? 1) + 1 })
  else {
    const d = foundry.utils.deepClone(data)
    d.system = { ...(d.system || {}), quantity: 1, equipped: false }
    d.flags = { ...(d.flags || {}), [MOD]: { ...(d.flags?.[MOD] || {}), defId: itemId } }
    await into.createEmbeddedDocuments("Item", [d])
  }
  ui.notifications?.info(into === payer ? `${payer.name} bought ${row.name} for ${moneyText(bronze)}.` : `${payer.name} bought ${row.name} for ${into.name} (${moneyText(bronze)}).`)
  if (src.local) tellDeal({ kind: "buy", marketId: src.id, itemId, name: row.name, actor: payer.name, bronze })
  return "ok"
}
/** Sell one of `it` (a stack goes down by one; the last one leaves the inventory) for `amount` bronze. */
async function sellOne(src, actor, it, amount, itemId, used = null) {
  const D = foundry.applications.api.DialogV2
  if (used != null && used !== amount) {
    // the region pays less for a worn one: the seller says which theirs is
    const pick = await D.wait({ window: { title: `Sell ${it.name}?` }, content: `<p>${esc(src.name)} pays <b>${esc(moneyText(amount))}</b> for one ${esc(it.name)} in good shape, <b>${esc(moneyText(used))}</b> for a used one.</p>`,
      buttons: [{ action: "new", label: `Good shape · ${moneyText(amount)}`, default: true }, { action: "used", label: `Used · ${moneyText(used)}` }, { action: "no", label: "Cancel" }], rejectClose: false }).catch(() => null)
    if (pick !== "new" && pick !== "used") return false
    if (pick === "used") amount = used
  } else {
    const ok = await D.confirm({ window: { title: `Sell ${it.name}?` }, content: `<p>${esc(src.name)} pays <b>${esc(moneyText(amount))}</b> for one ${esc(it.name)}.</p>` }).catch(() => false)
    if (!ok) return false
  }
  const q = it.system?.quantity ?? 1
  if (q > 1) await it.update({ "system.quantity": q - 1 })
  else await it.delete()
  const next = receive(actor.system?.currency, amount)
  await actor.update({ "system.currency.gp": next.gp, "system.currency.sp": next.sp, "system.currency.cp": next.cp })
  ui.notifications?.info(`${actor.name} sold ${it.name} for ${moneyText(amount)}.`)
  if (src.local) tellDeal({ kind: "sell", marketId: src.id, itemId: itemId || "", name: it.name, actor: actor.name, bronze: amount })
  return true
}

// ── coins, drawn like dnd5e's currency row (its own coin pictures) ──
const COIN = { gp: { name: "gold", dnd: "gp" }, sp: { name: "silver", dnd: "sp" }, cp: { name: "bronze", dnd: "cp" } }
const coinImg = (k) => { try { return CONFIG.DND5E?.currencies?.[COIN[k].dnd]?.icon || "" } catch { return "" } }
const coinPic = (k) => { const src = coinImg(k); return src ? `<img class="pb-coin-pic" src="${esc(src)}" alt="">` : `<i class="pb-coin-dot" inert></i>` }
/** A price as coins: "18 ●gold 4 ●silver" (each number in its coin's colour). */
export function priceHTML(bronze) {
  const cs = moneyCoins(bronze)
  if (!cs.length) return `<span class="pb-coins pb-coins-free">free</span>`
  return `<span class="pb-coins" data-tooltip="${esc(moneyText(bronze))}">${cs.map(c => `<span class="pb-coin pb-coin-${c.key}">${coinPic(c.key)}<b>${c.n}</b></span>`).join("")}</span>`
}
/** The purse: one box per Albuna coin (gold, silver, bronze) with its count — read-only. */
export function purseHTML(actor, tip = "") {
  if (!actor) return `<span class="pb-mk-purse pb-purse-row"><span class="pb-purse-box">—</span></span>`
  const cur = actor.system?.currency || {}
  const old = ["pp", "ep"].filter(k => Number(cur[k]) > 0)
  return `<span class="pb-mk-purse pb-purse-row" data-tooltip="${esc(tip || `${actor.name}'s money`)}">${["gp", "sp", "cp"].map(k => `<span class="pb-purse-box pb-coin-${k}" data-tooltip="${COIN[k].name}">${coinPic(k)}<b>${Math.max(0, Math.floor(Number(cur[k]) || 0))}</b></span>`).join("")}${old.length ? `<span class="pb-purse-box pb-purse-old" data-tooltip="Not Albuna coins">${old.map(k => `${Math.floor(cur[k])} ${k}`).join(" · ")}</span>` : ""}</span>`
}

// ── the window ────────────────────────────────────────────────
function myActors() {
  const own = game.actors?.filter(a => a.type === "character" && a.isOwner) || []
  const mine = game.user?.character
  return mine ? [mine, ...own.filter(a => a.id !== mine.id)] : own
}
const MARK_ICON = { magic: "fa-solid fa-wand-sparkles", attune: "fa-solid fa-link" }
const MARK_TIP = { magic: "Magical", attune: "Needs attunement", worn: "Worn" }
/**
 * RealmScreen's region boxes (Items page): small squares in the picture's top-left corner, each with the
 * region's outline and its price on top. Region picked → just that region's box, lit; none picked → one box
 * per region the item has its own price in. Hover = "Central: 18 gold (sells 12 gold, used 7 gold)".
 */
function regionBoxes(r) {
  const regs = (r.choices || []).filter(c => c.ref)
  if (!regs.length) return ""
  const shown = r.here ? regs.filter(c => c.ref === r.here) : regs
  if (!shown.length) return ""
  const tip = (c) => `${c.name}: ${moneyText(c.bronze)}${c.sell != null ? ` · sells for ${moneyText(c.sell)}` : ""}${c.used != null ? ` · used ${moneyText(c.used)}` : ""}`
  return `<span class="pb-mk-regions">${shown.map(c => `<span class="pb-mk-regbox${r.here ? " is-on" : ""}" data-tooltip="${esc(tip(c))}">${c.path ? `<svg viewBox="0 0 100 100" preserveAspectRatio="xMidYMid meet" aria-hidden="true"><path d="${esc(c.path)}" fill-rule="evenodd"/></svg>` : ""}<b>${moneyCoins(c.bronze).map(x => `<span class="pb-coin-${x.key}">${x.n}${x.key === "cp" ? "b" : x.key[0]}</span>`).join("") || "free"}</b></span>`).join("")}</span>`
}
/** One square (the user's sketch): picture + marks, title, price, Buy | Sell. Shared with the mount's Market tab. */
export function cellHTML(r, { buy = true, sell = null, sellTip = "", extra = "", actions = true } = {}) {
  const out = r.stock === 0
  const marks = (r.marks || []).map(k => `<i class="pb-mk-mark ${MARK_ICON[k] || "fa-solid fa-triangle-exclamation"}" data-tooltip="${esc(MARK_TIP[k] || k)}" inert></i>`).join("")
  return `<div class="pb-mk-cell${out ? " is-out" : ""}" data-item="${esc(r.itemId)}" data-name="${esc(r.name.toLowerCase())}" data-cat="${esc(r.cat || "")}">
    <div class="pb-mk-pic">${r.img ? `<img src="${esc(r.img)}" alt="" loading="lazy">` : `<i class="fa-solid fa-box" inert></i>`}${marks ? `<span class="pb-mk-marks">${marks}</span>` : ""}${regionBoxes(r)}</div>
    <div class="pb-mk-title" data-tooltip="${esc(r.name)}">${esc(r.name)}</div>${extra}
    <div class="pb-mk-price">${r.ask ? `<span class="pb-mk-from">from</span>${priceHTML(Math.min(...r.choices.map(c => c.bronze)))}` : priceHTML(r.bronze)}${r.stock != null ? ` · <span class="pb-mk-stock">${out ? "sold out" : `${r.stock} left`}</span>` : ""}</div>
    <div class="pb-mk-bar${sell == null ? " pb-mk-one" : ""}">
      <button type="button" class="pb-mk-buy" ${actions ? 'data-action="buy"' : ""} ${!buy || out ? "disabled" : ""}>Buy</button>
      ${sell == null ? "" : `<button type="button" class="pb-mk-sell" data-action="sell" ${sell ? "" : "disabled"} data-tooltip="${esc(sellTip)}">Sell</button>`}
    </div>
  </div>`
}
/** Search box + category picker over a grid of cells: hides cells in place (focus stays in the box). */
export function findHTML(rows, q = "", cat = "") {
  const cats = [...new Map(rows.map(r => [r.cat, r.catLabel])).entries()].filter(([k]) => k).sort((a, b) => String(a[1]).localeCompare(String(b[1])))
  return `<div class="pb-mk-find"><input type="search" name="pbq" placeholder="Search" aria-label="Search" value="${esc(q)}">${cats.length > 1 ? `<select name="pbcat" aria-label="Category"><option value="">Everything</option>${cats.map(([k, l]) => `<option value="${esc(k)}" ${k === cat ? "selected" : ""}>${esc(l)}</option>`).join("")}</select>` : ""}</div>`
}
export function applyFind(root, q = "", cat = "") {
  const words = String(q || "").toLowerCase().split(/\s+/).filter(Boolean)
  let shown = 0
  for (const c of root.querySelectorAll(".pb-mk-cell")) {
    const ok = (!cat || c.dataset.cat === cat) && words.every(w => c.dataset.name.includes(w))
    c.hidden = !ok; if (ok) shown++
  }
  const none = root.querySelector(".pb-mk-none"); if (none) none.hidden = shown > 0
}
let MarketClass = null
function marketClass() {
  const AppV2 = foundry?.applications?.api?.ApplicationV2
  if (!AppV2) return null
  if (MarketClass) return MarketClass
  MarketClass = class Market extends AppV2 {
    static DEFAULT_OPTIONS = {
      id: APP_ID,
      classes: ["pb-market"],
      window: { title: "Market", icon: ICON, resizable: true },
      position: { width: 660, height: 680 },
      actions: {
        buy: function (_ev, t) { this.buy(t.closest("[data-item]")?.dataset.item) },
        sell: function (_ev, t) { this.sell(t.closest("[data-item]")?.dataset.item) },
        sellOwn: function (_ev, t) { this.sellOwn(t.closest("[data-own]")?.dataset.own) },
        source: function (_ev, t) { this.sourceId = t.dataset.src; this.render() },
      },
    }
    constructor(options = {}, actor = null, sourceId = null) { super(options); this.actorId = actor?.id || myActors()[0]?.id || null; this.sourceId = sourceId; this.q = ""; this.cat = "" }
    get actor() { return game.actors?.get(this.actorId) || null }
    get source() { const s = marketSource(this.sourceId); this.sourceId = s?.id || null; return s }
    get title() { return this.source?.name || "Market" }

    async _renderHTML() {
      const all = marketSources(), m = this.source, actor = this.actor, actors = myActors()
      const el = document.createElement("div")
      el.className = "pb-market-body standard-form"
      const owned = actor ? [...actor.items].filter(i => sellable(i, { needPrice: false })) : []
      const pays = (bronze, flags) => (m.local ? sellFor(m, bronze) : sellBronze(m, bronze, flags?.[MOD]?.sell))
      const cells = m.rows.map(r => {
        const have = actor ? ownedFor(owned, r, MOD) : null
        return cellHTML(r, { buy: !!actor, sell: !!(actor && m.buys && have), sellTip: m.buys ? (have ? (r.ask ? "Sell yours — the price depends on the region" : `Sell yours for ${moneyText(m.local ? sellFor(m, r.bronze, r.sell) : (r.sell ?? sellBronze(m, r.bronze, r.sellFlag)))}`) : "You don't have one") : "This market doesn't buy" })
      }).join("")
      const listed = new Set(m.rows.map(r => ownedFor(owned, r, MOD)?.id).filter(Boolean))
      const others = m.buys ? owned.filter(i => !listed.has(i.id) && !i.system?.equipped && sellable(i)) : []
      const hint = m.local ? [m.area, m.note].filter(Boolean).join(" — ") : (marketRegions().length ? "Everything in the item library. Prices follow the region you're in; with no region picked, items priced by region ask when you buy." : "Everything in the item library, at its list price.") + " Sells back at half unless the item or region says otherwise."
      el.innerHTML = `
        <header class="pb-mk-head">
          ${actors.length > 1 ? `<select name="actor" aria-label="Buying as">${actors.map(a => `<option value="${a.id}" ${a.id === this.actorId ? "selected" : ""}>${esc(a.name)}</option>`).join("")}</select>` : `<b>${esc(actor?.name || "No character")}</b>`}
          ${m.local ? "" : regionHTML()}
          ${purseHTML(actor, m.rateText || "")}
        </header>
        ${all.length > 1 ? `<nav class="pb-mk-src" aria-label="Markets">${all.map(s => `<a class="pb-mk-srcitem${s.id === m.id ? " active" : ""}" data-action="source" data-src="${esc(s.id)}"><i class="${s.local ? "fa-solid fa-store" : "fa-solid fa-scale-balanced"}" inert></i> ${esc(s.name)}</a>`).join("")}</nav>` : ""}
        ${hint ? `<p class="hint">${esc(hint)}</p>` : ""}
        ${!actor ? `<p class="hint">You need a character of your own to trade.</p>` : ""}
        ${m.local ? "" : findHTML(m.rows, this.q, this.cat)}
        <div class="pb-mk-grid">${cells}<p class="hint pb-mk-none" ${m.rows.length ? "hidden" : ""}>${m.rows.length ? "Nothing matches." : "Nothing for sale."}</p></div>
        ${others.length ? `<h4 class="pb-mk-h">Sell something else</h4><ol class="pb-mk-own">${others.map(i => `<li data-own="${i.id}"><img src="${esc(i.img)}" alt=""><span>${esc(i.name)}${(i.system?.quantity ?? 1) > 1 ? ` ×${i.system.quantity}` : ""}</span><span class="pb-mk-price">${priceHTML(pays(priceBronze(i.system?.price), i.flags))}</span><button type="button" class="pb-mk-sell" data-action="sellOwn">Sell</button></li>`).join("")}</ol>` : ""}`
      return el
    }
    _replaceHTML(result, content) {
      content.replaceChildren(result)
      result.querySelector("select[name=actor]")?.addEventListener("change", (e) => { this.actorId = e.target.value; this.render() })
      wireRegion(result)
      const q = result.querySelector("input[name=pbq]"), cat = result.querySelector("select[name=pbcat]")
      const find = () => { this.q = q?.value || ""; this.cat = cat?.value || ""; applyFind(result, this.q, this.cat) }
      q?.addEventListener("input", find); cat?.addEventListener("change", find)
      if (q || cat) applyFind(result, this.q, this.cat)
    }
    _onRender(...a) { super._onRender?.(...a); const t = this.window?.title; if (t) t.textContent = this.title }

    async buy(itemId) {
      const r = await buyFrom(this.source, itemId, this.actor)
      if (r === "poor") flashPurse(this.element)
    }
    async sell(itemId) {
      const m = this.source, actor = this.actor
      const row = m?.rows.find(r => r.itemId === itemId)
      if (!row || !actor?.isOwner || !m.buys) return
      const have = ownedFor([...actor.items].filter(i => sellable(i, { needPrice: false })), row, MOD)
      if (!have) return
      if (m.local) return sellOne(m, actor, have, sellFor(m, row.bronze, row.sell), itemId, row.used)
      let c = row
      if (row.ask) { c = await askPrice(row, "Sell"); if (!c) return }
      await sellOne(m, actor, have, c.sell ?? sellBronze(m, c.bronze, row.sellFlag), itemId, c.used ?? null)
    }
    async sellOwn(id) {
      const m = this.source, actor = this.actor
      const it = actor?.items.get(id)
      if (it && actor.isOwner && m?.buys) await sellOne(m, actor, it, m.local ? sellFor(m, priceBronze(it.system?.price)) : sellBronze(m, priceBronze(it.system?.price), it.flags?.[MOD]?.sell), null)
    }
  }
  return MarketClass
}

/** Open the market window (any time — the General market is always there). `sourceId` picks the tab. */
export function showMarket(actor = null, sourceId = null) {
  const C = marketClass()
  if (!C) return null
  const open = foundry.applications.instances?.get?.(APP_ID)
  if (open) { if (actor) open.actorId = actor.id; if (sourceId) open.sourceId = sourceId; open.render({ force: true }); open.bringToFront?.(); return open }
  const app = new C({}, actor, sourceId)
  app.render({ force: true })
  return app
}
function hideMarket() { foundry.applications.instances?.get?.(APP_ID)?.render() }   // the local market closed: back to General

// ── the GM's list (Items sidebar) ─────────────────────────────
let ListClass = null
function listClass() {
  const AppV2 = foundry?.applications?.api?.ApplicationV2
  if (!AppV2) return null
  if (ListClass) return ListClass
  ListClass = class LocalMarkets extends AppV2 {
    static DEFAULT_OPTIONS = {
      id: LIST_ID, classes: ["pb-market", "pb-market-list"],
      window: { title: "Local markets", icon: ICON, resizable: true },
      position: { width: 360, height: "auto" },
      actions: {
        open: async function (_ev, t) { try { await openMarket(t.closest("[data-id]")?.dataset.id) } catch (e) { ui.notifications?.warn(e.message) } this.render() },
        close: async function () { try { await closeMarket() } catch (e) { ui.notifications?.warn(e.message) } this.render() },
        view: function () { showMarket(null, openNow()?.market?.id) },
      },
    }
    async _renderHTML() {
      const s = synced(), o = openNow()
      const el = document.createElement("div")
      el.className = "pb-market-body standard-form"
      el.innerHTML = s.markets.length ? `<ol class="pb-mk-own">${s.markets.map(m => {
        const on = o?.market.id === m.id
        return `<li data-id="${esc(m.id)}"><span>${esc(m.name)}${m.area ? ` <span class="hint">· ${esc(m.area)}</span>` : ""}</span><span class="hint">${m.rows.length} for sale</span>
          ${on ? `<button type="button" data-action="view">View</button><button type="button" data-action="close">Close</button>` : `<button type="button" data-action="open">Open for everyone</button>`}</li>`
      }).join("")}</ol>` : `<p class="hint">No markets yet — set them up in RealmScreen (Foundry › Items › Local markets).</p>`
      return el
    }
    _replaceHTML(result, content) { content.replaceChildren(result) }
  }
  return ListClass
}
export function openMarketList() {
  const C = listClass(); if (!C) return
  const open = foundry.applications.instances?.get?.(LIST_ID)
  if (open) { open.render({ force: true }); open.bringToFront?.(); return }
  new C().render({ force: true })
}

// ── buttons: Items sidebar (GM), sheet Inventory tab (owners) ──
function button(label, cls) {
  const b = document.createElement("button")
  b.type = "button"; b.className = cls
  b.innerHTML = `<i class="${ICON}" inert></i> ${esc(label)}`
  return b
}
Hooks.on("renderItemDirectory", (_app, html) => {
  const root = html instanceof HTMLElement ? html : html?.[0]
  if (!root || !game.user?.isGM) return
  root.querySelector(".pb-markets-open")?.remove()
  const host = root.querySelector(".header-actions") || root.querySelector(".directory-header") || root
  const b = button("Local markets", "pb-markets-open")
  b.dataset.tooltip = "Open a RealmScreen market for everyone"
  b.addEventListener("click", (ev) => { ev.preventDefault(); openMarketList() })
  host.append(b)
})
function onSheet(app, html) {
  const actor = app?.actor || (app?.document?.documentName === "Actor" ? app.document : null)
  if (!actor || !actor.isOwner || actor.type !== "character") return
  const root = html instanceof HTMLElement ? html : html?.[0]
  if (!root?.querySelector) return
  root.querySelectorAll(".pb-mk-sheetbtn").forEach(n => n.remove())
  const host = root.querySelector(".pb-ip-bar") || root.querySelector('.tab[data-tab="inventory"]') || root.querySelector('section[data-tab="inventory"]')
  if (!host) return
  const b = button("Market", "pb-item-panel-open pb-mk-sheetbtn")
  b.dataset.tooltip = openNow() ? `Open the market — ${openNow().market.name} is open too` : "Open the market"
  b.addEventListener("click", (ev) => { ev.preventDefault(); ev.stopPropagation(); showMarket(actor) })
  host.prepend(b)
}
Hooks.on("renderActorSheetV2", (app, html) => setTimeout(() => onSheet(app, html), 0))   // after the Item panel bar
Hooks.on("renderActorSheet", (app, html) => setTimeout(() => onSheet(app, html), 0))

// ── the money readout above the hotbar (players) ──────────────
function paintPurse() {
  if (game.user?.isGM) return
  const actor = game.user?.character
  let el = document.getElementById("pb-purse")
  if (!actor) { el?.remove(); return }
  if (!el) {
    el = document.createElement("button")
    el.type = "button"; el.id = "pb-purse"
    el.addEventListener("click", () => showMarket(game.user.character))
    const bar = document.getElementById("hotbar")
    if (bar?.parentElement) bar.parentElement.insertBefore(el, bar); else document.body.append(el)
  }
  const cur = actor.system?.currency || {}
  const text = isAlbuna(actor, MOD) ? purseText(cur) : (["pp", "gp", "ep", "sp", "cp"].map(k => (cur[k] ? `${cur[k]} ${k}` : "")).filter(Boolean).join(" · ") || "no coins")
  el.innerHTML = `<i class="fa-solid fa-coins" inert></i> <span>${esc(text)}</span>${openNow() ? ` <span class="pb-purse-open">· ${esc(openNow().market.name)} is open</span>` : ""}`
  el.dataset.tooltip = `${actor.name}'s money — open the market`
}

Hooks.once("init", () => {
  game.settings.register(MOD, "markets", { scope: "client", config: false, type: Object, default: {} })
  // RealmScreen's region names + today's world day (for regional prices) — every player reads them
  const regionChanged = () => { foundry.applications.instances?.get?.(APP_ID)?.render(); Hooks.callAll(`${MOD}.marketRegion`) }
  game.settings.register(MOD, "marketWorld", { scope: "world", config: false, type: Object, default: {}, onChange: regionChanged })
  // the region this browser's shopper says they're in ("" = not said: items with more than one price ask)
  game.settings.register(MOD, "marketRegion", { scope: "client", config: false, type: String, default: "", onChange: regionChanged })
  game.settings.register(MOD, "openMarket", {
    scope: "world", config: false, type: Object, default: {},
    onChange: () => {
      const app = foundry.applications.instances?.get?.(APP_ID)
      app?.render()   // the local market opened / closed: its tab comes and goes
      paintPurse()
    },
  })
})
Hooks.once("ready", () => {
  try {
    game.socket?.on(CHANNEL, (m) => {
      if (!m || typeof m.t !== "string") return
      // Only the GM can write the open market (a world setting), so trust that, not the message: any player's
      // browser can send these.
      if (m.t === "market.show") { if (openNow()) showMarket(null, m.id || null) }
      else if (m.t === "market.hide") { if (!openNow()) hideMarket() }
      else if (m.t === "market.deal") onDeal(m)
    })
  } catch { /* no socket */ }
  paintPurse()
})
Hooks.on("updateActor", (a) => {
  if (a?.id === game.user?.character?.id) paintPurse()
  const app = foundry.applications.instances?.get?.(APP_ID)
  if (app && app.actorId === a?.id) app.render()
})
Hooks.on("createItem", (it) => { const app = foundry.applications.instances?.get?.(APP_ID); if (app && it.parent?.id === app.actorId) app.render() })
Hooks.on("deleteItem", (it) => { const app = foundry.applications.instances?.get?.(APP_ID); if (app && it.parent?.id === app.actorId) app.render() })
Hooks.on("updateUser", (u) => { if (u?.id === game.user?.id) paintPurse() })
Hooks.on("renderHotbar", () => paintPurse())

globalThis.PendantBridgeMarket = { show: showMarket, list: openMarketList }
export { normalizeMarket }

// ── the player site (site-sync.js, 2026-12-14) ─────────────────────────────────────────────
// The same markets a player can shop in here, as data for the site, and an order from the site carried out with
// the same rules (price, stock, money, stacking) but no pop-ups: the GM's client does it while nobody is asking.
const SITE_CAT = { weapons: "weapons", armor: "armour", clothing: "clothes", gear: "gear", tools: "tools", containers: "containers", valuables: "trade", materials: "trade" }
function siteCat(cat, d) {
  const sub = String(d?.system?.type?.value || "").toLowerCase()
  if (d?.type === "consumable") return sub === "ammo" ? "ammo" : sub === "food" ? "food" : "potions"
  return SITE_CAT[cat] || (d?.type === "weapon" ? "weapons" : d?.type === "container" ? "containers" : d?.type === "tool" ? "tools" : "gear")
}
export function siteMarkets() {
  const regs = marketRegions().map(g => ({ ref: g.ref, name: g.name, path: g.path || "" }))
  return marketSources("").map(src => ({ regions: src.local ? [] : regs,
    id: src.id, name: src.name || "Market", area: src.area || "", local: !!src.local, buys: !!src.buys,
    sellRate: Number.isFinite(Number(src.sellRate)) ? Number(src.sellRate) : GENERAL_SELL_RATE,
    rows: (src.rows || []).slice(0, 2000).map(r => {
      const d = src.data(r.itemId) || {}
      const sell = src.local ? sellFor(src, r.bronze, r.sell) : (r.sell ?? sellBronze(src, r.bronze, r.sellFlag))
      // RealmScreen's regional prices: the region's own price + sell (+ used) price; a region without one = the list price
      const prices = src.local ? [] : (r.choices || []).filter(c => c.ref).map(c => ({ ref: c.ref, bronze: c.bronze, sell: c.sell ?? sellBronze(src, c.bronze, r.sellFlag), used: c.used ?? null }))
      return { itemId: r.itemId, name: r.name, img: r.img || d.img || "", bronze: r.bronze, sell, stock: r.stock ?? null, type: d.type || "loot",
        lb: Number(d.system?.weight?.value ?? d.system?.weight) || 0, prices, cat: siteCat(r.cat, d), props: Array.isArray(d.system?.properties) ? d.system.properties.slice(0, 12) : [] }
    }),
  }))
}
/**
 * What `src` pays for one `it` an actor carries: the SAME price the market window shows. A thing the market lists
 * (by the defId a purchase leaves on it, else by name) sells at its library row's price: the region's sell price,
 * the item's saved sell price (RealmScreen's sell), else half of today's price. Never the carried copy's own
 * price, which can be old or came with a different stack. Not listed → its own price, the same way.
 * → { amount, used, ask, row } (ask = the price depends on the region and none is picked).
 */
export function sellQuote(src, it) {
  const row = src?.rows?.find(r => ownedFor([it], r, MOD)) || null
  if (row) {
    if (src.local) return { amount: sellFor(src, row.bronze, row.sell), used: row.used ?? null, ask: false, row }
    if (row.ask) return { amount: 0, used: null, ask: true, row }
    return { amount: row.sell ?? sellBronze(src, row.bronze, row.sellFlag), used: row.used ?? null, ask: false, row }
  }
  const own = priceBronze(it?.system?.price)
  return { amount: src?.local ? sellFor(src, own) : sellBronze(src, own, it?.flags?.[MOD]?.sell), used: null, ask: false, row: null }
}
/** Today's General-market price + sell price for each carried item (the player site's inventory). id → { bronze, sell } */
export function sitePrices(actor) {
  const gen = marketSources("").find(s => s.id === GENERAL), out = {}   // list prices; the site applies the reader's region via the row
  if (!gen || !actor) return out
  for (const it of actor.items) { if (!sellable(it, { needPrice: false })) continue
    const q = sellQuote(gen, it); out[it.id] = { bronze: q.row ? q.row.bronze : priceBronze(it.system?.price), sell: q.ask ? sellBronze(gen, q.row.bronze, q.row.sellFlag) : q.amount, row: q.row?.itemId || "" } }
  return out
}
/** One site order: { type: "buy", market, item: <row itemId> } | { type: "sell", market, item: <actor item id> }.
 *  → null when done, else why not. */
export async function siteDeal(actor, op) {
  const src = marketSources(String(op.region || "")).find(s => s.id === op.market)   // the region the player picked on the site
  if (!src) return "that market isn't open any more"
  if (op.type === "buy") {
    const row = src.rows.find(r => r.itemId === op.item)
    if (!row) return "that market doesn't sell it any more"
    if (row.ask) return "pick the region you're buying in first"
    const r = await buyFrom(src, op.item, actor)
    return r === "ok" ? null : r === "poor" ? "not enough coin" : r === "out" ? "sold out" : "couldn't buy it"
  }
  if (op.type === "sell") {
    if (!src.buys) return "that market doesn't buy"
    const it = actor.items.get(op.item)
    if (!it) return "that item isn't there any more"
    if (!sellable(it, { needPrice: false })) return "that can't be sold"
    const quote = sellQuote(src, it)
    if (quote.ask) return "pick the region you're selling in first"
    const amount = quote.amount   // the market's synced price (region / saved sell price / half), as in the market window
    if (!amount) return "nobody pays for that"
    const q = it.system?.quantity ?? 1
    if (q > 1) await it.update({ "system.quantity": q - 1 }); else await it.delete()
    const next = receive(actor.system?.currency, amount)
    await actor.update({ "system.currency.gp": next.gp, "system.currency.sp": next.sp, "system.currency.cp": next.cp })
    if (src.local) tellDeal({ kind: "sell", marketId: src.id, itemId: "", name: it.name, actor: actor.name, bronze: amount })
    return null
  }
  return "unknown order"
}
