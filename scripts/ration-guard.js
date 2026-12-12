// D&D Beyond import guard — an import never removes or changes what's already
// in a sheet's inventory or money; it only adds what D&D Beyond has more of
// (never rations or coins). Beyond's counts are kept on the actor (flag
// `ddbCounts`) so used-up items don't come back on the next import.
//
// Each client that can edit a character keeps a snapshot (every physical item,
// and the coins). Ordinary changes refresh it. When a change window
// (item-watch.js) closes and it was a D&D Beyond import (ration-guard-model.js
// `isReimport`), the client that ran it puts the sheet back (keeping the
// extras) and whispers the
// GMs. A blank sheet takes D&D Beyond's inventory and money as given.
// ddb-importer exposes no stable public hook for "import finished", so this
// watches the changes themselves; it does nothing when ddb-importer is off.
import { isRation } from "./rations.js"
import { onWindow } from "./item-watch.js"
import { mainUser } from "./item-watch-model.js"
import { snapshotSheet, hasStuff, planRestore, isReimport, beyondCounts } from "./ration-guard-model.js"

const snaps = new Map()          // actorId → { items, coins }
const born = new Map()           // actorId → ms it was created here, blank
const flagged = new Map()        // actorId → ms its ddbimporter flags last changed
const putBack = new Map()        // actorId → { at, ids } of items this guard recreated
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]))

const ddbOn = () => { try { return !!game.modules?.get("ddb-importer")?.active } catch { return false } }
const watched = (a) => !!a && a.type !== "group" && a.type !== "vehicle" && a.type !== "pendant-bridge.mount" && !a.pack && a.isOwner
const recent = (map, id, ms) => map.has(id) && Date.now() - map.get(id) < ms

const lastCounts = (a) => a.getFlag("pendant-bridge", "ddbCounts") ?? null
// Pairs, not an object: an item name with a dot in it would be split into keys.
async function remember(a, counts) {
  if (!counts) return
  try { await a.update({ "flags.pendant-bridge.ddbCounts": counts }, { pendantBridge: "import-guard" }) }
  catch (e) { console.warn("[pendant-bridge] import guard: couldn't remember counts on", a.name, e) }
}

function snap(a) { if (watched(a)) snaps.set(a.id, snapshotSheet(a)) }

async function restore(actor, before) {
  const last = putBack.get(actor.id)
  const restored = last && Date.now() - last.at < 120000 ? last.ids : new Set()
  const plan = planRestore(before, actor, { isRation, restored, last: lastCounts(actor) })
  if (!plan.changed && !plan.added.length) { await remember(actor, plan.counts); return null }
  const opts = { pendantBridge: "import-guard", render: true }
  try {
    if (plan.deletes.length) await actor.deleteEmbeddedDocuments("Item", plan.deletes, opts)
    if (plan.creates.length) await actor.createEmbeddedDocuments("Item", plan.creates, { ...opts, keepId: true })
    if (plan.updates.length) await actor.updateEmbeddedDocuments("Item", plan.updates, { ...opts, diff: false, recursive: false })
    if (plan.adjust.length) await actor.updateEmbeddedDocuments("Item", plan.adjust, opts)
    if (plan.coins) await actor.update({ "system.currency": plan.coins }, opts)
  } catch (e) {
    console.warn("[pendant-bridge] import guard: couldn't restore", actor.name, e)
    ui.notifications?.warn(`D&D Beyond import: couldn’t put ${actor.name}’s inventory and money back. Check them by hand.`)
    return null
  }
  if (plan.creates.length) putBack.set(actor.id, { at: Date.now(), ids: new Set([...restored, ...plan.creates.map(c => c._id)]) })
  await remember(actor, plan.counts)
  const added = plan.added.map(a => `${esc(a.name)} ×${a.qty}`).join(", ")
  try {
    await ChatMessage.create({
      speaker: { alias: "D&D Beyond" },
      whisper: game.users.filter(u => u.isGM).map(u => u.id),
      content: `<p><strong>${esc(actor.name)}</strong> was imported from D&amp;D Beyond. Nothing was removed or changed; rations and money kept as they were.${added ? ` Added: ${added}.` : ""}</p>`,
    })
  } catch { /* chat is a courtesy */ }
  return plan
}

onWindow((win) => {
  if (!ddbOn()) return
  const actor = game.actors?.get(win.actorId)
  if (!watched(actor)) return
  const before = snaps.get(actor.id)
  const isIt = isReimport(win, { flagged: recent(flagged, actor.id, 120000) })
  if (win.actorDdb) flagged.set(actor.id, Date.now())
  // An ordinary change (or our own restore), or a sheet that was blank → the new normal.
  if (!isIt || !hasStuff(before) || recent(born, actor.id, 60000)) {
    if (isIt && mainUser(win) === game.user?.id) remember(actor, beyondCounts(actor))
    snap(actor)
    return
  }
  // An import. Only the client that ran it acts (it surely may edit the actor).
  if (mainUser(win) !== game.user?.id) return
  restore(actor, before).finally(() => snap(actor))
})

Hooks.once("ready", () => {
  if (!ddbOn()) return
  for (const a of game.actors ?? []) snap(a)
})
Hooks.on("createActor", (a) => {
  if (!ddbOn()) return
  if (!hasStuff(snapshotSheet(a))) born.set(a.id, Date.now())
  snap(a)
})
Hooks.on("deleteActor", (a) => { snaps.delete(a.id); born.delete(a.id); flagged.delete(a.id) })
// An actor this user just got (ownership changed) → start watching it.
Hooks.on("updateActor", (a, changes) => { if (changes?.ownership && ddbOn() && !snaps.has(a.id)) snap(a) })

/** For a harness / the console. */
export const _guard = { snaps, restore }
