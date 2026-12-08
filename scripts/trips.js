// ──────────────────────────────────────────────────────────────
// Trips — how Foundry asks RealmScreen about people's movement.
//
// RealmScreen holds where everyone is at the date and hour Foundry shows (scripts/party.js places them;
// every date/hour change moves them) and prices every trip; Foundry never works one out. The GM's Movement
// mode (scripts/movement.js — it replaced "Plan a trip" and "Theorize a trip", 2026-12-08) is the only asker.
// Tokens still move freely by hand; Resync (Realm Screen tab › Map), or the next date or hour change, puts
// everyone back where RealmScreen has them.
//
// Only the GM window holding the RealmScreen link talks to it (live.js). Another GM window asks over the
// module socket and the answer comes back the same way (a player's ask is refused there):
//   socket  { t: "trip.ask", op, qid, payload }  → the linked window → RealmScreen `trip.<op>`
//   RealmScreen `trip.answer` { qid, userId, … } → the linked window → socket { t: "trip.ans", to, qid, body }
//   ops: people · arrivals · at · card · quote · commit · place · roads · line
// ──────────────────────────────────────────────────────────────

import { realmLive, linkedHere } from "./live.js"

const MOD = "pendant-bridge"
const CHANNEL = `module.${MOD}`
const ASK_MS = 20000

let sender = null
/** main.js hands over its send (only the linked window's reaches RealmScreen). */
export function setTripSender(fn) { sender = typeof fn === "function" ? fn : null }

// ── talking to RealmScreen (directly, or through the linked GM window) ──
const pending = new Map()                    // qid → { resolve, reject, timer }
const newQid = () => `${game.user?.id || "u"}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
const emit = (msg) => { try { game.socket?.emit(CHANNEL, msg) } catch { /* socket not ready */ } }

function ask(op, payload, ms = ASK_MS) {
  return new Promise((resolve, reject) => {
    if (!game.user?.isGM) { reject(new Error("Movement is for the GM only.")); return }
    if (!realmLive()) { reject(new Error("RealmScreen isn’t connected.")); return }
    const qid = newQid()
    const timer = setTimeout(() => { pending.delete(qid); reject(new Error("RealmScreen didn’t answer. Is it open?")) }, ms)
    pending.set(qid, { resolve, reject, timer })
    const msg = { qid, userId: game.user?.id || null, ...payload, gm: !!game.user?.isGM }
    if (linkedHere() && sender) sender({ type: `trip.${op}`, ...msg })
    else emit({ t: "trip.ask", op, qid, user: game.user?.id || null, payload: msg })
  })
}
/** Ask RealmScreen `trip.<op>` → its answer (rejects with its error, or when it doesn't answer). */
export const askRealm = (op, payload, ms) => ask(op, payload, ms)
function settle(qid, body) {
  const p = pending.get(qid)
  if (!p) return
  pending.delete(qid)
  clearTimeout(p.timer)
  if (body && body.error) p.reject(new Error(body.error)); else p.resolve(body || {})
}

/** main.js: RealmScreen's `trip.answer` (only ever reaches the linked window) → whoever asked. */
export function tripAnswer(msg) {
  const { qid, userId, type: _t, reqId: _r, ...body } = msg || {}
  if (!qid) return { ok: false }
  if (!userId || userId === game.user?.id) settle(qid, body)
  else emit({ t: "trip.ans", to: userId, qid, body })
  return { ok: true }
}

/** Put every token back where RealmScreen has them (the GM's Resync; a card closed without planning). */
export function resync() {
  if (linkedHere() && sender) sender({ type: "party.resync" })
  else emit({ t: "trip.resync", user: game.user?.id || null })
}

Hooks.once("ready", () => {
  try {
    game.socket?.on(CHANNEL, (m) => {
      if (!m || typeof m.t !== "string" || !m.t.startsWith("trip.")) return
      // (`gm` is worked out HERE from who asked — a player's window can't claim it, and is refused)
      if (m.t === "trip.ask" && linkedHere() && sender && m.op && m.payload) {
        if (!game.users?.get?.(m.user)?.isGM) { emit({ t: "trip.ans", to: m.user, qid: m.qid, body: { error: "Movement is for the GM only." } }); return }
        sender({ type: `trip.${m.op}`, ...m.payload, qid: m.qid, userId: m.user || m.payload.userId || null, gm: true })
      } else if (m.t === "trip.resync" && linkedHere() && sender && game.users?.get?.(m.user)?.isGM) sender({ type: "party.resync" })
      else if (m.t === "trip.ans" && m.to === game.user?.id) settle(m.qid, m.body)
    })
  } catch { /* no socket */ }
})
