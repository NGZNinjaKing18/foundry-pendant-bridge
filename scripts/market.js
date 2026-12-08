// ──────────────────────────────────────────────────────────────
// Local markets in Foundry (RealmScreen Items page, 2026-12-08 — the user's notebook).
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
import { pay, receive, moneyText, priceBronze, sellFor, normalizeMarkets, normalizeMarket, ownedFor, SELLABLE, stacks } from "./market-model.js"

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
const openNow = () => { try { const o = game.settings.get(MOD, "openMarket"); return o && o.market ? o : null } catch { return null } }

// ── relay (GM's browser) ──────────────────────────────────────
export async function marketsSet(msg) {
  const next = normalizeMarkets(msg)
  await game.settings.set(MOD, "markets", next)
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
  await game.settings.set(MOD, "openMarket", { market: m, items, at: Date.now() })
  if (!quiet) { emit({ t: "market.show" }); showMarket(); toRealm({ type: "market.opened", id }) }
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

// ── the window ────────────────────────────────────────────────
function myActors() {
  const own = game.actors?.filter(a => a.type === "character" && a.isOwner) || []
  const mine = game.user?.character
  return mine ? [mine, ...own.filter(a => a.id !== mine.id)] : own
}
let MarketClass = null
function marketClass() {
  const AppV2 = foundry?.applications?.api?.ApplicationV2
  if (!AppV2) return null
  if (MarketClass) return MarketClass
  MarketClass = class LocalMarket extends AppV2 {
    static DEFAULT_OPTIONS = {
      id: APP_ID,
      classes: ["pb-market"],
      window: { title: "Market", icon: ICON, resizable: true },
      position: { width: 640, height: 640 },
      actions: {
        buy: function (_ev, t) { this.buy(t.closest("[data-item]")?.dataset.item) },
        sell: function (_ev, t) { this.sell(t.closest("[data-item]")?.dataset.item) },
        sellOwn: function (_ev, t) { this.sellOwn(t.closest("[data-own]")?.dataset.own) },
      },
    }
    constructor(options = {}, actor = null) { super(options); this.actorId = actor?.id || myActors()[0]?.id || null }
    get actor() { return game.actors?.get(this.actorId) || null }
    get title() { return openNow()?.market?.name || "Market" }

    async _renderHTML() {
      const o = openNow()
      const el = document.createElement("div")
      el.className = "pb-market-body standard-form"
      if (!o) { el.innerHTML = `<p class="hint">No market is open right now.</p>`; return el }
      const m = o.market, actor = this.actor, actors = myActors()
      const cur = actor?.system?.currency || {}
      const owned = actor ? [...actor.items].filter(i => SELLABLE.includes(i.type)) : []
      const rowsHtml = m.rows.map(r => {
        const have = actor ? ownedFor(owned, r, MOD) : null
        const soldOut = r.stock === 0
        const marks = r.marks.map(k => `<i class="pb-mk-mark ${k === "magic" ? "fa-solid fa-wand-sparkles" : k === "attune" ? "fa-solid fa-link" : "fa-solid fa-triangle-exclamation"}" data-tooltip="${esc({ magic: "Magical", attune: "Needs attunement", worn: "Worn" }[k] || k)}" inert></i>`).join("")
        return `<div class="pb-mk-cell${soldOut ? " is-out" : ""}" data-item="${esc(r.itemId)}">
          <div class="pb-mk-pic">${r.img ? `<img src="${esc(r.img)}" alt="" loading="lazy">` : `<i class="fa-solid fa-box" inert></i>`}${marks ? `<span class="pb-mk-marks">${marks}</span>` : ""}</div>
          <div class="pb-mk-title" data-tooltip="${esc(r.name)}">${esc(r.name)}</div>
          <div class="pb-mk-price">${esc(moneyText(r.bronze))}${r.stock != null ? ` · <span class="pb-mk-stock">${soldOut ? "sold out" : `${r.stock} left`}</span>` : ""}</div>
          <div class="pb-mk-bar">
            <button type="button" class="pb-mk-buy" data-action="buy" ${!actor || soldOut ? "disabled" : ""}>Buy</button>
            <button type="button" class="pb-mk-sell" data-action="sell" ${!actor || !m.buys || !have ? "disabled" : ""} data-tooltip="${m.buys ? (have ? `Sell yours for ${esc(moneyText(sellFor(m, r.bronze)))}` : "You don't have one") : "This market doesn't buy"}">Sell</button>
          </div>
        </div>`
      }).join("")
      const listed = new Set(m.rows.map(r => ownedFor(owned, r, MOD)?.id).filter(Boolean))
      const others = m.buys ? owned.filter(i => !listed.has(i.id) && !i.system?.equipped) : []
      el.innerHTML = `
        <header class="pb-mk-head">
          ${actors.length > 1 ? `<select name="actor" aria-label="Buying as">${actors.map(a => `<option value="${a.id}" ${a.id === this.actorId ? "selected" : ""}>${esc(a.name)}</option>`).join("")}</select>` : `<b>${esc(actor?.name || "No character")}</b>`}
          <span class="pb-mk-purse" data-tooltip="${esc(o.rateText || "")}"><i class="fa-solid fa-coins" inert></i> ${esc(actor ? purseText(cur) : "—")}</span>
        </header>
        ${m.area || m.note ? `<p class="hint">${esc([m.area, m.note].filter(Boolean).join(" — "))}</p>` : ""}
        ${!actor ? `<p class="hint">You need a character of your own to trade.</p>` : ""}
        <div class="pb-mk-grid">${rowsHtml || `<p class="hint">Nothing for sale.</p>`}</div>
        ${others.length ? `<h4 class="pb-mk-h">Sell something else</h4><ol class="pb-mk-own">${others.map(i => `<li data-own="${i.id}"><img src="${esc(i.img)}" alt=""><span>${esc(i.name)}${(i.system?.quantity ?? 1) > 1 ? ` ×${i.system.quantity}` : ""}</span><span class="pb-mk-price">${esc(moneyText(sellFor(m, priceBronze(i.system?.price))))}</span><button type="button" class="pb-mk-sell" data-action="sellOwn">Sell</button></li>`).join("")}</ol>` : ""}`
      return el
    }
    _replaceHTML(result, content) {
      content.replaceChildren(result)
      result.querySelector("select[name=actor]")?.addEventListener("change", (e) => { this.actorId = e.target.value; this.render() })
    }
    _onRender(...a) { super._onRender?.(...a); const t = this.window?.title; if (t) t.textContent = this.title }

    async buy(itemId) {
      const o = openNow(), actor = this.actor
      const row = o?.market.rows.find(r => r.itemId === itemId)
      const data = o?.items?.[itemId]
      if (!row || !data || !actor?.isOwner) return
      if (row.stock === 0) return ui.notifications?.warn(`${row.name} is sold out.`)
      const next = pay(actor.system?.currency, row.bronze)
      if (!next) return ui.notifications?.warn(`${actor.name} can't afford ${row.name} (${moneyText(row.bronze)}).`)
      const have = stacks(data.type) ? ownedFor([...actor.items], row, MOD) : null
      await actor.update({ "system.currency.gp": next.gp, "system.currency.sp": next.sp, "system.currency.cp": next.cp })
      if (have) await have.update({ "system.quantity": (have.system?.quantity ?? 1) + 1 })
      else {
        const d = foundry.utils.deepClone(data)
        d.system = { ...(d.system || {}), quantity: 1, equipped: false }
        d.flags = { ...(d.flags || {}), [MOD]: { ...(d.flags?.[MOD] || {}), defId: itemId } }
        await actor.createEmbeddedDocuments("Item", [d])
      }
      ui.notifications?.info(`${actor.name} bought ${row.name} for ${moneyText(row.bronze)}.`)
      tellDeal({ kind: "buy", marketId: o.market.id, itemId, name: row.name, actor: actor.name, bronze: row.bronze })
    }
    async sell(itemId) {
      const o = openNow(), actor = this.actor
      const row = o?.market.rows.find(r => r.itemId === itemId)
      if (!row || !actor?.isOwner || !o.market.buys) return
      const have = ownedFor([...actor.items].filter(i => SELLABLE.includes(i.type)), row, MOD)
      if (!have) return ui.notifications?.warn(`${actor.name} has no ${row.name} to sell.`)
      await this.#sellOne(o, actor, have, sellFor(o.market, row.bronze), itemId)
    }
    async sellOwn(id) {
      const o = openNow(), actor = this.actor
      const it = actor?.items.get(id)
      if (!it || !actor.isOwner || !o?.market.buys) return
      await this.#sellOne(o, actor, it, sellFor(o.market, priceBronze(it.system?.price)), null)
    }
    async #sellOne(o, actor, it, amount, itemId) {
      const ok = await foundry.applications.api.DialogV2.confirm({ window: { title: `Sell ${it.name}?` }, content: `<p>${esc(o.market.name)} pays <b>${esc(moneyText(amount))}</b> for one ${esc(it.name)}.</p>` }).catch(() => false)
      if (!ok) return
      const q = it.system?.quantity ?? 1
      if (q > 1) await it.update({ "system.quantity": q - 1 })
      else await it.delete()
      const next = receive(actor.system?.currency, amount)
      await actor.update({ "system.currency.gp": next.gp, "system.currency.sp": next.sp, "system.currency.cp": next.cp })
      ui.notifications?.info(`${actor.name} sold ${it.name} for ${moneyText(amount)}.`)
      tellDeal({ kind: "sell", marketId: o.market.id, itemId: itemId || "", name: it.name, actor: actor.name, bronze: amount })
    }
  }
  return MarketClass
}

