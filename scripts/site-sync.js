// Player sheets + inventories → the player site, straight from Foundry (2026-12-13).
//
// The GM's Foundry page posts a snapshot of each player character (sheet numbers + Anti-Hammer layout) to the
// site server's /api/foundry/actors, with the site's GM key. It does NOT go through RealmScreen, so the site is
// current whenever Foundry is up with a GM logged in: everything is sent on load, then each character again a
// few seconds after it changes. Set up under Module Settings › "Player site" (GM only).
//
// Moves players make on the site (the site queue) are taken every 30 s and applied with the Anti-Hammer's own rules.
// The key never reaches players: it is a per-user setting (Foundry 13+; per-browser before that), set by the GM.
import { sheetFrom, invFrom, hpAfter, hpMax, rollJson, rollIsFresh } from "./site-sync-model.js"
import { siteMarkets, siteDeal, sitePrices } from "./market.js"

const MOD = "pendant-bridge"
const WAIT = 3000          // after a change, before sending (one send for a burst of edits)
const RETRY = 60_000

let ahParts = null, applyMove = null, resolveImg = (p) => p
const dirty = new Set()
let timer = null, lastError = "", lastOk = 0

const userScope = () => { try { return foundry.utils.isNewerVersion(game.version, "12.999") ? "user" : "client" } catch { return "client" } }
const url = () => { try { return String(game.settings.get(MOD, "siteUrl") || "").trim().replace(/\/+$/, "") } catch { return "" } }
const key = () => { try { return String(game.settings.get(MOD, "siteKey") || "").trim() } catch { return "" } }
const ready = () => !!(url() && key())

// Only one client sends: the active GM with the lowest id (two GMs online would double every post).
function isSender() {
  const me = game.user
  if (!me?.isGM) return false
  const gms = game.users.filter(u => u.active && u.isGM)
  return !gms.length || gms.reduce((a, b) => (String(a.id) <= String(b.id) ? a : b)).id === me.id
}
const isPC = (a) => !!a && a.type === "character" && !!a.hasPlayerOwner
// Players logged into Foundry who own this character (not the GM). The site uses "playing" to check the sheet
// often and to send rolls to this chat; with nobody playing it stays slow and rolls stay on the site.
const playersOf = (a) => game.users.filter(u => !u.isGM && a.testUserPermission?.(u, "OWNER"))
const playingNow = (a) => playersOf(a).some(u => u.active)

export function snapshot(actor) {
  const items = actor.items.map(i => ({ name: i.name, type: i.type, system: i.system }))
  const labels = {}
  try { for (const [k, v] of Object.entries(CONFIG.DND5E?.skills || {})) labels[k] = game.i18n.localize(v.label || k) } catch {}
  let sheet = null, inv = null
  try { sheet = sheetFrom({ system: actor.system, items, statuses: actor.statuses, skillLabels: labels }) } catch (e) { console.warn("[pendant-bridge] site sheet failed", actor.name, e) }
  try {
    const parts = ahParts ? ahParts(actor) : { items: actor.items.map(i => ({ id: i.id, name: i.name, type: i.type, img: i.img, qty: i.system?.quantity, spaces: 1 })) }
    for (const it of parts.items) it.img = resolveImg(it.img)
    const raw = {}; for (const i of actor.items) raw[i.id] = { system: i.system }
    inv = invFrom({ ...parts, raw, currency: actor.system?.currency, cap: actor.system?.attributes?.encumbrance?.max })
    // prices = the market's synced ones (item library + RealmScreen regions / sell prices), not each copy's own
    try { const P = sitePrices(actor); for (const x of inv.items) if (P[x.id]) { x.bronze = P[x.id].bronze; x.sell = P[x.id].sell; x.row = P[x.id].row } } catch (e) { console.warn("[pendant-bridge] site prices failed", actor.name, e) }
  } catch (e) { console.warn("[pendant-bridge] site inventory failed", actor.name, e) }
  return { id: actor.id, name: actor.name, type: actor.type, img: resolveImg(actor.img), player: !!actor.hasPlayerOwner, playing: playingNow(actor), main: game.users.some(u => !u.isGM && u.character?.id === actor.id), sheet, inv, at: Date.now() }
}

