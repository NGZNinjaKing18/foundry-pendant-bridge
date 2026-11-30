// ──────────────────────────────────────────────────────────────
// RealmScreen's town cards on its map scenes (pendant-home lib/foundryTownCards.js).
//
// Every card the GM placed on a World Map lies on the linked scene, at its spot on the map and at its size
// on the land, drawn as the picture RealmScreen made of it: under tokens, over the Realm layer.
//
// Who has it: the GM's Map views switch (world setting townCards): Off · DM only · On.
// PRIVACY — the pictures are never in a scene flag, a world setting or a file: each reading of a card is a
// hidden whisper (the one thing Foundry's SERVER sends only to whom it names; see private.js):
//   DM only   one message per card, whispered to the GMs. Players' clients never get it.
//   On        one more per card for the players who may see it (and one each for those who read it differently).
// Turning it down deletes the players' messages at once, with or without RealmScreen; Off deletes them all.
//
// A message's flag: { key: "scene|map|place", sig, gm, scene, x, y, unit, box, band, light, src }
//   x, y   the town, 0..1 of the map picture   unit  one card px as a share of the map's width
//   box    the picture's edges in card px from the town   band  the map zooms it shows between
// ──────────────────────────────────────────────────────────────

import { linkedHere } from "./live.js"

const MOD = "pendant-bridge"
const LAYER = 660               // over the Realm layer (650), under the sky (690): night falls on the cards
const LAYER_LIT = 695           // "Map light" off in RealmScreen: over the sky
const FLAG = "townCard"
const MAX_SRC = 4_000_000

export const CARD_MODES = ["off", "gm", "all"]
export function cardMode() { try { const v = game.settings.get(MOD, "townCards"); return CARD_MODES.includes(v) ? v : "off" } catch { return "off" } }

// ── pure (tests/town-cards.test.mjs) ──────────────────────────
const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d)
const okSrc = (v) => typeof v === "string" && v.length <= MAX_SRC && /^data:image\/(webp|png);base64,[A-Za-z0-9+/=]+$/.test(v)
const okBox = (b) => !!b && [b.x, b.y, b.w, b.h].every(Number.isFinite) && b.w > 0 && b.h > 0

/** Who each reading is whispered to: [{ part, to: [userIds], src, box, gm }]. `users` = [{ id, isGM }].
 *  In DM only nothing but the GM's reading is ever kept, whatever was sent. */
export function deliveries(msg, mode, users) {
  const gms = users.filter(u => u.isGM).map(u => u.id), players = users.filter(u => !u.isGM).map(u => u.id)
  const out = []
  for (const v of Array.isArray(msg?.variants) ? msg.variants : []) {
    if (!okSrc(v?.src) || !okBox(v?.box)) continue
    const box = { x: v.box.x, y: v.box.y, w: v.box.w, h: v.box.h }
    if (v.to === "gm") { if (mode !== "off" && gms.length) out.push({ part: "gm", gm: true, to: gms, src: v.src, box }); continue }
    if (mode !== "all") continue
    const except = new Set(Array.isArray(v.except) ? v.except : [])
    const to = v.to === "rest" ? players.filter(id => !except.has(id)) : Array.isArray(v.to) ? players.filter(id => v.to.includes(id)) : []
    if (to.length) out.push({ part: v.to === "rest" ? "rest" : to.slice().sort().join("+"), gm: false, to, src: v.src, box })
  }
  return out
}
/** Is this message's card one this user draws? A GM draws the GM's reading, a player only their own. */
export function drawnFor(flag, mode, isGM) {
  if (!flag || mode === "off") return false
  return isGM ? !!flag.gm : !flag.gm && mode === "all"
}
export function inBand(z, band) {
  if (!band) return true
  return (!Number.isFinite(band.min) || z >= band.min - 1e-6) && (!Number.isFinite(band.max) || z < band.max - 1e-6)
}
/** Where a card's picture lies, in scene px. d = canvas.dimensions. */
export function cardRect(f, d) {
  const px = num(f.unit) * d.sceneWidth
  return { x: d.sceneX + num(f.x) * d.sceneWidth + f.box.x * px, y: d.sceneY + num(f.y) * d.sceneHeight + f.box.y * px, w: f.box.w * px, h: f.box.h * px }
}
/** Which of these messages the switch at `mode` may keep. */
export const keptIn = (flag, mode) => mode === "all" || (mode === "gm" && !!flag?.gm)

// ── the messages ──────────────────────────────────────────────
const flagOf = (m) => m?.flags?.[MOD]?.[FLAG] || null
const mine = () => game.messages?.filter(m => flagOf(m)) ?? []
const usersNow = () => (game.users?.map?.(u => ({ id: u.id, isGM: !!u.isGM })) ?? [])
const ask = () => { if (sender && cardMode() !== "off") { try { sender({ type: "cards.ask" }) } catch { /* not linked */ } } }

let sender = null               // the bridge's WebSocket send (only the window linked to RealmScreen has one)
export function setCardsSender(fn) { sender = typeof fn === "function" ? fn : null }