export function showMarket(actor = null) {
  if (!openNow()) { ui.notifications?.info("No market is open right now."); return null }
  const C = marketClass()
  if (!C) return null
  const open = foundry.applications.instances?.get?.(APP_ID)
  if (open) { if (actor) open.actorId = actor.id; open.render({ force: true }); open.bringToFront?.(); return open }
  const app = new C({}, actor)
  app.render({ force: true })
  return app
}
function hideMarket() { foundry.applications.instances?.get?.(APP_ID)?.close() }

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
        view: function () { showMarket() },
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
  b.dataset.tooltip = openNow() ? `${openNow().market.name} is open` : "No market is open right now"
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
    el.addEventListener("click", () => (openNow() ? showMarket(game.user.character) : game.user.character?.sheet?.render(true)))
    const bar = document.getElementById("hotbar")
    if (bar?.parentElement) bar.parentElement.insertBefore(el, bar); else document.body.append(el)
  }
  const cur = actor.system?.currency || {}
  const text = isAlbuna(actor, MOD) ? purseText(cur) : (["pp", "gp", "ep", "sp", "cp"].map(k => (cur[k] ? `${cur[k]} ${k}` : "")).filter(Boolean).join(" · ") || "no coins")
  el.innerHTML = `<i class="fa-solid fa-coins" inert></i> <span>${esc(text)}</span>${openNow() ? ` <span class="pb-purse-open">· ${esc(openNow().market.name)} is open</span>` : ""}`
  el.dataset.tooltip = openNow() ? "Open the market" : `${actor.name}'s money — open the sheet`
}

Hooks.once("init", () => {
  game.settings.register(MOD, "markets", { scope: "client", config: false, type: Object, default: {} })
  game.settings.register(MOD, "openMarket", {
    scope: "world", config: false, type: Object, default: {},
    onChange: () => {
      const app = foundry.applications.instances?.get?.(APP_ID)
      if (!openNow()) app?.close(); else app?.render()
      paintPurse()
    },
  })
})
Hooks.once("ready", () => {
  try {
    game.socket?.on(CHANNEL, (m) => {
      if (!m || typeof m.t !== "string") return
      if (m.t === "market.show") showMarket()
      else if (m.t === "market.hide") hideMarket()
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