async function post(path, body) {
  const r = await fetch(url() + path, { method: body ? "POST" : "GET", headers: { authorization: "Bearer " + key(), ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined })
  if (!r.ok) { let why = ""; try { why = (await r.json()).error || "" } catch {} throw new Error(why || "the site answered " + r.status) }
  return r.json()
}

async function flush() {
  timer = null
  if (!ready() || !isSender() || !dirty.size) return
  const ids = [...dirty]; dirty.clear()
  const actors = ids.map(id => game.actors.get(id)).filter(isPC)
  try {
    for (let i = 0; i < actors.length; i += 20) await post("/api/foundry/actors", { actors: actors.slice(i, i + 20).map(snapshot) })
    lastOk = Date.now(); lastError = ""
  } catch (e) {
    lastError = String(e?.message || e)
    for (const id of ids) dirty.add(id)
    console.warn("[pendant-bridge] player site sync failed, trying again in a minute:", lastError)
    timer = setTimeout(flush, RETRY)
  }
}
function mark(actor, wait = WAIT) {
  if (!isPC(actor)) return
  dirty.add(actor.id)
  if (!timer) timer = setTimeout(flush, wait)
}
// ── moves players made on the site: take them, apply them, report back (every 30 s while this client sends) ──
const TAKE_PLAYING = 3_000   // how often the site's waiting changes are taken (rolls, HP, moves, orders)
let taking = false, lastTake = 0
// every 3 s whenever Foundry is open: site rolls go to chat whether or not a player is logged in (2026-12-14)
const tick = () => { if (Date.now() - lastTake >= TAKE_PLAYING) takeOps() }
async function takeOps() {
  if (!ready() || !isSender() || taking || !applyMove) return
  taking = true; lastTake = Date.now()
  try {
    const { ops = [] } = await post("/api/foundry/ops")
    const done = [], failed = []
    for (const op of ops) {
      const a = game.actors.get(op.actor)
      if (!a) { failed.push({ id: op.id, why: "that character isn't in this world" }); continue }
      // Last change wins: if Foundry moved this item after the player did, Foundry's place stays.
      if (op.from != null) {
        const here = (snapshot(a).inv?.items || []).find(x => x.id === op.item)
        const now = here ? here.at || "" : null, modified = Number(a._stats?.modifiedTime) || 0
        if (now != null && now !== (op.from || "") && now !== (op.to || "") && modified > op.at) { failed.push({ id: op.id, why: "it was moved in Foundry since" }); mark(a, 500); continue }
      }
      if (op.type === "roll") { if (rollIsFresh(op)) await postRoll(a, op).catch(e => console.warn("[pendant-bridge] site roll failed", e)); done.push(op.id); continue }
      if (op.type === "hp") {
        try { const hp0 = a.system?.attributes?.hp || {}, n = hpAfter({ ...hp0, max: hpMax(hp0) }, op.delta)
          await a.update({ "system.attributes.hp.value": n.value, "system.attributes.hp.temp": n.temp }); done.push(op.id) }
        catch (e) { failed.push({ id: op.id, why: String(e?.message || e) }) }
        mark(a, 1500); continue
      }
      try { const why = op.type === "buy" || op.type === "sell" ? await siteDeal(a, op) : await applyMove(a, op); if (why) failed.push({ id: op.id, why }); else done.push(op.id) }
      catch (e) { failed.push({ id: op.id, why: String(e?.message || e) }) }
      mark(a, 1500)
    }
    if (done.length || failed.length) await post("/api/foundry/ops/done", { done, failed })
  } catch (e) { console.warn("[pendant-bridge] taking site moves failed:", e?.message || e) }
  finally { taking = false }
}
// A roll made on the site, posted as that player's roll (the site server rolled the die; Foundry shows the same one).
async function postRoll(a, op) {
  const by = playersOf(a).find(u => u.active) || playersOf(a)[0]
  const who = foundry.utils.isNewerVersion(game.version, "11.999") ? { author: by?.id } : { user: by?.id }
  let rolls = []
  try { rolls = [Roll.fromData(rollJson(op))] } catch (e) { console.warn("[pendant-bridge] site roll data", e) }
  await ChatMessage.create({ ...(by ? who : {}), speaker: ChatMessage.getSpeaker({ actor: a }), flavor: String(op.label || "Roll").slice(0, 60),
    ...(rolls.length ? { rolls, sound: CONFIG.sounds?.dice } : { content: String(rollJson(op).total) }), flags: { [MOD]: { site: true } } })
}
// the markets players can shop in (General + the GM's open local market) → the site's Market tab
let marketsT = null
async function sendMarkets() { marketsT = null; if (!ready() || !isSender()) return; try { await post("/api/foundry/markets", { markets: siteMarkets() }) } catch (e) { console.warn("[pendant-bridge] sending markets to the site failed:", e?.message || e) } }
const marketsSoon = () => { if (!marketsT) marketsT = setTimeout(sendMarkets, 2000) }
const sendAll = () => { for (const a of game.actors) if (isPC(a)) dirty.add(a.id); if (timer) clearTimeout(timer); timer = setTimeout(flush, 500) }

function menuClass() {
  const AppV2 = foundry?.applications?.api?.ApplicationV2
  if (!AppV2) return null
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]))
  return class SiteSyncConfig extends AppV2 {
    static DEFAULT_OPTIONS = {
      id: "pendant-bridge-site-sync", tag: "form",
      window: { title: "Player site", icon: "fa-solid fa-globe" }, position: { width: 440 },
      form: { handler: SiteSyncConfig.#save, closeOnSubmit: true },
      actions: { test: SiteSyncConfig.#test },
    }
    async _renderHTML() {
      const el = document.createElement("div")
      const when = lastOk ? new Date(lastOk).toLocaleTimeString() : ""
      el.innerHTML =
        `<p class="hint">Player characters' sheets and inventories go to the player site while you're logged in.</p>` +
        `<div class="form-group"><label for="pb-site-url">Site address</label><div class="form-fields"><input type="url" id="pb-site-url" name="url" placeholder="https://albuna.net" value="${esc(url())}"></div></div>` +
        `<div class="form-group"><label for="pb-site-key">Site key</label><div class="form-fields"><input type="password" id="pb-site-key" name="key" autocomplete="off" value="${esc(key())}"></div>` +
        `<p class="hint">The site server's GM key, the same one RealmScreen uses. Only you see it.</p></div>` +
        `<p class="hint pb-site-status">${esc(lastError ? "Last try failed: " + lastError : when ? "Last sent " + when : "")}</p>` +
        `<footer class="form-footer"><button type="button" data-action="test"><i class="fa-solid fa-plug"></i><span>Test</span></button>` +
        `<button type="submit"><i class="fa-solid fa-floppy-disk"></i><span>Save</span></button></footer>`
      return el
    }
    _replaceHTML(result, content) { content.replaceChildren(result) }
    static async #save(_e, _form, data) {
      const d = data.object || {}
      await game.settings.set(MOD, "siteUrl", String(d.url || "").trim())
      await game.settings.set(MOD, "siteKey", String(d.key || "").trim())
      if (ready()) { sendAll(); takeOps(); marketsSoon() }
    }
    static async #test() {
      const f = this.element, u = f.querySelector("#pb-site-url")?.value.trim().replace(/\/+$/, ""), k = f.querySelector("#pb-site-key")?.value.trim()
      const out = f.querySelector(".pb-site-status")
      try {
        const r = await fetch(u + "/api/foundry/ping", { headers: { authorization: "Bearer " + k } })
        out.textContent = r.ok ? "Connected." : r.status === 401 ? "The site doesn't know that key." : "The site answered " + r.status + "."
      } catch { out.textContent = "Can't reach that address." }
    }
  }
}