// ── commands (main.js; the linked GM window) ──────────────────
/** The switch, which cards are here, and (asked for) which scenes exist and their width / height. */
export function cardsState(msg = {}) {
  const have = {}, sigs = new Map()
  for (const m of mine()) { const f = flagOf(m); if (!sigs.has(f.key)) sigs.set(f.key, new Set()); sigs.get(f.key).add(f.sig) }
  for (const [k, s] of sigs) if (s.size === 1) have[k] = [...s][0]          // half-updated: send it again
  const scenes = [], aspects = {}
  for (const id of Array.isArray(msg?.sceneIds) ? msg.sceneIds.slice(0, 100) : []) {
    const sc = game.scenes?.get?.(id)
    if (!sc) continue
    scenes.push(id)
    const d = sc.dimensions
    if (d?.sceneWidth > 0 && d?.sceneHeight > 0) aspects[id] = d.sceneWidth / d.sceneHeight
  }
  return { mode: cardMode(), have, scenes, aspects, players: usersNow().filter(u => !u.isGM).map(u => u.id).sort() }
}
/** The GM's switch from RealmScreen. */
export async function cardsSet(msg) {
  if (!CARD_MODES.includes(msg?.mode)) return { ok: false, error: "Off, DM only or On." }
  await game.settings.set(MOD, "townCards", msg.mode)
  return { ok: true, mode: cardMode() }
}
/** One card, every reading of it. */
export async function cardsPut(msg) {
  const mode = cardMode()
  if (mode === "off") return { ok: true, skipped: true }
  if (msg?.mode && msg.mode !== mode) return { ok: true, skipped: true }       // the switch moved meanwhile
  const key = String(msg?.key || ""), sig = String(msg?.sig || "")
  if (!key || !sig || !game.scenes?.get?.(msg?.sceneId)) return { ok: false, error: "No such scene." }
  if (!(num(msg.unit) > 0) || !Number.isFinite(msg.x) || !Number.isFinite(msg.y)) return { ok: false, error: "Bad card." }
  const band = msg.band && typeof msg.band === "object" ? { min: Number.isFinite(msg.band.min) ? msg.band.min : null, max: Number.isFinite(msg.band.max) ? msg.band.max : null } : null
  const want = deliveries(msg, mode, usersNow())
  const had = mine().filter(m => flagOf(m).key === key)
  for (const d of want) {
    const flag = { key, sig, part: d.part, gm: d.gm, scene: String(msg.sceneId), x: msg.x, y: msg.y, unit: num(msg.unit), box: d.box, band, light: msg.light !== false, src: d.src }
    const old = had.find(m => flagOf(m).part === d.part)
    // The same people: updated in place. Anyone else: a fresh message (the old one goes below), so nobody
    // who lost it keeps a copy.
    if (old && sameIds(old.whisper, d.to)) { await old.update({ [`flags.${MOD}.${FLAG}`]: flag }); had.splice(had.indexOf(old), 1) }
    else await ChatMessage.create({ speaker: { alias: "Town cards" }, content: "", whisper: d.to, flags: { [MOD]: { hidden: true, [FLAG]: flag } } }, { notify: false, chatBubble: false })
  }
  await drop(had)
  // The switch moved while these were being written: nothing it no longer allows stays.
  if (cardMode() !== mode) { const now = cardMode(); await drop(mine().filter(m => !keptIn(flagOf(m), now))) }
  return { ok: true }
}
const sameIds = (a, b) => { const x = [...(a || [])].sort().join(), y = [...b].sort().join(); return x === y }
async function drop(list) {
  quiet++
  try { for (const m of list) if (game.messages?.get?.(m.id)) await m.delete() } finally { quiet-- }
}
let quiet = 0                   // deletions of our own making: not a lost card
/** These are all the cards there are: any other goes away. */
export async function cardsKeep(msg) {
  const keys = new Set(Array.isArray(msg?.keys) ? msg.keys.map(String) : [])
  await drop(mine().filter(m => !keys.has(flagOf(m).key)))
  return { ok: true }
}
// The switch moved: what it no longer allows is deleted (so it leaves the players' clients), by one GM window.
async function prune() {
  const first = game.users?.activeGM
  if (!game.user?.isGM || (first ? first.id !== game.user.id : !linkedHere())) return
  const mode = cardMode()
  await drop(mine().filter(m => !keptIn(flagOf(m), mode)))
}

// ── drawing ───────────────────────────────────────────────────
const S = { roots: new Map(), items: new Map(), raf: 0 }     // sort layer → container · message id → { f, sprite }

