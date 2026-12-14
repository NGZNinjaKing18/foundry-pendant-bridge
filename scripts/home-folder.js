// Where RealmScreen-made actors (caravans, party groups) live: straight in the
// world's own Actors folder ("Chronicles of Albuna", or one named after the
// world) — no folders of their own. Old "RealmScreen caravans/parties" folders
// are emptied into it and removed on ready (GM only).
import { ALBUNA_FOLDERS } from "./albuna-model.js"

const OLD = ["RealmScreen caravans", "RealmScreen parties"]
const lc = (s) => String(s || "").trim().toLowerCase()

/** The home Actors folder id, or null (= Actors root) when the world has none. */
export function homeActorFolderId() {
  const names = [...ALBUNA_FOLDERS, lc(game.world?.title)].filter(Boolean)
  const actorFolders = (game.folders || []).filter(f => f.type === "Actor")
  for (const n of names) {
    const f = actorFolders.find(x => lc(x.name) === n)
    if (f) return f.id
  }
  return null
}

/** Move actors out of the old RealmScreen folders into the home folder, then delete the empty folders. */
export async function tidyRealmScreenFolders() {
  if (!game.user?.isGM) return
  const home = homeActorFolderId()
  const old = (game.folders || []).filter(f => f.type === "Actor" && OLD.includes(f.name) && f.id !== home)
  for (const f of old) {
    try {
      const actors = game.actors.filter(a => a.folder?.id === f.id)
      if (actors.length) await Actor.updateDocuments(actors.map(a => ({ _id: a.id, folder: home })))
      const kids = (game.folders || []).filter(x => x.folder?.id === f.id)
      if (!kids.length) await f.delete()
    } catch (e) { console.warn("pendant-bridge | folder tidy failed", f.name, e) }
  }
}

Hooks.once("ready", () => { tidyRealmScreenFolders() })