export function installSiteSync(helpers = {}) {
  ahParts = helpers.ahParts || null
  applyMove = helpers.applyMove || null
  if (helpers.resolveImg) resolveImg = helpers.resolveImg
  Hooks.once("init", () => {
    game.settings.register(MOD, "siteUrl", { scope: "world", config: false, type: String, default: "" })
    game.settings.register(MOD, "siteKey", { scope: userScope(), config: false, type: String, default: "" })
    const type = menuClass()
    if (type) game.settings.registerMenu(MOD, "siteSyncMenu", { name: "Player site", label: "Set up", hint: "Send player characters' sheets and inventories to the player site.", icon: "fa-solid fa-globe", type, restricted: true })
  })
  Hooks.once("ready", () => { if (ready() && isSender()) { sendAll(); takeOps(); marketsSoon() } setInterval(tick, TAKE_PLAYING); setInterval(marketsSoon, 15 * 60_000) })
  Hooks.on("updateSetting", (st) => { if (/^pendant-bridge\.(openMarket|markets|marketRegion)$/.test(st?.key || "")) marketsSoon() })
  for (const h of ["createItem", "updateItem", "deleteItem"]) Hooks.on(h, (doc) => { if (!doc?.parent) marketsSoon() })   // the item library is the General market
  Hooks.on("updateActor", (a) => mark(a))
  for (const h of ["createItem", "updateItem", "deleteItem", "createActiveEffect", "updateActiveEffect", "deleteActiveEffect"]) {
    Hooks.on(h, (doc) => { const a = doc?.parent; if (a?.documentName === "Actor") mark(a) })
  }
  // a GM leaving can make this client the sender: send everything once so nothing waits
  Hooks.on("userConnected", (user) => {
    if (!ready() || !isSender()) return
    if (!lastOk) return sendAll()
    // a player logging in or out changes "playing" on their characters: tell the site soon
    for (const a of game.actors) if (isPC(a) && a.testUserPermission?.(user, "OWNER")) mark(a, 500)
  })
}