const scale = () => canvas?.stage?.scale?.x || 1
function mapZoom() {
  const d = canvas?.dimensions, scr = canvas?.app?.renderer?.screen
  if (!d?.sceneWidth || !scr?.width) return 1
  return scale() / Math.min(scr.width / d.sceneWidth, scr.height / d.sceneHeight)
}
function rootFor(layer) {
  const primary = canvas?.primary
  if (!primary) return null
  let r = S.roots.get(layer)
  if (r && !r.destroyed && r.parent === primary) return r
  r = new PIXI.Container()
  r.elevation = 0; r.sortLayer = layer; r.sort = 1
  r.eventMode = "none"; r.interactiveChildren = false
  primary.addChild(r)
  primary.sortDirty = true
  S.roots.set(layer, r)
  return r
}
function remove(id) {
  const it = S.items.get(id)
  if (!it) return
  S.items.delete(id)
  const tex = it.sprite?.texture
  try { it.sprite?.destroy() } catch { /* gone */ }
  if (tex && tex !== PIXI.Texture.EMPTY) try { tex.destroy(true) } catch { /* gone */ }
}
function teardown() {
  for (const id of [...S.items.keys()]) remove(id)
  for (const r of S.roots.values()) try { if (!r.destroyed) r.destroy({ children: true }) } catch { /* gone */ }
  S.roots.clear()
}
function loadTex(src) {
  return new Promise((res) => {
    const img = new Image()
    img.onload = () => { try { res(PIXI.Texture.from(img, { scaleMode: PIXI.SCALE_MODES.LINEAR, mipmap: PIXI.MIPMAP_MODES?.ON })) } catch { res(null) } }
    img.onerror = () => res(null)
    img.src = src
  })
}
// Draw what this user has for the viewed scene; a changed card swaps its picture once the new one is ready.
export function drawCards() {
  const scene = canvas?.scene, d = canvas?.dimensions
  if (!scene || !canvas?.primary || !d?.sceneWidth) { teardown(); return }
  const mode = cardMode(), want = new Map()
  for (const m of mine()) { const f = flagOf(m); if (f.scene === scene.id && okBox(f.box) && okSrc(f.src) && drawnFor(f, mode, game.user?.isGM)) want.set(m.id, f) }
  for (const id of [...S.items.keys()]) if (!want.has(id)) remove(id)
  for (const [id, f] of want) {
    let it = S.items.get(id)
    const root = rootFor(f.light === false ? LAYER_LIT : LAYER)
    if (!root) return
    if (!it) { it = { f, sprite: new PIXI.Sprite(PIXI.Texture.EMPTY), src: null }; S.items.set(id, it) }
    if (it.sprite.parent !== root) root.addChild(it.sprite)
    const place = () => { const r = cardRect(it.f, d); it.sprite.position.set(r.x, r.y); it.sprite.width = r.w; it.sprite.height = r.h }
    it.f = f
    if (it.src !== f.src) {
      it.src = f.src
      loadTex(f.src).then((t) => {
        if (!t) return
        if (S.items.get(id) !== it || it.src !== f.src || it.sprite.destroyed) { t.destroy(true); return }
        const old = it.sprite.texture
        it.sprite.texture = t
        if (old && old !== PIXI.Texture.EMPTY) old.destroy(true)
        place(); update()
      })
    } else if (it.sprite.texture !== PIXI.Texture.EMPTY) place()
  }
  update()
}
function update() {
  const z = mapZoom()
  for (const it of S.items.values()) it.sprite.visible = it.sprite.texture !== PIXI.Texture.EMPTY && inBand(z, it.f.band)
  const now = [...cardTowns()].sort().join()
  if (now !== S.shown) { S.shown = now; Hooks.callAll("pendantTownCards") }
}
/** The towns whose card is showing now: their map name is not drawn (the card says it), as on RealmScreen's map. */
export function cardTowns() {
  const out = new Set()
  for (const it of S.items.values()) if (it.sprite.visible) out.add(String(it.f.key).split("|").pop())
  return out
}
function schedule() { if (!S.raf) S.raf = requestAnimationFrame(() => { S.raf = 0; update() }) }
const redraw = () => { try { drawCards() } catch (e) { console.warn("[pendant-bridge] town cards", e) } }

// ── hooks ─────────────────────────────────────────────────────
Hooks.once("init", () => {
  game.settings.register(MOD, "townCards", {
    // DM only until the GM says otherwise: cards arrive by themselves, and no player gets one unasked.
    scope: "world", config: false, type: String, default: "gm",
    onChange: () => {
      redraw()
      prune().then(ask).catch(e => console.warn("[pendant-bridge] town cards", e))
    },
  })
})
Hooks.on("canvasReady", () => { S.roots.clear(); S.items.clear(); redraw() })
Hooks.on("canvasTearDown", () => teardown())
Hooks.on("canvasPan", () => { if (S.items.size) schedule() })
Hooks.on("createChatMessage", (m) => { if (flagOf(m)) redraw() })
Hooks.on("updateChatMessage", (m) => { if (flagOf(m)) redraw() })
Hooks.on("deleteChatMessage", (m) => {
  if (!flagOf(m)) return
  redraw()
  if (!quiet && linkedHere()) { clearTimeout(S.lost); S.lost = setTimeout(ask, 1500) }   // the chat log was cleared: ask for them again
})
