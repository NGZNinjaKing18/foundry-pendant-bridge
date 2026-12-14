/**
 * Pendant Bridge — Foundry VTT companion module.
 *
 * Opens a WebSocket connection to pendant-home's Foundry Bridge relay
 * (default ws://localhost:30001), authenticates with role:"foundry", and
 * then:
 *   • forwards Foundry hooks (chat, actor, item, combat) outbound
 *   • executes inbound commands (roll dice, update inventory, send chat,
 *     fetch actor snapshots).
 *
 * The protocol is plain JSON over the WS. Every message carries:
 *   { type, ...payload, reqId? }
 * If a request includes a reqId the response echoes it so the client
 * can match call ↔ reply.
 */

import {
  normalizePath, encodePath, splitPath, extOf, makeLookup, findRefs, expandWildcard,
  rewriteString, collectUpdates, forEachString, needlesFor, mightMention,
  hashBytes53, stubText, isStubBytes,
} from "./file-sort.js"
import { setLook, previewLook, currentLook } from "./look.js"
import { beginStats, collectStats } from "./boxscore.js"
import { setClock, currentClock, setClockSender, setClockLive } from "./clock.js"
import { setCalendar, calendarAck, myCalendar } from "./calendar.js"   // RealmScreen's calendar: sidebar tab + window
import { setDayCalendar } from "./day-change.js"   // a new day = film bars (or a title card) + dawn sting
setDayCalendar(myCalendar)
import { setTableLog, tableLogAck } from "./table-log.js"   // players write into the session log: Table log tab, /note, chat menu
import {} from "./sidebar-fold.js"   // folds some sidebar tabs while RealmScreen is connected
import {} from "./scene-control.js"  // the RealmScreen (DM screen) control set
import { setCampaigns, noteCampaigns, setCampaignSender } from "./campaigns.js"
import { setPages, whisperCampaign } from "./campaign-page.js"
import {} from "./group-stack.js"    // dnd5e group tokens: stacked art, pile order, pull-out fan
import { syncParty, syncTrails, setPartySender, partySwitch, partyGroups } from "./party.js"
import { syncCaravans } from "./caravans.js"   // RealmScreen's caravans: a vehicle actor + token each, driving the roads
import { isMount, installMounts, mountBags, tackOnIds, tackDollHTML, tackMenu, tackUp as mountTackUp, strip as mountStrip, takeOff as mountTakeOff, isAnimal as mountIsAnimal } from "./mount.js"   // our own Mount / Vehicle actor type (pendant-bridge.mount), built on dnd5e's vehicle — works without RealmScreen
installMounts()
import { setTripSender, tripAnswer } from "./trips.js"
import { setProfilesSender, profilesAnswer } from "./profiles.js"   // GM sidebar tab: RealmScreen's Character Profiles, live
import { setMusicSender, setMusicState, musicNote } from "./music-panel.js"   // RealmScreen music in the Playlists tab
import { setListenSender, musicRtcDown } from "./music-listen.js"   // …and heard here (direct WebRTC link)
import { timelineStatus, applyFromRealm, broadcastFromRealm, isTimelineWriter } from "./timeline.js"
import { setMapBuilders, mapViewsState, mapViewsSet, mapSend, mapViewsEdit, mapRemove, mapReveal } from "./mapviews.js"
import {} from "./realm-layer.js"   // draws the sent World Map itself (records in flags.realm)
import { cardsState, cardsSet, cardsPut, cardsKeep, setCardsSender } from "./town-cards.js"   // RealmScreen's placed town cards on its map scenes
import { skyState, skySet, setSkySender } from "./realm-sky.js"   // the time of day + weather over map scenes (flags.sky)
import { nestSet } from "./realm-nest.js"   // zoom into a nested map → fade through to its scene (flags.nest)
import {} from "./scene-doors.js"   // GM-only signs on a scene that lead to another scene (flags.doors)
import {} from "./scene-dir.js"     // Scenes sidebar while RealmScreen is connected: live/pinned/recent strip, tags, quiet folders, picture folders
import {} from "./people-chips.js"  // RealmScreen's people as numbers on each viewer's canvas; one town spreads at max zoom
import { seeing, views } from "./my-view.js"   // each account's own eye switches (the grid overlay obeys "grid")
import {} from "./realm-menu.js"     // hotbar hooded button → empty slot-row menu in the hotbar's place
import {} from "./character-bar.js"   // a "Character" macro type: running it swaps the macro boxes for one character's bar
import {} from "./item-panel.js"     // Item panel window: Compendium tab + sheet Inventory tab buttons
import { setItemCaptureSender } from "./item-capture.js"   // items handed out during a live game → RealmScreen (item.handout)
import {} from "./albuna.js"         // per-sheet Albuna coins (bronze / silver / gold)
import { bagSpec, bagCap, libraryDefOf, carryOverride, spacesOverride, hexLabel, itemForm, formShape, lengthAllows, typeTag, storageFor, takesLabel, fitReason, setStoreRules, storeRules, DEFAULT_STORE_RULES, ITEM_GROUPS, STORE_CLASSES, CLASS_TAKES } from "./ah-carry-model.js"   // Anti-Hammer: what kind of bag a container is + carry settings from the RealmScreen library item
import { importCoreItems, importCoreFeats } from "./realm-items.js"   // RealmScreen items: green d20 mark on linked items + importing dnd5e's mundane items
import { setMarketSender, marketsSet, openMarket, closeMarket } from "./market.js"   // RealmScreen local markets: pop-up shop, Buy/Sell in Albuna coins, money readout
import { installSiteSync } from "./site-sync.js"   // (2026-12-13) player sheets + inventories → the player site, straight from Foundry
import {} from "./ration-guard.js"   // a D&D Beyond import keeps inventory + money
import { setBestMomentSender, bestMomentGrant, bestMomentClear } from "./best-moment.js"   // Best Moment winner: gold glow + advantage on the first d20
import { setSessionOverSender, setSessionOver, sessionOverAnswer } from "./session-over.js"   // Session Over window (GM + read-only players)
import { setMainMenu, showMainMenu, closeMainMenu, previewMainMenu, menuMusicStatus } from "./main-menu.js"   // the screen after logging in (world setting mainMenu); RealmScreen builds it

const MOD = "pendant-bridge"
const FS_LEDGER = "fileSortLedger"

// ──────────────────────────────────────────────────────────────
// Anti-Hammer Space — slot-based encumbrance layered over the actor's
// EXISTING Foundry items (no second inventory to maintain). The DM sets a
// default capacity (in "spaces") plus a cost rule that turns each item's
// system data (weight × quantity, or size, or a flat count) into spaces;
// any single item can be hand-overridden. Going over capacity is allowed —
// the excess becomes "overflow points" the DM can spend on consequences.
//
// This object is the SINGLE SOURCE OF TRUTH for the maths: the on-sheet panel
// (renders on every player's client, no relay needed) and the DM's app tool
// (over the GM-only relay) both read the same numbers from here.
// ──────────────────────────────────────────────────────────────
const AH_PHYSICAL_TYPES = new Set([
  "weapon", "equipment", "consumable", "tool", "loot", "container", "backpack", "equipmentpack"
])

// Natural / unarmed attacks (Bite, Claw, Unarmed Strike, …) are not carriable gear —
// they must never count toward bag space nor show in the loose tray.
const AH_NATURAL_NAMES = /^(unarmed strike|bite|claw|claws|slam|tail|gore|hoof|hooves|talon|talons|tentacle|sting|stinger|fist|fists|pseudopod|tusk|tusks|horn|horns|beak)$/i
function ahIsNaturalWeapon(it) {
  try {
    if (!it || it.type !== "weapon") return false
    const sys = it.system || {}
    const t = String((sys.type && sys.type.value) ?? sys.weaponType ?? "").toLowerCase()
    if (t === "natural") return true
    return AH_NATURAL_NAMES.test(String(it.name || "").trim())
  } catch { return false }
}

const AH = {
  defaults: {
    defaultCapacity: 20,     // spaces every actor has unless individually overridden
    costMode: "weight",      // "weight" | "count" | "size"
    weightPerSpace: 5,       // weight (× qty) that equals one space   (weight mode)
    minPerItem: 1,           // a carried item never costs fewer spaces than this
    roundEachItem: true,     // ceil each item up to a whole slot
    ignoreTypes: ["feat", "spell", "class", "subclass", "background", "race", "feature", "facility", "trait"],
    sizeSpaces: { tiny: 0.5, sm: 1, med: 1, lg: 2, huge: 4, grg: 8 },  // by dnd5e item size code (size mode)
    formSizes: true,         // long things have a least size (a sword is 2, a greatsword 3) and lie in a straight line
    bundleSize: 20,          // stackable items bundle every N (0 = off); per-item override available
    // Strength scales the bag: extra spaces = strPer × (str basis), added to bagCapacity.
    strCapacity: false,      // off until the DM turns it on in the app
    strPer: 1,               // extra bag spaces per unit of the chosen basis
    strBasis: "mod",         // "mod" (STR modifier) | "over10" (STR − 10) | "score" (full STR score)
    ammoAutoSpend: false,    // OPT-IN: spend ammo only for weapons that DON'T have ammo set up in dnd5e
    bagMode: "separate",     // VESTIGIAL: the bag is always per-container now (Merged was removed at the user's request). Kept so old saved configs don't error; the live mode is driven by ctx.separate, not this.
    wearLoad: { Belt: 4, Back: 2, Chest: 2, Hip: 2 },   // how many wearable containers each body location holds (DM-tunable)
  },

  /** The active config = saved world setting merged over defaults (so a missing key is safe). */
  cfg() {
    let saved = {}
    try { saved = game.settings.get(MOD, "ahConfig") || {} } catch {}
    const d = this.defaults
    return {
      ...d, ...saved,
      sizeSpaces:  { ...d.sizeSpaces, ...(saved.sizeSpaces || {}) },
      wearLoad:    { ...d.wearLoad, ...(saved.wearLoad || {}) },
      ignoreTypes: Array.isArray(saved.ignoreTypes) ? saved.ignoreTypes : d.ignoreTypes,
    }
  },

  /** Per-unit weight, tolerating dnd5e 3.x { value, units } and plain numbers. */
  itemWeight(it) {
    const w = it?.system?.weight
    if (w == null) return 0
    if (typeof w === "number") return w
    if (typeof w === "object") return Number(w.value) || 0
    const n = Number(w); return Number.isNaN(n) ? 0 : n
  },
  itemQty(it) {
    const q = it?.system?.quantity
    if (q == null) return 1
    const n = Number(q); return Number.isNaN(n) ? 1 : n
  },
  /** Does this item occupy bag space? Physical types + anything with a quantity, minus the ignore list. */
  counted(it, cfg) {
    if (!it) return false
    if ((cfg.ignoreTypes || []).includes(it.type)) return false
    if (ahIsNaturalWeapon(it)) return false
    if (AH_PHYSICAL_TYPES.has(it.type)) return true
    return it?.system?.quantity != null
  },
  /** Per-item override flag (number) or null. */
  itemOverride(it) {
    try { return spacesOverride(it, ahLibDef(it)) } catch { return null }
  },
  /** Spaces a single item costs. `override` (when not null) wins over the computed value. */
  itemSpaces(it, cfg, override) {
    if (override != null && override !== "" && !Number.isNaN(Number(override))) return Number(override)
    const qty = this.itemQty(it)
    if (qty <= 0) return 0
    // bundled stackable → count × per-bundle cells (replaces the weight/size×qty cost)
    const bi = ahBundleInfo(it, cfg)
    if (bi.active) return bi.count * bi.per
    let s
    if (cfg.costMode === "count") s = 1
    else if (cfg.costMode === "size") { const code = it?.system?.size || "med"; s = (cfg.sizeSpaces[code] ?? 1) * qty }
    else { const per = cfg.weightPerSpace > 0 ? cfg.weightPerSpace : 1; s = (this.itemWeight(it) * qty) / per }
    if (cfg.costMode !== "count" && cfg.formSizes !== false) s = Math.max(s, ahFormOf(it).min)   // a stack lies together: 8 javelins are not 8 swords (starting kits must fit on the person)
    if (cfg.roundEachItem) s = Math.ceil(s)
    s = Math.max(Number(cfg.minPerItem) || 0, s)
    return Math.round(s * 100) / 100
  },
  /** Resolved capacity for an actor + the raw override (null when using the world default). */
  capacityOf(actor, cfg) {
    let ov = null
    try { ov = actor.getFlag(MOD, "capacity") } catch {}
    if (ov == null || ov === "") return { capacity: Number(cfg.defaultCapacity) || 0, override: null }
    return { capacity: Number(ov) || 0, override: Number(ov) || 0 }
  },
  /** The full bag snapshot for one actor — what both surfaces render. */
  actorSummary(actor, cfg) {
    cfg = cfg || this.cfg()
    const items = []
    let used = 0
    for (const it of actor.items) {
      if (!this.counted(it, cfg)) continue
      const flagOv = this.itemOverride(it)
      let rule = null; try { rule = ahRuleFor(it) } catch {}
      const effOv = (flagOv != null) ? flagOv : (rule && rule.spaces != null ? Number(rule.spaces) : null)
      const spaces = this.itemSpaces(it, cfg, effOv)
      used += spaces
      let m = null; try { m = ahMeta(it) } catch {}
      const meta = m ? { size: m.size, weight: m.weight, length: m.length, carryType: m.carryType, equipSlots: m.equipSlots, storageTypes: m.storageTypes, coversSlots: m.coversSlots, integratedEquipment: m.integratedEquipment, packedCost: m.packedCost, equippedCost: m.equippedCost, needsBackPoint: m.needsBackPoint, twoHanded: m.twoHanded, longItem: m.longItem, baggable: m.baggable, ignoreSlot: m.ignoreSlot, override: m.override, fromLibrary: m.fromLibrary, bag: m.bag ? { cap: m.bag.cap, class: m.bag.class, types: m.bag.types, takes: m.bag.takes } : null } : null
      let bi = { active: false, count: 1, size: 0 }; try { bi = ahBundleInfo(it, cfg) } catch {}
      let shape = null; try { shape = bi.active ? ahBundleShape(it) : ahEffectiveShape(it, Math.max(1, Math.ceil(spaces))) } catch {}
      items.push({ id: it.id, name: it.name, type: it.type, img: resolveImg(it.img), color: ahColorFor(it.id), weight: this.itemWeight(it), qty: this.itemQty(it), uses: ahReadUses(it), spaces, override: flagOv, ruleKey: ahItemRuleKey(it), tag: ahItemTypeTag(it), hasRule: !!rule, shape, bundleSize: bi.size || 0, bundleCount: bi.count || 1, meta })
    }
    used = Math.round(used * 100) / 100
    const { capacity, override } = this.capacityOf(actor, cfg)
    const overflow = Math.max(0, Math.round((used - capacity) * 100) / 100)
    items.sort((a, b) => b.spaces - a.spaces || (a.name || "").localeCompare(b.name || ""))
    // render-ready paperdoll state (so the app can show + edit the body too)
    let doll
    try { const c = ahHeadlessCtx(actor); doll = { gender: ahDollGender(actor), worn: c.worn, back: c.back, occ: ahOccupancy(c), caps: ahCaps(c), hands: ahHandState(c) } }
    catch { doll = { gender: ahDollGender(actor), worn: {}, back: [], occ: {}, caps: Object.assign({}, AH_BASE_CAP) } }
    // The sheet's real bag figure (worn containers × per-container spaces + gear
    // storage + STR bonus; loose, baggable, unequipped items) and the off-body
    // Storage (world containers + mount cargo) — so the app's cockpit shows the
    // same numbers as the sheet panel (v0.105.0+).
    let bag = null, bins = null, notPacked = null; const storage = []
    try {
      const c = ahHeadlessCtx(actor), eq = new Set(ahEquippedIds(c)), byItem = Object.fromEntries(items.map(i => [i.id, i]))
      const base = ahContCapTotal(Object.assign({}, c, { capEach: capacity })) + ahGearStorage(actor)
      const bagCap = base > 0 ? base + ahStrBonus(actor, cfg) : 0
      const sbins = ahStorageBins({ actor }), sbIds = new Set(sbins.map(b => b.binId))
      const sep = actor.getFlag(MOD, "ahPlaceSep") || {}, inBin = {}
      for (const uid of Object.keys(sep)) { const b = ahSepBinOf(sep[uid]); if (sbIds.has(b) && byItem[uid.split("#")[0]]) (inBin[b] = inBin[b] || []).push(uid) }
      const unitSp = (uid) => { const it = byItem[uid.split("#")[0]]; return uid.includes("#") ? it.spaces / Math.max(1, it.bundleCount || 1) : it.spaces }
      const loads = (iid) => { const m = byItem[iid].meta || {}; return !eq.has(iid) && !m.ignoreSlot && m.baggable !== false }
      let load = 0
      for (const it of items) if (loads(it.id)) load += it.spaces
      for (const b of Object.keys(inBin)) for (const uid of inBin[b]) if (loads(uid.split("#")[0])) load -= unitSp(uid)
      load = Math.round(load * 100) / 100
      bag = { capacity: bagCap, used: load, overflow: bagCap > 0 ? Math.max(0, Math.round((load - bagCap) * 100) / 100) : 0 }
      // (cockpit) each worn bag with what's in it + what isn't packed anywhere — the GM's view of the sheet
      try {
        const bc = Object.assign({}, c, { byId: Object.fromEntries(items.map(i => [i.id, { name: i.name, color: i.color }])), capEach: capacity, cfg })
        const bagBins = bagCap > 0 ? ahSepBins(bc) : [], bagIds = new Set(bagBins.map(b => b.binId)), inBag = {}
        for (const uid of Object.keys(sep)) { const b = ahSepBinOf(sep[uid]); if (bagIds.has(b) && byItem[uid.split("#")[0]]) (inBag[b] = inBag[b] || []).push(uid) }
        bins = bagBins.map(b => ({ id: b.binId, label: b.label, kind: b.kind, cap: b.cap, types: b.types || null, takes: ahBinTakes(b), where: ahV2BinWhere(bc, b),
          used: Math.round((inBag[b.binId] || []).reduce((n, u) => n + unitSp(u), 0) * 100) / 100, itemIds: [...new Set((inBag[b.binId] || []).map(u => u.split("#")[0]))] }))
        const placedIds = new Set(Object.keys(sep).filter(u => { const b = ahSepBinOf(sep[u]); return bagIds.has(b) || sbIds.has(b) }).map(u => u.split("#")[0]))
        notPacked = items.filter(it => !eq.has(it.id) && !placedIds.has(it.id)).map(it => it.id)
      } catch (e) { console.warn("[pendant-bridge] AH bins summary failed", actor?.id, e) }
      const wcat = ahWorldCatalog()
      for (const s of ahStash(actor)) {
        const mine = sbins.filter(b => b.binId === "world:" + s.id || b.binId.startsWith("mount:" + s.id + ":"))
        const uids = mine.flatMap(b => inBin[b.binId] || [])
        const def = s.kind === "mount" ? AH_MOUNT_CATALOG[s.type] : wcat[s.type]
        storage.push({ id: s.id, kind: s.kind, type: s.type, name: s.name || (def && def.name) || s.type, location: s.location || "",
          cap: mine.reduce((n, b) => n + b.cap, 0), used: Math.round(uids.reduce((n, u) => n + unitSp(u), 0) * 100) / 100,
          itemIds: [...new Set(uids.map(u => u.split("#")[0]))] })
      }
    } catch (e) { console.warn("[pendant-bridge] AH bag/storage summary failed", actor?.id, e) }
    return {
      id: actor.id, name: actor.name, img: resolveImg(actor.img), type: actor.type,
      capacity, capacityOverride: override, used, overflow,
      free: Math.max(0, Math.round((capacity - used) * 100) / 100),
      itemCount: items.length, items, doll, bag, storage, bins, notPacked,
    }
  },
}

// ──────────────────────────────────────────────────────────────
// Settings
// ──────────────────────────────────────────────────────────────

Hooks.once("init", () => {
  game.settings.register(MOD, "enabled", {
    name:    `PENDANT-BRIDGE.settings.enabled.name`,
    hint:    `PENDANT-BRIDGE.settings.enabled.hint`,
    scope:   "client",
    config:  true,
    type:    Boolean,
    default: false,
    onChange: () => bridge.reconcile()
  })
  game.settings.register(MOD, "url", {
    name:    `PENDANT-BRIDGE.settings.url.name`,
    hint:    `PENDANT-BRIDGE.settings.url.hint`,
    scope:   "client",
    config:  true,
    type:    String,
    default: "ws://localhost:30001",
    onChange: () => bridge.reconcile()
  })
  game.settings.register(MOD, "token", {
    name:    `PENDANT-BRIDGE.settings.token.name`,
    hint:    `PENDANT-BRIDGE.settings.token.hint`,
    scope:   "client",
    config:  true,
    type:    String,
    default: "",
    onChange: () => bridge.reconcile()
  })
  game.settings.register(MOD, "gmOnly", {
    name:    `PENDANT-BRIDGE.settings.gmOnly.name`,
    hint:    `PENDANT-BRIDGE.settings.gmOnly.hint`,
    scope:   "client",
    config:  true,
    type:    Boolean,
    default: true,
    onChange: () => bridge.reconcile()
  })
  // Anti-Hammer Space config — world-scoped so every player's client reads the
  // GM's default capacity + cost rule. Edited from the app's DM tool (config:false
  // → not shown in Foundry's module-settings form; the app is the editor).
  game.settings.register(MOD, "ahConfig", {
    scope:   "world",
    config:  false,
    type:    Object,
    default: AH.defaults,
    onChange: () => ahOnConfigChanged()
  })
  // World-wide per-item-name overrides (size/carryType/equipSlots/spaces/shape),
  // applied to every copy of that item. Edited from the app's Item Rules panel.
  game.settings.register(MOD, "ahItemRules", {
    scope:   "world",
    config:  false,
    type:    Object,
    default: {},
    onChange: () => ahOnConfigChanged()
  })
  // What goes in what: the GM's table of item groups × container kinds (ah-carry-model.js), edited in
  // RealmScreen (Foundry › Settings › Bags & containers). Empty = the built-in table.
  game.settings.register(MOD, "ahStoreRules", {
    scope:   "world",
    config:  false,
    type:    Object,
    default: {},
    onChange: () => { ahStoreSync(); ahOnConfigChanged() }
  })
  try { Hooks.once("ready", () => { ahStoreSync(); try { ahRerenderSheets() } catch {} }) } catch {}
  // DM-authored custom storage gear (belts/packs the players can add), keyed by id
  // → { name, storage, grants:{ slot: n } }. Merged on top of the built-in catalog.
  game.settings.register(MOD, "ahGearDefs", {
    scope:   "world",
    config:  false,
    type:    Object,
    default: {},
    onChange: () => { ahRecomputeAll().catch(() => {}); ahRerenderSheets() }
  })
  // File sorter ledger (RealmScreen "Foundry Library ▸ Files"): every file moved,
  // and the batch in flight, so an interrupted run resumes instead of guessing.
  game.settings.register(MOD, FS_LEDGER, {
    scope:   "world",
    config:  false,
    type:    Object,
    default: {}
  })
  game.settings.register(MOD, "ahBindContainers", {
    name:    "Anti-Hammer: bind bag to dnd5e containers (experimental)",
    hint:    "EXPERIMENTAL: off by default while it's tested. When on, the bag's per-container grids mirror dnd5e's real containers: dropping an item into a grid actually puts it in that container on the sheet, and moves you make on the normal sheet show up in the bag. Only containers worn on the doll become grids; items inside containers you're NOT wearing are managed on the normal sheet, not shown here. Try it on one character; turn off any time to go back to Anti-Hammer's own bins (your data reverts cleanly).",
    scope:   "world",
    config:  true,
    type:    Boolean,
    default: false,
    onChange: () => ahRerenderSheets()
  })
  // The overhauled panel look (same data as the classic one). Per client; "new" is the default
  // (2026-11-06) — anyone can switch back to Classic in Module Settings.
  game.settings.register(MOD, "ahLook", {
    name:    "Anti-Hammer: panel look",
    hint:    "Classic = the panel as it has been. New = the overhauled look: the body as two lined-up columns beside the figure, item names on the bag shapes, one menu for every item, where-tags in the inventory list, readable at any sheet width.",
    scope:   "client",
    config:  true,
    type:    String,
    choices: { classic: "Classic", new: "New" },
    default: "new",
    onChange: () => ahRerenderSheets()
  })
})

// ──────────────────────────────────────────────────────────────
// Connection
// ──────────────────────────────────────────────────────────────

const bridge = {
  ws: null,
  open: false,
  reconnectMs: 1000,                 // constant — sticky link, no backoff
  reconnectTimer: null,
  heartbeatTimer: null,              // sends a `ping` every 25s to keep the WS alive
  HEARTBEAT_MS: 25000,
  pendingHooks: false,
  hookOffs: [],

  /** Decide whether the bridge should be connecting and act on it. */
  reconcile() {
    const enabled = game.settings.get(MOD, "enabled")
    const gmOnly  = game.settings.get(MOD, "gmOnly")
    const ok = enabled && (!gmOnly || game.user.isGM)
    if (ok) this.connect()
    else    this.disconnect()
  },

  connect() {
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) return
    const url = game.settings.get(MOD, "url")
    console.log("[pendant-bridge] connecting to", url)
    let ws
    try { ws = new WebSocket(url) }
    catch (e) { console.warn("[pendant-bridge] WS construct failed:", e); this.scheduleReconnect(); return }
    this.ws = ws
    this.gotHelloOk = false

    ws.addEventListener("open", () => {
      const token = game.settings.get(MOD, "token") || ""
      console.log("[pendant-bridge] socket OPEN — sending hello (token " + (token ? "set, len " + token.length : "EMPTY") + ")")
      ws.send(JSON.stringify({
        type:  "hello",
        role:  "foundry",
        token,
        label: `${game.user.name}@${game.world?.id || "world"}`
      }))
    })

    ws.addEventListener("message", (ev) => this.handleMessage(ev.data))

    ws.addEventListener("close", (ev) => {
      // The close code + reason is the single most useful diagnostic:
      //   1006 / no code  → never reached the relay (relay down? wrong port?)
      //   4001 "auth"      → relay rejected our token (hello:error also fired)
      //   1000 "shutdown"  → relay stopped cleanly
      // gotHelloOk tells us whether we dropped BEFORE or AFTER the handshake.
      console.warn(
        "[pendant-bridge] socket CLOSED — code=" + ev.code +
        " reason=" + JSON.stringify(ev.reason || "") +
        " wasClean=" + ev.wasClean +
        " handshakeCompleted=" + this.gotHelloOk
      )
      this.open = false
      updateIndicator(false)
      setClockLive(false)
      this.teardownHooks()
      this.stopHeartbeat()
      this.scheduleReconnect()
    })

    ws.addEventListener("error", (e) => {
      console.warn("[pendant-bridge] socket ERROR", e)
      try { ws.close() } catch {}
    })
  },

  disconnect() {
    this.open = false
    updateIndicator(false)
    setClockLive(false)
    clearTimeout(this.reconnectTimer); this.reconnectTimer = null
    this.stopHeartbeat()
    this.teardownHooks()
    if (this.ws) {
      try { this.ws.close() } catch {}
      this.ws = null
    }
  },

  scheduleReconnect() {
    if (!game.settings.get(MOD, "enabled")) return
    clearTimeout(this.reconnectTimer)
    // Constant 1s retry — keep the link sticky for the whole session.
    // The relay will reject us cleanly until it's back up; until then
    // we just hammer the door.
    this.reconnectTimer = setTimeout(() => this.connect(), this.reconnectMs)
  },

  startHeartbeat() {
    this.stopHeartbeat()
    this.heartbeatTimer = setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        try { this.ws.send(JSON.stringify({ type: "ping" })) } catch {}
      }
    }, this.HEARTBEAT_MS)
  },
  stopHeartbeat() {
    if (this.heartbeatTimer) { clearInterval(this.heartbeatTimer); this.heartbeatTimer = null }
  },

  send(obj) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false
    try { this.ws.send(JSON.stringify(obj)); return true }
    catch { return false }
  },

  reply(reqId, payload) {
    if (!reqId) return
    this.send({ ...payload, reqId })
  },

  handleMessage(raw) {
    let msg
    try { msg = JSON.parse(raw) } catch { return }
    try {
      if (msg.type === "hello:ok") {
        console.log("[pendant-bridge] handshake OK — relay accepted us (id " + msg.id + ")")
        this.gotHelloOk = true
        this.open = true
        updateIndicator(true)
        setClockLive(true)
        this.setupHooks()
        this.startHeartbeat()
        ui.notifications?.info(game.i18n.localize("PENDANT-BRIDGE.notif.connected"))
        // Send an initial snapshot AFTER returning from this handler so a
        // big serialize or send error can't kill the WS in the same tick.
        // We also try/catch the snapshot itself; if any single actor's
        // serialization throws, the whole hello flow used to die silently.
        setTimeout(() => {
          let state
          try { state = snapshotState() }
          catch (e) {
            console.error("[pendant-bridge] snapshotState failed:", e)
            ui.notifications?.error("Pendant Bridge: failed to snapshot state — " + (e?.message || e))
            return
          }
          if (!this.send({ type: "state", state })) {
            console.warn("[pendant-bridge] initial state send failed (ws not open?)")
          }
        }, 0)
        return
      }
      if (msg.type === "hello:error") {
        console.warn("[pendant-bridge] relay REJECTED handshake:", msg.reason)
        ui.notifications?.error(`Pendant Bridge: ${msg.reason || "auth failed"}`)
        return
      }
      handleCommand(msg).catch(err => {
        console.warn("[pendant-bridge] command failed:", msg.type, err)
        this.reply(msg.reqId, { type: "error", reason: err?.message || String(err) })
      })
    } catch (e) {
      // Last-ditch: never let a message-handling error close the WS.
      console.error("[pendant-bridge] handleMessage threw:", e)
    }
  },

  // ── Hook subscriptions ────────────────────────────────────
  setupHooks() {
    if (this.pendingHooks) return
    this.pendingHooks = true

    const reg = (event, fn) => {
      const id = Hooks.on(event, fn)
      this.hookOffs.push(() => Hooks.off(event, id))
    }

    reg("createChatMessage", (msg) => {
      if (msg.flags?.[MOD]?.townCard) return   // a town card's hidden message is not chat
      this.send({ type: "chat.message", message: serializeChat(msg) })
    })
    reg("deleteChatMessage", (msg) => {
      this.send({ type: "chat.delete", id: msg.id })
    })
    reg("updateActor", (actor, changes) => {
      this.send({ type: "actor.update", id: actor.id, changes, actor: serializeActorLight(actor) })
    })
    reg("deleteActor", (actor) => {
      this.send({ type: "actor.delete", id: actor.id })
    })
    reg("createActor", (actor) => {
      this.send({ type: "actor.create", actor: serializeActorLight(actor) })
    })
    reg("createItem", (item) => {
      if (!item.parent) return // unembedded world items — ignore for now
      this.send({ type: "item.create", actorId: item.parent.id, item: serializeItem(item) })
    })
    reg("updateItem", (item, changes) => {
      if (!item.parent) return
      this.send({ type: "item.update", actorId: item.parent.id, itemId: item.id, changes, item: serializeItem(item) })
    })
    reg("deleteItem", (item) => {
      if (!item.parent) return
      this.send({ type: "item.delete", actorId: item.parent.id, itemId: item.id })
    })
    reg("updateCombat", (combat) => {
      this.send({ type: "combat.update", combat: serializeCombat(combat) })
    })
    // Adding/removing a token to/from initiative fires combatant (not combat)
    // hooks — re-broadcast the parent combat so the app's in-combat state (and the
    // Scene View ⚔ icon) stays correct even after the menu is closed and reopened.
    const pushCombat = (c) => { if (c) this.send({ type: "combat.update", combat: serializeCombat(c) }) }
    reg("createCombatant", (cb) => pushCombat(cb.parent))
    reg("deleteCombatant", (cb) => pushCombat(cb.parent))
    reg("updateCombatant", (cb) => pushCombat(cb.parent))
    reg("createCombat", (c) => pushCombat(c))
    reg("deleteCombat", (c) => this.send({ type: "combat.update", combat: game.combat ? serializeCombat(game.combat) : null }))
    // A fighter's HP or conditions changing is an actor/token edit, not a
    // combat one — re-send the running fight (coalesced) when it touches a
    // combatant, so the combatants' hp/statuses stay live.
    let combatPushTimer = null
    const touchCombat = (actorId, tokenId) => {
      const c = game.combat
      if (!c || !c.combatants.some(cb => (actorId && cb.actorId === actorId) || (tokenId && cb.tokenId === tokenId))) return
      clearTimeout(combatPushTimer)
      combatPushTimer = setTimeout(() => { if (game.combat) pushCombat(game.combat) }, 250)
    }
    const touchActor = (a) => { if (a?.documentName === "Actor") touchCombat(a.isToken ? null : a.id, a.isToken ? a.token?.id : null) }
    reg("updateActor", (actor) => touchActor(actor))
    reg("updateToken", (doc) => touchCombat(null, doc.id))
    reg("createActiveEffect", (fx) => touchActor(fx.parent))
    reg("updateActiveEffect", (fx) => touchActor(fx.parent))
    reg("deleteActiveEffect", (fx) => touchActor(fx.parent))

    // ── Live scene mirror (COA Scene View) ───────────────────
    // Stream token moves/creates/deletes on the ACTIVE scene, and push the
    // whole active scene when the canvas (re)loads or the scene doc changes.
    reg("updateToken", (doc) => {
      if (!doc.parent?.active) return
      this.send({ type: "scene.token", sceneId: doc.parent.id, token: serializeToken(doc) })
    })
    reg("createToken", (doc) => {
      if (!doc.parent?.active) return
      this.send({ type: "scene.token", sceneId: doc.parent.id, token: serializeToken(doc) })
    })
    // (RealmScreen's people dragged by hand: scripts/trips.js — the GM's Plan a trip switch)
    reg("deleteToken", (doc) => {
      if (!doc.parent?.active) return
      this.send({ type: "scene.token.delete", sceneId: doc.parent.id, id: doc.id })
    })
    reg("canvasReady", (canvas) => {
      const scene = canvas?.scene || game.scenes?.active
      if (!scene) return
      this.send({ type: "scene.active", scene: serializeSceneMeta(scene), tokens: scene.tokens.map(serializeToken) })
    })
    // ── Auto-Sort: tell the app the sidebar changed ───────────────
    // One small event for anything that can change how scenes/folders sort (a new
    // scene, a rename, a folder move, a tag edit). The app refreshes its view and
    // auto-files NEW documents on it — without re-reading the world on every token
    // move or HP tick. Actor create/update/delete already stream as actor.* events.
    const sortDirty = (docType, reason, id) => this.send({ type: "sort.dirty", docType, reason, id: id || null })
    const SCENE_SORT_KEYS = ["name", "folder", "navigation", "flags", "background", "thumb", "grid", "sort", "active"]
    reg("createScene", (s) => sortDirty("Scene", "create", s.id))
    reg("deleteScene", (s) => sortDirty("Scene", "delete", s.id))
    reg("updateScene", (s, changes) => { if (changes && SCENE_SORT_KEYS.some(k => k in changes)) sortDirty("Scene", "update", s.id) })
    const folderDirty = (reason) => (f) => { if (f && (f.type === "Actor" || f.type === "Scene")) sortDirty(f.type, "folder-" + reason, f.id) }
    reg("createFolder", folderDirty("create"))
    reg("updateFolder", folderDirty("update"))
    reg("deleteFolder", folderDirty("delete"))

    reg("updateScene", (scene, changes) => {
      // Only the live scene matters (activation, background swap, grid/dim edits).
      if (!scene.active && !("active" in (changes || {}))) return
      const active = scene.active ? scene : game.scenes?.active
      if (!active) return
      this.send({ type: "scene.active", scene: serializeSceneMeta(active), tokens: active.tokens.map(serializeToken) })
    })

    // Status effects live on the ACTOR's ActiveEffects, so a condition change does
    // NOT fire updateToken — re-push every active-scene token of that actor so the
    // Scene View redraws its effect icons in step with Foundry.
    const actorOfEffect = (eff) => { let p = eff?.parent; while (p && p.documentName !== "Actor") p = p.parent; return p || null }
    const pushTokensForActor = (actor) => {
      const scene = game.scenes?.active
      if (!actor || !scene) return
      for (const tdoc of scene.tokens) {
        if (tdoc.actor === actor || tdoc.actorId === actor.id) {
          this.send({ type: "scene.token", sceneId: scene.id, token: serializeToken(tdoc) })
        }
      }
    }
    const pushActorForEffect = (eff) => {
      const actor = actorOfEffect(eff)
      pushTokensForActor(actor)
      if (actor) this.send({ type: "actor.update", id: actor.id, changes: {}, actor: serializeActorLight(actor) })
    }
    reg("createActiveEffect", pushActorForEffect)
    reg("updateActiveEffect", pushActorForEffect)
    reg("deleteActiveEffect", pushActorForEffect)
  },

  teardownHooks() {
    while (this.hookOffs.length) { try { this.hookOffs.pop()() } catch {} }
    this.pendingHooks = false
  }
}
setClockSender((m) => bridge.send(m))
setSkySender((m) => bridge.send(m))
setCardsSender((m) => bridge.send(m))
setCampaignSender((m) => bridge.send(m))
setPartySender((m) => bridge.send(m))
setTripSender((m) => bridge.send(m))
setProfilesSender((m) => bridge.send(m))
setMusicSender((m) => bridge.send(m))
setListenSender((m) => bridge.send(m))
setItemCaptureSender((m) => bridge.send(m))
setMarketSender((m) => bridge.send(m))
setBestMomentSender((m) => bridge.send(m))
setSessionOverSender((m) => bridge.send(m))

// ──────────────────────────────────────────────────────────────
// Snapshot / serialization helpers
// ──────────────────────────────────────────────────────────────

/**
 * Resolve a Foundry-relative asset path (e.g. "worlds/myworld/img.png")
 * to an absolute URL the COA-side browser can fetch. The COA module is
 * loaded over file://, so relative paths can't resolve. Foundry usually
 * serves world/system/user assets publicly under its own origin.
 */
function resolveImg(p) {
  if (!p) return p
  if (/^(https?:|data:|blob:|file:|\/\/)/i.test(p)) return p
  return window.location.origin + "/" + String(p).replace(/^\/+/, "")
}

/**
 * The scene's map-image src. v14 moved the background off the Scene document onto
 * its first Level (`scene.firstLevel.background.src`); fall back to the legacy
 * top-level `scene.background.src` for v11–v13. Returns "" if none.
 */
function sceneBg(scene) {
  try { return scene?.firstLevel?.background?.src || scene?.background?.src || "" }
  catch { return scene?.background?.src || "" }
}

/**
 * Geometry the editor needs to map its image-space coords → scene space.
 * A Foundry scene pads its background inside a larger canvas, so the
 * top-left of the background sits at (sceneX, sceneY), NOT (0,0). Tile
 * coordinates are in the padded canvas space, so the editor must offset
 * by (sceneX, sceneY) and scale by the background's on-canvas size.
 *
 * `scene.dimensions` is a computed getter (v11+) that returns exactly
 * this. We fall back to a manual padding calc if it's unavailable.
 */
// The map editor's view of a token: where it is, and what it sees and lights (See it as, Play mode).
function sceneEditToken(t) {
  const a = t.actor
  let owners = []
  try { owners = game.users.filter(u => !u.isGM && a?.testUserPermission(u, "OWNER")).map(u => u.name) } catch {}
  const sight = t.sight || {}, light = t.light || {}
  return {
    _id: t.id, name: t.name || "", x: t.x, y: t.y, width: t.width, height: t.height, level: t.level ?? null, elevation: t.elevation ?? 0,
    rotation: t.rotation || 0, hidden: !!t.hidden, src: resolveImg(t.texture?.src || ""),
    actorId: t.actorId || null, disposition: t.disposition ?? 0, playerOwned: !!a?.hasPlayerOwner, owners,
    sight: { enabled: !!sight.enabled, range: Number(sight.range) || 0, angle: sight.angle ?? 360, visionMode: sight.visionMode || "basic" },
    light: { dim: Number(light.dim) || 0, bright: Number(light.bright) || 0, color: light.color ? String(light.color) : null, alpha: light.alpha ?? 0.5, negative: !!light.negative },
  }
}
// Foundry v14 floors (Levels): name, height range, each floor's own map picture.
function sceneLevels(scene) {
  if (!scene.levels) return []
  return [...scene.levels].sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0) || (a.elevation?.bottom ?? 0) - (b.elevation?.bottom ?? 0)).map(l => ({
    _id: l.id, name: l.name, sort: l.sort ?? 0, bottom: l.elevation?.bottom ?? null, top: l.elevation?.top ?? null,
    background: resolveImg(l.background?.src || "") || null, foreground: resolveImg(l.foreground?.src || "") || null,
  }))
}
// Scene-wide light: on when enabled and the scene's darkness is within its range.
function sceneGlobalLight(scene) {
  const g = scene.environment?.globalLight
  return { enabled: !!g?.enabled, max: g?.darkness?.max ?? 1, min: g?.darkness?.min ?? 0 }
}

function sceneDimensions(scene) {
  try {
    const d = scene.dimensions
    if (d && Number.isFinite(d.sceneWidth)) {
      return {
        // sceneX/sceneY = top-left of the background within the padded canvas
        sceneX: d.sceneX, sceneY: d.sceneY,
        // sceneWidth/sceneHeight = background size in canvas px
        sceneWidth: d.sceneWidth, sceneHeight: d.sceneHeight,
        // full padded canvas size
        width: d.width, height: d.height,
        gridSize: d.size ?? scene.grid?.size ?? 100,
        gridDistance: d.distance ?? scene.grid?.distance ?? 5,
        padding: scene.padding ?? 0
      }
    }
  } catch {}
  // Manual fallback: pad each axis by ceil(padding * dim) rounded to grid.
  const w = Number(scene.width) || 0, h = Number(scene.height) || 0
  const pad = Number(scene.padding) || 0
  const grid = Number(scene.grid?.size) || 100
  const padX = Math.ceil((w * pad) / grid) * grid
  const padY = Math.ceil((h * pad) / grid) * grid
  return {
    sceneX: padX, sceneY: padY,
    sceneWidth: w, sceneHeight: h,
    width: w + 2 * padX, height: h + 2 * padY,
    gridSize: grid, gridDistance: Number(scene.grid?.distance) || 5, padding: pad
  }
}

// ── Fit-to-screen scenes (RealmScreen's broadcast backdrop) ────────────────
// A scene flagged `fitView` is a picture, not a map: on every client, whenever
// it's drawn or the window resizes, zoom so the WHOLE image fits the screen,
// centred (black letterbox from the scene's background colour). Foundry clamps
// the zoom to its own limits — the app sizes the scene so that rarely bites.
function fitViewToScene() {
  try {
    const scene = canvas?.scene
    if (!scene?.getFlag?.(MOD, "fitView") || !canvas.ready) return
    const r = canvas.dimensions?.sceneRect
    const sw = canvas.screenDimensions?.[0] || window.innerWidth, sh = canvas.screenDimensions?.[1] || window.innerHeight
    if (!r?.width || !r?.height) return
    canvas.pan({ x: r.x + r.width / 2, y: r.y + r.height / 2, scale: Math.min(sw / r.width, sh / r.height) })
  } catch (e) { console.warn("[pendant-bridge] fit view failed:", e) }
}
Hooks.on("canvasReady", () => setTimeout(fitViewToScene, 0))
{
  let t = 0
  window.addEventListener("resize", () => { clearTimeout(t); t = setTimeout(fitViewToScene, 150) })
}

// ── Scene document data (shared by scene.create + scene.update) ───────────
// `msg.config` carries Map Studio's Scene-Config groups: basics / grid /
// lighting / ambience (see the app's MapStudio/scene/sceneSchema.js).
//
// create = true  → the COMPLETE data for Scene.create: every group is written,
//                  missing values fall back to Foundry-ish defaults (name
//                  "New Scene", 4000×3000, padding 0.25, square 100px grid …).
// create = false → a PARTIAL update: only what the message carries — `name`,
//                  `background.src` (imgPath), width/height, and only the config
//                  groups present. A group that IS present is written whole
//                  (the app always sends a section complete), and an emptied
//                  image ('' foreground / fog overlay) or weather CLEARS it,
//                  whereas create simply leaves those unset.
// Field paths cover v11–v14 at once: v12+ nested (grid.*, fog.*, environment.*)
// AND v11 top-level keys (gridType, fogExploration, globalLight, darkness …) —
// Foundry drops whichever the running version doesn't recognise. v14's
// Level-held background/foreground is handled by finishSceneImage().
const sceneNum = (v, d) => (v != null && isFinite(+v) ? +v : d)

function buildSceneData(msg, create) {
  const cfg = msg.config || {}
  const data = {}
  if (create) {
    data.name = String(msg.name || cfg.basics?.name || "New Scene")
    data.background = { src: msg.imgPath }
    data.width  = Number(msg.width)  || 4000
    data.height = Number(msg.height) || 3000
    if (msg.folder && game.folders?.get(msg.folder)?.type === "Scene") data.folder = msg.folder
  } else {
    const name = [msg.name, cfg.basics?.name].find(n => typeof n === "string" && n.trim())
    if (name) data.name = name.trim()
    if (msg.imgPath) data.background = { src: msg.imgPath }
    if (Number(msg.width)  > 0) data.width  = Number(msg.width)
    if (Number(msg.height) > 0) data.height = Number(msg.height)
  }
  if (create || cfg.grid)  sceneGridData(data, cfg.grid || {}, msg)
  if (create || cfg.basics) sceneBasicsData(data, cfg.basics || {}, create)
  if (create || cfg.lighting) sceneLightingData(data, cfg.lighting || {}, create)
  if (create || cfg.ambience) sceneAmbienceData(data, cfg.ambience || {}, create)
  return data
}

// Grid group → padding, background offsets, grid (+ v11 top-level grid keys).
function sceneGridData(data, g, msg) {
  data.padding = sceneNum(g.padding, msg.padding != null ? Number(msg.padding) : 0.25)
  if (g.offsetX != null) data.background = { ...data.background, offsetX: sceneNum(g.offsetX, 0) }
  if (g.offsetY != null) data.background = { ...data.background, offsetY: sceneNum(g.offsetY, 0) }
  // v12 carries color/alpha/style/thickness IN the grid object; v11 reads them
  // top-level. Set BOTH so one payload works across 11–13.
  const gridType = sceneNum(g.type, 1), gridColor = g.color || "#000000", gridAlpha = sceneNum(g.alpha, 0.2)
  data.grid = { type: gridType, size: sceneNum(g.size, 100), distance: sceneNum(g.distance, 5), units: g.units != null ? String(g.units) : "ft", style: g.style || "solidLines", thickness: sceneNum(g.thickness, 1), color: gridColor, alpha: gridAlpha }
  data.gridType = gridType; data.gridColor = gridColor; data.gridAlpha = gridAlpha
}

// Basics group → navigation, backdrop colour, foreground, default ownership.
function sceneBasicsData(data, b, create) {
  if (b.navigation != null) data.navigation = !!b.navigation
  if (b.navName) data.navName = String(b.navName)
  if (b.backgroundColor) data.backgroundColor = String(b.backgroundColor)
  if (b.foreground) data.foreground = String(b.foreground)
  else if (!create && b.foreground !== undefined) data.foreground = null   // '' clears it
  if (b.foregroundElevation != null) data.foregroundElevation = sceneNum(b.foregroundElevation, 20)
  if (b.ownership != null) data.ownership = { default: sceneNum(b.ownership, 0) }
}

// Lighting group → vision, fog (v12 nested `fog` + v11 top-level fog* keys),
// global light + darkness (v12 `environment.*` + v11 globalLight/darkness).
function sceneLightingData(data, l, create) {
  if (l.tokenVision != null) data.tokenVision = !!l.tokenVision
  const fogExp = l.fogExploration != null ? !!l.fogExploration : true
  data.fog = { exploration: fogExp, overlay: l.fogOverlay || null, colors: { unexplored: l.fogUnexploredColor || null, explored: l.fogExploredColor || null } }
  data.fogExploration = fogExp
  if (l.fogOverlay) data.fogOverlay = String(l.fogOverlay)
  else if (!create && l.fogOverlay !== undefined) data.fogOverlay = null   // '' clears it
  if (l.fogUnexploredColor) data.fogUnexploredColor = l.fogUnexploredColor
  if (l.fogExploredColor) data.fogExploredColor = l.fogExploredColor
  const glob = !!l.globalLight, thr = sceneNum(l.globalLightThreshold, 1), dark = sceneNum(l.darknessLevel, 0)
  data.environment = { ...data.environment,
    globalLight: { enabled: glob, darkness: { max: thr } },
    darknessLevel: dark, darknessLock: !!l.darknessLock,
  }
  data.globalLight = glob; data.globalLightThreshold = thr; data.darkness = dark
}

// Ambience group → environment cycle/base/dark (merged into the same
// `environment` object lighting writes) + weather (v11–13 top-level effect id).
// Foundry's environment hue is a HueField — a NUMBER 0..1, not a colour string
// (v14 rejects "#000000" and the whole Scene.create silently returns nothing).
// The app sends a colour picker's "#rrggbb"; take its hue.
function sceneHue(v) {
  if (typeof v === "number" && isFinite(v)) return ((v % 1) + 1) % 1
  if (typeof v === "string" && v.trim()) {
    try { const C = foundry.utils?.Color ?? globalThis.Color; const h = C?.from(v)?.hsv?.[0]; if (isFinite(h)) return h } catch {}
  }
  return 0
}

function sceneAmbienceData(data, am, create) {
  data.environment = { ...data.environment,
    cycle: !!am.blend,
    base: { hue: sceneHue(am.base?.hue), intensity: sceneNum(am.base?.intensity, 0), luminosity: sceneNum(am.base?.luminosity, 0), saturation: sceneNum(am.base?.saturation, 0), shadows: sceneNum(am.base?.shadows, 0) },
    dark: { hue: sceneHue(am.dark?.hue), intensity: sceneNum(am.dark?.intensity, 0), luminosity: sceneNum(am.dark?.luminosity, -0.25), saturation: sceneNum(am.dark?.saturation, 0), shadows: sceneNum(am.dark?.shadows, 0) },
  }
  if (am.weather) data.weather = String(am.weather)
  else if (!create && am.weather !== undefined) data.weather = ""   // '' = none
}

/**
 * After the Scene document is written: v14 Level images, thumbnail, initial view.
 * All best-effort — a failure here must never fail the publish (the scene exists).
 * create = true runs exactly what scene.create always did; on an update only the
 * parts the message carries are touched.
 */
async function finishSceneImage(scene, msg, create = false) {
  const b = msg.config?.basics || {}
  const fgSent = !create && b.foreground !== undefined
  // v14 moved the map image from Scene.background onto the new Level document.
  // Set it on the scene's first level (Foundry auto-creates one for simple
  // scenes); create a Ground level only if none exists and there's a map image.
  // v11–13 use the top-level `background`/`foreground` from buildSceneData().
  if ((game.release?.generation || 0) >= 14 && (msg.imgPath || fgSent)) {
    try {
      const lvl = {}
      if (msg.imgPath) lvl.background = { src: msg.imgPath }
      if (b.foreground) lvl.foreground = { src: String(b.foreground) }
      else if (fgSent) lvl.foreground = { src: null }
      if (scene.firstLevel) await scene.firstLevel.update(lvl)
      else if (msg.imgPath) await scene.createEmbeddedDocuments("Level", [{ name: "Ground", ...lvl }])
    } catch (e) { console.warn("[pendant-bridge] v14 Level background set failed:", e) }
  }
  // Auto-generate the navigation/sidebar thumbnail from the background.
  if (create || msg.imgPath || fgSent) {
    try { const tn = await scene.createThumbnail(); if (tn && tn.thumb) await scene.update({ thumb: tn.thumb }) }
    catch (e) { console.warn("[pendant-bridge] scene thumbnail failed:", e) }
  }
  // Initial view position: the client sends the camera centre in IMAGE space
  // (0..width / 0..height); shift it into the padded-canvas space Foundry's
  // `initial` expects by adding the background's sceneX/sceneY offset.
  if (b.initial && b.initial.x != null) {
    try {
      const dim = sceneDimensions(scene)
      // Foundry's initial.scale is schema-bounded (~0.25–3 on v12+); clamp so
      // an extreme editor zoom can't throw and drop the whole position.
      const sc = b.initial.scale != null ? Math.max(0.25, Math.min(3, Number(b.initial.scale))) : null
      await scene.update({ initial: {
        x: Math.round(Number(b.initial.x) + (dim.sceneX || 0)),
        y: Math.round(Number(b.initial.y) + (dim.sceneY || 0)),
        scale: sc
      } })
    } catch (e) { console.warn("[pendant-bridge] initial view failed:", e) }
  }
}

/**
 * Build a Drawing document payload that validates across Foundry v11–v13.
 * Key robustness fixes (this is why drawings were silently failing before):
 *   • `author` is REQUIRED on DrawingDocument in v12+ — without it the
 *     create rejects. We default it to the current user.
 *   • Text drawings need real text + a zero stroke so they don't render an
 *     empty box; shape drawings need a visible stroke.
 *   • fillType uses the numeric CONST (0 none / 1 solid) Foundry expects.
 */
/**
 * Build a Wall document payload from a high-level wallType, mapping to the
 * right block flags across Foundry versions. v12 renamed the sight field
 * from `sense` → `sight`; we set BOTH so it works on v11–v13.
 * Block values: 0 = none (passes through), 20 = normal (blocks).
 */
/**
 * Build an AmbientLight payload. Supports color, dim/bright radii (scene
 * distance units), alpha (intensity), and an animation { type, speed,
 * intensity }. Animation type strings match Foundry's CONFIG.Canvas
 * .lightAnimations keys: "torch", "pulse", "chroma", "flame", etc.
 */
function buildLightData(l) {
  const config = { dim: Number(l.dim) || 0, bright: Number(l.bright) || 0 }
  if (l.color) config.color = l.color
  if (l.alpha != null) config.alpha = Number(l.alpha)
  if (l.angle != null) config.angle = Number(l.angle)
  if (l.animationType) {
    config.animation = {
      type: String(l.animationType),
      speed: l.animationSpeed != null ? Number(l.animationSpeed) : 5,
      intensity: l.animationIntensity != null ? Number(l.animationIntensity) : 5
    }
  }
  const out = { x: Number(l.x) || 0, y: Number(l.y) || 0, config, hidden: !!l.hidden }
  if (l.rotation != null) out.rotation = Number(l.rotation)
  return out
}

function buildWallData(w) {
  const c = (w.c || [w.x0, w.y0, w.x1, w.y1]).map(Number)
  const d = { c }
  const type = String(w.wallType || "wall")
  // Defaults: a normal wall blocks everything.
  let move = 20, sight = 20, sound = 20, light = 20, door = 0
  if (type === "door")   { door = 1 }
  else if (type === "secret") { door = 2 }
  else if (type === "window") {
    // Window: you can see and light passes, but you can't walk through
    // and sound is muffled.
    sight = 0; light = 0; move = 20; sound = 20
  }
  // explicit overrides win
  if (w.door  != null) door  = Number(w.door)
  if (w.move  != null) move  = Number(w.move)
  if (w.sight != null) sight = Number(w.sight)
  if (w.sense != null) sight = Number(w.sense)
  if (w.sound != null) sound = Number(w.sound)
  if (w.light != null) light = Number(w.light)
  d.move = move; d.sight = sight; d.sense = sight; d.sound = sound; d.light = light; d.door = door
  if (door > 0) d.ds = 0   // door state: closed
  return d
}

function buildDrawingData(d) {
  const t = String(d.shape || "rectangle")
  // "freehand" = an OPEN path (route/road) drawn as a polygon-type shape with
  // bezierFactor — Foundry's DrawingData shape.type choices are only r/e/p/t
  // ("f" is NOT a valid choice and fails schema validation), so freehand maps
  // to "p" like polygon; bezierFactor (below) is what distinguishes it.
  const shapeType = t === "ellipse" ? "e" : (t === "polygon" || t === "freehand") ? "p" : "r"
  const isText = t === "text"
  const out = {
    author: game.user?.id,
    x: Number(d.x) || 0,
    y: Number(d.y) || 0,
    shape: {
      type:   shapeType,
      width:  Number(d.width)  || 100,
      height: Number(d.height) || 100
    },
    rotation:    Number(d.rotation) || 0,
    strokeWidth: isText ? 0 : (d.strokeWidth != null ? Number(d.strokeWidth) : 2),
    strokeColor: d.strokeColor || "#ffffff",
    strokeAlpha: d.strokeAlpha != null ? Number(d.strokeAlpha) : 1,
    fillType:    (!isText && d.fillColor) ? 1 : 0,
    fillColor:   d.fillColor || "#000000",
    fillAlpha:   d.fillAlpha != null ? Number(d.fillAlpha) : 0.5,
    hidden:      !!d.hidden
  }
  if (d.sort != null) out.sort = Number(d.sort) || 0   // stacking order WITHIN the Drawings layer — lower = further back
  if (t === "freehand") out.bezierFactor = d.bezierFactor != null ? Number(d.bezierFactor) : 0
  // shape.points is a FLAT ArrayField of numbers [x0,y0,x1,y1,...] — NOT an
  // array of [x,y] pairs (a nested-array element fails "must be a number").
  // Accept either shape from the caller and flatten defensively.
  if (Array.isArray(d.points) && d.points.length) {
    const flat = []
    for (const p of d.points) {
      if (Array.isArray(p)) flat.push(Number(p[0]) || 0, Number(p[1]) || 0)
      else flat.push(Number(p) || 0)
    }
    out.shape.points = flat
  }
  if (isText || d.text) {
    out.text       = String(d.text || "")
    out.fontSize   = Number(d.fontSize) || 28
    out.fontFamily = d.fontFamily || "Signika"
    out.textColor  = d.textColor || "#ffffff"
    out.textAlpha  = d.textAlpha != null ? Number(d.textAlpha) : 1
    // A text drawing with no fill/stroke still needs SOMETHING to anchor
    // its bounds; Foundry renders the text fine with strokeWidth 0.
  }
  return out
}

// ── Glyph-shaped markers (settlements etc.) ──────────────────────────────
// Foundry Drawings only have rectangle/ellipse/polygon primitives — no star
// or diamond — so app-tier glyphs (★ capital, ◆ city) are built as polygons
// from generated points. Circle tiers (● town / ○ village) just use the
// existing ellipse path (filled vs. unfilled). Absolute points → a polygon
// Drawing whose x/y/width/height/points are computed the same way as a road
// (bounding box + points relative to it).
function starPoints(cx, cy, outerR, innerR, spikes) {
  const n = spikes || 5, pts = []
  for (let i = 0; i < n * 2; i++) {
    const r = i % 2 === 0 ? outerR : innerR
    const angle = -Math.PI / 2 + i * (Math.PI / n)
    pts.push([cx + r * Math.cos(angle), cy + r * Math.sin(angle)])
  }
  return pts
}
function diamondPoints(cx, cy, r) {
  return [[cx, cy - r], [cx + r, cy], [cx, cy + r], [cx - r, cy]]
}
function polygonMarkerData(absPoints, color, filled) {
  const xs = absPoints.map(p => p[0]), ys = absPoints.map(p => p[1])
  const x0 = Math.min(...xs), y0 = Math.min(...ys)
  const w = Math.max(1, Math.max(...xs) - x0), h = Math.max(1, Math.max(...ys) - y0)
  const rel = absPoints.map(p => [p[0] - x0, p[1] - y0])
  return buildDrawingData({
    shape: "polygon", x: x0, y: y0, width: w, height: h, points: rel,
    strokeColor: color, strokeWidth: 2, strokeAlpha: 1,
    fillColor: filled ? color : undefined, fillAlpha: filled ? 0.85 : 0
  })
}
// shape: 'star' | 'diamond' | 'circle'. filled: circle only (star/diamond
// glyphs are always solid, matching the app's ★/◆ symbols).
function tierMarkerData(shape, x, y, r, color, filled) {
  if (shape === "star") return polygonMarkerData(starPoints(x, y, r, r * 0.42, 5), color, true)
  if (shape === "diamond") return polygonMarkerData(diamondPoints(x, y, r), color, true)
  return buildDrawingData({
    shape: "ellipse", x: x - r, y: y - r, width: r * 2, height: r * 2,
    strokeColor: color, strokeWidth: 2, strokeAlpha: 1,
    fillColor: filled ? color : undefined, fillAlpha: filled ? 0.85 : 0
  })
}

// ACTUAL rendered text width via the browser's Canvas 2D text metrics — this
// runs inside Foundry's own page, so it's the SAME text-layout engine (and,
// once the world's loaded, the same Signika font) PIXI's own text rendering
// ultimately relies on. Replaces the earlier per-character guess, which kept
// either wrapping (too narrow) or leaving a visible gap (too wide) since it
// couldn't account for real glyph widths. Falls back to a rough estimate only
// if Canvas2D is somehow unavailable.
let _measureCtx = null
function measureTextWidth(text, fontSize, fontFamily, fallbackFactor) {
  const s = String(text || "")
  try {
    if (!_measureCtx) _measureCtx = document.createElement("canvas").getContext("2d")
    _measureCtx.font = `${Number(fontSize) || 10}px ${fontFamily || "Signika"}`
    return _measureCtx.measureText(s).width
  } catch (e) {
    return s.length * (Number(fontSize) || 10) * (fallbackFactor != null ? fallbackFactor : 0.65)
  }
}

function snapshotState() {
  // Per-item try/catch so a single actor's data quirks don't kill the
  // whole snapshot (e.g. modules attaching weird non-serializable junk).
  const actors = []
  for (const a of game.actors) {
    try { actors.push(serializeActorLight(a)) }
    catch (e) { console.warn("[pendant-bridge] skipping actor", a?.id, a?.name, e) }
  }
  const recentChat = []
  for (const m of game.messages.contents.filter(m => !m.flags?.[MOD]?.townCard).slice(-50)) {
    try { recentChat.push(serializeChat(m)) }
    catch (e) { console.warn("[pendant-bridge] skipping chat msg", m?.id, e) }
  }
  return {
    user:  { id: game.user.id, name: game.user.name, isGM: game.user.isGM },
    world: { id: game.world?.id, title: game.world?.title, system: game.system?.id },
    system: { id: game.system?.id, version: game.system?.version },
    foundryOrigin: window.location.origin,
    // What this module can do, so the app checks capabilities instead of
    // guessing from "Unknown command" errors (v0.105.0+).
    bridge: bridgeInfo(),
    // The running fight, so the app's Combat Tracker isn't empty after a reconnect.
    combat: game.combat ? serializeCombat(game.combat) : null,
    actors,
    recentChat
  }
}

// Every command handleCommand understands, read from its own source so the list
// can never drift from the switch below.
let _bridgeCommands = null
function bridgeInfo() {
  if (!_bridgeCommands) {
    // Commands are dotted ("actor.update") plus "ping"; nested switches' cases
    // ("next", "Actor") are not commands.
    try { _bridgeCommands = [...new Set([...handleCommand.toString().matchAll(/case "([a-zA-Z][\w.-]*)"/g)].map(m => m[1]))].filter(c => c === "ping" || /^[a-z]+\.[\w.-]+$/i.test(c)) }
    catch { _bridgeCommands = [] }
  }
  return { version: game.modules.get(MOD)?.version || null, commands: _bridgeCommands, protocol: 2 }
}

function serializeActorLight(actor) {
  // Prototype-token texture + grid footprint, so the editor can place a
  // token that looks like the real thing (token art, not the portrait).
  let tokenImg = null, tokenW = 1, tokenH = 1
  try {
    const pt = actor.prototypeToken
    tokenImg = resolveImg((pt && pt.texture && pt.texture.src) || actor.img)
    tokenW = (pt && pt.width) || 1
    tokenH = (pt && pt.height) || 1
  } catch { tokenImg = resolveImg(actor.img) }
  // Level (PCs) or Challenge Rating (NPCs) — for the Tokens palette readout.
  let level = null
  try {
    const d = actor.system?.details
    level = d?.level ?? d?.cr ?? null
  } catch {}
  // At-a-glance stats (prepared data; dnd5e paths, absent on other systems).
  let ac = null, passive = null, statuses = []
  try { ac = actor.system?.attributes?.ac?.value ?? null } catch {}
  try {
    const sk = actor.system?.skills
    if (sk) passive = { prc: sk.prc?.passive ?? null, inv: sk.inv?.passive ?? null, ins: sk.ins?.passive ?? null }
  } catch {}
  try { statuses = Array.from(actor.statuses || []) } catch {}
  return {
    id:      actor.id,
    name:    actor.name,
    type:    actor.type,
    img:     resolveImg(actor.img),
    tokenImg, tokenW, tokenH,
    hp:      readHP(actor),
    level,
    ac, passive, statuses,
    hasPlayerOwner: !!actor.hasPlayerOwner,
    ownership: actor.ownership,
    folder:  actor.folder?.id || null
  }
}

/** Full actor data — includes items + system data + rollData. Use sparingly. */
function serializeActorFull(actor) {
  const data = actor.toObject(false)
  // rollData is Foundry's pre-computed "roll formula" namespace —
  // e.g. @attributes.ac.value, @abilities.str.mod, @prof. It has
  // active effects + class progression already applied, and matches
  // what Foundry uses in its own rolls. Far more reliable to read
  // than raw system JSON which varies by game system version.
  // We round-trip through JSON to drop any non-serializable junk.
  let rollData = null
  try { rollData = JSON.parse(JSON.stringify(actor.getRollData?.() ?? {})) }
  catch (e) { console.warn("[pendant-bridge] getRollData failed for", actor.name, e) }
  return {
    id:    actor.id,
    name:  actor.name,
    type:  actor.type,
    img:   resolveImg(actor.img),
    hp:    readHP(actor),
    system: data.system,
    rollData,
    flags: data.flags,        // includes ddb-importer URL, etc.
    items: actor.items.map(serializeItem),
    effects: actor.effects.map(e => ({
      id: e.id,
      name: e.name || e.label,
      icon: resolveImg(e.icon || e.img),
      disabled: e.disabled,
      statuses: Array.from(e.statuses || []),   // condition ids (blinded, prone, …)
      origin: e.origin || null
    })),
    ownership: actor.ownership,
    prototypeToken: data.prototypeToken
  }
}

function serializeItem(item) {
  const data = item.toObject(false)
  // dnd5e (>= 4) keeps an item's activities (attack / save / heal… — its roll
  // buttons) in a collection that the prepared toObject(false) does not
  // flatten into plain JSON. The source copy does, so send that.
  let system = data.system
  try {
    const src = item.toObject(true)?.system
    if (src?.activities && typeof src.activities === "object") system = { ...system, activities: src.activities }
  } catch { /* system without activities */ }
  return {
    id:     item.id,
    name:   item.name,
    type:   item.type,
    img:    resolveImg(item.img),
    system,
    flags:  data.flags
  }
}

function serializeChat(msg) {
  // Prefer msg.author (v12+) but fall back to msg.user (v11). Either way
  // we want the live User document so we can grab the display name —
  // if `speaker.alias` is empty (e.g. an OOC message with no actor),
  // the client falls back to this name instead of "Unknown".
  const author = msg.author || msg.user || null
  return {
    id:       msg.id,
    user:     author?.id || null,
    userName: author?.name || null,
    speaker:  msg.speaker,
    content: msg.content,
    rolls:   (msg.rolls || []).map(r => ({
      formula: r.formula,
      total:   r.total,
      dice:    (r.dice || []).map(d => ({
        faces:   d.faces,
        results: (d.results || []).map(x => ({ result: x.result, active: x.active }))
      }))
    })),
    flavor:    msg.flavor,
    type:      msg.type,
    timestamp: msg.timestamp,
    whisper:   msg.whisper
  }
}

function serializeCombat(c) {
  return {
    id:      c.id,
    round:   c.round,
    turn:    c.turn,
    active:  c.active,
    started: c.started,
    // The Combatant whose turn it is, plus the ids in Foundry's OWN sorted
    // turn order — so the client can highlight the active row exactly instead
    // of re-deriving order from raw (unsorted) initiative values.
    current:   c.combatant?.id || null,
    turnOrder: (c.turns || []).map(t => t.id),
    // hp / statuses / pc come from the combatant's OWN actor — for an unlinked
    // token that is the synthetic actor, so three goblins carry three HP pools
    // (the app's Discord tracker shows them as bands).
    combatants: c.combatants.map(cb => {
      let hp = null, statuses = [], pc = false
      try { const a = cb.actor; if (a) { hp = readHP(a); statuses = Array.from(a.statuses || []); pc = !!a.hasPlayerOwner } } catch {}
      return {
        id: cb.id, actorId: cb.actorId, tokenId: cb.tokenId, name: cb.name, initiative: cb.initiative,
        hidden: cb.hidden, defeated: cb.defeated, hp, statuses, pc
      }
    })
  }
}

/**
 * The status-effect icons Foundry draws ON a token: the token's own legacy
 * `effects` icon paths plus the actor's temporary (condition) effect icons. A
 * separate `overlay` is the big centred mark (e.g. the "dead" skull). `statuses`
 * is the set of active status ids, so the quick-menu can show which are on.
 */
function tokenEffects(t) {
  const icons = [], statuses = new Set()
  let overlay = null
  for (const e of (t.effects || [])) if (e) icons.push(resolveImg(e))   // legacy direct token effects
  const actor = t.actor
  if (actor) {
    const temp = actor.temporaryEffects || []
    for (const eff of temp) {
      if (eff.disabled) continue
      const img = resolveImg(eff.img || eff.icon || "")
      const isOverlay = (eff.getFlag && eff.getFlag("core", "overlay")) || eff.flags?.core?.overlay
      if (isOverlay && img) { overlay = img; continue }
      if (img) icons.push(img)
      try { for (const s of (eff.statuses || [])) statuses.add(s) } catch {}
    }
    try { if (actor.statuses) for (const s of actor.statuses) statuses.add(s) } catch {}
  }
  return { icons, overlay, statuses: [...statuses] }
}

/**
 * A token on the live scene — enough for the COA Scene View to draw it 1:1:
 * resolved art, padded-canvas position (x/y), grid footprint (width/height in
 * grid units), rotation, hidden flag, actor binding, and its status effects.
 */
function serializeToken(t) {
  const fx = tokenEffects(t)
  return {
    id:       t.id,
    name:     t.name || "",
    src:      resolveImg((t.texture && t.texture.src) || t.img || ""),
    x:        t.x, y: t.y,
    width:    t.width, height: t.height,
    rotation: t.rotation || 0,
    hidden:   !!t.hidden,
    elevation: t.elevation || 0,
    actorId:  t.actorId || null,
    effects:  fx.icons,        // status-effect icon URLs (drawn on the token)
    overlay:  fx.overlay,      // big centred overlay icon (e.g. dead), or null
    statuses: fx.statuses      // active status ids (for the quick-menu highlight)
  }
}

/** Active-scene meta the Scene View needs: background art + geometry + grid. */
function serializeSceneMeta(scene) {
  if (!scene) return null
  // gridColor / gridAlpha: v11 stored these at the top level (scene.gridColor,
  // scene.gridAlpha); v12+ moved them inside scene.grid. Try both so the
  // Scene View renders the correct lines regardless of Foundry version.
  return {
    id:         scene.id,
    name:       scene.name,
    active:     !!scene.active,
    background: resolveImg(sceneBg(scene)),
    thumb:      resolveImg(scene.thumb || sceneBg(scene)),
    dimensions: sceneDimensions(scene),
    gridType:   scene.grid?.type ?? 1,
    gridColor:  scene.grid?.color  || scene.gridColor  || "#000000",
    gridAlpha:  scene.grid?.alpha  ?? scene.gridAlpha  ?? 0.2
  }
}

// ──────────────────────────────────────────────────────────────
// Chunked file uploads
// ──────────────────────────────────────────────────────────────
// The client sends a binary file as a stream of base64 chunks because
// the WS relay only forwards text frames. We assemble them here and
// hand the resulting Blob to FilePicker.upload() — Foundry handles
// the actual write into world/system storage from there.
const _uploads = new Map()  // uploadId → { filename, kind, mimeType, chunks: [] }

// FilePicker moved to the foundry.applications.apps namespace in v13 and the
// global `FilePicker` was REMOVED in v14. Resolve the active class from the
// namespace (preferring the configured `.implementation`), falling back to the
// old global for v11–v13. Its static upload/browse/createDirectory are unchanged.
function getFilePicker() {
  return foundry?.applications?.apps?.FilePicker?.implementation
      ?? foundry?.applications?.apps?.FilePicker
      ?? globalThis.FilePicker
}

function _uploadFolderFor(kind) {
  const worldId = game.world?.id || "world"
  switch (kind) {
    case "map":   return `worlds/${worldId}/maps`
    case "token": return `worlds/${worldId}/tokens`
    case "portrait": return `worlds/${worldId}/portraits`
    default:      return `worlds/${worldId}/assets`
  }
}

function uploadBegin(msg) {
  if (!msg.uploadId) throw new Error("upload.begin missing uploadId")
  _uploads.set(msg.uploadId, {
    filename: String(msg.filename || "upload.bin"),
    kind:     String(msg.kind     || "asset"),
    mimeType: String(msg.mimeType || "application/octet-stream"),
    dedup:    !!msg.dedup,                                  // skip the write if the same filename already exists
    subfolder: msg.subfolder ? String(msg.subfolder) : "", // optional extra folder under the kind dir
    chunks:   []
  })
}

function uploadChunk(msg) {
  const u = _uploads.get(msg.uploadId)
  if (!u) throw new Error("Unknown uploadId: " + msg.uploadId)
  // chunks may arrive out of order — store by seq.
  u.chunks[Number(msg.seq) || 0] = String(msg.dataBase64 || "")
}

async function uploadEnd(msg) {
  const u = _uploads.get(msg.uploadId)
  if (!u) throw new Error("Unknown uploadId: " + msg.uploadId)
  _uploads.delete(msg.uploadId)

  const FP = getFilePicker()
  if (!FP) throw new Error("FilePicker unavailable in this Foundry version")
  const folder = _uploadFolderFor(u.kind) + (u.subfolder ? "/" + u.subfolder : "")
  // Ensure the destination folder exists. createDirectory isn't recursive, so
  // create each level ("…/portraits", then "…/portraits/npcs"); each call is a
  // harmless error when that level already exists.
  const parts = folder.split("/")
  for (let i = 1; i <= parts.length; i++) {
    try { await FP.createDirectory("data", parts.slice(0, i).join("/"), {}) } catch {}
  }

  // De-dup: the client bakes an 8-char content hash into the filename, so a name
  // collision IS a content match — skip the write and reuse the existing path.
  if (u.dedup) {
    try {
      const listing = await FP.browse("data", folder)
      const hit = (listing?.files || []).find(p => p === folder + "/" + u.filename || p.split("/").pop() === u.filename)
      if (hit) return { path: hit, deduped: true }
    } catch { /* browse failed → fall through and just write it */ }
  }

  // Concatenate all chunks (in order) into one base64 string, decode to a
  // Uint8Array, wrap in a File, hand off to FilePicker.upload().
  const fullB64 = u.chunks.join("")
  const bin = atob(fullB64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  const file = new File([bytes], u.filename, { type: u.mimeType })

  const result = await FP.upload("data", folder, file, {}, { notify: false })
  if (!result || !result.path) throw new Error("Foundry refused the upload to " + folder + (result?.message ? ": " + result.message : ""))
  return { path: result.path, deduped: false }
}

/** Best-effort HP read across game systems. Falls back to null. */
function readHP(actor) {
  try {
    const hp = actor.system?.attributes?.hp ?? actor.system?.hp
    if (hp && typeof hp === "object") return { value: hp.value, max: hp.max, temp: hp.temp ?? null }
  } catch {}
  return null
}

// ──────────────────────────────────────────────────────────────
// actor.roll / item.use — the system's own rolls, no dialogs
// ──────────────────────────────────────────────────────────────
// dnd5e changed every roll signature in 4.0: (config, dialog, message) and an
// array of rolls back, where 3.x took (id, options) and returned one roll.
// Both are handled; anything else throws in words the app shows the player.

const pbDnd5eMajor = () => (game.system?.id === "dnd5e" ? parseInt(String(game.system.version || "0"), 10) || 0 : 0)
const pbAdv = (mode) => ({ advantage: mode === "adv", disadvantage: mode === "dis" })
const PB_ABIL = { str: "Strength", dex: "Dexterity", con: "Constitution", int: "Intelligence", wis: "Wisdom", cha: "Charisma" }

function pbRollLabel(msg) {
  const k = String(msg.key || "")
  switch (msg.kind) {
    case "skill":   return (CONFIG.DND5E?.skills?.[k]?.label) || k
    case "save":    return (PB_ABIL[k] || k) + " save"
    case "ability": return (PB_ABIL[k] || k) + " check"
    case "death":   return "Death save"
    case "hitDie":  return "Hit die"
    default:        return "Roll"
  }
}

function pbRollSummary(r) {
  const roll = Array.isArray(r) ? r[0] : r
  if (!roll || typeof roll !== "object" || roll.total == null) return { total: null, formula: null, dice: [] }
  return {
    total: roll.total,
    formula: roll.formula,
    dice: (roll.dice || []).map(d => ({ faces: d.faces, results: (d.results || []).map(x => ({ result: x.result, active: x.active })) }))
  }
}

async function pbRollActor(a, msg) {
  if (game.system?.id !== "dnd5e") throw new Error("One-click rolls need the dnd5e system")
  const v4 = pbDnd5eMajor() >= 4
  const key = String(msg.key || "")
  const mode = msg.mode
  const message = { create: true, ...(msg.rollMode ? { rollMode: msg.rollMode } : {}) }
  const v3opts = { fastForward: true, chatMessage: true, ...pbAdv(mode), ...(msg.rollMode ? { rollMode: msg.rollMode } : {}) }
  switch (msg.kind) {
    case "skill":
      if (!a.system?.skills?.[key]) throw new Error("No such skill: " + key)
      return v4 ? a.rollSkill({ skill: key, ...pbAdv(mode) }, { configure: false }, message) : a.rollSkill(key, v3opts)
    case "save":
      if (!a.system?.abilities?.[key]) throw new Error("No such ability: " + key)
      return v4 ? a.rollSavingThrow({ ability: key, ...pbAdv(mode) }, { configure: false }, message) : a.rollAbilitySave(key, v3opts)
    case "ability":
      if (!a.system?.abilities?.[key]) throw new Error("No such ability: " + key)
      return v4 ? a.rollAbilityCheck({ ability: key, ...pbAdv(mode) }, { configure: false }, message) : a.rollAbilityTest(key, v3opts)
    case "death":
      return v4 ? a.rollDeathSave({ ...pbAdv(mode) }, { configure: false }, message) : a.rollDeathSave(v3opts)
    case "hitDie": {
      // key = denomination ("d10"); blank = the system picks the largest left.
      return v4 ? a.rollHitDie({ denomination: key || undefined }, { configure: false }, message) : a.rollHitDie(key || undefined, { dialog: false })
    }
    default: throw new Error("Unknown roll kind: " + msg.kind)
  }
}

async function pbUseItem(item, msg) {
  if (game.system?.id !== "dnd5e") throw new Error("Using items from the app needs the dnd5e system")
  const kind = msg.kind || "use"
  const mode = msg.mode
  if (pbDnd5eMajor() >= 4) {
    const acts = Array.from(item.system?.activities?.values?.() || item.system?.activities || [])
    if (kind === "attack") {
      const act = acts.find(x => x.type === "attack")
      if (!act) throw new Error(item.name + " has no attack")
      return act.rollAttack({ ...pbAdv(mode) }, { configure: false }, { create: true })
    }
    if (kind === "damage") {
      const act = acts.find(x => x.type === "attack" && x.damage?.parts?.length) || acts.find(x => x.damage?.parts?.length) || acts.find(x => typeof x.rollDamage === "function")
      if (!act || typeof act.rollDamage !== "function") throw new Error(item.name + " has no damage roll")
      return act.rollDamage({}, { configure: false }, { create: true })
    }
    // A full use: the item's first activity, consuming what it consumes
    // (spell slot at the spell's own level, a charge, a quantity).
    const act = acts[0]
    if (act && typeof act.use === "function") {
      const res = await act.use({}, { configure: false }, { create: true })
      return res?.rolls || null
    }
    return item.use?.({}, { configure: false }, { create: true })
  }
  // dnd5e 3.x
  if (kind === "attack") { if (typeof item.rollAttack !== "function" || !item.hasAttack) throw new Error(item.name + " has no attack"); return item.rollAttack({ fastForward: true, ...pbAdv(mode) }) }
  if (kind === "damage") { if (typeof item.rollDamage !== "function" || !item.hasDamage) throw new Error(item.name + " has no damage roll"); return item.rollDamage({ options: { fastForward: true } }) }
  await item.use({}, { configureDialog: false })
  return null
}

// ──────────────────────────────────────────────────────────────
// Auto-Sort helpers — folder inventory + plan application
// ──────────────────────────────────────────────────────────────

const SORT_TYPES = ["Actor", "Scene"]
// Folder kinds the RealmScreen Foundry pages edit (folder.update / delete / export / ownership).
const DIR_TYPES = ["Actor", "Scene", "Item"]

// A world item as the RealmScreen Items page lists it (the editor reads the whole thing with doc.get).
function itemCard(it) {
  const sys = it.system || {}
  let props = []
  try { props = [...(sys.properties || [])] } catch {}
  let tags = []
  try { tags = it.getFlag(MOD, "tags") || [] } catch {}
  let durability = null
  try { durability = it.getFlag(MOD, "durability") || null } catch {}
  let prices = []
  try { prices = it.getFlag(MOD, "prices") || [] } catch {}
  return {
    id: it.id, name: it.name, type: it.type, folder: it.folder?.id || null, sort: it.sort ?? 0,
    img: resolveImg(it.img), subtype: sys.type?.value || null, baseItem: sys.type?.baseItem || null,
    rarity: sys.rarity || null, magic: props.includes("mgc"), attunement: sys.attunement || null,
    price: sys.price ? { value: sys.price.value ?? 0, denomination: sys.price.denomination || "gp" } : null,
    weight: sys.weight ? (typeof sys.weight === "object" ? sys.weight.value : sys.weight) : null,
    quantity: sys.quantity ?? null, props, tags, durability, prices, activities: Object.keys(sys.activities || {}).length, effects: it.effects?.size || 0,
    // The Feats page's squares (RealmScreen lib/featModel.mjs): kind, prerequisites, uses
    ...(it.type === "feat" ? { feat: {
      sub: sys.type?.subtype || "", level: sys.prerequisites?.level ?? null, repeatable: !!sys.prerequisites?.repeatable,
      items: [...(sys.prerequisites?.items || [])], requirements: sys.requirements || "", ident: sys.identifier || "",
      uses: sys.uses?.max || null, per: (Array.isArray(sys.uses?.recovery) ? sys.uses.recovery[0]?.period : null) || null,
    } } : {}),
  }
}

function sortInventory() {
  const folders = game.folders
    .filter(f => SORT_TYPES.includes(f.type))
    .map(f => ({
      id: f.id, name: f.name, type: f.type,
      parent: f.folder?.id || null,
      color: f.color ?? null, sorting: f.sorting || "a", sort: f.sort ?? 0,
      // the Scenes sidebar upgrade's own folder settings (scene-dir.js): fast folder + Show as pictures / Coloured bar
      ...(f.type === "Scene" ? { fast: f.flags?.[MOD]?.fast ?? null, dir: f.flags?.[MOD]?.dir ?? null } : {}),
    }))
  const actors = game.actors.map(a => {
    const d = a.system?.details || {}
    const t = d.type
    let owners = []
    try {
      owners = game.users
        .filter(u => !u.isGM && a.testUserPermission(u, "OWNER"))
        .map(u => u.name)
    } catch {}
    let race = null
    try { const r = d.race; race = (r && typeof r === "object") ? (r.name || null) : (typeof r === "string" ? r : null) } catch {}
    let background = null
    try { const b = d.background; background = (b && typeof b === "object") ? (b.name || null) : (typeof b === "string" ? b : null) } catch {}
    let classSummary = null, itemCount = null, spellcaster = false
    try {
      const items = a.items?.contents || a.items || []
      itemCount = items.length
      const classes = items.filter(it => it.type === "class")
      if (classes.length) classSummary = classes.map(c => `${c.name} ${c.system?.levels ?? ""}`.trim()).join(" / ")
      spellcaster = items.some(it => it.type === "spell") || !!(a.system?.spells && Object.values(a.system.spells).some(s => (s?.max || s?.value) > 0))
    } catch {}
    let hpPercent = null
    try { const hp = a.system?.attributes?.hp; if (hp && typeof hp.max === "number" && hp.max > 0) hpPercent = Math.round(((hp.value ?? 0) / hp.max) * 100) } catch {}
    let concentrating = false
    try { concentrating = a.effects?.some?.(e => Array.from(e.statuses || []).includes("concentrating")) || false } catch {}
    let tags = []
    try { tags = a.getFlag(MOD, "tags") || [] } catch {}
    let sheetPills = []
    try { sheetPills = pbSheetPills(a).map(p => ({ ...p, src: p.img ? resolveImg(p.img) : "" })) } catch {}   // src = full address, for RealmScreen's preview
    return {
      id: a.id, name: a.name, type: a.type, folder: a.folder?.id || null, sort: a.sort ?? 0, sheetPills,
      img: resolveImg(a.img), tokenImg: resolveImg(a.prototypeToken?.texture?.src || "") || null,
      creatureType: (t && typeof t === "object" ? t.value : (typeof t === "string" ? t : null)) || null,
      subtype: (t && typeof t === "object" ? t.subtype : null) || null,
      cr: typeof d.cr === "number" ? d.cr : null,
      level: typeof d.level === "number" ? d.level : null,
      size: a.system?.traits?.size ?? null,
      alignment: typeof d.alignment === "string" ? d.alignment : null,
      disposition: a.prototypeToken?.disposition ?? null,
      playerOwned: !!a.hasPlayerOwner,
      owners,
      source: a._stats?.compendiumSource || a.flags?.core?.sourceId || null,
      race, background, classSummary, itemCount, spellcaster, hpPercent, concentrating,
      tags,
    }
  })
  const scenes = game.scenes.map(s => {
    let gridType = null
    try {
      const gt = s.grid?.type
      gridType = { 0: "gridless", 1: "square", 2: "hexOddR", 3: "hexEvenR", 4: "hexOddQ", 5: "hexEvenQ" }[gt] ?? null
    } catch {}
    let gridSize = null
    try { gridSize = typeof s.grid?.size === "number" ? s.grid.size : (typeof s.grid === "number" ? s.grid : null) } catch {}
    let hasWeather = false, hasPlaylist = false, wallCount = null, lightCount = null, darkness = null
    try { hasWeather = !!s.weather } catch {}
    try { hasPlaylist = !!s.playlist } catch {}
    try { wallCount = s.walls?.size ?? null } catch {}
    try { lightCount = s.lights?.size ?? null } catch {}
    try { darkness = typeof s.darkness === "number" ? Math.round(s.darkness * 100) : null } catch {}
    let tags = []
    try { tags = s.getFlag(MOD, "tags") || [] } catch {}
    let place = null
    try { place = s.getFlag(MOD, "place") || null } catch {}
    let journal = false
    try { journal = !!s.journal } catch {}
    return {
      id: s.id, name: s.name, folder: s.folder?.id || null, sort: s.sort ?? 0, place, journal,
      active: !!s.active, navigation: !!s.navigation,
      thumb: resolveImg(s.thumb || sceneBg(s)),
      // resolved like `thumb`, so the app can show the full map and not just the tile
      background: resolveImg(sceneBg(s)) || null,
      tokens: s.tokens?.size ?? 0,
      notes: s.notes?.size ?? 0,
      width: s.width ?? null, height: s.height ?? null,
      gridType, gridSize, hasWeather, hasPlaylist, wallCount, lightCount, darkness,
      tags,
    }
  })
  const maxDepth = Number(CONST?.FOLDER_MAX_DEPTH) || 3
  // This account's pinned scenes and recent scenes (scene-dir.js's strip), for RealmScreen's copy of the tab.
  let pins = [], recent = []
  try { const v = game.user?.getFlag?.(MOD, "scenePins"); if (Array.isArray(v)) pins = v } catch {}
  try { const v = game.settings.get(MOD, "sceneRecent"); if (Array.isArray(v)) recent = v } catch {}
  let actorTypes = []
  try { actorTypes = (game.documentTypes?.Actor || []).filter(t => t !== "base").map(id => ({ id, label: game.i18n.localize(CONFIG.Actor?.typeLabels?.[id] || id) })) } catch {}
  return { folders, actors, scenes, maxDepth, sceneDir: { pins, recent }, actorTypes }
}

/**
 * msg = {
 *   folders: [{ key, name, type, parent: {id}|{key}|null, color?, sorting? }]  // parents listed before children
 *   moves:   [{ type:'Actor'|'Scene', id, folder: {id}|{key}|null }]
 *   deleteEmpty?: { candidates: [folderId] }   // delete these if they end up empty (deepest first)
 * }
 */
async function sortApply(msg) {
  const planFolders = Array.isArray(msg.folders) ? msg.folders : []
  const moves = Array.isArray(msg.moves) ? msg.moves : []
  const keyToId = new Map()

  // Validate everything BEFORE writing anything.
  const knownKeys = new Set()
  const checkRef = (ref, type, what) => {
    if (ref == null) return
    if (ref.id) {
      const f = game.folders.get(ref.id)
      if (!f || f.type !== type) throw new Error(`${what}: folder ${ref.id} no longer exists`)
    } else if (ref.key) {
      if (!knownKeys.has(type + "|" + ref.key)) throw new Error(`${what}: unknown new folder "${ref.key}"`)
    } else throw new Error(`${what}: bad folder reference`)
  }
  for (const f of planFolders) {
    if (!SORT_TYPES.includes(f.type)) throw new Error("Bad folder type: " + f.type)
    if (!String(f.name || "").trim()) throw new Error("A new folder has no name")
    checkRef(f.parent, f.type, `Folder "${f.name}"`)
    knownKeys.add(f.type + "|" + f.key)
  }
  for (const m of moves) {
    if (!SORT_TYPES.includes(m.type)) throw new Error("Bad document type: " + m.type)
    const coll = m.type === "Actor" ? game.actors : game.scenes
    if (!coll.get(m.id)) throw new Error(`${m.type} ${m.id} no longer exists — refresh and preview again`)
    checkRef(m.folder, m.type, `${m.type} ${m.id}`)
  }

  // 1) folders, in order (reuse an identical sibling if one appeared meanwhile)
  const created = []
  for (const f of planFolders) {
    const parentId = f.parent ? (f.parent.id || keyToId.get(f.type + "|" + f.parent.key)) : null
    const name = String(f.name).trim()
    const existing = game.folders.find(x => x.type === f.type && (x.folder?.id || null) === parentId
      && x.name.trim().toLowerCase() === name.toLowerCase())
    if (existing) { keyToId.set(f.type + "|" + f.key, existing.id); continue }
    const data = { name, type: f.type, folder: parentId, sorting: f.sorting === "m" ? "m" : "a" }
    if (f.color) data.color = f.color
    const doc = await Folder.create(data)
    keyToId.set(f.type + "|" + f.key, doc.id)
    created.push({ key: f.key, id: doc.id, type: f.type })
  }

  // 2) moves, batched per document class
  const resolve = (ref, type) => ref == null ? null : (ref.id || keyToId.get(type + "|" + ref.key) || null)
  let moved = 0
  for (const type of SORT_TYPES) {
    const updates = moves.filter(m => m.type === type).map(m => ({ _id: m.id, folder: resolve(m.folder, type) }))
    const cls = type === "Actor" ? Actor : Scene
    for (let i = 0; i < updates.length; i += 100) {
      const chunk = updates.slice(i, i + 100)
      await cls.updateDocuments(chunk)
      moved += chunk.length
    }
  }

  // 3) optionally remove candidate folders that are now empty (deepest first,
  //    so a parent emptied by its child's removal is caught in the same pass)
  const deleted = []
  const cand = Array.isArray(msg.deleteEmpty?.candidates) ? msg.deleteEmpty.candidates : []
  if (cand.length) {
    const depthOf = (f) => { let d = 0, p = f.folder; while (p) { d++; p = p.folder } return d }
    const list = cand.map(id => game.folders.get(id)).filter(f => f && SORT_TYPES.includes(f.type))
      .sort((a, b) => depthOf(b) - depthOf(a))
    for (const f of list) {
      const coll = f.type === "Actor" ? game.actors : game.scenes
      const hasDocs = coll.some(d => d.folder?.id === f.id)
      const hasKids = game.folders.some(x => x.folder?.id === f.id)
      if (hasDocs || hasKids) continue
      deleted.push({ id: f.id, name: f.name, type: f.type, parent: f.folder?.id || null, color: f.color ?? null, sorting: f.sorting || "a" })
      await f.delete()
    }
  }

  // key → folder id for EVERY planned folder (created or reused), so the app's
  // undo can tell whether a document is still where this run put it.
  const resolved = {}
  for (const [k, id] of keyToId) resolved[k.slice(k.indexOf("|") + 1)] = id
  return { created, moved, deleted, resolved }
}

// ──────────────────────────────────────────────────────────────
// File sorter — move user-data files into a tidy tree WITHOUT breaking links
// ──────────────────────────────────────────────────────────────
// Foundry's client API can list folders, create folders and upload — it can't
// move or delete. So a "move" here is:
//   1. COPY   the file to its new path, then read it back and compare hashes
//   2. RELINK every document that points at the old path (world + world
//      compendiums, embedded docs, HTML, flags…) to the new one
//   3. VERIFY a fresh sweep finds nothing still pointing at the old path
//   4. SHRINK the old file: overwrite it with a tiny "moved to …" placeholder
// Until step 4 both files exist and are identical, so a crash anywhere leaves
// every link working. Each batch's progress is written to the FS_LEDGER world
// setting between steps; files.resume replays an interrupted batch (every step
// is idempotent and never overwrites a verified copy). The app plans WHERE
// things go (fileSortModel.mjs); this side only executes and double-checks.

let _fsBusy = false
let _fsKnownFiles = null              // Set of every in-scope key from the last scan
const _fsDirsMade = new Set()

// getRoute honours a server's route prefix ("/vtt/…"); it moved under foundry.utils in v12.
const fsGetRoute = (p) => {
  const fn = foundry.utils?.getRoute ?? globalThis.getRoute
  try { return fn ? fn(p) : "/" + String(p).replace(/^\/+/, "") } catch { return "/" + String(p).replace(/^\/+/, "") }
}
function fsBases() {
  const o = window.location.origin
  return [...new Set([o + fsGetRoute("/"), o + "/"])]
}
function fsUrl(key) { return fsGetRoute(encodePath(key)) }
function fsNorm(raw) { return normalizePath(raw, fsBases()) }

function fsExts() {
  const map = CONST.UPLOADABLE_FILE_EXTENSIONS
  if (map && typeof map === "object") return Object.fromEntries(Object.entries(map).map(([k, v]) => [k.toLowerCase(), v]))
  const out = {}
  for (const e of ["png", "jpg", "jpeg", "webp", "gif", "svg", "avif", "bmp", "tiff"]) out[e] = "image/" + (e === "jpg" ? "jpeg" : e === "svg" ? "svg+xml" : e)
  for (const e of ["mp3", "ogg", "oga", "wav", "flac", "m4a", "opus", "aac", "weba"]) out[e] = "audio/" + e
  for (const e of ["webm", "mp4", "m4v", "ogv"]) out[e] = "video/" + e
  out.pdf = "application/pdf"
  return out
}
function fsIsMedia(key, exts = fsExts()) {
  const ext = extOf(key)
  const mime = exts[ext]
  if (!mime) return false
  if (/(^|\/)world\.json$|(^|\/)module\.json$|(^|\/)system\.json$/i.test(key)) return false
  return /^(image|audio|video)\//.test(mime) || ext === "pdf"
}
function fsMime(name) { return fsExts()[extOf(name)] || "application/octet-stream" }

function fsLedger() {
  let raw = {}
  try { raw = game.settings.get(MOD, FS_LEDGER) || {} } catch {}
  const L = foundry.utils.deepClone(raw)
  L.done ||= {}; L.kept ||= {}; L.reusable ||= []; L.toShrink ||= {}
  return L
}
async function fsSave(L) { await game.settings.set(MOD, FS_LEDGER, L) }

let _fsLastProgress = 0
function fsProgress(phase, done, total, label = "", force = false) {
  const now = Date.now()
  if (!force && now - _fsLastProgress < 300) return
  _fsLastProgress = now
  bridge.send({ type: "files.progress", phase, done, total, label: String(label).slice(0, 200) })
}

async function fsHash(u8, like = null) {
  if (like && like.startsWith("c53:")) return hashBytes53(u8)
  if (globalThis.crypto?.subtle) {
    const d = new Uint8Array(await crypto.subtle.digest("SHA-256", u8))
    return "s256:" + Array.from(d, b => b.toString(16).padStart(2, "0")).join("") + ":" + u8.length
  }
  return hashBytes53(u8)
}

async function fsFetch(key, allowMissing = false) {
  const url = fsUrl(key)
  const bust = (url.includes("?") ? "&" : "?") + "rsv=" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7)
  let r
  try { r = await fetch(url + bust, { cache: "no-store" }) }
  catch (e) { throw new Error(`couldn't read ${key} (${e?.message || "network error"})`) }
  if (!r.ok) {
    if (allowMissing && r.status === 404) return null
    throw new Error(`couldn't read ${key} (HTTP ${r.status})`)
  }
  return new Uint8Array(await r.arrayBuffer())
}

async function fsEnsureDir(dir) {
  const FP = getFilePicker()
  const parts = dir.split("/").filter(Boolean)
  for (let i = 1; i <= parts.length; i++) {
    const d = parts.slice(0, i).join("/")
    if (_fsDirsMade.has(d)) continue
    // Look before creating: creating a folder that exists pops an error toast in Foundry.
    let exists = false
    try { await FP.browse("data", d, {}); exists = true } catch {}
    if (!exists) { try { await FP.createDirectory("data", d, {}) } catch { /* raced into existence */ } }
    _fsDirsMade.add(d)
  }
}

/** Upload bytes as dir/name; → the key Foundry actually saved it under. */
async function fsUpload(dir, name, bytes) {
  const FP = getFilePicker()
  if (!FP) throw new Error("FilePicker unavailable in this Foundry version")
  const file = new File([bytes], name, { type: fsMime(name) })
  const r = await FP.upload("data", dir, file, {}, { notify: false })
  if (!r || r.status === "error" || !r.path) throw new Error("Foundry refused the upload of " + name + (r?.message ? ": " + r.message : ""))
  return fsNorm(r.path)
}

/** A 1×1 image (for servers that refuse a text placeholder under an image name). */
async function fsCanvasImage(ext, color) {
  const type = { png: "image/png", webp: "image/webp", jpg: "image/jpeg", jpeg: "image/jpeg" }[ext]
  if (!type) return null
  const c = document.createElement("canvas"); c.width = c.height = 1
  const g = c.getContext("2d"); g.fillStyle = color; g.fillRect(0, 0, 1, 1)
  const blob = await new Promise(res => c.toBlob(res, type, 0.8))
  return blob ? new Uint8Array(await blob.arrayBuffer()) : null
}
const fsEnc = (s) => new TextEncoder().encode(s)
const fsSame = (a, b) => a && b && a.length === b.length && a.every((x, i) => x === b[i])

// ── where things are ──────────────────────────────────────────

function fsWorldCollections() {
  const out = []
  for (const coll of game.collections?.values?.() || []) {
    if (!coll || coll.documentName === "Setting" || coll.documentName === "FogExploration") continue
    out.push(coll)
  }
  return out
}
function fsEmbedded(doc) {
  try { return Object.entries(doc?.constructor?.metadata?.embedded || {}) } catch { return [] }
}
function fsChildren(doc, field) {
  let v
  try { v = doc[field] } catch { return [] }
  if (!v) return []
  if (v instanceof foundry.abstract.Document) return [v]
  if (typeof v.values === "function") return Array.from(v.values())
  if (typeof v[Symbol.iterator] === "function") return Array.from(v)
  return []
}
function fsFolderPath(doc) {
  const out = []
  let f = doc?.folder, guard = 0
  while (f && guard++ < 20) { out.unshift(f.name); f = f.folder }
  return out.join("/")
}

/** World settings, minus the sorter's own ledger (it lists old paths on purpose). */
function fsWorldSettings() {
  const coll = game.settings.storage?.get?.("world")
  return Array.from(coll?.values?.() || coll || []).filter(s => s?.key !== `${MOD}.${FS_LEDGER}`)
}

/** Every document uuid in the editable (world) compendiums + read-only ones, for full checks. */
async function fsAllPackUuids() {
  const out = []
  for (const pack of game.packs) {
    if ((pack.metadata?.packageType || "world") === "system") continue
    try { for (const d of await pack.getDocuments()) out.push(d.uuid) } catch {}
  }
  return out
}

/** Visit every string of a document and its embedded documents. */
function fsWalk(doc, visit, embed = null) {
  const src = doc?._source
  if (!src) return
  const emb = fsEmbedded(doc)
  const skip = new Set(["_id", "_stats", ...emb.map(([, f]) => f)])
  forEachString(src, skip, (str, path, editable) => visit(str, path, editable, embed))
  for (const [name, field] of emb) {
    for (const child of fsChildren(doc, field)) {
      fsWalk(child, visit, embed || { type: name, doc: child })
    }
  }
}

/** List user-data files: everything except core/module/system folders and other worlds. */
async function fsBrowseAll(root) {
  const FP = getFilePicker()
  if (!FP) throw new Error("FilePicker unavailable in this Foundry version")
  const worldId = game.world.id
  const exts = fsExts()
  const rootKey = root.toLowerCase()
  const files = [], destFiles = [], otherWorlds = [], unreadable = [], topDirs = new Set()
  let skippedTypes = 0, dirsSeen = 0
  const queue = [""]
  const skipDir = (d) => {
    const low = d.toLowerCase()
    const parts = low.split("/")
    if (parts.length === 1 && (low === "modules" || low === "systems")) return true
    if (parts[0] === "worlds" && parts.length === 2 && parts[1] !== worldId.toLowerCase()) { otherWorlds.push(d.split("/")[1]); return true }
    if (parts[0] === "worlds" && parts.length === 3 && parts[1] === worldId.toLowerCase() && (parts[2] === "data" || parts[2] === "packs")) return true
    return false
  }
  const browse = async (dir) => {
    let res
    try { res = await FP.browse("data", dir || "", {}) }
    catch (e) {
      if (!dir) { try { res = await FP.browse("data", ".", {}) } catch {} }
      if (!res) { unreadable.push(dir || "/"); return }
    }
    dirsSeen++
    fsProgress("browse", dirsSeen, dirsSeen + queue.length, dir)
    for (const f of res.files || []) {
      const key = fsNorm(f)
      if (!key) continue
      const inDest = key.toLowerCase() === rootKey || key.toLowerCase().startsWith(rootKey + "/")
      // Only media is ever in scope: images, audio, video, PDFs. Data files (world.json,
      // module JSON, text) can be read by code we can't see or rewrite — never move them.
      if (!fsIsMedia(key, exts)) { if (!inDest) skippedTypes++; continue }
      ;(inDest ? destFiles : files).push(key)
    }
    for (const d of res.dirs || []) {
      const key = fsNorm(d)
      if (!key || skipDir(key)) continue
      if (!key.includes("/")) topDirs.add(key)
      queue.push(key)
    }
  }
  while (queue.length) {
    const wave = queue.splice(0, 6)
    await Promise.all(wave.map(browse))
  }
  return { files, destFiles, otherWorlds, unreadable, topDirs: [...topDirs], skippedTypes, dirsSeen }
}

// ── scan (read-only) ──────────────────────────────────────────

async function fsScan(msg) {
  const root = String(msg.root || "").trim()
  if (!root) throw new Error("files.scan needs a root folder name")
  const t0 = Date.now()
  const L = fsLedger()
  const doneOld = new Set(Object.keys(L.done).map(k => k.toLowerCase()))
  const listing = await fsBrowseAll(root)
  const outside = listing.files.filter(k => !doneOld.has(k.toLowerCase()))
  const placeholders = listing.files.length - outside.length
  // Files this sorter already placed inside the root are in scope too, so a changed
  // layout can re-sort them. `origins` says where each first came from.
  const placedMap = fsPlacedMap(L)
  const placed = listing.destFiles.filter(k => !doneOld.has(k.toLowerCase()) && placedMap.has(k.toLowerCase()))
  const origins = Object.fromEntries(placed.map(k => [k, fsOriginOf(k, placedMap)]))
  const files = outside.concat(placed)
  _fsKnownFiles = new Set(files)
  const lookup = makeLookup(files)
  const bases = fsBases()
  const refs = []
  const unknown = new Map()       // missing-file key → one place that uses it
  const worldId = game.world.id

  const scanTop = (doc, top) => {
    let tokenCtx = null
    fsWalk(doc, (str, path, editable, embed) => {
      const miss = []
      const hits = findRefs(str, lookup, bases, miss)
      for (const k of miss) if (!unknown.has(k)) unknown.set(k, `${top.t} "${top.n}"`)
      if (!hits.length) return
      let e = "", en = "", an = "", afp = ""
      if (embed) {
        e = embed.type
        try { en = embed.doc.name || "" } catch {}
        if (e === "Token") {
          if (!tokenCtx || tokenCtx.doc !== embed.doc) {
            const actor = embed.doc.actorId ? game.actors.get(embed.doc.actorId) : null
            tokenCtx = { doc: embed.doc, an: actor?.name || "", afp: actor ? fsFolderPath(actor) : "" }
          }
          an = tokenCtx.an; afp = tokenCtx.afp
        }
      }
      for (const h of hits) {
        if (h.wildcard) {
          for (const k of expandWildcard(h.key, files)) refs.push({ ...top, f: k, k: path, ed: false, wild: h.key, e, en, an, afp })
        } else {
          const written = normalizePath(h.cand.raw, bases)
          refs.push({ ...top, f: h.key, k: path, ed: editable, amb: h.ambiguous || undefined, e, en, an, afp,
                      raw: written !== h.key ? h.cand.raw.slice(0, 300) : undefined })   // how the link is really written, when it differs
        }
      }
    })
  }

  // world documents
  const colls = fsWorldCollections()
  let ci = 0
  for (const coll of colls) {
    fsProgress("documents", ++ci, colls.length, coll.documentName, true)
    for (const doc of Array.from(coll)) {
      try { scanTop(doc, { u: doc.uuid, t: doc.documentName, n: doc.name || doc.id, fp: fsFolderPath(doc), pk: "", pt: "" }) }
      catch (e) { console.warn("[pendant-bridge] files.scan skipped", doc?.uuid, e) }
    }
  }
  // world settings (module configs) — read-only: never rewritten
  for (const s of fsWorldSettings()) {
    const v = typeof s?.value === "string" ? s.value : JSON.stringify(s?.value ?? "")
    for (const h of findRefs(v, lookup, bases)) {
      if (!h.wildcard) refs.push({ u: "", t: "Setting", n: s.key, fp: "", pk: "", pt: "", f: h.key, k: "value", ed: false })
    }
  }
  // the world's own background (world.json — can't be edited from here)
  if (game.world?.background) {
    for (const h of findRefs(game.world.background, lookup, bases)) refs.push({ u: "", t: "World", n: game.world.title, fp: "", pk: "", pt: "", f: h.key, k: "background", ed: false })
  }
  // compendiums: world packs are editable; module packs are read (to protect files they use) but never edited
  const packs = Array.from(game.packs).filter(p => (p.metadata?.packageType || "world") !== "system")
  const skippedPacks = []
  let pi = 0
  for (const pack of packs) {
    const label = pack.metadata?.label || pack.collection
    fsProgress("compendiums", ++pi, packs.length, label, true)
    let docs
    try { docs = await pack.getDocuments() } catch (e) { skippedPacks.push(label); continue }
    const pt = pack.metadata?.packageType || "world"
    for (const doc of docs) {
      try { scanTop(doc, { u: doc.uuid, t: doc.documentName, n: doc.name || doc.id, fp: fsFolderPath(doc), pk: label, pt }) }
      catch (e) { console.warn("[pendant-bridge] files.scan skipped", doc?.uuid, e) }
    }
  }

  // Already-broken links (path-like text pointing at a user-data file that isn't there).
  const inScope = (k) => {
    const low = k.toLowerCase()
    return low.startsWith(`worlds/${worldId.toLowerCase()}/`) || listing.topDirs.some(t => t.toLowerCase() !== "worlds" && low.startsWith(t.toLowerCase() + "/"))
  }
  const broken = []
  for (const [k, where] of unknown) {
    if (!inScope(k) || doneOld.has(k.toLowerCase()) || listing.destFiles.includes(k)) continue
    broken.push({ key: k, where })
    if (broken.length >= 300) break
  }

  fsProgress("done", 1, 1, "", true)
  return {
    root, worldId, worldTitle: game.world.title, foundry: game.version || game.data?.version || "",
    files, origins, destFiles: listing.destFiles, otherWorlds: listing.otherWorlds, topDirs: listing.topDirs,
    unreadable: listing.unreadable, skippedTypes: listing.skippedTypes, placeholders,
    refs, broken, brokenMore: unknown.size > broken.length, skippedPacks,
    exts: Object.keys(fsExts()),
    ledger: { done: Object.keys(L.done).length, kept: Object.keys(L.kept).length, keptMap: L.kept, root: L.root || null,
              inflight: L.inflight ? { id: L.inflight.id, n: L.inflight.items.length } : null, probe: L.probe || null,
              reusable: L.reusable },
    ms: Date.now() - t0,
  }
}

// ── server test ───────────────────────────────────────────────

async function fsProbe(msg) {
  const root = String(msg.root || "").trim()
  if (!root) throw new Error("files.probe needs a root folder name")
  const dir = root + "/_sorter"
  await fsEnsureDir(dir)
  const tryUp = async (name, bytes) => {
    if (!bytes) return false
    try { return (await fsUpload(dir, name, bytes)) === dir + "/" + name } catch { return false }
  }
  const caps = { overwrite: false, text: {}, image: {}, at: Date.now() }
  const A = fsEnc("probe A " + Date.now()), B = fsEnc("probe B " + Date.now() + "!")
  if (await tryUp("probe-overwrite.webp", A) && await tryUp("probe-overwrite.webp", B)) {
    caps.overwrite = fsSame(await fsFetch(dir + "/probe-overwrite.webp", true), B)
  } else {
    const ia = await fsCanvasImage("png", "#000"), ib = await fsCanvasImage("png", "#fff")
    if (await tryUp("probe-overwrite.png", ia) && await tryUp("probe-overwrite.png", ib)) {
      caps.overwrite = fsSame(await fsFetch(dir + "/probe-overwrite.png", true), ib)
    }
  }
  const exts = [...new Set((Array.isArray(msg.exts) ? msg.exts : []).map(e => String(e).toLowerCase()))].filter(e => fsExts()[e])
  let i = 0
  for (const ext of exts) {
    fsProgress("probe", ++i, exts.length, ext, true)
    caps.text[ext] = await tryUp("probe." + ext, fsEnc(stubText("(server test)")))
    if (!caps.text[ext]) caps.image[ext] = await tryUp("probe-image." + ext, await fsCanvasImage(ext, "#000"))
  }
  const L = fsLedger()
  L.probe = caps
  await fsSave(L)
  return caps
}

// ── relink + verify ───────────────────────────────────────────

/** Rewrite one document (and its embedded documents) through `rw`. */
async function fsRelinkDoc(doc, rw, needles, stats) {
  const src = doc?._source
  if (!src) return
  const emb = fsEmbedded(doc)
  const skip = new Set(["_id", "_stats", ...emb.map(([, f]) => f)])
  const updates = collectUpdates(src, skip, rw)
  if (Object.keys(updates).length) {
    try { await doc.update(updates, { render: false, pendantFileSort: true }); stats.docs++ }
    catch (e) { stats.errors.push(`${doc.documentName} "${doc.name || doc.id}": ${e?.message || e}`) }
  }
  for (const [, field] of emb) {
    for (const child of fsChildren(doc, field)) {
      let text = ""
      try { text = JSON.stringify(child._source) } catch {}
      if (mightMention(text, needles)) await fsRelinkDoc(child, rw, needles, stats)
    }
  }
}

function fsByPack(uuids) {
  const out = new Map()
  for (const u of uuids || []) {
    const m = /^Compendium\.([^.]+\.[^.]+)\./.exec(String(u))
    if (!m) continue
    if (!out.has(m[1])) out.set(m[1], new Set())
    out.get(m[1]).add(u)
  }
  return out
}

/** Point every link at `map`'s old keys to the new keys. */
async function fsRelink(map, packUuids) {
  const stats = { docs: 0, errors: [] }
  const lower = new Map()
  for (const [k, v] of map) lower.set(k.toLowerCase(), v)
  // A case-only match is followed only when the scan proved no OTHER file has
  // that exact spelling (on a case-sensitive server it could be a different file).
  // (Without a scan in this Foundry session — e.g. a resume right after a reload — a
  // case-only match is followed too: the scan that planned this batch matched it that way.)
  const resolve = (key) => map.get(key) ?? ((!_fsKnownFiles || !_fsKnownFiles.has(key)) ? lower.get(key.toLowerCase()) ?? null : null)
  const bases = fsBases()
  const rw = (s) => rewriteString(s, resolve, bases)
  const needles = needlesFor([...map.keys()])
  const touch = async (doc) => {
    let text = ""
    try { text = JSON.stringify(doc._source) } catch { return }
    if (mightMention(text, needles)) await fsRelinkDoc(doc, rw, needles, stats)
  }
  for (const coll of fsWorldCollections()) for (const doc of Array.from(coll)) await touch(doc)
  for (const [packId, uuids] of fsByPack(packUuids)) {
    const pack = game.packs.get(packId)
    if (!pack || (pack.metadata?.packageType || "world") !== "world") continue
    const wasLocked = !!pack.locked
    try {
      if (wasLocked) await pack.configure({ locked: false })
      for (const u of uuids) {
        let d = null
        try { d = await fromUuid(u) } catch {}
        if (d) await touch(d)
      }
    } catch (e) { stats.errors.push(`compendium ${pack.metadata?.label || packId}: ${e?.message || e}`) }
    finally { if (wasLocked) { try { await pack.configure({ locked: true }) } catch {} } }
  }
  return stats
}

/** Who still points at any of these keys (case-insensitive)? → Map key → [where] */
async function fsStillUsed(keys, packUuids) {
  const lookup = makeLookup(keys)
  const bases = fsBases()
  const needles = needlesFor(keys)
  const out = new Map()
  const note = (k, where) => { if (!out.has(k)) out.set(k, []); const a = out.get(k); if (a.length < 5) a.push(where) }
  const check = (doc) => {
    let text = ""
    try { text = JSON.stringify(doc._source) } catch { return }
    if (!mightMention(text, needles)) return
    const where = `${doc.documentName} "${doc.name || doc.id}"`
    fsWalk(doc, (str) => { for (const h of findRefs(str, lookup, bases)) if (!h.wildcard) note(h.key, where) })
  }
  for (const coll of fsWorldCollections()) for (const doc of Array.from(coll)) check(doc)
  for (const [, uuids] of fsByPack(packUuids)) {
    for (const u of uuids) { let d = null; try { d = await fromUuid(u) } catch {} ; if (d) check(d) }
  }
  for (const s of fsWorldSettings()) {
    const v = typeof s?.value === "string" ? s.value : JSON.stringify(s?.value ?? "")
    if (!mightMention(v, needles)) continue
    for (const h of findRefs(v, lookup, bases)) if (!h.wildcard) note(h.key, `setting ${s.key}`)
  }
  if (game.world?.background) for (const h of findRefs(game.world.background, lookup, bases)) note(h.key, "world background")
  // Wildcard token images whose pattern now matches a moved file
  for (const actor of game.actors) {
    const src = actor.prototypeToken?.texture?.src || ""
    if (src.includes("*")) for (const k of expandWildcard(fsNorm(src), keys)) note(k, `Actor "${actor.name}" random token image`)
  }
  return out
}

// ── one batch, crash-safe ─────────────────────────────────────

// `ours` = this destination is a half-finished copy WE made (an earlier attempt
// of this item, or a failed batch), so it may be overwritten. Anything else
// already sitting there is never touched.
async function fsCopyItem(it, ours) {
  const src = await fsFetch(it.from)
  if (isStubBytes(src)) throw new Error("the original is already a placeholder")
  const h = await fsHash(src)
  const existing = await fsFetch(it.to, true)
  if (existing) {
    if (existing.length === src.length && await fsHash(existing, h) === h) { it.h = h; it.n = src.length; return }
    if (!ours) throw new Error("a different file already exists at " + it.to)
  }
  const { dir, name } = splitPath(it.to)
  await fsEnsureDir(dir)
  const actual = await fsUpload(dir, name, src)
  if (actual && actual !== it.to) it.to = actual          // the server renamed it — follow the truth
  const back = await fsFetch(it.to)
  if (back.length !== src.length || await fsHash(back, h) !== h) throw new Error("the copy didn't match the original")
  it.h = h; it.n = src.length
}

function fsStubBytes(it, probe) {
  const ext = extOf(it.from)
  if (probe?.text?.[ext]) return fsEnc(stubText(it.to))
  if (probe?.image?.[ext]) return "image"
  return null
}

async function fsShrinkItem(it, probe) {
  // Never shrink unless the new copy is still there and identical.
  const copy = await fsFetch(it.to)
  if (await fsHash(copy, it.h) !== it.h) throw new Error("the new copy changed — original left untouched")
  let bytes = fsStubBytes(it, probe)
  if (bytes === "image") bytes = await fsCanvasImage(extOf(it.from), "#000")
  if (!bytes) { it.s = "unshrunk"; it.err = "this server won't take a placeholder for ." + extOf(it.from) + " files — the original was left in place"; return }
  const { dir, name } = splitPath(it.from)
  const actual = await fsUpload(dir, name, bytes)
  if (actual !== it.from) { it.s = "unshrunk"; it.err = "the server saved the placeholder under another name (" + actual + ")"; return }
  const back = await fsFetch(it.from, true)
  if (!back || back.length !== bytes.length) { it.s = "unshrunk"; it.err = "the original didn't shrink"; return }
  it.s = "done"
}

/** Originals whose shrink failed earlier (network blip…): shrink them now if nothing uses them. */
async function fsRetryShrinks(L, probe) {
  const keys = Object.keys(L.toShrink)
  if (!keys.length) return 0
  const still = await fsStillUsed(keys, [])
  let n = 0
  for (const from of keys) {
    if (still.get(from)?.length) continue
    const it = { from, to: L.toShrink[from].to, h: L.toShrink[from].h }
    try { await fsShrinkItem(it, probe) } catch { continue }
    if (it.s === "done" || !it.err) { delete L.toShrink[from]; n++ }
    else delete L.toShrink[from]                       // the server can't take it — retrying won't help
  }
  return n
}

/**
 * Files copied but whose original was KEPT because something still used it: relink
 * again, re-check everything (every compendium), and when nothing uses the original
 * any more and it is byte-identical to the copy, shrink it and count it as moved.
 */
async function fsRetryKept(L, probe) {
  const froms = Object.keys(L.kept)
  if (!froms.length) return 0
  const entry = (f) => (typeof L.kept[f] === "string" ? { to: L.kept[f] } : L.kept[f])
  const packUuids = await fsAllPackUuids()
  fsProgress("relink", 0, froms.length, "files kept earlier", true)
  await fsRelink(new Map(froms.map(f => [f, entry(f).to])), packUuids)
  const still = await fsStillUsed(froms, packUuids)
  let n = 0, i = 0
  for (const from of froms) {
    i++
    if (still.get(from)?.length) continue
    const e = entry(from)
    fsProgress("shrink", i, froms.length, from, true)
    try {
      const [orig, copy] = [await fsFetch(from), await fsFetch(e.to)]
      if (isStubBytes(orig)) { L.done[from] = e.to; delete L.kept[from]; n++; continue }
      const h = await fsHash(copy)
      if (orig.length !== copy.length || await fsHash(orig, h) !== h) continue   // not the same file — leave both
      const it = { from, to: e.to, h }
      await fsShrinkItem(it, probe)
      L.done[from] = e.to
      if (it.s !== "done" && it.retry !== false) L.toShrink[from] = { to: e.to, h }
      delete L.kept[from]; n++
    } catch { /* stays kept; tried again next run */ }
  }
  return n
}

async function fsRunInflight() {
  const L = fsLedger()
  const B = L.inflight
  if (!B) {
    const k = await fsRetryKept(L, L.probe || {})
    const n = await fsRetryShrinks(L, L.probe || {})
    if (n || k) await fsSave(L)
    return { none: true, shrunk: n, recovered: k, toShrink: Object.keys(L.toShrink).length, kept: Object.keys(L.kept).length }
  }
  const items = B.items
  const total = items.length
  const probe = L.probe || {}

  // 1) COPY (+ read back). Items already past this step are never re-copied.
  const retry = new Set(items.filter(it => it.tried).map(it => it.from))
  if (items.some(it => it.s === "pending" && !it.tried)) {
    for (const it of items) if (it.s === "pending") it.tried = true
    await fsSave(L)
  }
  let i = 0
  for (const it of items) {
    i++
    if (it.s !== "pending") continue
    fsProgress("copy", i, total, it.from, true)
    if (L.done[it.from]) { it.s = "skipped"; it.err = "already moved"; continue }
    try { await fsCopyItem(it, retry.has(it.from) || L.reusable.includes(it.to)); it.s = "copied" }
    catch (e) { it.s = "failed"; it.err = e?.message || String(e); if (!L.reusable.includes(it.to)) L.reusable.push(it.to) }
  }
  await fsSave(L)

  // 2) RELINK everything that points at a copied file.
  const live = items.filter(it => it.s === "copied" || it.s === "relinked")
  const packUuids = [...new Set(live.flatMap(it => it.uuids || []))]
  if (live.length) {
    fsProgress("relink", 0, live.length, "", true)
    const stats = await fsRelink(new Map(live.map(it => [it.from, it.to])), packUuids)
    B.relinkErrors = stats.errors.slice(0, 50)
    B.docsUpdated = (B.docsUpdated || 0) + stats.docs
    for (const it of live) it.s = "relinked"
    await fsSave(L)
  }

  // 3) VERIFY nothing still uses the old paths, then 4) SHRINK the originals.
  const ready = items.filter(it => it.s === "relinked")
  if (ready.length) {
    fsProgress("verify", 0, ready.length, "", true)
    const still = await fsStillUsed(ready.map(it => it.from), packUuids)
    let j = 0
    for (const it of ready) {
      j++
      const users = still.get(it.from)
      if (users?.length) { it.s = "kept"; it.err = "still used by " + users.join(", "); continue }
      fsProgress("shrink", j, ready.length, it.from, true)
      try { await fsShrinkItem(it, probe) }
      catch (e) { it.s = "unshrunk"; it.err = (e?.message || String(e)) + " — will retry next run"; it.retry = true }
    }
  }

  // 5) Close the batch.
  for (const it of items) {
    if (it.s === "done" || it.s === "unshrunk") {
      L.done[it.from] = it.to; L.reusable = L.reusable.filter(t => t !== it.to)
      fsRetarget(L, it.from, it.to)                    // a re-sorted file: kept/toShrink entries follow it
    }
    else if (it.s === "kept") L.kept[it.from] = { to: it.to, h: it.h, uuids: it.uuids || [] }
    if (it.s === "unshrunk" && it.retry) L.toShrink[it.from] = { to: it.to, h: it.h }
  }
  await fsRetryShrinks(L, probe)
  L.root = B.root || L.root
  L.lastBatch = { id: B.id, at: Date.now(), docsUpdated: B.docsUpdated || 0, relinkErrors: B.relinkErrors || [],
                  results: items.map(it => ({ from: it.from, to: it.to, s: it.s, err: it.err || undefined })) }
  L.inflight = null
  await fsSave(L)
  fsProgress("batch", total, total, "", true)
  return { batch: L.lastBatch, done: Object.keys(L.done).length }
}

/** lower(placed path) → the path it was moved from, for every file the sorter put inside the root. */
function fsPlacedMap(L) {
  const m = new Map()
  for (const [o, t] of Object.entries(L.done)) m.set(String(t).toLowerCase(), o)
  for (const [o, e] of Object.entries(L.kept)) m.set(String(typeof e === "string" ? e : e?.to).toLowerCase(), o)
  return m
}
/** Follow a placed file back through re-sorts to where it ORIGINALLY lived. */
function fsOriginOf(key, placed) {
  let k = key, guard = 0
  while (placed.has(k.toLowerCase()) && guard++ < 20) k = placed.get(k.toLowerCase())
  return k
}
/** A placed file moved again: anything still pointing at its old spot follows it. */
function fsRetarget(L, oldTo, newTo) {
  const low = oldTo.toLowerCase()
  for (const [o, e] of Object.entries(L.kept)) {
    if (typeof e === "string" ? e.toLowerCase() === low : e?.to?.toLowerCase() === low) L.kept[o] = typeof e === "string" ? newTo : { ...e, to: newTo }
  }
  for (const [o, e] of Object.entries(L.toShrink)) if (e?.to?.toLowerCase() === low) L.toShrink[o] = { ...e, to: newTo }
}

async function fsWithLock(fn) {
  if (_fsBusy) throw new Error("The file sorter is already running in this Foundry window")
  _fsBusy = true
  try { return await fn() } finally { _fsBusy = false }
}

async function fsMove(msg) {
  const root = String(msg.root || "").trim()
  const items = Array.isArray(msg.items) ? msg.items : []
  if (!root || !msg.batchId) throw new Error("files.move needs root + batchId")
  if (!items.length || items.length > 100) throw new Error("files.move takes 1–100 files")
  const L = fsLedger()
  if (!L.probe?.overwrite) throw new Error("Run the server test first (it checks this server lets placeholders replace files)")
  if (L.inflight && L.inflight.id !== msg.batchId) throw new Error("An earlier batch didn't finish — resume it first")
  if (!L.inflight) {
    const rootLow = root.toLowerCase() + "/"
    const placedMap = fsPlacedMap(L)
    for (const it of items) {
      const from = fsNorm(it.from), to = fsNorm(it.to)
      if (!from || !to) throw new Error("bad path in batch")
      if (!to.toLowerCase().startsWith(rootLow)) throw new Error("destination outside " + root + ": " + to)
      if (from.toLowerCase() === to.toLowerCase()) throw new Error("already there: " + from)
      // Inside the root, only re-sort files this sorter put there itself.
      if (from.toLowerCase().startsWith(rootLow) && !placedMap.has(from.toLowerCase())) throw new Error("source is inside " + root + " but wasn't put there by the sorter: " + from)
      if (!fsIsMedia(from)) throw new Error("only images, audio, video and PDFs can be moved: " + from)
    }
    L.inflight = {
      id: String(msg.batchId), root, at: Date.now(),
      items: items.map(it => ({ from: fsNorm(it.from), to: fsNorm(it.to), uuids: (it.uuids || []).filter(u => String(u).startsWith("Compendium.")).slice(0, 200), s: "pending" })),
    }
    await fsSave(L)
  }
  return fsRunInflight()
}

// ── leftover folders ──────────────────────────────────────────
// Foundry can't delete or rename folders from a browser. So every folder that now
// holds NOTHING but placeholders gets a "DELETE THIS FOLDER" note, for whoever can
// reach the server. A folder with anything still in use is never marked.
const FS_MARK = "DELETE THIS FOLDER"
async function fsMarkLeftovers(msg) {
  const L = fsLedger()
  const root = String(msg.root || L.root || "").trim()
  const FP = getFilePicker()
  const doneLow = new Set(Object.keys(L.done).map(k => k.toLowerCase()))
  const worldId = game.world.id.toLowerCase()
  const protectedDir = (d) => {
    const low = d.toLowerCase()
    return !low || low === "worlds" || low === `worlds/${worldId}` || low === root.toLowerCase() || low === "modules" || low === "systems" ||
      low === `${root.toLowerCase()}/_sorter` || low.startsWith(`worlds/${worldId}/data`) || low.startsWith(`worlds/${worldId}/packs`)
  }
  const isMark = (k) => splitPath(k).name.startsWith(FS_MARK)
  const memo = new Map()
  const qualifies = async (dir) => {
    if (memo.has(dir)) return memo.get(dir)
    let ok = false
    try {
      const res = await FP.browse("data", dir, {})
      const files = (res.files || []).map(fsNorm)
      ok = files.every(k => doneLow.has(k.toLowerCase()) || isMark(k)) && files.some(k => doneLow.has(k.toLowerCase()))
      if (ok) for (const d of (res.dirs || []).map(fsNorm)) { if (!(await qualifies(d))) { ok = false; break } }
      if (!files.length && (res.dirs || []).length) {   // only subfolders: qualifies when they all do
        ok = true
        for (const d of (res.dirs || []).map(fsNorm)) { if (!(await qualifies(d))) { ok = false; break } }
      }
      memo.set(dir + "#marked", files.some(isMark))
    } catch { ok = false }
    memo.set(dir, ok)
    return ok
  }
  const candidates = new Set()
  for (const k of Object.keys(L.done)) {
    let d = splitPath(k).dir
    while (d && !protectedDir(d)) { candidates.add(d); d = splitPath(d).dir }
  }
  const ext = fsExts().txt ? "txt" : fsExts().md ? "md" : "webp"
  const body = fsEnc(`Everything in this folder was moved by RealmScreen into "${root}".
Nothing uses these files any more, so this whole folder can be deleted.
`)
  const marked = []
  let i = 0
  for (const d of [...candidates].sort((a, b) => a.length - b.length)) {
    fsProgress("mark", ++i, candidates.size, d)
    if (!(await qualifies(d))) continue
    const parent = splitPath(d).dir
    if (parent && !protectedDir(parent) && (await qualifies(parent))) continue    // the parent gets the note instead
    if (!memo.get(d + "#marked")) { try { await fsUpload(d, `${FS_MARK}.${ext}`, body) } catch { continue } }
    marked.push(d)
  }
  return { marked }
}

function fsStatus() {
  const L = fsLedger()
  return {
    busy: _fsBusy, root: L.root || null, done: Object.keys(L.done).length, kept: Object.keys(L.kept).length,
    toShrink: Object.keys(L.toShrink).length,
    inflight: L.inflight ? { id: L.inflight.id, n: L.inflight.items.length, at: L.inflight.at } : null,
    probe: L.probe || null, lastBatch: L.lastBatch || null,
  }
}

// ── World Map things → scene documents ────────────────────────
// Shared by settlement.push / road.push and map.send (scripts/mapviews.js). `tag` = the flags every
// document gets under MOD (e.g. { settlementId } or { rs: {…} }); `hidden` = GM-only (Drawings hide
// natively; Notes are hidden by mapviews' render rule).

// { nx, ny (0..1 image-normalized), name, tier, population, iconSrc?, iconTint?, color, markerShape?,
//   markerFilled?, style } → [ids]. Marker = a Tile showing the uploaded picture when one was supplied (an
// ink drawing or the place's own icon), else a glyph Drawing. A Tile, not a Map Note: players can't see a
// Note a GM placed without a journal page (Note#isVisible), a Tile has no dark box behind it, and it's one
// light document. A second text Drawing carries the name/tier/population label.
async function createSettlementDocs(scene, msg, tag = {}, hidden = false) {
  const dims = sceneDimensions(scene)
  const x = dims.sceneX + (Number(msg.nx) || 0) * dims.sceneWidth
  const y = dims.sceneY + (Number(msg.ny) || 0) * dims.sceneHeight
  const name = String(msg.name || "Settlement")
  const tier = String(msg.tier || "")
  const population = String(msg.population || "")
  const color = msg.color || "#f5e6c8"
  const subLine = [tier, population].filter(Boolean).join(" · ")
  const flags = Object.keys(tag).length ? { [MOD]: { ...tag } } : undefined

  // Every VISUAL tunable (sizes/gaps/font/color) comes from the app via
  // msg.style, so future style tweaks are an app-side change + rebuild —
  // NOT a bridge release. Defaults here only cover callers that omit it
  // (older app builds, or another script sending this command directly).
  const style = msg.style || {}
  const fontSize = Number(style.fontSize) || 10
  const gap = style.gap != null ? Number(style.gap) : 1
  const charW = style.charWidthFactor != null ? Number(style.charWidthFactor) : 0.58
  const padW = style.labelPadding != null ? Number(style.labelPadding) : 6
  const lineH = style.lineHeight != null ? Number(style.lineHeight) : 12
  const textColor = style.textColor || "#ffffff"
  const markerHalfIcon = style.markerHalfIcon != null ? Number(style.markerHalfIcon) : 20
  const markerHalfEllipse = style.markerHalfEllipse != null ? Number(style.markerHalfEllipse) : 16

  // Newer RealmScreen sends sizes as its map draws them at 1× (style.fitPx = that map's width on screen):
  // scale them by scene width ÷ fitPx, so this scene fitting the screen looks like RealmScreen's map at 1×.
  const fitPx = Number(style.fitPx) > 0 ? Number(style.fitPx) : 0
  const k = fitPx ? dims.sceneWidth / fitPx : 1
  const ids = []
  let markerHalf = markerHalfEllipse
  if (fitPx && Number(style.markerPx) > 0) markerHalf = Number(style.markerPx) * k / 2
  if (msg.iconSrc) {
    if (!fitPx) markerHalf = markerHalfIcon
    // An ink marker comes already coloured (iconTint "#ffffff"); a custom icon is tinted by the place's colour.
    const tiles = await scene.createEmbeddedDocuments("Tile", [{
      x: x - markerHalf, y: y - markerHalf, width: markerHalf * 2, height: markerHalf * 2,
      texture: { src: String(msg.iconSrc), tint: msg.iconTint || color },
      hidden: !!hidden, sort: 100, locked: true,
      flags
    }])
    ids.push(...tiles.map(doc => doc.id))
  } else {
    if (!fitPx) markerHalf = markerHalfEllipse
    // Which glyph to draw — chosen by the app (matches its own tier
    // glyphs: ★ capital / ◆ city / ● town / ○ village) so this stays a
    // dumb executor, not a place that hardcodes tier→shape knowledge.
    const markerShape = msg.markerShape || "circle"
    const markerFilled = msg.markerFilled !== false
    const markerData = tierMarkerData(markerShape, x, y, markerHalf, color, markerFilled)
    markerData.sort = 100   // always render ABOVE pushed roads/rivers (sort -100)
    markerData.hidden = !!hidden
    if (flags) markerData.flags = flags
    const marker = await scene.createEmbeddedDocuments("Drawing", [markerData])
    ids.push(...marker.map(doc => doc.id))
  }
  if (fitPx) {
    // Its name only, placed the way RealmScreen's map places it (MarkerName): from the marker's centre out by
    // its offset, then pushed half its own size the same way, so the near edge of the text meets the offset.
    if (style.showName === false || !msg.name) return ids
    const fs = Math.max(6, Math.round(Number(style.fontPx || 12) * k))
    const text = String(msg.name)
    const W = Math.ceil(measureTextWidth(text, fs, "Signika", 0.62) * 1.15) + fs   // roomy: Foundry wraps text at the box width
    const H = Math.ceil(fs * 1.5)
    const ox = Number(style.nameDx || 0) * k, oy = Number(style.nameDy || 0) * k
    const r = Math.hypot(ox, oy) || 1
    const cx = x + ox + (ox / r) * W / 2, cy = y + oy + (oy / r) * H / 2
    const labelData = buildDrawingData({
      shape: "text", x: cx - W / 2, y: cy - H / 2, width: W, height: H,
      text, fontSize: fs, textColor: "#ffffff", sort: 200, hidden
    })
    const nz = style.nameZoom && Number.isFinite(style.nameZoom.min) && Number.isFinite(style.nameZoom.max) ? { min: style.nameZoom.min, max: style.nameZoom.max } : null
    labelData.flags = { [MOD]: { settlementLabel: true, ...tag,
      // mapviews.js restyles it like the map's names (white, thin dark outline, soft shadow) and hides it outside nameZoom
      labelStyle: { weight: style.bold ? 800 : 600, strokeRatio: 1 / 9, stroke: "rgba(0,0,0,0.72)", shadow: true },
      ...(nz ? { nameZoom: nz } : {}) } }
    const label = await scene.createEmbeddedDocuments("Drawing", [labelData])
    ids.push(...label.map(doc => doc.id))
    return ids
  }
  // (older RealmScreen) ONE single-line label per settlement (name + tier·population combined
  // into one string) — single-line text is the one thing that's rendered
  // predictably through all of this; two separate line-Drawings doubled
  // the flagged rects the collision check has to weigh and made things
  // worse, and a two-line string in ONE Drawing had its own bad multi-line
  // spacing. Small, tight against the marker, and stacked below any
  // already-pushed settlement label it would otherwise overlap (own
  // labels are flagged so we can find them again; older labels predating
  // a flag format aren't checked against).
  const oneLine = subLine ? (name + '  ·  ' + subLine) : name
  const lblW = Math.max(20, Math.ceil(measureTextWidth(oneLine, fontSize, "Signika", charW))) + padW
  const lblH = lineH + 1
  const baseX = x + markerHalf + gap, baseY = y - lblH / 2
  const existingLabels = scene.drawings
    .filter(d => d.getFlag(MOD, "settlementLabel") === true)
    .map(d => ({ x: d.x, y: d.y, width: (d.shape && d.shape.width) || 0, height: (d.shape && d.shape.height) || 0 }))
  const overlaps = (a, b) => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y
  let lx = baseX, ly = baseY
  const step = lblH + 4
  for (let i = 0; i < 20; i++) {
    const cand = { x: baseX, y: baseY + i * step, width: lblW, height: lblH }
    if (!existingLabels.some(e => overlaps(cand, e))) { ly = cand.y; break }
    ly = baseY + i * step   // last-tried position if every slot collides
  }
  const labelData = buildDrawingData({
    shape: "text", x: lx, y: ly, width: lblW, height: lblH,
    text: oneLine, fontSize, textColor, sort: 200, hidden
  })
  labelData.flags = { [MOD]: { settlementLabel: true, ...tag } }
  const label = await scene.createEmbeddedDocuments("Drawing", [labelData])
  ids.push(...label.map(doc => doc.id))
  return ids
}

// { points:[[nx,ny],...] (0..1 image-normalized), color, width, opacity } → [ids]. Converts to padded
// scene-space pixels, then to a Drawing-relative point set (Foundry's shape.points are relative to the
// Drawing's own x/y top-left). No fill — a road is a line, not an area.
async function createRouteDocs(scene, msg, tag = {}, hidden = false) {
  const pts = Array.isArray(msg.points) ? msg.points : []
  if (pts.length < 2) throw new Error("A road needs at least 2 points")
  const dims = sceneDimensions(scene)
  const scenePts = pts.map(p => [
    dims.sceneX + (Number(p[0]) || 0) * dims.sceneWidth,
    dims.sceneY + (Number(p[1]) || 0) * dims.sceneHeight
  ])
  const xs = scenePts.map(p => p[0]), ys = scenePts.map(p => p[1])
  const x0 = Math.min(...xs), y0 = Math.min(...ys)
  const w = Math.max(...xs) - x0, h = Math.max(...ys) - y0
  const rel = scenePts.map(p => [p[0] - x0, p[1] - y0])
  const data = buildDrawingData({
    shape: "freehand", x: x0, y: y0, width: Math.max(1, w), height: Math.max(1, h), points: rel,
    strokeColor: msg.color || "#b0a080", strokeWidth: Number(msg.width) || 2.5,
    strokeAlpha: msg.opacity != null ? Number(msg.opacity) : 1, bezierFactor: 0, hidden,
    sort: -100   // always render BELOW pushed settlement markers/labels (which sort higher)
  })
  if (Object.keys(tag).length) data.flags = { [MOD]: { ...tag } }
  const created = await scene.createEmbeddedDocuments("Drawing", [data])
  return created.map(doc => doc.id)
}

// { parts:[{ points:[[nx,ny]…], closed, holes?:[ring…], fill?:ring }], color, name, label:[nx,ny]|null,
//   fillAlpha } → [ids]. A filled polygon per piece of land, a line per open part, and the name as text.
// Land with holes (lakes, enclaves — pendant-home lib/foundryMapViews.mjs nationPayload): Drawings can't
// have holes, so `fill` is one "keyhole" ring (the coast with each hole joined in by a hairline), filled
// with NO outline so the hairline never shows; the coast and each hole are drawn as outlines on their own.
async function createNationDocs(scene, msg, tag = {}, hidden = false) {
  const dims = sceneDimensions(scene)
  const toScene = p => [dims.sceneX + (Number(p[0]) || 0) * dims.sceneWidth, dims.sceneY + (Number(p[1]) || 0) * dims.sceneHeight]
  const color = msg.color || "#c0606e"
  const fillAlpha = msg.fillAlpha != null ? Number(msg.fillAlpha) : 0.25
  const flags = { [MOD]: { ...tag } }
  const data = []
  // ring: 0..1 points; fill / stroke: on or off for this one drawing
  const shapeOf = (ring, closed, { fill, stroke }) => {
    const pts = (ring || []).map(toScene)
    if (pts.length < (closed ? 3 : 2)) return null
    if (closed) pts.push(pts[0])   // Foundry's polygon isn't closed by itself
    const xs = pts.map(p => p[0]), ys = pts.map(p => p[1])
    const x0 = Math.min(...xs), y0 = Math.min(...ys)
    const d = buildDrawingData({
      shape: closed ? "polygon" : "freehand", x: x0, y: y0,
      width: Math.max(1, Math.max(...xs) - x0), height: Math.max(1, Math.max(...ys) - y0),
      points: pts.map(p => [p[0] - x0, p[1] - y0]),
      strokeColor: color, strokeWidth: stroke ? 3 : 0, strokeAlpha: stroke ? 0.9 : 0,
      fillColor: fill ? color : undefined, fillAlpha: fill ? fillAlpha : 0, hidden,
      sort: fill ? -200 : -190   // under roads and towns; outlines over the fills
    })
    d.flags = flags
    return d
  }
  for (const part of (Array.isArray(msg.parts) ? msg.parts : [])) {
    const closed = part.closed !== false
    const holes = closed && Array.isArray(part.holes) ? part.holes.filter(h => Array.isArray(h) && h.length >= 3) : []
    if (holes.length && Array.isArray(part.fill)) {
      data.push(shapeOf(part.fill, true, { fill: true, stroke: false }))
      data.push(shapeOf(part.points, true, { fill: false, stroke: true }))
      for (const h of holes) data.push(shapeOf(h, true, { fill: false, stroke: true }))
    } else {
      data.push(shapeOf(part.points, closed, { fill: closed, stroke: true }))
    }
  }
  for (let i = data.length - 1; i >= 0; i--) if (!data[i]) data.splice(i, 1)
  const nz = msg.nameZoom && Number.isFinite(msg.nameZoom.min) && Number.isFinite(msg.nameZoom.max) ? { min: msg.nameZoom.min, max: msg.nameZoom.max } : null
  if (Array.isArray(msg.labels) && Number(msg.fitPx) > 0) {
    // Newer RealmScreen: its labels exactly as its map draws them (text, spot, size, colour, weight,
    // italic, letter spacing) in px at 1× on a map fitPx wide — scaled by scene width ÷ fitPx, centred on the spot.
    const k = dims.sceneWidth / Number(msg.fitPx)
    for (const l of msg.labels) {
      if (!l?.text || !Array.isArray(l.at)) continue
      const [lx, ly] = toScene(l.at)
      const fs = Math.max(6, Math.round(Number(l.fontPx || 13) * k))
      const ls = Number(l.letterSpacing || 0) * k
      const text = String(l.text)
      const W = Math.ceil(measureTextWidth(text, fs, "Signika", 0.62) * 1.2 + ls * text.length) + fs
      const H = Math.ceil(fs * 1.5)
      const t = buildDrawingData({
        shape: "text", x: lx - W / 2, y: ly - H / 2, width: W, height: H,
        text, fontSize: fs, textColor: l.color || "#ffffff", sort: -150, hidden
      })
      t.flags = { [MOD]: { ...flags[MOD],
        labelStyle: { weight: l.weight ?? 700, italic: !!l.italic, letterSpacing: ls, strokeRatio: 0.27, stroke: "rgba(0,0,0,0.7)", shadow: false },
        ...(nz ? { nameZoom: nz } : {}) } }
      data.push(t)
    }
  } else if (msg.name && Array.isArray(msg.label)) {
    const [lx, ly] = toScene(msg.label)
    const fontSize = Math.max(18, Math.round(dims.sceneWidth / 90))
    const text = String(msg.name).toUpperCase()
    const w = Math.ceil(measureTextWidth(text, fontSize, "Signika", 0.62)) + 12
    const t = buildDrawingData({
      shape: "text", x: lx - w / 2, y: ly - fontSize / 2, width: w, height: fontSize + 4,
      text, fontSize, textColor: "#2a211c", textAlpha: 0.7, sort: -150, hidden
    })
    // The zooms it shows at on RealmScreen's map (mapviews.js hides it outside them as Foundry zooms).
    t.flags = nz ? { [MOD]: { ...flags[MOD], nameZoom: nz } } : flags
    data.push(t)
  }
  if (!data.length) throw new Error("This nation has no border to send")
  const created = await scene.createEmbeddedDocuments("Drawing", data)
  return created.map(doc => doc.id)
}

setMapBuilders({ settlement: createSettlementDocs, route: createRouteDocs, nation: createNationDocs })

// ──────────────────────────────────────────────────────────────
// Inbound command handler
// ──────────────────────────────────────────────────────────────

async function handleCommand(msg) {
  switch (msg.type) {

    case "ping":
      return bridge.reply(msg.reqId, { type: "pong" })

    case "state.request":
      return bridge.reply(msg.reqId, { type: "state", state: snapshotState() })

    case "actor.list":
      return bridge.reply(msg.reqId, {
        type: "actor.list",
        actors: game.actors.map(serializeActorLight)
      })

    // The world's user accounts, so RealmScreen's Players page can say which one is whose.
    case "user.list":
      return bridge.reply(msg.reqId, {
        type: "user.list",
        users: game.users.map(u => ({
          id: u.id, name: u.name, isGM: !!u.isGM, active: !!u.active,
          color: u.color?.css || (u.color != null ? String(u.color) : null),
          characterId: u.character?.id || null, characterName: u.character?.name || null,
        })),
      })

    case "actor.get": {
      const a = game.actors.get(msg.id)
      if (!a) throw new Error("Actor not found: " + msg.id)
      return bridge.reply(msg.reqId, { type: "actor", actor: serializeActorFull(a) })
    }

    case "actor.update": {
      const a = game.actors.get(msg.id)
      if (!a) throw new Error("Actor not found: " + msg.id)
      await a.update(msg.changes || {})
      return bridge.reply(msg.reqId, { type: "actor", actor: serializeActorFull(a) })
    }

    case "item.create": {
      const a = game.actors.get(msg.actorId)
      if (!a) throw new Error("Actor not found: " + msg.actorId)
      const created = await a.createEmbeddedDocuments("Item", Array.isArray(msg.items) ? msg.items : [msg.item])
      return bridge.reply(msg.reqId, { type: "item.created", items: created.map(serializeItem) })
    }

    case "item.update": {
      const a = game.actors.get(msg.actorId)
      if (!a) throw new Error("Actor not found: " + msg.actorId)
      const item = a.items.get(msg.itemId)
      if (!item) throw new Error("Item not found: " + msg.itemId)
      await item.update(msg.changes || {})
      return bridge.reply(msg.reqId, { type: "item.updated", item: serializeItem(item) })
    }

    case "item.delete": {
      const a = game.actors.get(msg.actorId)
      if (!a) throw new Error("Actor not found: " + msg.actorId)
      await a.deleteEmbeddedDocuments("Item", [msg.itemId])
      return bridge.reply(msg.reqId, { type: "item.deleted", actorId: msg.actorId, itemId: msg.itemId })
    }

    case "chat.send": {
      const data = {
        content:  String(msg.content ?? ""),
        speaker:  msg.speaker || ChatMessage.getSpeaker(),
        whisper:  msg.whisper || [],
        flavor:   msg.flavor || ""
      }
      if (msg.rollMode) data.rollMode = msg.rollMode
      const m = await ChatMessage.create(data)
      return bridge.reply(msg.reqId, { type: "chat.sent", id: m.id })
    }

    case "roll.formula": {
      const r = new Roll(String(msg.formula || "1d20"), msg.data || {})
      await r.evaluate()   // sync-eval (the `async` option) was removed; evaluate() is async
      if (msg.toChat !== false) {
        const speaker = msg.speaker || (msg.actorId ? ChatMessage.getSpeaker({ actor: game.actors.get(msg.actorId) }) : ChatMessage.getSpeaker())
        await r.toMessage({ flavor: msg.flavor || "", speaker, rollMode: msg.rollMode })
      }
      return bridge.reply(msg.reqId, {
        type: "roll.result",
        formula: r.formula,
        total: r.total,
        dice: r.dice.map(d => ({ faces: d.faces, results: d.results.map(x => ({ result: x.result, active: x.active })) })),
        result: r.result
      })
    }

    case "chat.history": {
      const n = Math.min(Number(msg.limit) || 50, 500)
      return bridge.reply(msg.reqId, {
        type: "chat.history",
        messages: game.messages.contents.slice(-n).map(serializeChat)
      })
    }

    // ── File uploads (chunked) ────────────────────────────────
    // upload.begin → server allocates a buffer keyed by uploadId
    // upload.chunk → appends base64 chunks
    // upload.end   → assembles, calls FilePicker.upload(), replies done
    case "upload.begin": {
      uploadBegin(msg)
      return bridge.reply(msg.reqId, { type: "upload.ready", uploadId: msg.uploadId })
    }
    case "upload.chunk": {
      uploadChunk(msg)
      // Acknowledge, so a caller that awaits the chunk (cmd) doesn't sit out
      // its whole timeout; fire-and-forget callers send no reqId and get nothing.
      return bridge.reply(msg.reqId, { type: "upload.chunk.ok", uploadId: msg.uploadId, seq: msg.seq })
    }
    case "upload.end": {
      const out = await uploadEnd(msg)
      return bridge.reply(msg.reqId, { type: "upload.done", uploadId: msg.uploadId, path: out.path, deduped: !!out.deduped })
    }

    // ── Create actor ──────────────────────────────────────────
    case "actor.create": {
      const data = {
        name: String(msg.name || "New Actor"),
        // `msg.type` is the COMMAND ("actor.create") — a payload `type` overwrites it in
        // the relay envelope — so the actor's own type travels as `actorType`.
        type: String(msg.actorType || "character")
      }
      if (msg.img) data.img = msg.img
      if (msg.tokenImg) {
        data.prototypeToken = { texture: { src: msg.tokenImg } }
      }
      if (msg.system) data.system = msg.system
      const actor = await Actor.create(data)
      return bridge.reply(msg.reqId, { type: "actor.created", actor: serializeActorFull(actor) })
    }

    // ── Compendium browsing ───────────────────────────────────
    // List every Item-bearing pack so the COA picker can scope searches.
    case "compendium.list": {
      const packs = []
      for (const p of game.packs) {
        if (p.documentName !== "Item") continue
        packs.push({
          id:     p.metadata.id || p.collection,
          label:  p.metadata.label || p.title,
          system: p.metadata.system || null,
          itemCount: p.index?.size ?? 0
        })
      }
      return bridge.reply(msg.reqId, { type: "compendium.list", packs })
    }

    // Search Item compendiums. `query` is matched case-insensitively
    // against name; optional `type` filters by item type (weapon, spell,
    // tool, etc); optional `packId` scopes to one pack.
    case "compendium.search": {
      const q     = String(msg.query || "").toLowerCase().trim()
      const limit = Math.min(Number(msg.limit) || 60, 250)
      const filterPack = msg.packId   ? String(msg.packId)   : null
      const filterType = msg.itemType ? String(msg.itemType) : null
      const results = []
      let packsTotal    = 0
      let packsSearched = 0
      let entriesScanned = 0
      for (const p of game.packs) {
        if (p.documentName !== "Item") continue
        packsTotal++
        if (filterPack && (p.metadata.id || p.collection) !== filterPack) continue
        // Some packs lazy-load their index — make sure it's populated
        // before iterating, otherwise we'd silently skip them.
        let index = p.index
        if (!index || index.size === 0) {
          try { index = await p.getIndex() }
          catch (e) {
            console.warn("[pendant-bridge] getIndex failed for", p.metadata.id, e)
            continue
          }
        }
        packsSearched++
        for (const entry of index) {
          entriesScanned++
          if (filterType && entry.type !== filterType) continue
          if (q && !(entry.name || "").toLowerCase().includes(q)) continue
          results.push({
            packId: p.metadata.id || p.collection,
            packLabel: p.metadata.label || p.title,
            itemId: entry._id,
            name:   entry.name,
            type:   entry.type,
            img:    resolveImg(entry.img)
          })
          if (results.length >= limit) break
        }
        if (results.length >= limit) break
      }
      return bridge.reply(msg.reqId, {
        type: "compendium.results",
        results,
        meta: { packsTotal, packsSearched, entriesScanned, query: q, filterType, filterPack }
      })
    }

    // Search Actor compendiums (monsters/NPCs) by name. Returns CR + creature
    // type from the index so a picker can show them without loading actors.
    case "compendium.actor-search": {
      const q = String(msg.query || "").toLowerCase().trim()
      const limit = Math.min(Number(msg.limit) || 40, 200)
      const results = []
      for (const p of game.packs) {
        if (p.documentName !== "Actor") continue
        let index
        try { index = await p.getIndex({ fields: ["system.details.cr", "system.details.type", "system.traits.size"] }) }
        catch (e) { console.warn("[pendant-bridge] getIndex failed for", p.metadata.id, e); continue }
        for (const entry of index) {
          if (entry.type !== "npc") continue
          if (q && !(entry.name || "").toLowerCase().includes(q)) continue
          const t = entry.system?.details?.type
          results.push({
            packId: p.metadata.id || p.collection,
            packLabel: p.metadata.label || p.title,
            actorId: entry._id,
            name: entry.name,
            img: resolveImg(entry.img),
            cr: entry.system?.details?.cr ?? null,
            creatureType: (typeof t === "object" ? (t?.value === "custom" ? t?.custom : t?.value) : t) || null,
            size: entry.system?.traits?.size || null
          })
          if (results.length >= limit) break
        }
        if (results.length >= limit) break
      }
      results.sort((a, b) => (a.name || "").localeCompare(b.name || ""))
      return bridge.reply(msg.reqId, { type: "compendium.actor-results", results })
    }

    // One compendium actor as plain SOURCE data (system + embedded items,
    // activities included) — for importing into RealmScreen, nothing derived.
    case "compendium.actor-get": {
      const pack = game.packs.get(msg.packId)
      if (!pack) throw new Error("Pack not found: " + msg.packId)
      const actor = await pack.getDocument(msg.actorId)
      if (!actor) throw new Error("Actor not found in pack: " + msg.actorId)
      const src = actor.toObject()
      return bridge.reply(msg.reqId, {
        type: "compendium.actor",
        actor: {
          name: src.name,
          type: src.type,
          img: resolveImg(src.img),
          tokenImg: resolveImg(src.prototypeToken?.texture?.src || src.img),
          system: src.system,
          items: (src.items || []).map(i => ({ name: i.name, type: i.type, img: resolveImg(i.img), system: i.system })),
          systemVersion: game.system?.version || null
        }
      })
    }

    // Pull an item from a compendium and add a copy to the actor.
    case "compendium.add-to-actor": {
      const pack = game.packs.get(msg.packId)
      if (!pack) throw new Error("Pack not found: " + msg.packId)
      const item = await pack.getDocument(msg.itemId)
      if (!item) throw new Error("Item not found in pack: " + msg.itemId)
      const actor = game.actors.get(msg.actorId)
      if (!actor) throw new Error("Actor not found: " + msg.actorId)
      const data = item.toObject()
      delete data._id   // let Foundry generate a fresh id for the copy
      const created = await actor.createEmbeddedDocuments("Item", [data])
      return bridge.reply(msg.reqId, {
        type: "item.created", items: created.map(serializeItem)
      })
    }

    // ── Create scene from an uploaded image ───────────────────
    case "scene.create": {
      const scene = await Scene.create(buildSceneData(msg, true))
      // Foundry skips (doesn't throw on) data that fails validation — the reason
      // is only in the GM's console / notification.
      if (!scene) throw new Error("Foundry rejected the new scene's data (see the Foundry console for which field)")
      await finishSceneImage(scene, msg, true)
      if (msg.fitView != null) await scene.setFlag(MOD, "fitView", !!msg.fitView)
      return bridge.reply(msg.reqId, {
        type: "scene.created",
        id: scene.id, name: scene.name, dimensions: sceneDimensions(scene)
      })
    }

    // ── List scenes (so the editor can target an existing map) ─
    // Returns each scene's dimensions including the sceneX/sceneY
    // offset of the background inside the padded canvas, which the
    // editor needs to map its image-space coords → scene-space.
    case "scene.list": {
      const scenes = game.scenes.map(s => ({
        id: s.id,
        name: s.name,
        active: !!s.active,
        thumb: resolveImg(s.thumb || sceneBg(s)),
        background: resolveImg(sceneBg(s)),
        dimensions: sceneDimensions(s)
      }))
      return bridge.reply(msg.reqId, { type: "scene.list", scenes })
    }

    // ── The live/active scene + its tokens (COA Scene View seed) ─
    // Live token moves arrive afterward via the updateToken hook; this is the
    // initial snapshot the mirror draws on connect.
    case "scene.active": {
      const scene = game.scenes.active
      return bridge.reply(msg.reqId, {
        type: "scene.active",
        scene: serializeSceneMeta(scene),
        tokens: scene ? scene.tokens.map(serializeToken) : []
      })
    }

    // ── World-map grid overlay: store a flattened grid as a scene flag and
    // draw it on the canvas (toggled by the GM, optionally shared to players).
    // overlay = { levels[], scale, mapId, versionId, imagePath } | null (clear).
    // {set?:{grid|borders|roads:bool}, click?:"grid"|…} → what the eye's Views switches see here (debug).
    // `click` opens the eye's column and clicks that switch the way a person would.
    case "views.probe": {
      const out = { before: views.probe() }
      if (msg.set) for (const [k, v] of Object.entries(msg.set)) await views.set(k, !!v)
      if (msg.click) out.click = await views.click(String(msg.click))
      await new Promise(r => setTimeout(r, 300))
      const scene = canvas?.scene
      out.after = views.probe()
      out.overlay = {
        scene: scene?.id ?? null, payload: !!ovlGetPayload(scene), shared: ovlShared(scene),
        visible: scene ? ovlVisible(scene) : null, layer: !!ovlState.layer, destroyed: !!ovlState.layer?.destroyed,
        children: ovlState.layer?.children?.length ?? null, parent: ovlState.layer?.parent?.name ?? ovlState.layer?.parent?.constructor?.name ?? null,
      }
      return bridge.reply(msg.reqId, { type: "views.probe", ok: true, ...out })
    }

    case "overlay.set": {
      if (!game.user?.isGM) throw new Error("Only the GM can set the grid overlay")
      const scene = msg.sceneId ? game.scenes.get(msg.sceneId) : game.scenes.active
      if (!scene) throw new Error("Scene not found: " + (msg.sceneId || "(no active scene)"))
      const overlay = msg.overlay || null
      if (overlay && Array.isArray(overlay.levels)) {
        await scene.setFlag(MOD, "overlay", overlay)
      } else {
        await scene.unsetFlag(MOD, "overlay")
        await scene.unsetFlag(MOD, "overlayShared")
      }
      if (scene.active) { ovlScheduleDraw(); ovlUpdateToggle() }
      return bridge.reply(msg.reqId, { type: "overlay.stored", sceneId: scene.id, cleared: !overlay })
    }

    // ── Place image tiles on a scene ──────────────────────────
    // Accepts a batch: { sceneId, tiles: [{ src, x, y, width, height,
    // rotation?, alpha?, hidden? }] }. Coords are in SCENE space
    // (top-left of the padded canvas = 0,0). The editor converts
    // image-space → scene space using the offset from scene.list.
    // Falls back to the active scene if no sceneId is given.
    case "tile.create": {
      const scene = msg.sceneId ? game.scenes.get(msg.sceneId) : game.scenes.active
      if (!scene) throw new Error("Scene not found: " + (msg.sceneId || "(no active scene)"))
      const tilesIn = Array.isArray(msg.tiles) ? msg.tiles : [msg]
      const data = tilesIn.map(t => {
        const d = {
          // v11+ tiles use texture.src; older `img` is gone (min compat 11).
          texture: { src: String(t.src || "") },
          x:      Number(t.x) || 0,
          y:      Number(t.y) || 0,
          width:  Number(t.width)  || 100,
          height: Number(t.height) || 100,
          rotation: Number(t.rotation) || 0,
          hidden: !!t.hidden
        }
        // Flip via the texture mirror (negative scale); default 1.
        if (t.scaleX != null) d.texture.scaleX = Number(t.scaleX)
        if (t.scaleY != null) d.texture.scaleY = Number(t.scaleY)
        if (t.tint) d.texture.tint = String(t.tint)
        if (t.alpha != null) d.alpha = Number(t.alpha)
        return d
      })
      const created = await scene.createEmbeddedDocuments("Tile", data)
      return bridge.reply(msg.reqId, {
        type: "tile.created",
        sceneId: scene.id,
        ids: created.map(doc => doc.id)
      })
    }

    // ── Place native Drawings (shapes + text) on a scene ──────
    // Accepts a batch: { sceneId, drawings: [{ shape, x, y, width,
    // height, rotation?, strokeColor?, strokeWidth?, fillColor?,
    // fillAlpha?, text?, fontSize?, textColor? }] }. `shape` is one of
    // "rectangle" | "ellipse" | "polygon" | "text". Coords are SCENE
    // space (same offset convention as tiles). These become real,
    // re-editable Foundry Drawing documents.
    case "drawing.create": {
      const scene = msg.sceneId ? game.scenes.get(msg.sceneId) : game.scenes.active
      if (!scene) throw new Error("Scene not found: " + (msg.sceneId || "(no active scene)"))
      const inArr = Array.isArray(msg.drawings) ? msg.drawings : [msg]
      const data = inArr.map(d => buildDrawingData(d))
      const created = await scene.createEmbeddedDocuments("Drawing", data)
      return bridge.reply(msg.reqId, {
        type: "drawing.created",
        sceneId: scene.id,
        ids: created.map(doc => doc.id)
      })
    }

    // ── Push ONE World Map road onto a scene as an open FREEHAND path
    // ────────────────────────────────────────────────────────────────────
    // { sceneId, points:[[nx,ny],...] (0..1 image-normalized), name, color,
    //   width, opacity }. Converts to padded scene-space pixels, then to a
    // Drawing-relative point set (Foundry's shape.points are relative to the
    // Drawing's own x/y top-left). No fill — a road is a line, not an area.
    case "road.push": {
      const scene = msg.sceneId ? game.scenes.get(msg.sceneId) : game.scenes.active
      if (!scene) throw new Error("Scene not found: " + (msg.sceneId || "(no active scene)"))
      const routeId = msg.routeId != null ? String(msg.routeId) : null
      // Same replace-on-repush as settlement.push — without this, every test
      // push left a stale duplicate underneath the new one (which is very
      // likely why the sort/z-order fix looked like it "didn't work": you
      // were seeing an OLD un-sorted copy, not just the fresh sorted one).
      if (routeId) {
        const stale = scene.drawings.filter(d => d.getFlag(MOD, "routeId") === routeId).map(d => d.id)
        if (stale.length) await scene.deleteEmbeddedDocuments("Drawing", stale)
      }
      const ids = await createRouteDocs(scene, msg, routeId ? { routeId } : {})
      return bridge.reply(msg.reqId, { type: "road.pushed", sceneId: scene.id, ids })
    }

    // ── Read existing tiles + drawings on a scene ─────────────
    // Lets the editor LOAD a scene's current objects so they can be
    // moved / edited / deleted (not just created). Coords are scene
    // space; the editor subtracts (sceneX, sceneY) to get image space.
    case "scene.objects": {
      const scene = msg.sceneId ? game.scenes.get(msg.sceneId) : game.scenes.active
      if (!scene) throw new Error("Scene not found: " + (msg.sceneId || "(no active scene)"))
      const tiles = scene.tiles.map(t => ({
        id: t.id,
        src: resolveImg((t.texture && t.texture.src) || t.img || ""),
        x: t.x, y: t.y, width: t.width, height: t.height,
        rotation: t.rotation || 0, hidden: !!t.hidden,
        alpha: t.alpha != null ? t.alpha : 1
      }))
      const drawings = scene.drawings.map(d => ({
        id: d.id,
        shapeType: (d.shape && d.shape.type) || "r",   // r | e | p
        x: d.x, y: d.y,
        width:  (d.shape && d.shape.width)  || 0,
        height: (d.shape && d.shape.height) || 0,
        points: (d.shape && d.shape.points) || [],
        rotation: d.rotation || 0,
        strokeColor: d.strokeColor, strokeWidth: d.strokeWidth, strokeAlpha: d.strokeAlpha,
        fillType: d.fillType, fillColor: d.fillColor, fillAlpha: d.fillAlpha,
        text: d.text || "", fontSize: d.fontSize, fontFamily: d.fontFamily, textColor: d.textColor
      }))
      const tokens = scene.tokens.map(t => ({
        id: t.id,
        name: t.name || "",
        src: resolveImg((t.texture && t.texture.src) || t.img || ""),
        x: t.x, y: t.y, width: t.width, height: t.height,
        rotation: t.rotation || 0, hidden: !!t.hidden,
        actorId: t.actorId || null
      }))
      const walls = scene.walls.map(w => ({
        id: w.id,
        c: Array.isArray(w.c) ? w.c.slice() : [w.c?.[0], w.c?.[1], w.c?.[2], w.c?.[3]],
        door: w.door || 0,
        move: w.move,
        // v12 uses `sight`, v11 used `sense` — report whichever exists.
        sight: (w.sight != null ? w.sight : w.sense),
        sound: w.sound, light: w.light
      }))
      const lights = scene.lights.map(l => ({
        id: l.id,
        x: l.x, y: l.y, hidden: !!l.hidden,
        dim: (l.config && l.config.dim) || 0,
        bright: (l.config && l.config.bright) || 0,
        color: (l.config && l.config.color) || null,
        alpha: (l.config && l.config.alpha) != null ? l.config.alpha : null,
        animationType: (l.config && l.config.animation && l.config.animation.type) || null
      }))
      const notes = scene.notes.map(n => ({
        id: n.id,
        x: n.x, y: n.y,
        text: n.text || "",
        fontSize: n.fontSize || 32
      }))
      return bridge.reply(msg.reqId, { type: "scene.objects", sceneId: scene.id, tiles, drawings, tokens, walls, lights, notes })
    }

    // ── Update / delete existing tiles ────────────────────────
    case "tile.update": {
      const scene = game.scenes.get(msg.sceneId)
      if (!scene) throw new Error("Scene not found: " + msg.sceneId)
      const updates = (Array.isArray(msg.updates) ? msg.updates : [msg]).map(u => {
        const o = { _id: u.id }
        if (u.x != null) o.x = Number(u.x)
        if (u.y != null) o.y = Number(u.y)
        if (u.width  != null) o.width  = Number(u.width)
        if (u.height != null) o.height = Number(u.height)
        if (u.rotation != null) o.rotation = Number(u.rotation)
        if (u.src != null) o.texture = { src: u.src }
        if (u.hidden != null) o.hidden = !!u.hidden
        if (u.alpha != null) o.alpha = Number(u.alpha)
        return o
      })
      const upd = await scene.updateEmbeddedDocuments("Tile", updates)
      return bridge.reply(msg.reqId, { type: "tile.updated", sceneId: scene.id, ids: upd.map(d => d.id) })
    }
    case "tile.delete": {
      const scene = game.scenes.get(msg.sceneId)
      if (!scene) throw new Error("Scene not found: " + msg.sceneId)
      const ids = Array.isArray(msg.ids) ? msg.ids : [msg.id]
      await scene.deleteEmbeddedDocuments("Tile", ids)
      return bridge.reply(msg.reqId, { type: "tile.deleted", sceneId: scene.id, ids })
    }

    // ── Update / delete existing drawings ─────────────────────
    case "drawing.update": {
      const scene = game.scenes.get(msg.sceneId)
      if (!scene) throw new Error("Scene not found: " + msg.sceneId)
      const updates = (Array.isArray(msg.updates) ? msg.updates : [msg]).map(u => {
        const o = { _id: u.id }
        if (u.x != null) o.x = Number(u.x)
        if (u.y != null) o.y = Number(u.y)
        if (u.width != null || u.height != null || u.shapeType != null) {
          o.shape = {}
          if (u.width  != null) o.shape.width  = Number(u.width)
          if (u.height != null) o.shape.height = Number(u.height)
          if (u.shapeType != null) o.shape.type = u.shapeType === "ellipse" ? "e" : u.shapeType === "polygon" ? "p" : "r"
        }
        if (u.rotation != null) o.rotation = Number(u.rotation)
        if (u.strokeColor != null) o.strokeColor = u.strokeColor
        if (u.strokeWidth != null) o.strokeWidth = Number(u.strokeWidth)
        if (u.fillColor != null) { o.fillColor = u.fillColor; o.fillType = 1 }
        if (u.fillType  != null) o.fillType = Number(u.fillType)
        if (u.fillAlpha != null) o.fillAlpha = Number(u.fillAlpha)
        if (u.text != null) o.text = String(u.text)
        if (u.fontSize != null) o.fontSize = Number(u.fontSize)
        if (u.textColor != null) o.textColor = u.textColor
        return o
      })
      const upd = await scene.updateEmbeddedDocuments("Drawing", updates)
      return bridge.reply(msg.reqId, { type: "drawing.updated", sceneId: scene.id, ids: upd.map(d => d.id) })
    }
    case "drawing.delete": {
      const scene = game.scenes.get(msg.sceneId)
      if (!scene) throw new Error("Scene not found: " + msg.sceneId)
      const ids = Array.isArray(msg.ids) ? msg.ids : [msg.id]
      await scene.deleteEmbeddedDocuments("Drawing", ids)
      return bridge.reply(msg.reqId, { type: "drawing.deleted", sceneId: scene.id, ids })
    }

    // ── Place tokens ──────────────────────────────────────────
    // width/height are in GRID UNITS (1 = one square). x/y are pixels
    // (top-left). Optionally bound to an actor via actorId.
    case "token.create": {
      const scene = msg.sceneId ? game.scenes.get(msg.sceneId) : game.scenes.active
      if (!scene) throw new Error("Scene not found: " + (msg.sceneId || "(no active scene)"))
      const arr = Array.isArray(msg.tokens) ? msg.tokens : [msg]
      const data = arr.map(t => {
        const d = {
          name: String(t.name || "Token"),
          x: Number(t.x) || 0, y: Number(t.y) || 0,
          width: Number(t.width) || 1, height: Number(t.height) || 1,
          rotation: Number(t.rotation) || 0, hidden: !!t.hidden
        }
        // If bound to an actor, prefer the actor's real prototype-token data
        // (texture + name) unless the client explicitly supplied a src.
        if (t.actorId) {
          const a = game.actors.get(t.actorId)
          d.actorId = t.actorId
          d.actorLink = t.actorLink != null ? !!t.actorLink : (a ? a.type === "character" : false)
          const ptSrc = a && a.prototypeToken && a.prototypeToken.texture && a.prototypeToken.texture.src
          const src = t.src || ptSrc || (a && a.img) || ""
          if (src) d.texture = { src: String(src) }
          if (!t.name && a) d.name = a.name
        } else {
          d.texture = { src: String(t.src || "") }
        }
        return d
      })
      const created = await scene.createEmbeddedDocuments("Token", data)
      return bridge.reply(msg.reqId, { type: "token.created", sceneId: scene.id, ids: created.map(doc => doc.id) })
    }

    // ── Place walls ───────────────────────────────────────────
    // Each wall is a segment: c = [x0, y0, x1, y1] in scene pixels.
    // wallType: "wall" (default) | "door" | "secret" | "window".
    //   door   → swinging door (door=1, closed)
    //   secret → secret door  (door=2, closed)
    //   window → blocks movement + sound, but light + sight pass through
    case "wall.create": {
      const scene = msg.sceneId ? game.scenes.get(msg.sceneId) : game.scenes.active
      if (!scene) throw new Error("Scene not found: " + (msg.sceneId || "(no active scene)"))
      const arr = Array.isArray(msg.walls) ? msg.walls : [msg]
      const data = arr.map(w => buildWallData(w))
      const created = await scene.createEmbeddedDocuments("Wall", data)
      return bridge.reply(msg.reqId, { type: "wall.created", sceneId: scene.id, ids: created.map(doc => doc.id) })
    }

    // ── Place ambient lights ──────────────────────────────────
    // dim/bright are in scene DISTANCE units (e.g. feet). x/y pixels.
    case "light.create": {
      const scene = msg.sceneId ? game.scenes.get(msg.sceneId) : game.scenes.active
      if (!scene) throw new Error("Scene not found: " + (msg.sceneId || "(no active scene)"))
      const arr = Array.isArray(msg.lights) ? msg.lights : [msg]
      const data = arr.map(l => buildLightData(l))
      const created = await scene.createEmbeddedDocuments("AmbientLight", data)
      return bridge.reply(msg.reqId, { type: "light.created", sceneId: scene.id, ids: created.map(doc => doc.id) })
    }

    // ── Place map notes (text pins) ───────────────────────────
    case "note.create": {
      const scene = msg.sceneId ? game.scenes.get(msg.sceneId) : game.scenes.active
      if (!scene) throw new Error("Scene not found: " + (msg.sceneId || "(no active scene)"))
      const arr = Array.isArray(msg.notes) ? msg.notes : [msg]
      const data = arr.map(n => ({
        x: Number(n.x) || 0, y: Number(n.y) || 0,
        text: String(n.text || "Note"),
        fontSize: Number(n.fontSize) || 32,
        textAnchor: 1
      }))
      const created = await scene.createEmbeddedDocuments("Note", data)
      return bridge.reply(msg.reqId, { type: "note.created", sceneId: scene.id, ids: created.map(doc => doc.id) })
    }

    // ── Push ONE World Map settlement onto a scene (COA World Map "Send to
    // Foundry") ────────────────────────────────────────────────────────────
    // { sceneId, nx, ny (0..1 image-normalized), name, tier, population,
    //   iconSrc: string|null (already uploaded via upload.begin/chunk/end),
    //   color }. Marker = a Note with the uploaded icon when one was supplied,
    // else a small filled circle (Drawing ellipse) tinted by color — no
    // dependency on Foundry's bundled default-icon set. A second, ALWAYS-
    // VISIBLE text Drawing carries the name/tier/population label (Note hover
    // labels are permission/hover-gated; this guarantees it's readable on the
    // canvas without hovering).
    case "settlement.push": {
      const scene = msg.sceneId ? game.scenes.get(msg.sceneId) : game.scenes.active
      if (!scene) throw new Error("Scene not found: " + (msg.sceneId || "(no active scene)"))
      const settlementId = msg.settlementId != null ? String(msg.settlementId) : null
      // Re-pushing the SAME settlement must REPLACE its previous marker+label,
      // not stack a new copy on top of the old one (that's what was causing
      // the marker/label to appear overlapping — old + new pushes piling up).
      if (settlementId) {
        const staleNotes = scene.notes.filter(n => n.getFlag(MOD, "settlementId") === settlementId).map(n => n.id)
        const staleDrawings = scene.drawings.filter(d => d.getFlag(MOD, "settlementId") === settlementId).map(d => d.id)
        if (staleNotes.length) await scene.deleteEmbeddedDocuments("Note", staleNotes)
        if (staleDrawings.length) await scene.deleteEmbeddedDocuments("Drawing", staleDrawings)
      }
      const ids = await createSettlementDocs(scene, msg, settlementId ? { settlementId } : {})
      return bridge.reply(msg.reqId, { type: "settlement.pushed", sceneId: scene.id, ids })
    }

    // ── Update / delete existing tokens ───────────────────────
    case "token.update": {
      const scene = game.scenes.get(msg.sceneId)
      if (!scene) throw new Error("Scene not found: " + msg.sceneId)
      const updates = (Array.isArray(msg.updates) ? msg.updates : [msg]).map(u => {
        const o = { _id: u.id }
        if (u.x != null) o.x = Number(u.x)
        if (u.y != null) o.y = Number(u.y)
        if (u.width  != null) o.width  = Number(u.width)
        if (u.height != null) o.height = Number(u.height)
        if (u.rotation != null) o.rotation = Number(u.rotation)
        if (u.src != null) o.texture = { src: u.src }
        if (u.name != null) o.name = String(u.name)
        if (u.hidden != null) o.hidden = !!u.hidden
        return o
      })
      // Apply INSTANTLY (no slide animation). The COA Scene View places the token
      // at its destination the moment you drop it; if Foundry then animated the
      // token sliding over ~1s, the two views would disagree on where the token is
      // for the whole slide. Teleporting keeps the app and Foundry in lock-step.
      // `animate:false` (v11) and `animation.duration:0` (v12) both disable it.
      const upd = await scene.updateEmbeddedDocuments("Token", updates, { animate: false, animation: { duration: 0 } })
      return bridge.reply(msg.reqId, { type: "token.updated", sceneId: scene.id, ids: upd.map(d => d.id) })
    }
    case "token.delete": {
      const scene = game.scenes.get(msg.sceneId)
      if (!scene) throw new Error("Scene not found: " + msg.sceneId)
      const ids = Array.isArray(msg.ids) ? msg.ids : [msg.id]
      await scene.deleteEmbeddedDocuments("Token", ids)
      return bridge.reply(msg.reqId, { type: "token.deleted", sceneId: scene.id, ids })
    }

    // ── Update / delete existing walls ────────────────────────
    case "wall.update": {
      const scene = game.scenes.get(msg.sceneId)
      if (!scene) throw new Error("Scene not found: " + msg.sceneId)
      const updates = (Array.isArray(msg.updates) ? msg.updates : [msg]).map(u => {
        // If a wallType is given, rebuild block flags from it.
        if (u.wallType) { const d = buildWallData(u); d._id = u.id; if (u.c == null) delete d.c; return d }
        const o = { _id: u.id }
        if (u.c != null) o.c = u.c.map(Number)
        if (u.door != null) o.door = Number(u.door)
        if (u.move != null) o.move = Number(u.move)
        if (u.sight != null) { o.sight = Number(u.sight); o.sense = Number(u.sight) }
        else if (u.sense != null) { o.sight = Number(u.sense); o.sense = Number(u.sense) }
        if (u.sound != null) o.sound = Number(u.sound)
        if (u.light != null) o.light = Number(u.light)
        return o
      })
      const upd = await scene.updateEmbeddedDocuments("Wall", updates)
      return bridge.reply(msg.reqId, { type: "wall.updated", sceneId: scene.id, ids: upd.map(d => d.id) })
    }
    case "wall.delete": {
      const scene = game.scenes.get(msg.sceneId)
      if (!scene) throw new Error("Scene not found: " + msg.sceneId)
      const ids = Array.isArray(msg.ids) ? msg.ids : [msg.id]
      await scene.deleteEmbeddedDocuments("Wall", ids)
      return bridge.reply(msg.reqId, { type: "wall.deleted", sceneId: scene.id, ids })
    }

    // ── Update / delete existing lights ───────────────────────
    case "light.update": {
      const scene = game.scenes.get(msg.sceneId)
      if (!scene) throw new Error("Scene not found: " + msg.sceneId)
      const updates = (Array.isArray(msg.updates) ? msg.updates : [msg]).map(u => {
        const o = { _id: u.id }
        if (u.x != null) o.x = Number(u.x)
        if (u.y != null) o.y = Number(u.y)
        if (u.hidden != null) o.hidden = !!u.hidden
        if (u.dim != null || u.bright != null || u.color != null || u.alpha != null || u.animationType != null) {
          o.config = {}
          if (u.dim != null) o.config.dim = Number(u.dim)
          if (u.bright != null) o.config.bright = Number(u.bright)
          if (u.color != null) o.config.color = u.color
          if (u.alpha != null) o.config.alpha = Number(u.alpha)
          if (u.animationType != null) {
            o.config.animation = {
              type: u.animationType || null,
              speed: u.animationSpeed != null ? Number(u.animationSpeed) : 5,
              intensity: u.animationIntensity != null ? Number(u.animationIntensity) : 5
            }
          }
        }
        return o
      })
      const upd = await scene.updateEmbeddedDocuments("AmbientLight", updates)
      return bridge.reply(msg.reqId, { type: "light.updated", sceneId: scene.id, ids: upd.map(d => d.id) })
    }
    case "light.delete": {
      const scene = game.scenes.get(msg.sceneId)
      if (!scene) throw new Error("Scene not found: " + msg.sceneId)
      const ids = Array.isArray(msg.ids) ? msg.ids : [msg.id]
      await scene.deleteEmbeddedDocuments("AmbientLight", ids)
      return bridge.reply(msg.reqId, { type: "light.deleted", sceneId: scene.id, ids })
    }

    // ── Update / delete existing notes ────────────────────────
    case "note.update": {
      const scene = game.scenes.get(msg.sceneId)
      if (!scene) throw new Error("Scene not found: " + msg.sceneId)
      const updates = (Array.isArray(msg.updates) ? msg.updates : [msg]).map(u => {
        const o = { _id: u.id }
        if (u.x != null) o.x = Number(u.x)
        if (u.y != null) o.y = Number(u.y)
        if (u.text != null) o.text = String(u.text)
        if (u.fontSize != null) o.fontSize = Number(u.fontSize)
        return o
      })
      const upd = await scene.updateEmbeddedDocuments("Note", updates)
      return bridge.reply(msg.reqId, { type: "note.updated", sceneId: scene.id, ids: upd.map(d => d.id) })
    }
    case "note.delete": {
      const scene = game.scenes.get(msg.sceneId)
      if (!scene) throw new Error("Scene not found: " + msg.sceneId)
      const ids = Array.isArray(msg.ids) ? msg.ids : [msg.id]
      await scene.deleteEmbeddedDocuments("Note", ids)
      return bridge.reply(msg.reqId, { type: "note.deleted", sceneId: scene.id, ids })
    }

    // ── Activate a scene (make it the live/current scene) ─────
    case "scene.activate": {
      const scene = game.scenes.get(msg.sceneId)
      if (!scene) throw new Error("Scene not found: " + msg.sceneId)
      await scene.activate()
      return bridge.reply(msg.reqId, { type: "scene.activated", id: scene.id })
    }

    // ── RealmScreen Scenes page: Foundry's own right-click actions on a scene ──
    // View (this GM client only), Show/Hide in Navigation, Configure (opens the
    // scene's sheet on this GM screen), Duplicate, Delete.
    case "scene.view": {
      const scene = game.scenes.get(msg.sceneId)
      if (!scene) throw new Error("Scene not found: " + msg.sceneId)
      await scene.view()
      return bridge.reply(msg.reqId, { type: "scene.viewed", id: scene.id })
    }
    case "scene.nav": {
      if (!game.user?.isGM) throw new Error("Only the GM can change the navigation bar")
      const scene = game.scenes.get(msg.sceneId)
      if (!scene) throw new Error("Scene not found: " + msg.sceneId)
      await scene.update({ navigation: !!msg.on })
      return bridge.reply(msg.reqId, { type: "scene.navd", id: scene.id, navigation: !!scene.navigation })
    }
    case "scene.configure": {
      const scene = game.scenes.get(msg.sceneId)
      if (!scene) throw new Error("Scene not found: " + msg.sceneId)
      await scene.sheet.render(true)
      return bridge.reply(msg.reqId, { type: "scene.configured", id: scene.id })
    }
    case "scene.duplicate": {
      if (!game.user?.isGM) throw new Error("Only the GM can duplicate scenes")
      const scene = game.scenes.get(msg.sceneId)
      if (!scene) throw new Error("Scene not found: " + msg.sceneId)
      const name = game.i18n?.format?.("DOCUMENT.CopyOf", { name: scene.name })
      const copy = await scene.clone({ name: name && !name.includes("DOCUMENT.") ? name : `${scene.name} (Copy)`, active: false }, { save: true })
      return bridge.reply(msg.reqId, { type: "scene.duplicated", id: copy?.id || null, name: copy?.name || null })
    }
    case "scene.delete": {
      if (!game.user?.isGM) throw new Error("Only the GM can delete scenes")
      const ids = (Array.isArray(msg.ids) ? msg.ids : [msg.sceneId]).filter(id => game.scenes.get(id))
      if (ids.length) await Scene.deleteDocuments(ids)
      return bridge.reply(msg.reqId, { type: "scene.deleted", ids })
    }
    // The rest of Foundry's own scene right-click menu, run on this GM's screen.
    case "scene.preload": {
      if (!game.user?.isGM) throw new Error("Only the GM can preload scenes")
      if (!game.scenes.get(msg.sceneId)) throw new Error("Scene not found: " + msg.sceneId)
      await game.scenes.preload(msg.sceneId, { broadcast: true })
      return bridge.reply(msg.reqId, { type: "scene.preloaded", id: msg.sceneId })
    }
    case "scene.thumb": {
      if (!game.user?.isGM) throw new Error("Only the GM can make thumbnails")
      const scene = game.scenes.get(msg.sceneId)
      if (!scene) throw new Error("Scene not found: " + msg.sceneId)
      const { thumb } = await scene.createThumbnail({ level: scene._view }) ?? {}
      if (thumb) await scene.update({ thumb }, { diff: false })
      return bridge.reply(msg.reqId, { type: "scene.thumbed", id: scene.id, ok: !!thumb })
    }
    case "scene.export": {
      const scene = game.scenes.get(msg.sceneId)
      if (!scene) throw new Error("Scene not found: " + msg.sceneId)
      await scene.exportToJSON()
      return bridge.reply(msg.reqId, { type: "scene.exported", id: scene.id })
    }
    case "scene.import": {
      const scene = game.scenes.get(msg.sceneId)
      if (!scene) throw new Error("Scene not found: " + msg.sceneId)
      scene.importFromJSONDialog()
      return bridge.reply(msg.reqId, { type: "scene.importing", id: scene.id })
    }
    case "scene.notes": {
      const scene = game.scenes.get(msg.sceneId)
      if (!scene?.journal) throw new Error("This scene has no notes")
      scene.journal.sheet?.render(true, { pageId: scene.journalEntryPage })
      return bridge.reply(msg.reqId, { type: "scene.notesOpened", id: scene.id })
    }
    // ── Map editor (RealmScreen Scenes page › Edit map) ─────────
    // scene.docs: everything placed on a scene, exactly as Foundry stores it (toObject), so the editor can
    // change one field and send back only that — nothing it doesn't understand is ever lost.
    case "scene.docs": {
      if (!game.user?.isGM) throw new Error("Only the GM can edit maps")
      const scene = game.scenes.get(msg.sceneId)
      if (!scene) throw new Error("Scene not found: " + msg.sceneId)
      const raw = (col) => (col ? col.map(d => d.toObject()) : [])
      const label = (o) => Object.entries(o || {}).map(([id, a]) => ({ id, label: game.i18n.localize(a?.label || id) }))
      return bridge.reply(msg.reqId, {
        type: "scene.docs", sceneId: scene.id, name: scene.name, origin: window.location.origin,
        dimensions: sceneDimensions(scene), background: resolveImg(sceneBg(scene)),
        grid: { type: scene.grid?.type ?? 1, size: scene.grid?.size ?? 100, distance: scene.grid?.distance ?? 5, units: scene.grid?.units ?? "ft" },
        darkness: scene.environment?.darknessLevel ?? scene.darkness ?? 0,
        walls: raw(scene.walls), lights: raw(scene.lights), sounds: raw(scene.sounds), regions: raw(scene.regions),
        drawings: raw(scene.drawings), notes: raw(scene.notes), tiles: raw(scene.tiles),
        tokens: scene.tokens.map(sceneEditToken),
        active: !!scene.active, globalLight: sceneGlobalLight(scene),
        levels: sceneLevels(scene), initialLevel: scene.initialLevel?.id ?? scene._source?.initialLevel ?? null,
        picture: { width: scene.width, height: scene.height, shiftX: scene.shiftX || 0, shiftY: scene.shiftY || 0, padding: scene.padding ?? 0 },
        lightAnimations: label(CONFIG.Canvas?.lightAnimations), darknessAnimations: label(CONFIG.Canvas?.darknessAnimations),
      })
    }
    // scene.docs.apply: { sceneId, kind, delete:[ids], update:[{_id,...}], create:[data] } in that order, one kind.
    // Creates keep a given _id (the editor's Undo of a delete brings the same document back).
    case "scene.docs.apply": {
      if (!game.user?.isGM) throw new Error("Only the GM can edit maps")
      const KINDS = ["Wall", "AmbientLight", "AmbientSound", "Region", "Drawing", "Note", "Tile", "Token"]
      const scene = game.scenes.get(msg.sceneId)
      if (!scene) throw new Error("Scene not found: " + msg.sceneId)
      const kind = String(msg.kind || "")
      if (!KINDS.includes(kind)) throw new Error("Can't edit " + kind)
      const out = { type: "scene.docs.applied", sceneId: scene.id, kind, created: [], updated: 0, deleted: 0 }
      // Tokens: the editor's own token shape — moves / hide / floor only; made from an actor, or restored whole (Undo).
      if (kind === "Token") {
        const out2 = { type: "scene.docs.applied", sceneId: scene.id, kind, created: [], updated: 0, deleted: [] }
        const del2 = (msg.delete || []).filter(id => scene.tokens.get(id))
        if (del2.length) { out2.deleted = del2.map(id => scene.tokens.get(id).toObject()); await scene.deleteEmbeddedDocuments("Token", del2) }
        const ups = (msg.update || []).filter(u => scene.tokens.get(u._id)).map(u => {
          const o = { _id: u._id }
          for (const k of ["x", "y", "hidden", "elevation", "level", "rotation"]) if (k in u) o[k] = u[k]
          return o
        })
        if (ups.length) { await scene.updateEmbeddedDocuments("Token", ups); out2.updated = ups.length }
        const make = []
        for (const c of msg.create || []) {
          if (c.raw) { make.push({ ...c.raw, _id: c._id || c.raw._id }); continue }
          const a = game.actors.get(c.actorId)
          if (!a) continue
          const td = await a.getTokenDocument({ x: c.x, y: c.y, hidden: !!c.hidden, ...(c.level ? { level: c.level } : {}) })
          make.push({ ...td.toObject(), _id: c._id })
        }
        if (make.length) out2.created = (await scene.createEmbeddedDocuments("Token", make, { keepId: true })).map(sceneEditToken)
        return bridge.reply(msg.reqId, out2)
      }
      const del = (msg.delete || []).filter(id => scene.getEmbeddedDocument(kind, id))
      if (del.length) { await scene.deleteEmbeddedDocuments(kind, del); out.deleted = del.length }
      if (msg.update?.length) { const u = await scene.updateEmbeddedDocuments(kind, msg.update, { animate: false }); out.updated = u.length }
      if (msg.create?.length) {
        const data = msg.create.map(d => (kind === "Drawing" && !d.author ? { ...d, author: game.user.id } : d))
        const made = await scene.createEmbeddedDocuments(kind, data, { keepId: data.some(d => d._id) })
        out.created = made.map(d => d.toObject())
      }
      return bridge.reply(msg.reqId, out)
    }
    // scene.level: { sceneId, op: 'create' | 'update', id?, name?, src?, bottom?, top? } — a floor (Foundry v14 Level).
    case "scene.level": {
      if (!game.user?.isGM) throw new Error("Only the GM can change floors")
      const scene = game.scenes.get(msg.sceneId)
      if (!scene?.levels) throw new Error("This Foundry has no floors")
      const data = {}
      if (typeof msg.name === "string" && msg.name.trim()) data.name = msg.name.trim()
      if (msg.src !== undefined) data.background = { src: msg.src || null }
      if (msg.bottom !== undefined || msg.top !== undefined) data.elevation = { bottom: msg.bottom ?? null, top: msg.top ?? null }
      let id = msg.id
      if (msg.op === "create") {
        const levels = [...scene.levels]
        const top = Math.max(0, ...levels.map(l => Number(l.elevation?.top) || 0))
        const step = (scene.grid?.distance || 5) * 4
        const made = await scene.createEmbeddedDocuments("Level", [{ name: data.name || "Floor " + (levels.length + 1),
          elevation: data.elevation || { bottom: top, top: top + step }, sort: Math.max(0, ...levels.map(l => l.sort || 0)) + 1, ...(data.background ? { background: data.background } : {}) }])
        id = made[0]?.id
      } else {
        if (!scene.levels.get(id)) throw new Error("Floor not found")
        await scene.updateEmbeddedDocuments("Level", [{ _id: id, ...data }])
      }
      return bridge.reply(msg.reqId, { type: "scene.levelSet", sceneId: scene.id, id, levels: sceneLevels(scene) })
    }
    // scene.refs: journals (with pages) and playlists (with sounds) for RealmScreen's Scene settings › Miscellaneous.
    case "scene.refs": {
      if (!game.user?.isGM) throw new Error("Only the GM can see that")
      const byName = (a, b) => String(a.name).localeCompare(String(b.name))
      const journals = game.journal.map(j => ({ id: j.id, name: j.name, pages: j.pages.map(p => ({ id: p.id, name: p.name, sort: p.sort ?? 0 })).sort((a, b) => a.sort - b.sort) })).sort(byName)
      const playlists = game.playlists.map(p => ({ id: p.id, name: p.name, sounds: p.sounds.map(s => ({ id: s.id, name: s.name })).sort(byName) })).sort(byName)
      return bridge.reply(msg.reqId, { type: "scene.refs", journals, playlists })
    }
    // image.show: { src, title } — a picture shown to every player (Foundry's Show Players).
    case "image.show": {
      if (!game.user?.isGM) throw new Error("Only the GM can show pictures")
      if (!msg.src) throw new Error("No picture")
      const IP = foundry?.applications?.apps?.ImagePopout ?? globalThis.ImagePopout
      const pop = new IP({ src: String(msg.src), window: { title: String(msg.title || "Handout") } })
      await pop.render(true)
      pop.shareImage?.()
      return bridge.reply(msg.reqId, { type: "image.shown" })
    }
    // scene.live: what moves during play, light enough to ask every couple of seconds (map editor › Play).
    case "scene.live": {
      if (!game.user?.isGM) throw new Error("Only the GM can watch the map")
      const scene = game.scenes.get(msg.sceneId)
      if (!scene) throw new Error("Scene not found: " + msg.sceneId)
      return bridge.reply(msg.reqId, {
        type: "scene.live", sceneId: scene.id, active: !!scene.active,
        darkness: scene.environment?.darknessLevel ?? 0, globalLight: sceneGlobalLight(scene),
        tokens: scene.tokens.map(sceneEditToken),
        doors: Object.fromEntries(scene.walls.filter(w => w.door > 0).map(w => [w.id, w.ds || 0])),
        lights: Object.fromEntries(scene.lights.map(l => [l.id, !!l.hidden])),
      })
    }
    // scene.gridfit: { sceneId, width, height, shiftX, shiftY } — Foundry's own Grid tool (the grid stays, the map
    // picture is scaled + shifted under it) — and everything placed on the picture goes with it.
    case "scene.gridfit": {
      if (!game.user?.isGM) throw new Error("Only the GM can change the grid")
      const scene = game.scenes.get(msg.sceneId)
      if (!scene) throw new Error("Scene not found: " + msg.sceneId)
      const b = scene.dimensions
      const data = {}
      for (const k of ["width", "height", "shiftX", "shiftY"]) if (Number.isFinite(Number(msg[k]))) data[k] = Math.round(Number(msg[k]))
      if (!data.width || !data.height || data.width < 50 || data.height < 50) throw new Error("That grid is too far off")
      await scene.update(data)
      const n = scene.dimensions
      const kx = n.sceneWidth / b.sceneWidth, ky = n.sceneHeight / b.sceneHeight, k = (kx + ky) / 2
      const X = (x) => Math.round(n.sceneX + (x - b.sceneX) * kx), Y = (y) => Math.round(n.sceneY + (y - b.sceneY) * ky)
      const moved = {}
      const put = async (kind, ups) => { if (ups.length) { await scene.updateEmbeddedDocuments(kind, ups, { animate: false }); moved[kind] = ups.length } }
      await put("Wall", scene.walls.map(w => ({ _id: w.id, c: [X(w.c[0]), Y(w.c[1]), X(w.c[2]), Y(w.c[3])] })))
      await put("AmbientLight", scene.lights.map(l => ({ _id: l.id, x: X(l.x), y: Y(l.y) })))
      await put("AmbientSound", scene.sounds.map(l => ({ _id: l.id, x: X(l.x), y: Y(l.y) })))
      await put("Note", scene.notes.map(l => ({ _id: l.id, x: X(l.x), y: Y(l.y) })))
      await put("Token", scene.tokens.map(t => ({ _id: t.id, x: X(t.x), y: Y(t.y) })))
      await put("Tile", scene.tiles.map(t => ({ _id: t.id, x: X(t.x), y: Y(t.y), width: Math.round(t.width * kx), height: Math.round(t.height * ky) })))
      await put("Drawing", scene.drawings.map(d => {
        const sh = d.shape?.toObject ? d.shape.toObject() : { ...(d.shape || {}) }
        if (sh.width != null) sh.width = Math.round(sh.width * kx)
        if (sh.height != null) sh.height = Math.round(sh.height * ky)
        if (Array.isArray(sh.points)) sh.points = sh.points.map((v, i) => Math.round(v * (i % 2 ? ky : kx)))
        if (sh.radius != null) sh.radius = Math.round(sh.radius * k)
        return { _id: d.id, x: X(d.x), y: Y(d.y), shape: sh }
      }))
      await put("Region", scene.regions.map(r => ({ _id: r.id, shapes: r.shapes.map(s0 => {
        const sh = s0.toObject ? s0.toObject() : { ...s0 }
        if (sh.x != null) sh.x = X(sh.x)
        if (sh.y != null) sh.y = Y(sh.y)
        for (const [key, f] of [["width", kx], ["height", ky], ["radius", k], ["radiusX", kx], ["radiusY", ky]]) if (sh[key] != null) sh[key] = Math.round(sh[key] * f)
        if (Array.isArray(sh.points)) sh.points = sh.points.map((v, i) => (i % 2 ? Y(v) : X(v)))
        return sh
      }) })))
      return bridge.reply(msg.reqId, { type: "scene.gridfitted", sceneId: scene.id, moved })
    }
    // scene.darkness: { sceneId, level 0..1 } — Foundry's Make Day / Make Night (animated like Foundry's).
    case "scene.darkness": {
      if (!game.user?.isGM) throw new Error("Only the GM can change the darkness")
      const scene = game.scenes.get(msg.sceneId)
      if (!scene) throw new Error("Scene not found: " + msg.sceneId)
      const level = Math.max(0, Math.min(1, Number(msg.level) || 0))
      await scene.update({ "environment.darknessLevel": level }, { animateDarkness: msg.animate === false ? undefined : 10000 })
      return bridge.reply(msg.reqId, { type: "scene.darknessSet", sceneId: scene.id, level })
    }
    case "folder.export": {
      if (!game.user?.isGM) throw new Error("Only the GM can export folders")
      const f = game.folders.get(msg.id)
      if (!f || !DIR_TYPES.includes(f.type)) throw new Error("Folder not found: " + msg.id)
      f.exportDialog(null)
      return bridge.reply(msg.reqId, { type: "folder.exporting", id: f.id })
    }
    // Scene folders: rename / recolour / sort mode; remove (contents move up) or delete with contents.
    case "folder.update": {
      if (!game.user?.isGM) throw new Error("Only the GM can edit folders")
      const f = game.folders.get(msg.id)
      if (!f || !DIR_TYPES.includes(f.type)) throw new Error("Folder not found: " + msg.id)
      const data = {}
      if (typeof msg.name === "string" && msg.name.trim()) data.name = msg.name.trim()
      if (msg.color !== undefined) data.color = msg.color || null
      if (msg.sorting === "a" || msg.sorting === "m") data.sorting = msg.sorting
      if (Object.keys(data).length) await f.update(data)
      return bridge.reply(msg.reqId, { type: "folder.updated", id: f.id, name: f.name, color: f.color ?? null, sorting: f.sorting })
    }
    // The Scenes sidebar upgrade's switches, from RealmScreen: { id, fast: { on?, add?, remove? }, dir: { pictures?, bar? } }
    case "folder.flags": {
      if (!game.user?.isGM) throw new Error("Only the GM can edit folders")
      const f = game.folders.get(msg.id)
      if (!f || f.type !== "Scene") throw new Error("Folder not found: " + msg.id)
      if (msg.fast) {
        const cur = f.flags?.[MOD]?.fast || {}
        let scenes = Array.isArray(cur.scenes) ? [...new Set(cur.scenes.map(String))] : []
        if (msg.fast.add) for (const id of [].concat(msg.fast.add)) if (!scenes.includes(id)) scenes.push(String(id))
        if (msg.fast.remove) { const out = new Set([].concat(msg.fast.remove).map(String)); scenes = scenes.filter(id => !out.has(id)) }
        await f.setFlag(MOD, "fast", { on: msg.fast.on != null ? !!msg.fast.on : (!!cur.on || !!msg.fast.add), scenes })
      }
      if (msg.dir) {
        const cur = f.flags?.[MOD]?.dir || {}
        const next = { ...cur }
        if (msg.dir.pictures != null) next.pictures = !!msg.dir.pictures
        if (msg.dir.bar != null) next.bar = !!msg.dir.bar
        await f.setFlag(MOD, "dir", next)
      }
      return bridge.reply(msg.reqId, { type: "folder.flagsSet", id: f.id, fast: f.flags?.[MOD]?.fast ?? null, dir: f.flags?.[MOD]?.dir ?? null })
    }
    // Pin / unpin a scene to the top of the Scenes sidebar (this account, as scene-dir.js's star does).
    case "scene.pin": {
      const id = String(msg.sceneId || "")
      if (!game.scenes.get(id)) throw new Error("Scene not found: " + id)
      const v = game.user?.getFlag?.(MOD, "scenePins")
      const pins = Array.isArray(v) ? v : []
      const next = msg.on ? (pins.includes(id) ? pins : [...pins, id]) : pins.filter(x => x !== id)
      await game.user.setFlag(MOD, "scenePins", next)
      return bridge.reply(msg.reqId, { type: "scene.pinned", pins: next })
    }
    // ── RealmScreen Actors page: Foundry's own right-click actions on an actor (ActorDirectory v14) ──
    case "actor.sheet": {
      const a = game.actors.get(msg.actorId)
      if (!a) throw new Error("Actor not found: " + msg.actorId)
      await a.sheet.render(true)
      return bridge.reply(msg.reqId, { type: "actor.sheetOpened", id: a.id })
    }
    // Configure Ownership — an actor's or a folder's, on this GM's screen.
    case "actor.ownership":
    case "folder.ownership": {
      if (!game.user?.isGM) throw new Error("Only the GM can change ownership")
      const doc = msg.type === "folder.ownership" ? game.folders.get(msg.id) : game.actors.get(msg.actorId)
      if (!doc) throw new Error("Not found")
      const OC = foundry?.applications?.apps?.DocumentOwnershipConfig ?? globalThis.DocumentOwnershipConfig
      await new OC({ document: doc }).render(true)
      return bridge.reply(msg.reqId, { type: "ownership.opened", id: doc.id })
    }
    // View Character Artwork / View Token Artwork.
    case "actor.art": {
      const a = game.actors.get(msg.actorId)
      if (!a) throw new Error("Actor not found: " + msg.actorId)
      const src = msg.which === "token" ? a.prototypeToken?.texture?.src : a.img
      if (!src) throw new Error("No picture")
      const IP = foundry?.applications?.apps?.ImagePopout ?? globalThis.ImagePopout
      await new IP({ src, uuid: a.uuid, window: { title: a.name } }).render(true)
      return bridge.reply(msg.reqId, { type: "actor.artShown", id: a.id })
    }
    case "actor.export": {
      const a = game.actors.get(msg.actorId)
      if (!a) throw new Error("Actor not found: " + msg.actorId)
      await a.exportToJSON()
      return bridge.reply(msg.reqId, { type: "actor.exported", id: a.id })
    }
    case "actor.import": {
      const a = game.actors.get(msg.actorId)
      if (!a) throw new Error("Actor not found: " + msg.actorId)
      a.importFromJSONDialog()
      return bridge.reply(msg.reqId, { type: "actor.importing", id: a.id })
    }
    case "actor.duplicate": {
      if (!game.user?.isGM) throw new Error("Only the GM can duplicate actors")
      const a = game.actors.get(msg.actorId)
      if (!a) throw new Error("Actor not found: " + msg.actorId)
      const name = game.i18n?.format?.("DOCUMENT.CopyOf", { name: a.name })
      const copy = await a.clone({ name: name && !name.includes("DOCUMENT.") ? name : `${a.name} (Copy)` }, { save: true, addSource: true })
      return bridge.reply(msg.reqId, { type: "actor.duplicated", id: copy?.id || null, name: copy?.name || null })
    }
    // Make an actor in a folder: { name, actorType?, folder?, img?, tokenImg? }. No type → the system's default.
    case "actor.make": {
      if (!game.user?.isGM) throw new Error("Only the GM can make actors")
      const types = (game.documentTypes?.Actor || []).filter(t => t !== "base")
      const type = types.includes(msg.actorType) ? msg.actorType : (types.includes("npc") ? "npc" : types[0])
      const data = { name: String(msg.name || "New Actor"), type }
      if (msg.folder && game.folders.get(msg.folder)?.type === "Actor") data.folder = msg.folder
      if (msg.img) data.img = msg.img
      if (msg.tokenImg || msg.img) data.prototypeToken = { texture: { src: msg.tokenImg || msg.img } }
      const actor = await Actor.create(data)
      return bridge.reply(msg.reqId, { type: "actor.made", id: actor?.id || null })
    }
    // ── Token editor (RealmScreen Actors page › Edit token) ──
    // actor.token: the prototype token exactly as Foundry stores it, plus what its pickers need.
    case "actor.token": {
      if (!game.user?.isGM) throw new Error("Only the GM can edit tokens")
      const a = game.actors.get(msg.actorId)
      if (!a) throw new Error("Actor not found: " + msg.actorId)
      const token = a.prototypeToken.toObject()
      let bars = []
      try {
        const TD = foundry?.documents?.TokenDocument ?? globalThis.TokenDocument
        const tr = TD.getTrackedAttributes(a.system)
        bars = (tr?.bar || []).map(p => p.join("."))
      } catch {}
      let placed = 0
      for (const sc of game.scenes) for (const t of sc.tokens) if (t.actorId === a.id) placed++
      const label = (o) => Object.entries(o || {}).map(([id, v]) => ({ id, label: game.i18n.localize(v?.label || v?.name || id) }))
      return bridge.reply(msg.reqId, {
        type: "actor.token", actorId: a.id, name: a.name, actorImg: resolveImg(a.img), origin: window.location.origin,
        token, src: resolveImg(token.texture?.src || ""), ringSubject: resolveImg(token.ring?.subject?.texture || ""),
        bars, placed, gridDistance: canvas?.scene?.grid?.distance ?? game.system?.grid?.distance ?? 5, gridUnits: game.system?.grid?.units || "ft",
        visionModes: label(CONFIG.Canvas?.visionModes), lightAnimations: label(CONFIG.Canvas?.lightAnimations),
        ringOn: !!CONFIG.Token?.ring,
      })
    }
    // actor.token.apply: { actorId, changes (a diff of the prototype token), placed? } — placed = also change this
    // actor's tokens already on scenes (never their position, name-link or actor).
    case "actor.token.apply": {
      if (!game.user?.isGM) throw new Error("Only the GM can edit tokens")
      const a = game.actors.get(msg.actorId)
      if (!a) throw new Error("Actor not found: " + msg.actorId)
      const ch = msg.changes || {}
      if (Object.keys(ch).length) await a.update({ prototypeToken: ch })
      let placed = 0
      if (msg.placed) {
        // the whole prototype (Apply to placed tokens), minus what belongs to each placed token
        const keep = a.prototypeToken.toObject()
        for (const k of ["x", "y", "actorId", "actorLink", "elevation", "sort", "_id", "name", "randomImg", "appendNumber", "prependAdjective"]) delete keep[k]
        for (const sc of game.scenes) {
          const ups = sc.tokens.filter(t => t.actorId === a.id).map(t => ({ _id: t.id, ...foundry.utils.deepClone(keep) }))
          if (ups.length) { await sc.updateEmbeddedDocuments("Token", ups); placed += ups.length }
        }
      }
      return bridge.reply(msg.reqId, { type: "actor.tokenApplied", actorId: a.id, token: a.prototypeToken.toObject(), src: resolveImg(a.prototypeToken.texture?.src || ""), placed })
    }
    // ── RealmScreen Items page (world Items = item definitions; copies on actors are their instances) ──
    case "items.inventory": {
      const folders = game.folders.filter(f => f.type === "Item").map(f => ({
        id: f.id, name: f.name, type: "Item", parent: f.folder?.id || null, color: f.color ?? null, sorting: f.sorting || "a", sort: f.sort ?? 0,
      }))
      const items = game.items.map(it => itemCard(it))
      const loc = (o) => Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [k, game.i18n.localize(typeof v === "string" ? v : (v?.label ?? k))]))
      const C = CONFIG.DND5E || {}
      return bridge.reply(msg.reqId, {
        type: "items.inventory", folders, items, maxDepth: Number(CONST?.FOLDER_MAX_DEPTH) || 3, system: game.system?.id || null,
        itemTypes: (game.documentTypes?.Item || []).filter(t => t !== "base").map(id => ({ id, label: game.i18n.localize(CONFIG.Item?.typeLabels?.[id] || id) })),
        config: {
          rarities: loc(C.itemRarity), weaponTypes: loc(C.weaponTypes), armorTypes: loc(C.armorTypes), equipmentTypes: loc(C.equipmentTypes),
          consumableTypes: loc(C.consumableTypes), toolTypes: loc(C.toolTypes), lootTypes: loc(C.lootTypes), damageTypes: loc(C.damageTypes),
          itemProperties: loc(C.itemProperties), currencies: loc(C.currencies), masteries: loc(C.weaponMasteries), abilities: loc(C.abilities),
          validProperties: Object.fromEntries(Object.entries(C.validProperties || {}).map(([k, v]) => [k, [...(v || [])]])),
        },
      })
    }
    // Move world items into a folder (null = out of every folder), or make an Item folder.
    case "items.move": {
      if (!game.user?.isGM) throw new Error("Only the GM can move items")
      const folder = msg.folder && game.folders.get(msg.folder)?.type === "Item" ? msg.folder : null
      const ups = (msg.ids || []).filter(id => game.items.get(id)).map(id => ({ _id: id, folder }))
      if (ups.length) await Item.updateDocuments(ups)
      return bridge.reply(msg.reqId, { type: "items.moved", moved: ups.length })
    }
    case "items.folder": {
      if (!game.user?.isGM) throw new Error("Only the GM can make folders")
      const parent = msg.parent && game.folders.get(msg.parent)?.type === "Item" ? msg.parent : null
      const f = await Folder.create({ name: String(msg.name || "New Folder").trim() || "New Folder", type: "Item", folder: parent, sorting: "a" })
      return bridge.reply(msg.reqId, { type: "items.folderMade", id: f.id })
    }
    // ── Any world document by class (Item first): read exactly as stored, change a part, make, copy, delete,
    // and Foundry's own right-click actions. { docType: "Item", id }.
    // Items phase 2 (RealmScreen item editor): an item's dnd5e activities are merged in by doc.update;
    // a removed one needs deleting. Effects are embedded Active Effects, created/updated/deleted by id.
    case "item.activities.delete": {
      if (!game.user?.isGM) throw new Error("Only the GM can do that")
      const it = game.items.get(msg.id); if (!it) throw new Error("Item not found: " + msg.id)
      for (const aid of (msg.ids || [])) {
        if (!it.system?.activities?.get?.(aid) && !it.system?.activities?.[aid]) continue
        if (typeof it.deleteActivity === "function") await it.deleteActivity(aid)
        else await it.update({ [`system.activities.-=${aid}`]: null })
      }
      return bridge.reply(msg.reqId, { type: "doc", doc: { ...it.toObject(), img: it.img, imgUrl: resolveImg(it.img) } })
    }
    case "item.effects": {
      if (!game.user?.isGM) throw new Error("Only the GM can do that")
      const it = game.items.get(msg.id); if (!it) throw new Error("Item not found: " + msg.id)
      const del = (msg.remove || []).filter(eid => it.effects.get(eid))
      if (del.length) await it.deleteEmbeddedDocuments("ActiveEffect", del)
      const upd = (msg.update || []).filter(e => it.effects.get(e._id))
      const add = [...(msg.create || []), ...(msg.update || []).filter(e => !it.effects.get(e._id))]
      if (upd.length) await it.updateEmbeddedDocuments("ActiveEffect", upd, { recursive: false, diff: false })
      if (add.length) await it.createEmbeddedDocuments("ActiveEffect", add, { keepId: true })
      return bridge.reply(msg.reqId, { type: "doc", doc: { ...it.toObject(), img: it.img, imgUrl: resolveImg(it.img) } })
    }
    case "doc.get": case "doc.update": case "doc.create": case "doc.delete": case "doc.duplicate":
    case "doc.sheet": case "doc.ownership": case "doc.export": case "doc.import": case "doc.art": {
      const KINDS = { Item: game.items, Actor: game.actors, Scene: game.scenes, JournalEntry: game.journal }
      const kind = String(msg.docType || "Item")
      const coll = KINDS[kind]
      if (!coll) throw new Error("Can't handle " + kind)
      const cls = CONFIG[kind]?.documentClass
      const gm = () => { if (!game.user?.isGM) throw new Error("Only the GM can do that") }
      const one = () => { const d = coll.get(msg.id); if (!d) throw new Error(kind + " not found: " + msg.id); return d }
      const full = (d) => ({ ...d.toObject(), img: d.img, imgUrl: resolveImg(d.img) })
      switch (msg.type) {
        case "doc.get": return bridge.reply(msg.reqId, { type: "doc", doc: full(one()), origin: window.location.origin })
        case "doc.update": { gm(); const d = one(); await d.update(msg.changes || {}, { diff: msg.diff !== false, recursive: msg.recursive !== false }); return bridge.reply(msg.reqId, { type: "doc", doc: full(d) }) }
        case "doc.create": {
          gm()
          const data = { ...(msg.data || {}) }
          if (data.folder && game.folders.get(data.folder)?.type !== kind) delete data.folder
          const d = await cls.create(data, { keepId: !!data._id })
          return bridge.reply(msg.reqId, { type: "doc", doc: full(d), id: d.id })
        }
        case "doc.delete": { gm(); const ids = (Array.isArray(msg.ids) ? msg.ids : [msg.id]).filter(id => coll.get(id)); if (ids.length) await cls.deleteDocuments(ids); return bridge.reply(msg.reqId, { type: "doc.deleted", ids }) }
        case "doc.duplicate": {
          gm()
          const d = one()
          const name = game.i18n?.format?.("DOCUMENT.CopyOf", { name: d.name })
          const copy = await d.clone({ name: name && !name.includes("DOCUMENT.") ? name : `${d.name} (Copy)` }, { save: true, addSource: true })
          return bridge.reply(msg.reqId, { type: "doc.duplicated", id: copy?.id || null })
        }
        case "doc.sheet": { await one().sheet.render(true); return bridge.reply(msg.reqId, { type: "doc.sheetOpened" }) }
        case "doc.ownership": {
          gm()
          const OC = foundry?.applications?.apps?.DocumentOwnershipConfig ?? globalThis.DocumentOwnershipConfig
          await new OC({ document: one() }).render(true)
          return bridge.reply(msg.reqId, { type: "ownership.opened" })
        }
        case "doc.export": { await one().exportToJSON(); return bridge.reply(msg.reqId, { type: "doc.exported" }) }
        case "doc.import": { gm(); one().importFromJSONDialog(); return bridge.reply(msg.reqId, { type: "doc.importing" }) }
        case "doc.art": {
          const d = one()
          const IP = foundry?.applications?.apps?.ImagePopout ?? globalThis.ImagePopout
          await new IP({ src: d.img, uuid: d.uuid, window: { title: d.name } }).render(true)
          return bridge.reply(msg.reqId, { type: "doc.artShown" })
        }
      }
      break
    }
    case "folder.delete": {
      if (!game.user?.isGM) throw new Error("Only the GM can delete folders")
      const f = game.folders.get(msg.id)
      if (!f || !DIR_TYPES.includes(f.type)) throw new Error("Folder not found: " + msg.id)
      const all = !!msg.contents
      await f.delete({ deleteSubfolders: all, deleteContents: all })
      return bridge.reply(msg.reqId, { type: "folder.deleted", id: msg.id })
    }

    // ── Combat control ────────────────────────────────────────
    // Drive the encounter from the client. `combatId` is optional — defaults
    // to the active combat. `action`: next | previous | nextRound |
    // previousRound | rollAll | rollNPC | start | end.
    case "combat.control": {
      const c = msg.combatId ? game.combats.get(msg.combatId) : game.combat
      if (!c) throw new Error("No active combat")
      const action = String(msg.action || "")
      switch (action) {
        case "next":          await c.nextTurn(); break
        case "previous":      await c.previousTurn(); break
        case "nextRound":     await c.nextRound(); break
        case "previousRound": await c.previousRound(); break
        case "rollAll":       await c.rollAll(); break
        case "rollNPC":       await c.rollNPC(); break
        case "start":         await c.startCombat(); break
        case "end":           await c.delete(); break   // endCombat() prompts; delete() is clean
        default: throw new Error("Unknown combat action: " + action)
      }
      return bridge.reply(msg.reqId, {
        type: "combat.update",
        combat: action === "end" ? null : serializeCombat(c)
      })
    }

    // The current fight (null when there is none) — for a client that
    // (re)connects mid-combat.
    case "combat.get": {
      const c = msg.combatId ? game.combats.get(msg.combatId) : game.combat
      return bridge.reply(msg.reqId, { type: "combat.update", combat: c ? serializeCombat(c) : null })
    }

    // Add actors to the current fight (creating one on the active scene if
    // needed). Uses each actor's token on that scene when there is one, so the
    // combatant moves with it; otherwise adds the actor alone.
    case "combatant.create": {
      if (!game.user?.isGM) throw new Error("Only the GM can add combatants")
      const scene = (msg.sceneId ? game.scenes.get(msg.sceneId) : null) || game.scenes.active || null
      let combat = msg.combatId ? game.combats.get(msg.combatId) : game.combat
      if (!combat) combat = await CONFIG.Combat.documentClass.create({ scene: scene?.id || null, active: true })
      const ids = Array.isArray(msg.actorIds) ? msg.actorIds : (msg.actorId ? [msg.actorId] : [])
      const already = new Set(combat.combatants.map(cb => cb.actorId))
      const data = []
      for (const id of ids) {
        const actor = game.actors.get(id)
        if (!actor || already.has(id)) continue
        const tok = scene ? scene.tokens.find(t => t.actorId === id) : null
        data.push({ actorId: id, tokenId: tok?.id || null, sceneId: tok ? scene.id : null, hidden: !!msg.hidden })
      }
      if (data.length) await combat.createEmbeddedDocuments("Combatant", data)
      return bridge.reply(msg.reqId, { type: "combat.update", combat: serializeCombat(combat), added: data.length })
    }

    // Remove combatants from the current fight.
    case "combatant.delete": {
      const c = msg.combatId ? game.combats.get(msg.combatId) : game.combat
      if (!c) throw new Error("No active combat")
      const ids = (Array.isArray(msg.ids) ? msg.ids : [msg.id]).filter(id => c.combatants.get(id))
      if (ids.length) await c.deleteEmbeddedDocuments("Combatant", ids)
      return bridge.reply(msg.reqId, { type: "combat.update", combat: game.combats.get(c.id) ? serializeCombat(c) : null })
    }

    // Short / long rest through the game system's own rules (dnd5e: hit dice,
    // class resources, item uses, spell slots, exhaustion…), no dialog.
    case "actor.rest": {
      const a = game.actors.get(msg.id)
      if (!a) throw new Error("Actor not found: " + msg.id)
      const kind = msg.kind === "short" ? "short" : "long"
      const fn = kind === "short" ? a.shortRest : a.longRest
      if (typeof fn !== "function") throw new Error("This game system has no " + kind + " rest")
      const opts = { dialog: false, chat: msg.chat !== false }
      if (kind === "long") opts.newDay = msg.newDay !== false
      await fn.call(a, opts)
      return bridge.reply(msg.reqId, { type: "actor", actor: serializeActorFull(a) })
    }

    // The game system's OWN roll for a check — so proficiency, expertise,
    // Jack of All Trades, effects and bonuses are dnd5e's math, not ours. No
    // dialog; the roll lands in Foundry chat as normal. (RealmScreen's Discord
    // character sheet.) { id, kind:'skill'|'save'|'ability'|'death'|'hitDie',
    // key, mode:'normal'|'adv'|'dis', rollMode? } → roll.result
    case "actor.roll": {
      const a = game.actors.get(msg.id)
      if (!a) throw new Error("Actor not found: " + msg.id)
      const r = await pbRollActor(a, msg)
      return bridge.reply(msg.reqId, { type: "roll.result", ...pbRollSummary(r), label: pbRollLabel(msg) })
    }

    // Use an item the way its sheet button does: attack, damage, or a full use
    // (a spell's slot, a feature's charge, a potion's quantity — all consumed by
    // the system). { actorId, itemId, kind:'attack'|'damage'|'use',
    // mode:'normal'|'adv'|'dis' } → roll.result (total null for a plain use)
    case "item.use": {
      const a = game.actors.get(msg.actorId)
      if (!a) throw new Error("Actor not found: " + msg.actorId)
      const item = a.items.get(msg.itemId)
      if (!item) throw new Error("Item not found: " + msg.itemId)
      const r = await pbUseItem(item, msg)
      return bridge.reply(msg.reqId, { type: "roll.result", ...pbRollSummary(r), label: item.name, actor: serializeActorFull(a) })
    }

    // Delete actors — e.g. the app's test pushes (GM only).
    case "actor.delete": {
      if (!game.user?.isGM) throw new Error("Only the GM can delete actors")
      const ids = (Array.isArray(msg.ids) ? msg.ids : [msg.id]).filter(id => game.actors.get(id))
      if (ids.length) await Actor.deleteDocuments(ids)
      return bridge.reply(msg.reqId, { type: "actor.deleted", ids })
    }

    // Set a combatant's initiative / hidden / defeated.
    case "combatant.update": {
      const c = msg.combatId ? game.combats.get(msg.combatId) : game.combat
      if (!c) throw new Error("No active combat")
      const updates = (Array.isArray(msg.updates) ? msg.updates : [msg]).map(u => {
        const o = { _id: u.id }
        if (u.initiative != null) o.initiative = Number(u.initiative)
        if (u.hidden != null)     o.hidden = !!u.hidden
        if (u.defeated != null)   o.defeated = !!u.defeated
        return o
      })
      await c.updateEmbeddedDocuments("Combatant", updates)
      return bridge.reply(msg.reqId, { type: "combat.update", combat: serializeCombat(c) })
    }

    // ── Apply damage / healing ────────────────────────────────
    // `amount` > 0 deals damage, < 0 heals — matching dnd5e's Actor#applyDamage
    // (which also honours resistances/vulnerabilities + temp HP). Falls back to
    // a manual HP adjustment (temp absorbs first) on systems without it.
    case "actor.applyDamage": {
      const a = game.actors.get(msg.id)
      if (!a) throw new Error("Actor not found: " + msg.id)
      const amount = Number(msg.amount) || 0
      if (typeof a.applyDamage === "function") {
        await a.applyDamage(amount)
      } else {
        const hp = a.system?.attributes?.hp ?? a.system?.hp
        if (hp && typeof hp === "object") {
          let value = Number(hp.value) || 0, temp = Number(hp.temp) || 0
          const max = Number(hp.max) || 0
          if (amount > 0) { const ft = Math.min(temp, amount); temp -= ft; value = Math.max(0, value - (amount - ft)) }
          else            { value = max ? Math.min(max, value - amount) : value - amount }
          const changes = { "system.attributes.hp.value": value }
          if ((Number(hp.temp) || 0) !== temp) changes["system.attributes.hp.temp"] = temp
          await a.update(changes)
        }
      }
      return bridge.reply(msg.reqId, { type: "actor", actor: serializeActorFull(a) })
    }

    // ── Active Effects / conditions ───────────────────────────
    // Add a condition by status id (blinded, prone, …) via toggleStatusEffect
    // (v12+), or a raw ActiveEffect payload. v11/v12 field-name shims included.
    case "effect.create": {
      const a = game.actors.get(msg.actorId)
      if (!a) throw new Error("Actor not found: " + msg.actorId)
      if (msg.statusId && typeof a.toggleStatusEffect === "function") {
        await a.toggleStatusEffect(String(msg.statusId), { active: true })
      } else {
        const data = msg.effect || {
          name:     String(msg.name || "Effect"),
          icon:     msg.icon || "icons/svg/aura.svg",
          changes:  Array.isArray(msg.changes) ? msg.changes : [],
          disabled: !!msg.disabled,
          statuses: msg.statusId ? [String(msg.statusId)] : (msg.statuses || [])
        }
        if (data.name && data.label == null) data.label = data.name   // v11 used label
        if (data.icon && data.img == null)   data.img = data.icon     // v12 renamed icon→img
        await a.createEmbeddedDocuments("ActiveEffect", [data])
      }
      return bridge.reply(msg.reqId, { type: "actor", actor: serializeActorFull(a) })
    }
    case "effect.update": {
      const a = game.actors.get(msg.actorId)
      if (!a) throw new Error("Actor not found: " + msg.actorId)
      const eff = a.effects.get(msg.effectId)
      if (!eff) throw new Error("Effect not found: " + msg.effectId)
      await eff.update(msg.changes || {})
      return bridge.reply(msg.reqId, { type: "actor", actor: serializeActorFull(a) })
    }
    case "effect.toggle": {
      const a = game.actors.get(msg.actorId)
      if (!a) throw new Error("Actor not found: " + msg.actorId)
      if (msg.statusId && typeof a.toggleStatusEffect === "function") {
        await a.toggleStatusEffect(String(msg.statusId))
      } else {
        const eff = a.effects.get(msg.effectId)
        if (!eff) throw new Error("Effect not found: " + msg.effectId)
        await eff.update({ disabled: !eff.disabled })
      }
      return bridge.reply(msg.reqId, { type: "actor", actor: serializeActorFull(a) })
    }
    case "effect.delete": {
      const a = game.actors.get(msg.actorId)
      if (!a) throw new Error("Actor not found: " + msg.actorId)
      const ids = Array.isArray(msg.ids) ? msg.ids : [msg.effectId]
      await a.deleteEmbeddedDocuments("ActiveEffect", ids)
      return bridge.reply(msg.reqId, { type: "actor", actor: serializeActorFull(a) })
    }

    // ── Status-effect catalogue (for the Scene View token quick-menu) ──────────
    // The world's configured conditions: { id, name, icon }. Apply one with
    // effect.toggle { actorId, statusId }.
    case "status.list": {
      const list = (CONFIG.statusEffects || []).map(s => ({
        id: s.id,
        name: (game.i18n && game.i18n.localize ? game.i18n.localize(s.name || s.label || s.id) : (s.name || s.label || s.id)),
        icon: resolveImg(s.icon || s.img || "")   // → absolute URL the app can load
      })).filter(s => s.id)
      return bridge.reply(msg.reqId, { type: "status.list", statuses: list })
    }

    // ── Add / remove a token from the active combat (initiative) ───────────────
    // Toggles membership: if the token is already a combatant it's removed, else
    // it's added (creating an encounter if none exists). Returns the new state.
    case "combat.toggleToken": {
      const scene = (msg.sceneId ? game.scenes.get(msg.sceneId) : null) || game.scenes.active
      if (!scene) throw new Error("No scene")
      const tokenDoc = scene.tokens.get(msg.tokenId)
      if (!tokenDoc) throw new Error("Token not found: " + msg.tokenId)
      const existing = game.combat?.combatants?.find(c => c.tokenId === msg.tokenId)
      if (existing) {
        await existing.delete()
      } else {
        if (typeof tokenDoc.toggleCombatant === "function") {
          await tokenDoc.toggleCombatant()        // v13+: TokenDocument method (Token#toggleCombat removed in v14)
        } else {
          const tokenObj = tokenDoc.object || tokenDoc._object
          if (tokenObj && typeof tokenObj.toggleCombat === "function") {
            await tokenObj.toggleCombat()         // v11–12: placeable method, creates combat if needed
          } else {
            let combat = game.combat
            if (!combat) combat = await CONFIG.Combat.documentClass.create({ scene: scene.id, active: true })
            await combat.createEmbeddedDocuments("Combatant", [{ tokenId: msg.tokenId, sceneId: scene.id, actorId: tokenDoc.actorId }])
          }
        }
      }
      const inCombat = !!game.combat?.combatants?.find(c => c.tokenId === msg.tokenId)
      return bridge.reply(msg.reqId, { type: "combat.toggleToken", tokenId: msg.tokenId, inCombat, combat: game.combat ? serializeCombat(game.combat) : null })
    }

    // ── Anti-Hammer Space (slot inventory) ─────────────────────
    // The app's DM tool reads + writes the encumbrance config and per-actor
    // overrides. The maths live in the `AH` object so this and the on-sheet
    // panel agree exactly.
    case "antihammer.config.get": {
      return bridge.reply(msg.reqId, { type: "antihammer.config", config: AH.cfg() })
    }
    // ── RealmScreen campaign look (scripts/look.js) ──────────────
    // { look: payload|null, announce? } → stored in the world setting every
    // client applies; null = back to stock. preview = this GM client only.
    case "look.set": {
      const r = await setLook(msg.look || null, { announce: !!msg.announce })
      return bridge.reply(msg.reqId, { type: "look.set", ...r })
    }
    case "look.preview": {
      await previewLook(msg.look || null, Number(msg.seconds) || 120)
      return bridge.reply(msg.reqId, { type: "look.preview", ok: true })
    }
    // ── RealmScreen box score (scripts/boxscore.js) ──────────────
    // stats.begin { campaignId } stamps the session start; stats.collect
    // { campaignId } tallies the rolls since then for the end-of-session card.
    case "stats.begin": {
      const r = await beginStats(msg.campaignId || null)
      return bridge.reply(msg.reqId, { type: "stats.begin", ...r })
    }
    case "stats.collect": {
      return bridge.reply(msg.reqId, { type: "stats.collect", ...collectStats({ campaignId: msg.campaignId || null, since: msg.since || 0 }) })
    }
    case "look.get": {
      return bridge.reply(msg.reqId, { type: "look.get", look: currentLook() })
    }
    // ── RealmScreen campaign clock (scripts/clock.js) ─────────────
    // { clock: payload|null } → the world setting every client draws (sky dial +
    // chat date bar) and Foundry's world time. The GM's ±day/±hour buttons send
    // `clock.step` back; RealmScreen moves its canon date and re-sends.
    // ── RealmScreen campaigns for the Campaigns button (scripts/campaigns.js) ──
    // { roster: { active, campaigns: [{ id, name, users }] } } · { userId, text, level }
    case "campaigns.set": {
      const r = await setCampaigns(msg.roster || null)
      return bridge.reply(msg.reqId, { type: "campaigns.set", ...r })
    }
    case "campaigns.note": {
      const r = noteCampaigns(msg)
      return bridge.reply(msg.reqId, { type: "campaigns.note", ...r })
    }
    // ── The campaign page (scripts/campaign-page.js) ──
    // { pages: { [campaignId]: { overview, users, secrets, asks, threads, lastTime } } }
    // · { to: [userId], title, text, campaignId } → a whisper card (GMs get it too)
    case "campaigns.pages": {
      const r = await setPages(msg.pages || null)
      return bridge.reply(msg.reqId, { type: "campaigns.pages", ...r })
    }
    case "campaigns.whisper": {
      const r = await whisperCampaign(msg)
      return bridge.reply(msg.reqId, { type: "campaigns.whisper", ...r })
    }
    case "clock.set": {
      const r = await setClock(msg.clock || null)
      return bridge.reply(msg.reqId, { type: "clock.set", ...r })
    }
    // ── RealmScreen calendar (scripts/calendar.js) ──
    // { calendar } — the GM's full copy (months laid out, entries dated with who sees them);
    // each player gets their part in their private whisper. { clientId, ok, text, to } —
    // RealmScreen's answer to one GM change from the Calendar window.
    case "calendar.set": {
      const r = await setCalendar(msg.calendar || null)
      return bridge.reply(msg.reqId, { type: "calendar.set", ...r })
    }
    case "calendar.ack": {
      return bridge.reply(msg.reqId, { type: "calendar.ack", ...calendarAck(msg) })
    }
    // ── RealmScreen table log (scripts/table-log.js) ──
    // { log } — the running game's player notes (each player gets their part in their
    // private whisper). { clientId, ok, text, to } — RealmScreen's answer to one note.
    case "tablelog.set": {
      const r = await setTableLog(msg.log || null)
      return bridge.reply(msg.reqId, { type: "tablelog.set", ...r })
    }
    case "tablelog.ack": {
      return bridge.reply(msg.reqId, { type: "tablelog.ack", ...tableLogAck(msg) })
    }
    // ── RealmScreen campaign party on the overland scene (scripts/party.js) ──
    // { sceneId, tokens: [{ key, campaignId, name, nx, ny, src, hidden }] } — the
    // FULL list; party tokens not in it are removed. Drags come back as `party.moved`.
    case "party.sync": {
      const r = await syncParty(msg)
      return bridge.reply(msg.reqId, { type: "party.sync", ok: true, ...r })
    }
    // { sceneId, trails: [{ key, points, marks, hidden }] } — the road walked + a mark per day, as Drawings.
    // { on? } — the GM's "RealmScreen moves people" switch: read it, or set it from RealmScreen.
    // RealmScreen's answer to the Character Profiles tab (scripts/profiles.js) → the window that asked.
    case "profiles.answer":
      return bridge.reply(msg.reqId, { type: "profiles.answer", ...profilesAnswer(msg) })
    // Best Moment (scripts/best-moment.js): the vote's winner(s) at the next game; an unspent buff lapses.
    case "bestmoment.grant":
      return bridge.reply(msg.reqId, { type: "bestmoment.granted", ...(await bestMomentGrant(msg)) })
    case "bestmoment.clear":
      return bridge.reply(msg.reqId, { type: "bestmoment.cleared", ...(await bestMomentClear(msg)) })
    // ── Session Over (scripts/session-over.js) ──
    // { sessionId, open, gm: View, players: PlayerView } → GM copy + that campaign's players' copy (whispers).
    // { qid, userId, view | error } — RealmScreen's answer to a sessionover.get / .update.
    case "sessionover.set": {
      const r = await setSessionOver(msg)
      return bridge.reply(msg.reqId, { type: "sessionover.set", ...r })
    }
    case "sessionover.answer": {
      const r = await sessionOverAnswer(msg)
      return bridge.reply(msg.reqId, { type: "sessionover.answer", ...r })
    }
    // Capability: this module sends `sessionover.closed { sessionId }` when a GM closes the window a game's
    // end popped up — RealmScreen then waits for it before opening its own panel + Recap. Nothing to do here.
    case "sessionover.closed":
      return bridge.reply(msg.reqId, { type: "sessionover.closed", ok: true })
    // RealmScreen's answer to a trip card (scripts/trips.js) → the window that asked.
    case "trip.answer": {
      const r = tripAnswer(msg)
      return bridge.reply(msg.reqId, { type: "trip.answer", ...r })
    }
    case "party.switch": {
      const r = await partySwitch(msg)
      return bridge.reply(msg.reqId, { type: "party.switch", ok: true, ...r })
    }
    // {} → { groups } — party tokens can be dnd5e Group actors here (`party.sync` tokens with `group`).
    case "party.groups": {
      return bridge.reply(msg.reqId, { type: "party.groups", ok: true, ...partyGroups() })
    }
    case "party.trails": {
      const r = await syncTrails(msg)
      return bridge.reply(msg.reqId, { type: "party.trails", ok: true, ...r })
    }
    // { sceneId, caravans: [...], remove? } — RealmScreen's caravans on that scene (scripts/caravans.js): the FULL list.
    case "caravan.sync": {
      const r = await syncCaravans(msg)
      return bridge.reply(msg.reqId, { type: "caravan.sync", ok: true, ...r })
    }

    // ── World Map things "into views" (scripts/mapviews.js) ───
    case "mapviews.state":
      return bridge.reply(msg.reqId, { type: "mapviews.state", ok: true, ...mapViewsState(msg) })
    case "mapviews.set":
      return bridge.reply(msg.reqId, { type: "mapviews.set", ok: true, ...(await mapViewsSet(msg)) })
    case "map.send":
      return bridge.reply(msg.reqId, { type: "map.sent", ok: true, ...(await mapSend(msg)) })
    case "map.views":
      return bridge.reply(msg.reqId, { type: "map.views", ok: true, ...(await mapViewsEdit(msg)) })
    case "map.remove":
      return bridge.reply(msg.reqId, { type: "map.removed", ok: true, ...(await mapRemove(msg)) })
    // The app checks this to send records for the Realm layer instead of documents (v0.144.0+).
    case "map.realm":
      return bridge.reply(msg.reqId, { type: "map.realm", ok: true, version: 1 })
    // The sky over map scenes (scripts/realm-sky.js): the GM's switch, and an hour's light + weather.
    case "sky.state":
      return bridge.reply(msg.reqId, { type: "sky.state", ok: true, ...skyState(msg) })
    case "sky.set":
      return bridge.reply(msg.reqId, { type: "sky.set", ...(await skySet(msg)) })
    // Town cards (scripts/town-cards.js): the GM's switch and what is here; one card; the list to keep.
    case "cards.state":
      return bridge.reply(msg.reqId, { type: "cards.state", ok: true, ...cardsState(msg) })
    // Main menus (scripts/main-menu.js): RealmScreen sends them all; "preview" shows one on the GM's screen.
    case "items.importCore": return bridge.reply(msg.reqId, { type: "items.importCore", ...(await importCoreItems({ dryRun: !!msg.dryRun })) })
    case "feats.importCore": return bridge.reply(msg.reqId, { type: "feats.importCore", ...(await importCoreFeats({ dryRun: !!msg.dryRun, sources: Array.isArray(msg.sources) ? msg.sources : null })) })
    case "markets.set": { if (!game.user?.isGM) throw new Error("Only the GM can do that"); return bridge.reply(msg.reqId, { type: "markets.set", ...(await marketsSet(msg)) }) }
    case "market.open": return bridge.reply(msg.reqId, { type: "market.open", ...(await openMarket(String(msg.id || ""))) })
    case "market.close": return bridge.reply(msg.reqId, { type: "market.close", ...(await closeMarket()) })
    case "mainmenu.set":
      return bridge.reply(msg.reqId, { type: "mainmenu.set", ...(await setMainMenu(msg)) })
    case "mainmenu.status":
      return bridge.reply(msg.reqId, { type: "mainmenu.status", ...menuMusicStatus() })
    case "mainmenu.preview":
      return bridge.reply(msg.reqId, { type: "mainmenu.preview", ...previewMainMenu(msg) })
    case "mainmenu.show":
      return bridge.reply(msg.reqId, { type: "mainmenu.show", ok: showMainMenu(msg.id || null) })
    case "mainmenu.close":
      closeMainMenu()
      return bridge.reply(msg.reqId, { type: "mainmenu.close", ok: true })
    case "cards.set":
      return bridge.reply(msg.reqId, { type: "cards.set", ...(await cardsSet(msg)) })
    case "cards.put":
      return bridge.reply(msg.reqId, { type: "cards.put", ...(await cardsPut(msg)) })
    case "cards.keep":
      return bridge.reply(msg.reqId, { type: "cards.keep", ...(await cardsKeep(msg)) })
    // Maps nested in maps (scripts/realm-nest.js): which scenes sit inside this one, and where.
    case "nest.set":
      return bridge.reply(msg.reqId, { type: "nest.set", ...(await nestSet(msg)) })
    case "map.reveal":
      return bridge.reply(msg.reqId, { type: "map.revealed", ok: true, ...(await mapReveal(msg)) })
    // ── RealmScreen music in the Playlists tab (scripts/music-panel.js) ──
    // { state: { tracks, requests, auto } } → every client's panel · { text, to? } → a whisper (GMs, or one player)
    case "music.state":
      return bridge.reply(msg.reqId, { type: "music.state", ...setMusicState(msg.state || null) })
    case "music.note":
      return bridge.reply(msg.reqId, { type: "music.note", ...(await musicNote(msg)) })
    // { kind: offer|nope, peer, sdp?, why?, mid } — set-up for one listener's audio link (scripts/music-listen.js); no reply
    case "music.rtc":
      musicRtcDown(msg)
      return
    case "clock.get": {
      return bridge.reply(msg.reqId, { type: "clock.get", clock: currentClock() })
    }
    // ── RealmScreen chronicle → Timeline Builder (scripts/timeline.js) ──
    // The relay sends every command to every Foundry tab: only the one writing GM answers.
    case "timeline.status": {
      if (!isTimelineWriter()) return
      return bridge.reply(msg.reqId, { type: "timeline.status", ...timelineStatus() })
    }
    // { timelines, known, remove } — RealmScreen's whole chronicle timelines; merged, one write.
    case "timeline.apply": {
      if (!isTimelineWriter()) return
      const r = await applyFromRealm(msg)
      return bridge.reply(msg.reqId, { type: "timeline.apply", ok: true, ...r })
    }
    // { feed, reveal } — open that timeline on every player's screen (reveal = make it visible first).
    case "timeline.broadcast": {
      if (!isTimelineWriter()) return
      const r = await broadcastFromRealm(msg)
      return bridge.reply(msg.reqId, { type: "timeline.broadcast", ...r })
    }
    case "antihammer.config.set": {
      const cur = AH.cfg()
      const inc = msg.config || {}
      const next = { ...cur, ...inc }
      if (inc.sizeSpaces) next.sizeSpaces = { ...cur.sizeSpaces, ...inc.sizeSpaces }
      if (inc.wearLoad && typeof inc.wearLoad === "object") next.wearLoad = { ...cur.wearLoad, ...inc.wearLoad }
      if (inc.ignoreTypes != null) next.ignoreTypes = Array.isArray(inc.ignoreTypes)
        ? inc.ignoreTypes
        : String(inc.ignoreTypes).split(",").map(s => s.trim()).filter(Boolean)
      await game.settings.set(MOD, "ahConfig", next)
      // The setting's onChange (ahOnConfigChanged) re-persists every bag + re-renders.
      return bridge.reply(msg.reqId, { type: "antihammer.config", config: AH.cfg() })
    }
    case "antihammer.summary": {
      const cfg = AH.cfg()
      const ids = Array.isArray(msg.actorIds) && msg.actorIds.length ? new Set(msg.actorIds) : null
      const actors = []
      for (const a of game.actors) {
        if (ids && !ids.has(a.id)) continue
        try { actors.push(AH.actorSummary(a, cfg)) }
        catch (e) { console.warn("[pendant-bridge] AH summary skip", a?.id, a?.name, e) }
      }
      return bridge.reply(msg.reqId, { type: "antihammer.summary", config: cfg, actors, rules: ahItemRules(), bodySlots: AH_BODY_SLOTS })
    }
    case "antihammer.setCapacity": {
      const a = game.actors.get(msg.actorId)
      if (!a) throw new Error("Actor not found: " + msg.actorId)
      const v = msg.capacity
      if (v == null || v === "") await a.unsetFlag(MOD, "capacity")
      else await a.setFlag(MOD, "capacity", Number(v) || 0)
      await ahRecomputeActor(a)   // persist the new authoritative totals before replying
      return bridge.reply(msg.reqId, { type: "antihammer.actor", actor: AH.actorSummary(a, AH.cfg()) })
    }
    case "antihammer.setItemSpaces": {
      const a = game.actors.get(msg.actorId)
      if (!a) throw new Error("Actor not found: " + msg.actorId)
      const it = a.items.get(msg.itemId)
      if (!it) throw new Error("Item not found: " + msg.itemId)
      const v = msg.spaces
      if (v == null || v === "") await it.unsetFlag(MOD, "spaces")
      else await it.setFlag(MOD, "spaces", Number(v) || 0)
      await ahRecomputeActor(a)   // persist the new authoritative totals before replying
      return bridge.reply(msg.reqId, { type: "antihammer.actor", actor: AH.actorSummary(a, AH.cfg()) })
    }
    case "antihammer.setMeta": {
      const a = game.actors.get(msg.actorId)
      if (!a) throw new Error("Actor not found: " + msg.actorId)
      const it = a.items.get(msg.itemId)
      if (!it) throw new Error("Item not found: " + msg.itemId)
      const patch = msg.meta
      if (patch == null) await it.unsetFlag(MOD, "meta")          // full reset to the rules
      else {
        const cur = (it.flags && it.flags[MOD] && it.flags[MOD].meta) || {}
        const next = { ...cur, ...patch }
        for (const k of Object.keys(next)) if (next[k] == null) delete next[k]   // null clears one field
        if (Object.keys(next).length) await it.setFlag(MOD, "meta", next)
        else await it.unsetFlag(MOD, "meta")
      }
      await ahRecomputeActor(a)
      return bridge.reply(msg.reqId, { type: "antihammer.actor", actor: AH.actorSummary(a, AH.cfg()) })
    }
    case "antihammer.store.get": {
      return bridge.reply(msg.reqId, ahStoreReply())
    }
    case "antihammer.store.set": {   // { rules } = the whole table; null = back to the built-in table
      if (!game.user?.isGM) throw new Error("Only the GM can change what goes in which bag")
      await game.settings.set(MOD, "ahStoreRules", msg.rules && typeof msg.rules === "object" ? msg.rules : {})
      ahStoreSync()
      return bridge.reply(msg.reqId, ahStoreReply())
    }
    case "antihammer.rules.get": {
      return bridge.reply(msg.reqId, { type: "antihammer.rules", rules: ahItemRules() })
    }
    case "antihammer.rules.set": {
      const key = String(msg.key || "").trim().toLowerCase()
      if (!key) throw new Error("antihammer.rules.set missing key")
      const all = { ...ahItemRules() }
      if (msg.rule == null) delete all[key]
      else {
        const cur = all[key] || {}
        const next = { ...cur, ...msg.rule }
        for (const k of Object.keys(next)) if (next[k] == null) delete next[k]   // per-field null clears
        if (Object.keys(next).length) all[key] = next; else delete all[key]
      }
      await game.settings.set(MOD, "ahItemRules", all)
      ahOnConfigChanged()   // re-persist every bag + re-render
      return bridge.reply(msg.reqId, { type: "antihammer.rules", rules: ahItemRules() })
    }
    case "antihammer.equip": {
      const a = game.actors.get(msg.actorId)
      if (!a) throw new Error("Actor not found: " + msg.actorId)
      const it = a.items.get(msg.itemId)
      if (!it) throw new Error("Item not found: " + msg.itemId)
      const slot = String(msg.slot || "")
      const ctx = ahHeadlessCtx(a)
      const m = ctx.metaById[msg.itemId] || { equipSlots: [] }
      if (!ahFreeBody(ctx, m).has(slot)) throw new Error("That slot isn't available for this item")
      if (slot === "Back") { if (ctx.back.indexOf(msg.itemId) < 0) ctx.back.push(msg.itemId) } else ctx.worn[msg.itemId] = slot
      await ahSaveEquipObj(a, ctx.worn, ctx.back)
      try { const pl = a.getFlag(MOD, "ahPlace") || {}; for (const k of Object.keys(pl)) { if (k === msg.itemId || k.startsWith(msg.itemId + "#")) delete pl[k] } ahSaveFlagObj(a, "ahPlace", pl) } catch {}   // clear placement + bundle uids via -=key deletion (raw setFlag MERGES, never deletes — v0.74)
      try { if (it.system && ("equipped" in it.system)) await it.update({ "system.equipped": true }) } catch {}
      await ahRecomputeActor(a)
      return bridge.reply(msg.reqId, { type: "antihammer.actor", actor: AH.actorSummary(a, AH.cfg()) })
    }
    case "antihammer.unequip": {
      const a = game.actors.get(msg.actorId)
      if (!a) throw new Error("Actor not found: " + msg.actorId)
      const ctx = ahHeadlessCtx(a)
      delete ctx.worn[msg.itemId]; ctx.back = ctx.back.filter(x => x !== msg.itemId)
      await ahSaveEquipObj(a, ctx.worn, ctx.back)
      try { const it = a.items.get(msg.itemId); if (it && it.system && ("equipped" in it.system)) await it.update({ "system.equipped": false }) } catch {}
      await ahRecomputeActor(a)
      return bridge.reply(msg.reqId, { type: "antihammer.actor", actor: AH.actorSummary(a, AH.cfg()) })
    }
    case "antihammer.gear.add": {
      const a = game.actors.get(msg.actorId); if (!a) throw new Error("Actor not found: " + msg.actorId)
      const kind = String(msg.kind || ""); if (!ahGearCatalog()[kind]) throw new Error("Unknown gear: " + kind)
      const list = ahGearList(a).slice(); list.push({ id: "g" + Math.random().toString(36).slice(2, 8), kind })
      await a.setFlag(MOD, "ahGear", list); await ahRecomputeActor(a)
      return bridge.reply(msg.reqId, { type: "antihammer.actor", actor: AH.actorSummary(a, AH.cfg()) })
    }
    case "antihammer.gear.remove": {
      const a = game.actors.get(msg.actorId); if (!a) throw new Error("Actor not found: " + msg.actorId)
      await a.setFlag(MOD, "ahGear", ahGearList(a).filter(g => g.id !== msg.gearId)); await ahRecomputeActor(a)
      return bridge.reply(msg.reqId, { type: "antihammer.actor", actor: AH.actorSummary(a, AH.cfg()) })
    }
    // DM-authored storage-gear catalog (custom belts/packs), shared world-wide.
    case "antihammer.gear.defs.get": {
      return bridge.reply(msg.reqId, { type: "antihammer.gear.defs", builtin: AH_GEAR, order: AH_GEAR_ORDER, custom: ahGearDefs() })
    }
    case "antihammer.gear.defs.set": {
      if (!game.user?.isGM) throw new Error("Only the GM can edit storage gear")
      const id = String(msg.id || "").trim(); if (!id) throw new Error("Missing gear id")
      if (AH_GEAR[id]) throw new Error("Can't overwrite a built-in: " + id)
      const defs = { ...ahGearDefs() }
      if (msg.def == null) { delete defs[id] }
      else {
        const grants = {}
        for (const k of Object.keys((msg.def.grants) || {})) { const n = Number(msg.def.grants[k]) || 0; if (n > 0) grants[k] = n }
        defs[id] = { name: String(msg.def.name || "Storage item").slice(0, 40), storage: Math.max(0, Number(msg.def.storage) || 0), grants }
      }
      await game.settings.set(MOD, "ahGearDefs", defs)
      await ahRecomputeAll()           // storage/grants may change for actors carrying it
      ahRerenderSheets()
      return bridge.reply(msg.reqId, { type: "antihammer.gear.defs", builtin: AH_GEAR, order: AH_GEAR_ORDER, custom: ahGearDefs() })
    }

    // ── Auto-Sort (RealmScreen "Foundry Auto-Sort" window) ─────────
    // The app owns the rules + plan; Foundry just reports what exists and
    // applies an explicit, pre-computed plan.
    case "sort.inventory": {
      return bridge.reply(msg.reqId, { type: "sort.inventory", ...sortInventory() })
    }
    case "sort.apply": {
      if (!game.user?.isGM) throw new Error("Only the GM can sort folders")
      const result = await sortApply(msg)
      return bridge.reply(msg.reqId, { type: "sort.applied", ...result, ...sortInventory() })
    }

    // Rename a scene and/or replace its tags (Auto-Sort's Scene browser). Tags are
    // stored as a scene flag — visible in-world to anyone browsing the same
    // pendant-bridge tag store, and reported back by sort.inventory.
    // Map Studio also re-publishes onto the SAME scene through here: with
    // imgPath / width / height / config it applies buildSceneData(msg, false)
    // and replies with `dimensions` (the app reads that as "full update applied").
    case "scene.update": {
      if (!game.user?.isGM) throw new Error("Only the GM can rename or tag scenes")
      const s = game.scenes.get(msg.id)
      if (!s) throw new Error("Scene not found: " + msg.id)
      // Map Studio re-publish: map image / size / config groups (+ name) in one
      // partial update. Anything else (Auto-Sort's { id, name, tags }) = rename.
      const full = !!(msg.imgPath || msg.width || msg.height || msg.config)
      if (full) {
        const data = buildSceneData(msg, false)
        if (Object.keys(data).length) await s.update(data)
        const b = msg.config?.basics || {}
        if (msg.imgPath || b.initial || b.foreground !== undefined) await finishSceneImage(s, msg, false)
      } else if (typeof msg.name === "string" && msg.name.trim()) await s.update({ name: msg.name.trim() })
      if (Array.isArray(msg.tags)) await s.setFlag(MOD, "tags", msg.tags.map(t => String(t).trim()).filter(Boolean))
      if (msg.fitView != null && !!s.getFlag(MOD, "fitView") !== !!msg.fitView) await s.setFlag(MOD, "fitView", !!msg.fitView)
      // RealmScreen place this scene belongs to ({ id, name } of a Codex page), or null to unlink.
      if (msg.place !== undefined) {
        if (msg.place && msg.place.id) await s.setFlag(MOD, "place", { id: String(msg.place.id), name: String(msg.place.name || "") })
        else await s.unsetFlag(MOD, "place")
      }
      let tags = []
      try { tags = s.getFlag(MOD, "tags") || [] } catch {}
      return bridge.reply(msg.reqId, { type: "scene.updated", id: s.id, name: s.name, tags, ...(full ? { dimensions: sceneDimensions(s) } : {}) })
    }

    // Batch rename / tag (Auto-Sort's Manage view). One round trip for any number
    // of documents: { type:'Actor'|'Scene', updates:[{ id, name?, tags? }] }.
    // Tags are stored as a document flag (actors and scenes). Validates everything before writing.
    case "sort.updateDocs": {
      if (!game.user?.isGM) throw new Error("Only the GM can rename or tag")
      const type = msg.docType === "Scene" ? "Scene" : msg.docType === "Actor" ? "Actor" : null
      if (!type) throw new Error("Bad document type: " + msg.docType)
      const coll = type === "Actor" ? game.actors : game.scenes
      const list = Array.isArray(msg.updates) ? msg.updates : []
      for (const u of list) if (!coll.get(u?.id)) throw new Error(`${type} ${u?.id} no longer exists — refresh and try again`)
      const changes = []
      for (const u of list) {
        const c = { _id: u.id }
        if (typeof u.name === "string" && u.name.trim()) c.name = u.name.trim()
        if (Array.isArray(u.tags)) c[`flags.${MOD}.tags`] = u.tags.map(t => String(t).trim()).filter(Boolean)
        if (Object.keys(c).length > 1) changes.push(c)
      }
      const cls = type === "Actor" ? Actor : Scene
      for (let i = 0; i < changes.length; i += 100) await cls.updateDocuments(changes.slice(i, i + 100))
      return bridge.reply(msg.reqId, { type: "sort.updated", updated: changes.length, ...sortInventory() })
    }

    // ── File sorter (RealmScreen Foundry Library ▸ Files) ──────────
    // scan = read-only; probe = tiny test files under <root>/_sorter;
    // move/resume = one crash-safe batch (see fsRunInflight).
    case "files.scan": {
      if (!game.user?.isGM) throw new Error("Only the GM can scan files")
      const result = await fsWithLock(() => fsScan(msg))
      return bridge.reply(msg.reqId, { type: "files.scanned", ...result })
    }
    case "files.probe": {
      if (!game.user?.isGM) throw new Error("Only the GM can test uploads")
      const caps = await fsWithLock(() => fsProbe(msg))
      return bridge.reply(msg.reqId, { type: "files.probed", probe: caps })
    }
    case "files.move": {
      if (!game.user?.isGM) throw new Error("Only the GM can move files")
      const result = await fsWithLock(() => fsMove(msg))
      return bridge.reply(msg.reqId, { type: "files.moved", ...result })
    }
    case "files.resume": {
      if (!game.user?.isGM) throw new Error("Only the GM can move files")
      const result = await fsWithLock(() => fsRunInflight())
      return bridge.reply(msg.reqId, { type: "files.moved", ...result })
    }
    case "files.markLeftovers": {
      if (!game.user?.isGM) throw new Error("Only the GM can do this")
      const result = await fsWithLock(() => fsMarkLeftovers(msg))
      return bridge.reply(msg.reqId, { type: "files.marked", ...result })
    }
    case "files.status": {
      return bridge.reply(msg.reqId, { type: "files.status", ...fsStatus() })
    }

    default:
      throw new Error("Unknown command: " + msg.type)
  }
}

// ──────────────────────────────────────────────────────────────
// Indicator pill (bottom-left of Foundry's UI)
// ──────────────────────────────────────────────────────────────

function ensureIndicator() {
  let el = document.getElementById("pendant-bridge-indicator")
  if (!el) {
    el = document.createElement("div")
    el.id = "pendant-bridge-indicator"
    document.body.appendChild(el)
  }
  return el
}

// Only a GM ever sees it, and only while the link is down — no pill = linked.
function updateIndicator(connected) {
  const enabled = game.settings.get(MOD, "enabled")
  if (!enabled || connected || !game.user?.isGM) { document.getElementById("pendant-bridge-indicator")?.remove(); return }
  const el = ensureIndicator()
  el.classList.remove("is-on")
  el.classList.add("is-off")
  el.textContent = "Pendant offline"
}

// ──────────────────────────────────────────────────────────────
// Anti-Hammer Space — world-authoritative state + on-sheet panel
// ──────────────────────────────────────────────────────────────
// The numbers are NOT recomputed independently on each viewer's machine. The GM
// client is the single authority: it recomputes a bag's totals whenever an input
// changes (items / capacity / rules) and writes them to the actor as world data
// (flag `ah`), which Foundry syncs to everyone. Every surface — each player's
// sheet panel and the DM app — then READS that one stored value, so it is
// consistent for the whole table and persists in the world.
//
// The sheet panel must still render in the browser (Foundry has no server-side
// sheet rendering), but it only DISPLAYS the stored authority; it falls back to a
// live compute only when no value has been written yet (e.g. before the GM is on).

function ahAnyActiveGM() { try { return game.users.some(u => u.active && u.isGM) } catch { return false } }
/** GM-authoritative reconcile (SHEET-INDEPENDENT, runs from the recompute hooks): clear dnd5e
 *  system.equipped on any item the validator EVICTED, prune the ahEquip flag, and drop orphaned
 *  ahPlace unit keys. Idempotent — guards make repeat runs no-ops so there's no hook loop. */
async function ahReconcileEquip(actor) {
  if (!game.user?.isGM || !actor) return
  if (actor.type === "group" || actor.type === "party") return
  const metaById = {}, byId = {}
  for (const it of actor.items) { byId[it.id] = true; try { metaById[it.id] = ahMeta(it) } catch { metaById[it.id] = { equipSlots: [] } } }
  let eq; try { eq = ahBuildEquip(actor, metaById, byId) } catch { return }
  // equipped sync + ahEquip prune: any saved-equipped id not in the validated set was evicted
  let savedEq = {}; try { savedEq = actor.getFlag(MOD, "ahEquip") || {} } catch {}
  const savedIds = new Set([...Object.keys(savedEq.worn || {}), ...(Array.isArray(savedEq.back) ? savedEq.back : [])])
  const nowIds = new Set(Object.keys(eq.worn).concat(eq.back))
  let eqChanged = savedIds.size !== nowIds.size
  for (const id of savedIds) if (!nowIds.has(id)) { eqChanged = true; const it = actor.items.get(id); if (it && it.system && ("equipped" in it.system) && it.system.equipped) { try { await it.update({ "system.equipped": false }) } catch {} } }
  if (eqChanged) { try { await ahSaveEquipObj(actor, eq.worn, eq.back) } catch {} }
  // prune orphaned ahPlace unit keys (deleted items / shrunk bundles / now-worn)
  try {
    const cfg = AH.cfg(), valid = new Set()
    for (const it of actor.items) {
      if (!AH.counted(it, cfg) || nowIds.has(it.id)) continue
      const bi = ahBundleInfo(it, cfg)
      if (bi.active && bi.count > 1) { for (let k = 0; k < bi.count; k++) valid.add(it.id + "#" + k) } else valid.add(it.id)
    }
    const place = actor.getFlag(MOD, "ahPlace") || {}, keys = Object.keys(place)
    const keep = keys.filter(k => valid.has(k))
    if (keep.length !== keys.length) { const np = {}; for (const k of keep) np[k] = place[k]; await actor.setFlag(MOD, "ahPlace", np) }
  } catch {}
}

/** Persist a bag's authoritative totals onto the actor. GM-only; no-op if unchanged. */
async function ahRecomputeActor(actor) {
  if (!game.user?.isGM || !actor) return
  if (actor.type === "group" || actor.type === "party") return
  try { await ahReconcileEquip(actor) } catch {}   // clear stale equipped + prune flags (no open sheet needed)
  let s
  try { s = AH.actorSummary(actor, AH.cfg()) } catch (e) { console.warn("[pendant-bridge] AH recompute failed", actor?.id, e); return }
  const next = { used: s.used, capacity: s.capacity, overflow: s.overflow, free: s.free, itemCount: s.itemCount, capacityOverride: s.capacityOverride }
  let cur = null
  try { cur = actor.getFlag(MOD, "ah") } catch {}
  if (cur && cur.used === next.used && cur.capacity === next.capacity && cur.overflow === next.overflow
      && cur.itemCount === next.itemCount && cur.capacityOverride === next.capacityOverride) return  // unchanged → skip the write
  next.computedAt = Date.now()
  try { await ahSetFlagQuiet(actor, "ah", next) }   // stored totals only — never worth a whole-sheet re-render
  catch (e) { console.warn("[pendant-bridge] AH persist failed", actor?.id, e) }
}

/** Recompute every actor's bag (GM-only). Used on boot + after a rule change. */
async function ahRecomputeAll() {
  if (!game.user?.isGM) return
  for (const a of game.actors) { try { await ahRecomputeActor(a) } catch {} }
}

/** True when an actor `changes` payload actually touched our capacity flag. */
function ahCapacityChanged(changes) {
  try {
    const f = changes?.flags?.[MOD]
    return !!f && ("capacity" in f || "-=capacity" in f)
  } catch { return false }
}

/** Rule change → GM re-persists every bag, and all clients re-render open sheets. */
function ahOnConfigChanged() {
  ahRecomputeAll().catch(() => {})
  ahRerenderSheets()
}

/** The numbers a surface shows: the stored authority, or a live compute as fallback. */
function ahStateOf(actor) {
  const live = AH.actorSummary(actor, AH.cfg())   // breakdown + fallback (deterministic from world data)
  let stored = null
  try { stored = actor.getFlag(MOD, "ah") } catch {}
  if (stored && typeof stored.used === "number") {
    return {
      ...live,
      used: stored.used,
      capacity: stored.capacity != null ? stored.capacity : live.capacity,
      overflow: stored.overflow != null ? stored.overflow : live.overflow,
      free: stored.free != null ? stored.free : live.free,
      itemCount: stored.itemCount != null ? stored.itemCount : live.itemCount,
    }
  }
  return live
}

function ahFmt(n) {
  const r = Math.round(Number(n) * 100) / 100
  return String(Number.isFinite(r) ? r : 0)
}

// ── hex inventory puzzle (model A: shaped items dragged into a 4-tall comb) ──
// The bag is a 4-row honeycomb that grows rightward (one column = 4 hexes) and
// scrolls horizontally. It starts EMPTY: the actor's owner drags each item in;
// an item occupies a SHAPE of connected hexes sized to its space cost; it only
// drops where the shape fits empty cells (R rotates). Placements persist in the
// owner-writable actor flag `ahPlace` ({itemId:{col,row,rot}}); the authoritative
// totals (used/capacity/overflow) still come from the GM-written `ah` flag.
const AH_COLORS = ["#4d83c4", "#9a5cc6", "#5aa84a", "#cf9a3a", "#c45f7e", "#6f78cf", "#3aa9b3", "#c9a13f", "#a06bce", "#7fb04a", "#cf7a3a", "#5bb0a0"]
function ahColorFor(id) { const s = String(id || ""); let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return AH_COLORS[h % AH_COLORS.length] }
function ahHashOf(s) { s = String(s || ""); let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return h }
function ahShort(name) { const w = String(name || "").trim().split(/\s+/)[0] || ""; return w.length > 7 ? w.slice(0, 6) + "…" : w }
/** Short at-a-glance mark for a packed shape (full name lives in the legend). */
function ahMark(name) { const ws = String(name || "").trim().split(/\s+/).filter(Boolean); if (!ws.length) return "?"; if (ws.length === 1) return ws[0].slice(0, 2).toUpperCase(); return (ws[0][0] + ws[1][0]).toUpperCase() }
function ahCellSize(it) { return Math.max(1, Math.ceil(Number(it.spaces) || 0)) }

// Tray grouping by carry type (interim — the full rules engine refines this later).
const AH_GROUP_ORDER = ["Weapons", "Equipment", "Containers", "Consumables", "Tools", "Loot", "Other"]
function ahCarryGroup(type) {
  switch (type) {
    case "weapon": return "Weapons"
    case "equipment": return "Equipment"
    case "container": case "backpack": case "equipmentpack": return "Containers"
    case "consumable": return "Consumables"
    case "tool": return "Tools"
    case "loot": return "Loot"
    default: return "Other"
  }
}

// Shape library by cell-count (cube-coord offsets); fallback = straight line.
const AH_SHAPES = {
  1: [[[0, 0, 0]]],
  2: [[[0, 0, 0], [1, -1, 0]]],
  3: [[[0, 0, 0], [1, -1, 0], [2, -2, 0]], [[0, 0, 0], [1, -1, 0], [1, 0, -1]]],
  4: [[[0, 0, 0], [1, -1, 0], [1, 0, -1], [2, -1, -1]], [[0, 0, 0], [1, -1, 0], [2, -2, 0], [1, 0, -1]]],
  5: [[[0, 0, 0], [1, -1, 0], [2, -2, 0], [1, 0, -1], [2, -1, -1]]],
  6: [[[0, 0, 0], [1, -1, 0], [2, -2, 0], [0, 1, -1], [1, 0, -1], [2, -1, -1]]],
}
function ahShapeFor(size, h) {
  size = Math.max(1, size | 0)
  const lib = AH_SHAPES[size]; if (lib) return lib[(((h | 0) % lib.length) + lib.length) % lib.length]
  // Any larger size → a COMPACT blob (≤4 tall, laid out column-major exactly like the
  // bag's own cells) so it always fits the grid instead of a long unplaceable line.
  const H = Math.min(4, size), cells = []
  for (let i = 0; i < size; i++) cells.push(ahOToC(Math.floor(i / H), i % H))
  const o = cells[0]
  return cells.map(c => [c[0] - o[0], c[1] - o[1], c[2] - o[2]])
}

// cube ↔ odd-r offset, rotation, placement cells
function ahOToC(col, row) { const x = col - (row - (row & 1)) / 2, z = row; return [x, -x - z, z] }
function ahCToO(c) { return { col: c[0] + (c[2] - (c[2] & 1)) / 2, row: c[2] } }
function ahRotCW(c) { return [-c[2], -c[0], -c[1]] }
function ahRotN(c, n) { let r = c; n = ((n % 6) + 6) % 6; for (let i = 0; i < n; i++) r = ahRotCW(r); return r }
function ahCellsFor(item, anchor, rot) {
  const ac = ahOToC(anchor.col, anchor.row)
  return item.shape.map(o => { const r = ahRotN(o, rot); return ahCToO([ac[0] + r[0], ac[1] + r[1], ac[2] + r[2]]) })
}

// board geometry — 4 rows tall, ceil(capacity/4) columns; the valid cells are the
// first `capacity` cells filled column-by-column (so the last column may be short).
/** How tall a worn bag's grid is: a small bag is drawn compact (a pouch = two hexes side by side, a quiver or
 *  scroll case a block two tall) instead of a thin 4-tall strip; anything over 6 spaces keeps the 4-tall comb. */
function ahBagRows(cap) { return cap <= 2 ? 1 : cap <= 6 ? 2 : 4 }
function ahGeom(capacity, rows) {
  const S = 22, HW = Math.sqrt(3) * S, ROWS = rows || 4
  const COLS = Math.max(1, Math.ceil((capacity || 0) / ROWS))
  const originX = HW / 2 + 3, originY = S + 3
  const width = originX + HW * (COLS - 1 + (ROWS > 1 ? 0.5 : 0)) + HW / 2 + 4
  const height = originY + 1.5 * S * (ROWS - 1) + S + 4
  return { S, HW, ROWS, COLS, originX, originY, width, height }
}
function ahValidCells(capacity, rows) {
  const list = [], set = new Set(), R = rows || 4
  for (let i = 0; i < capacity; i++) { const col = Math.floor(i / R), row = i % R; list.push({ col, row }); set.add(col + "," + row) }
  return { list, set }
}
function ahCenter(g, col, row) { return { x: g.originX + g.HW * (col + 0.5 * (row & 1)), y: g.originY + 1.5 * g.S * row } }
function ahPts(cx, cy, s) { let p = ""; for (let i = 0; i < 6; i++) { const a = (60 * i - 90) * Math.PI / 180; p += (cx + s * Math.cos(a)).toFixed(1) + "," + (cy + s * Math.sin(a)).toFixed(1) + " " } return p.trim() }
function ahEscX(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;") }

/** Read the saved placements, keeping only ones that still fit (in-board, no overlap). */
function ahBuildPlaced(actor, unitById, validSet) {
  let place = {}; try { place = actor.getFlag(MOD, "ahPlace") || {} } catch {}
  if (!place || typeof place !== "object") place = {}
  const placed = new Map(), occ = new Set()
  for (const id of Object.keys(place)) {
    const it = unitById[id]; if (!it) continue   // id is a unit id (bundle "itemId#k" or plain itemId)
    const p = place[id]; if (!p || p.col == null) continue
    const cs = ahCellsFor(it, { col: p.col, row: p.row }, p.rot | 0)
    let ok = true
    for (const c of cs) { const k = c.col + "," + c.row; if (!validSet.has(k) || occ.has(k)) { ok = false; break } }
    if (!ok) continue
    for (const c of cs) occ.add(c.col + "," + c.row)
    placed.set(id, { col: p.col, row: p.row, rot: p.rot | 0 })
  }
  return placed
}
function ahOcc(ctx, excludeId) {
  const m = new Set()
  ctx.placed.forEach((p, id) => { if (id === excludeId) return; const u = ctx.unitById[id]; if (!u) return; for (const c of ahCellsFor(u, p, p.rot)) m.add(c.col + "," + c.row) })
  return m
}
function ahValid(ctx, cs, excludeId) {
  const occ = ahOcc(ctx, excludeId)
  for (const c of cs) { const k = c.col + "," + c.row; if (!ctx.validSet.has(k) || occ.has(k)) return false }
  return true
}
// Can this item be packed in the bag at all? Worn-only gear (armor/clothing/containers,
// or a DM `baggable:false` override) can't — it must be worn, never bagged.
function ahCanBag(ctx, id) { const u = ctx.unitById && ctx.unitById[id]; const m = ctx.metaById && ctx.metaById[u ? u.itemId : id]; return !m || m.baggable !== false }
// (v0.75) The single fit predicate: does item `realId` belong in a container described by {class,types}?
//   class ∈ item.storageTypes (or, for a class-less mount/world/custom bin, the legacy `baggable`),
//   AND the length class allows that container class, AND the legacy type-narrowing (bandolier=potions,
//   quiver=ammo …) still passes. Used by EVERY bin/container check so merged & separate agree.
/** Load the GM's "what goes in what" table into the rules (ah-carry-model.js). */
function ahStoreSync() { try { setStoreRules(game.settings.get(MOD, "ahStoreRules")) } catch { setStoreRules(null) } }
function ahStoreReply() { let custom = false; try { custom = Object.keys(game.settings.get(MOD, "ahStoreRules") || {}).length > 0 } catch {} return { type: "antihammer.store", rules: storeRules(), defaults: DEFAULT_STORE_RULES, groups: ITEM_GROUPS, classes: STORE_CLASSES, classTakes: CLASS_TAKES, custom } }
function ahFitsCont(ctx, realId, c) { return !ahFitWhy(ctx, realId, c) }
/** Why it can't go in ("" = it can): the words shown while dragging and in the menus (ah-carry-model.js fitReason). */
function ahFitWhy(ctx, realId, c) {
  const u = ctx.unitById && (ctx.unitById[realId] || ctx.unitById[realId + "#0"])
  return fitReason(ctx.metaById && ctx.metaById[realId], (c && c.types) ? ahTagFor(ctx, realId) : "general", u ? (Number(u.spaces) || 1) : 1, c || {})
}
// ── bagMode: container type-restriction enforcement (merged vs separate) ─────
/** Coarse type tag a dnd5e item maps to (referenced by a container's accepted `types`). */
function ahItemTypeTag(item) {
  try { return typeTag({ type: item && item.type, sub: (((item.system || {}).type) || {}).value, name: item && item.name }) } catch { return "general" }
}
/** Equipped storage as { cap, types } — add-on gear (catalog) + container ITEMS (accept anything). */
function ahBagContainers(ctx) {
  const out = [], cat = ahGearCatalog()
  for (const g of ahGearList(ctx.actor)) { const c = cat[g.kind]; const cap = Number(c && c.storage) || 0; if (cap > 0) out.push({ cap, types: (c && c.types) || null, class: (c && c.class) || null }) }
  const capEach = Number(ctx.capEach) || 0
  if (capEach > 0) for (const id of ahContIds(ctx)) { const sp = ahContSpec(ctx, id); if (sp.cap > 0) out.push({ cap: sp.cap, types: sp.types, class: sp.class }) }
  // Strength bonus = extra general capacity (matches the grid's baseBag + ahStrBonus), so the
  // separate-mode greedy total never disagrees with the number of hexes drawn.
  if (out.length) { const sb = ahStrBonus(ctx.actor, ctx.cfg || AH.cfg()); if (sb > 0) out.push({ cap: sb, types: null, class: "Pack" }) }
  return out
}
function ahTagFor(ctx, realId) { try { return ahItemTypeTag(ctx.actor.items.get(realId)) } catch { return "general" } }
/** SEPARATE mode: can every packed unit PLUS `candId` be greedily assigned to a container
 *  (by spaces + accepted type)? Specific containers fill before catch-all ones. */
function ahSeparateFits(ctx, candId) {
  const conts = ahBagContainers(ctx).map(c => ({ cap: c.cap, types: c.types, class: c.class, used: 0 }))
  if (!conts.length) return true
  const ids = new Set(ctx.placed ? Array.from(ctx.placed.keys()) : []); ids.add(candId)
  const units = Array.from(ids).map(id => ctx.unitById[id]).filter(Boolean).sort((a, b) => (b.spaces || 1) - (a.spaces || 1))
  for (const u of units) {
    const sp = u.spaces || 1
    const fit = conts.filter(c => ahFitsCont(ctx, u.itemId || u.id, c) && c.used + sp <= c.cap)
      .sort((a, b) => (a.types ? a.types.length : 99) - (b.types ? b.types.length : 99))
    if (!fit.length) return false
    fit[0].used += sp
  }
  return true
}
/** bagMode gate for ADDING a unit to the bag (extends ahCanBag). */
function ahBagAccepts(ctx, id) {
  if (!ahCanBag(ctx, id)) return false
  const conts = ahBagContainers(ctx); if (!conts.length) return true
  if (ctx.separate) return ahSeparateFits(ctx, id)
  const u = ctx.unitById && ctx.unitById[id], realId = u ? u.itemId : id
  return conts.some(c => ahFitsCont(ctx, realId, c))   // merged: any container accepts it
}

/** SVG for one packed item's footprint in the "constellation" look (the user's hex-bag inspiration):
 *  small glowing hexes joined by connector bonds. The whole shape is the drag handle (data-item on
 *  every hex + bond). `centers` = pre-filtered valid cell centres. Returns the centroid for the mark. */
function ahItemHexSVG(g, centers, color, uid, canArrange) {
  const di = ' data-item="' + ahEscX(uid) + '" style="cursor:' + (canArrange ? "grab" : "default") + ";filter:drop-shadow(0 0 4px " + color + ')"'
  let svg = "", sx = 0, sy = 0
  // bonds first (under the hexes) — link hex-adjacent cells of THIS item (pointy-top: every
  // neighbour centre is HW = √3·S away), so a multi-cell item reads as one bonded cluster
  for (let i = 0; i < centers.length; i++) for (let j = i + 1; j < centers.length; j++) {
    const dx = centers[j].x - centers[i].x, dy = centers[j].y - centers[i].y, d = Math.hypot(dx, dy)
    if (d < g.HW * 1.18) {
      const mx = (centers[i].x + centers[j].x) / 2, my = (centers[i].y + centers[j].y) / 2, ang = (Math.atan2(dy, dx) * 180 / Math.PI).toFixed(1)
      const bl = g.S * 0.66, bw = g.S * 0.4
      svg += '<rect x="' + (mx - bl / 2).toFixed(1) + '" y="' + (my - bw / 2).toFixed(1) + '" width="' + bl.toFixed(1) + '" height="' + bw.toFixed(1) + '" rx="' + (bw / 2).toFixed(1) + '" transform="rotate(' + ang + " " + mx.toFixed(1) + " " + my.toFixed(1) + ')" fill="' + color + '"' + di + "/>"
    }
  }
  // the hexes, shrunk so the bonds + gaps read like the inspiration, each softly glowing
  for (const ct of centers) {
    svg += '<polygon points="' + ahPts(ct.x, ct.y, g.S * 0.8) + '" fill="' + color + '" stroke="rgba(0,0,0,.45)" stroke-width="1.5"' + di + "/>"
    sx += ct.x; sy += ct.y
  }
  return { svg, cx: sx / centers.length, cy: sy / centers.length, n: centers.length }
}

function ahBoardSVG(ctx) {
  const g = ctx.geom
  const names = []; ctx.placed.forEach((p, id) => { const u = ctx.unitById[id]; if (u) names.push(u.name) })
  const aria = "Item bag, " + (names.length ? names.length + " packed: " + names.join(", ") : "empty")
  let s = '<svg class="ah-svg" role="img" aria-label="' + ahEscX(aria) + '" width="' + g.width.toFixed(0) + '" height="' + g.height.toFixed(0) + '">'
  for (const c of ctx.validList) { const ct = ahCenter(g, c.col, c.row); s += '<polygon points="' + ahPts(ct.x, ct.y, g.S) + '" fill="rgba(0,0,0,0.26)" stroke="rgba(236,233,223,0.13)" stroke-width="2"/>' }
  ctx.placed.forEach((p, id) => {
    const it = ctx.unitById[id]; if (!it) return
    const centers = []
    for (const c of ahCellsFor(it, p, p.rot)) if (ctx.validSet.has(c.col + "," + c.row)) centers.push(ahCenter(g, c.col, c.row))
    if (!centers.length) return
    const r = ahItemHexSVG(g, centers, it.color, id, ctx.canArrange); s += r.svg
    // white mark with a dark halo so the 1–2 letter label stays legible on ANY item colour
    s += '<text x="' + r.cx.toFixed(1) + '" y="' + (r.cy + 3).toFixed(1) + '" text-anchor="middle" font-size="10" font-weight="700" fill="#fff" stroke="rgba(0,0,0,.62)" stroke-width="2.6" stroke-linejoin="round" paint-order="stroke" style="pointer-events:none">' + ahEscX(ahMark(it.name)) + "</text>"
  })
  if (ctx.held && ctx.hover) {
    const canBag = ahBagAccepts(ctx, ctx.held.item.id)
    const fit = canBag ? ahSnapPlace(ctx, ctx.held.item, ctx.hover, ctx.held.rot) : null
    const cs = fit ? ahCellsFor(ctx.held.item, fit, ctx.held.rot) : ahCellsFor(ctx.held.item, ctx.hover, ctx.held.rot)
    const ok = !!fit
    let hx = 0, hy = 0, hn = 0
    for (const c of cs) {
      if (!ctx.validSet.has(c.col + "," + c.row)) continue
      const ct = ahCenter(g, c.col, c.row)
      s += '<polygon points="' + ahPts(ct.x, ct.y, g.S) + '" fill="' + (ok ? "rgba(121,189,102,.45)" : "rgba(216,97,95,.45)") + '" stroke="' + (ok ? "#79bd66" : "#d8615f") + '" stroke-width="2.5" style="pointer-events:none"/>'
      hx += ct.x; hy += ct.y; hn++
    }
    // non-colour drop cue: ✓ fits / ✕ no room at the preview centroid
    if (hn) s += '<text x="' + (hx / hn).toFixed(1) + '" y="' + (hy / hn + 5).toFixed(1) + '" text-anchor="middle" font-size="15" font-weight="700" fill="#fff" stroke="rgba(0,0,0,.6)" stroke-width="3" stroke-linejoin="round" paint-order="stroke" style="pointer-events:none">' + (ok ? "✓" : "✕") + "</text>"
  }
  return s + "</svg>"
}

/** Colour legend under the bag: each packed item = swatch + full name + space cost. */
function ahLegendHTML(ctx, onlyBin) {
  if (ctx.v2) return ""   // new look: names are on the shapes; no legend
  const rows = []
  ctx.placed.forEach((p, id) => { const it = ctx.unitById[id]; if (!it || (p && p.of)) return; const b = p && ctx.binById && ctx.binById[p.bin]; if (b && b.zone === "storage") return; rows.push({ it, bin: p && p.bin }) })   // (v0.79) bag legend only — stored items are managed in their own container grids
  if (!rows.length) return ""
  rows.sort((a, b) => (ctx.separate ? String(a.bin || "").localeCompare(String(b.bin || "")) : 0) || (a.it.name || "").localeCompare(b.it.name || ""))
  return rows.map(({ it, bin }) => {
    const bi = ctx.byId[it.itemId]
    const canUse = ctx.canArrange && (((bi && bi.type === "consumable") && (bi.qty || 0) >= 1) || (it.uses && it.uses.value > 0))
    const use = canUse ? '<button type="button" class="ah-use" data-use="' + ahEscX(it.itemId) + '" aria-label="' + ahEscX((it.uses ? "Spend a charge of " : "Use one ") + it.name) + '" title="' + (it.uses ? "Spend a charge" : "Use one (−1)") + '">use</button>' : ""
    const ch = it.uses ? ' <span class="ah-leg-ch" title="charges">' + it.uses.value + (it.uses.max ? "/" + it.uses.max : "") + "</span>" : ""
    const unpack = ctx.canArrange ? '<button type="button" class="ah-leg-x" data-unpack="' + ahEscX(it.uid) + '" aria-label="' + ahEscX("Take " + it.name + " out of the bag") + '" title="Unpack to loose">' + ahIcon("undo") + "</button>" : ""
    // compact chip: swatch · name (which bin + size are already obvious from the per-container grids)
    return '<span class="ah-leg" title="' + ahEscX(it.name + (bin && ctx.binById && ctx.binById[bin] ? " (" + ctx.binById[bin].label + ")" : "")) + '"><i class="ah-leg-sw" style="background:' + it.color + '"></i><span class="ah-leg-nm">' + ahEscX(it.name) + (it.bundleQty != null ? ' <span class="ah-leg-bq">·' + it.bundleQty + "</span>" : "") + ch + "</span>" + use + unpack + "</span>"
  }).join("")
}
function ahRenderBoard(ctx) {
  if (ctx.separate) {
    for (const bin of (ctx.bins || [])) {
      const h = ctx.binHolders && ctx.binHolders[bin.binId]; if (h) h.innerHTML = (ctx.v2 && bin.cap > AH_V2_LIST_AT) ? ahV2BigListHTML(ctx, bin) : ahBinBoardSVG(ctx, bin)
      const ce = ctx.binCapEls && ctx.binCapEls[bin.binId]
      if (ce) { let used = 0; ctx.placed.forEach((p, uid) => { if (p.bin === bin.binId && !p.of) { const u = ctx.unitById[uid]; if (u) used += (Number(u.spaces) || 0) } }); ce.textContent = ahFmt(used) + " / " + ahFmt(bin.cap); if (ctx.v2) { const full = used >= bin.cap && bin.cap > 0; ce.classList.toggle("ah2-full", full); ce.title = full ? "Packed full" : (ahFmt(Math.max(0, bin.cap - used)) + " spaces free") } }
      const card = ctx.binCards && ctx.binCards[bin.binId]
      if (card) { const active = !!(ctx.held && ctx.hoverBin === bin.binId), ok = active && !!ahSepDropTarget(ctx, bin, ctx.held.id, ctx.held.rot, ctx.hoverCell); card.classList.toggle("drop-ok", active && ok); card.classList.toggle("drop-no", active && !ok); const hint = !!(ctx.held && ctx.canBins); card.classList.toggle("can", hint && ctx.canBins.has(bin.binId)); card.classList.toggle("cant", hint && !ctx.canBins.has(bin.binId)) }
      const bl = ctx.binLegendEls && ctx.binLegendEls[bin.binId]; if (bl) bl.innerHTML = ahLegendHTML(ctx, bin.binId)
    }
    if (ctx.legendEl) ctx.legendEl.innerHTML = ahLegendHTML(ctx)
    return
  }
  if (ctx.holder) ctx.holder.innerHTML = ahBoardSVG(ctx)
  if (ctx.legendEl) ctx.legendEl.innerHTML = ahLegendHTML(ctx)
}
const AH_CARRY_ORDER = ["Weapon", "Armor", "Clothing", "Container", "Tool", "Consumable", "Treasure", "Cargo", "Miscellaneous"]
const AH_SIZE_OPTS = ["Tiny", "Small", "Medium", "Large", "Huge"]
const AH_CARRY_OPTS = ["Weapon", "Armor", "Clothing", "Tool", "Consumable", "Container", "Cargo", "Treasure", "Miscellaneous"]
const AH_SLOT_OPTS = ["Head", "Face", "Neck", "Chest", "Back", "Belt", "Left Hip", "Right Hip", "Left Hand", "Right Hand", "Feet", "Left Ring", "Right Ring"]
/** GM helper: patch one field of an item's `meta` override flag (null clears the field). */
async function ahSetMetaField(item, field, value) {
  try {
    const cur = (item.flags && item.flags[MOD] && item.flags[MOD].meta) || {}
    const next = Object.assign({}, cur)
    if (value == null || value === "" || (Array.isArray(value) && !value.length)) delete next[field]
    else next[field] = value
    if (Object.keys(next).length) await item.setFlag(MOD, "meta", next)
    else await item.unsetFlag(MOD, "meta")
  } catch (e) { console.warn("[pendant-bridge] AH setMeta failed", e) }
}
const _ahTrayOpen = {}   // per-actor Set of expanded loose-tray categories (persists across re-renders)
function ahRenderTray(ctx) {
  if (!ctx.trayEl) return
  // loose = bag units not packed (and not the one being dragged). Bundled stacks show
  // one chip per bundle.
  const units = (ctx.units || []).filter(u => (!ctx.placed.has(u.uid) || (ctx.placed.get(u.uid) || {}).of) && !(ctx.held && ctx.held.id === u.uid))
  if (!units.length) { ctx.trayEl.innerHTML = ctx.v2 ? "" : '<span class="ah-tray-empty">Nothing loose. Everything is worn or packed.</span>'; return }
  if (ctx.v2) { ctx.trayEl.innerHTML = ahV2NotPackedHTML(ctx, units); return }
  const groups = {}
  for (const u of units) { const ct = (ctx.metaById[u.itemId] && ctx.metaById[u.itemId].carryType) || "Miscellaneous"; (groups[ct] = groups[ct] || []).push(u) }
  // open/closed state persists per actor; first paint opens the small groups (big stacks stay a pill)
  const aid = (ctx.actor && ctx.actor.id) || "_"
  let openSet = _ahTrayOpen[aid]
  if (!openSet) { openSet = _ahTrayOpen[aid] = new Set(); for (const g of AH_CARRY_ORDER) { const a = groups[g]; if (a && a.length && a.length <= 8) openSet.add(g) } }
  let h = ""
  for (const g of AH_CARRY_ORDER) {
    const arr = groups[g]; if (!arr || !arr.length) continue
    arr.sort((a, b) => (a.name || "").localeCompare(b.name || "") || (a.bundleIdx || 0) - (b.bundleIdx || 0))
    const open = openSet.has(g), label = g === "Miscellaneous" ? "Other" : g
    // a compact category PILL in a flowing row; click → its items drop in inline right after it
    h += '<button type="button" class="ah-tcat' + (open ? " open" : "") + '" data-cat="' + ahEscX(g) + '" aria-expanded="' + (open ? "true" : "false") + '" title="' + ahEscX((open ? "Hide " : "Show ") + arr.length + " " + label.toLowerCase()) + '"><span class="ah-tcat-nm">' + ahEscX(label) + '</span><span class="ah-tcat-n">' + arr.length + "</span>" + ahIcon("caret", "ah-tcat-car") + "</button>"
    for (const u of arr) {
      const m = ctx.metaById[u.itemId] || {}
      const tag = (m.baggable === false ? '<span class="ah-tray-tag wear" title="Worn only. It can only be equipped on the body, never put in the bag">worn only</span>' : "")
        + (m.ignoreSlot ? '<span class="ah-tray-tag free" title="Doesn\'t need a slot, so it won\'t count as overflow">no slot</span>' : "")
        + (u.bundleCount > 1 ? '<span class="ah-tray-tag bundle" title="One bundle of ' + u.bundleQty + ' (' + (u.bundleIdx + 1) + ' of ' + u.bundleCount + ')">×' + u.bundleQty + "</span>" : "")
      const tip = (m.size || "") + (u.bundleCount > 1 ? " · bundle " + (u.bundleIdx + 1) + "/" + u.bundleCount + " (" + u.bundleQty + ")" : "") + (m.baggable === false ? " · wear only" : "") + (m.ignoreSlot ? " · no slot needed" : "") + (m.needsBackPoint ? " · needs a Back point" : "")
      const bi = ctx.byId[u.itemId]
      const canUse = ctx.canArrange && ((bi && bi.type === "consumable" && (bi.qty || 0) >= 1) || (u.uses && u.uses.value > 0))
      const useBtn = canUse ? '<button type="button" class="ah-use" data-use="' + ahEscX(u.itemId) + '" aria-label="' + ahEscX((u.uses ? "Spend a charge of " : "Use one ") + u.name) + '" title="' + (u.uses ? "Spend a charge" : "Use one (−1)") + '">use</button>' : ""
      const ch = u.uses ? ' <span class="ah-tray-ch" title="charges">' + u.uses.value + (u.uses.max ? "/" + u.uses.max : "") + "</span>" : ""
      const kb = ctx.canArrange ? ' tabindex="0" aria-label="' + ahEscX("Stow " + u.name + ". Press Enter to pack it into the bag") + '"' : ""
      h += '<div class="ah-tray-it' + (open ? "" : " collapsed") + '" data-cat="' + ahEscX(g) + '" data-tray="' + ahEscX(u.uid) + '"' + (ctx.canArrange ? ' style="cursor:grab"' : "") + kb + ' title="' + ahEscX(tip) + '">' + ahArtThumb(u.img, u.color, "stack") + '<span class="ah-tray-nm">' + ahEscX(u.name) + "</span>" + ch + tag + '<span class="ah-tray-sz">' + ahFmt(u.spaces) + "</span>" + useBtn + "</div>"
    }
  }
  ctx.trayEl.innerHTML = h
}

/** Map a cursor event to the nearest hex (col,row) of a SPECIFIC grid SVG + its geometry. Used for
 *  the merged board AND each separate-mode mini-grid (one geom per bin), so manual placement tracks
 *  the cursor in whichever grid it's over. Returns null if off the grid (beyond the edge slack). */
function ahPixelCellGeom(svg, g, e) {
  if (!svg || !svg.isConnected || !g) return null
  // Map the cursor into the SVG's OWN coordinate space via its screen matrix. This is exact
  // under horizontal scroll, CSS zoom, and the app panel's scale() — unlike a hand-rolled
  // width-ratio, which drifts the preview away from the cursor the more the sheet is scaled.
  let lx, ly
  try {
    const ctm = svg.getScreenCTM(); if (!ctm) return null
    const pt = svg.createSVGPoint(); pt.x = e.clientX; pt.y = e.clientY
    const loc = pt.matrixTransform(ctm.inverse()); lx = loc.x; ly = loc.y
  } catch {
    const r = svg.getBoundingClientRect(); if (!r.width || !r.height) return null
    lx = (e.clientX - r.left) * (g.width / r.width); ly = (e.clientY - r.top) * (g.height / r.height)
  }
  if (lx < -g.HW || lx > g.width + g.HW || ly < -g.S || ly > g.height + g.S) return null   // slack for edge drops
  const px = lx - g.originX, py = ly - g.originY
  // pointy-top pixel → axial → cube → cube-round = the true nearest hex (accurate at edges,
  // unlike the old rectangular-bin guess that could land a cell off and drop the item off-grid).
  const qf = (Math.sqrt(3) / 3 * px - 1 / 3 * py) / g.S
  const rf = (2 / 3 * py) / g.S
  let cx = qf, cz = rf, cy = -cx - cz
  let rx = Math.round(cx), ry = Math.round(cy), rz = Math.round(cz)
  const dx = Math.abs(rx - cx), dy = Math.abs(ry - cy), dz = Math.abs(rz - cz)
  if (dx > dy && dx > dz) rx = -ry - rz; else if (dy > dz) ry = -rx - rz; else rz = -rx - ry
  const cell = ahCToO([rx, ry, rz])
  let row = cell.row; if (row < 0) row = 0; if (row > g.ROWS - 1) row = g.ROWS - 1
  let col = cell.col; if (col < 0) col = 0
  return { col, row }
}
function ahPixelCell(ctx, e) { const svg = ctx.holder && ctx.holder.querySelector(".ah-svg"); return ahPixelCellGeom(svg, ctx.geom, e) }
function ahCellEq(a, b) { if (!a && !b) return true; if (!a || !b) return false; return a.col === b.col && a.row === b.row }
/** The anchor where `item` (at `rot`) actually fits: the hovered cell, else the nearest
 *  open spot within 2 cells. Lets an edge/overhanging drop snap in instead of vanishing. */
function ahSnapPlace(ctx, item, anchor, rot) {
  if (!anchor) return null
  const fits = (col, row) => ahValid(ctx, ahCellsFor(item, { col, row }, rot), null)
  if (fits(anchor.col, anchor.row)) return { col: anchor.col, row: anchor.row }
  for (let d = 1; d <= 2; d++) {
    for (let dr = -d; dr <= d; dr++) for (let dc = -d; dc <= d; dc++) {
      if (Math.max(Math.abs(dr), Math.abs(dc)) !== d) continue
      if (fits(anchor.col + dc, anchor.row + dr)) return { col: anchor.col + dc, row: anchor.row + dr }
    }
  }
  return null
}
/** REPLACE a flag object so REMOVED keys actually go away. setFlag does a recursive MERGE, which
 *  never deletes sub-keys — so unpacking / un-binning silently failed. Here we set each desired key
 *  and emit a `-=key` deletion for every key that's gone, in one update. */
// ── panel-only redraw. Anti-Hammer's own flag writes skip Foundry's whole-sheet re-render
//    (render:false); the updateActor hook (every client) then rebuilds just the Anti-Hammer panel(s)
//    for that actor, once per frame however many writes one action makes. ──
const AH_QUIET = { render: false }
function ahQuietUpdate(actor, upd) { return Promise.resolve(actor.update(upd, AH_QUIET)) }
function ahSetFlagQuiet(actor, key, value) { return ahQuietUpdate(actor, { ["flags." + MOD + "." + key]: value }) }
const _ahRefreshQ = new Map(); let _ahRefreshRaf = 0
function ahActorKey(actor) { return String((actor && (actor.uuid || actor.id)) || "") }
function ahRefreshPanels(actor) {
  if (!actor || typeof document === "undefined") return
  _ahRefreshQ.set(ahActorKey(actor), actor)
  if (_ahRefreshRaf) return
  // a timer, not requestAnimationFrame: rAF never fires in a hidden/background window, which left panels stale
  _ahRefreshRaf = setTimeout(() => {
    _ahRefreshRaf = 0
    const todo = [..._ahRefreshQ.entries()]; _ahRefreshQ.clear()
    for (const [key, a] of todo) {
      if (_ahDrag.active && _ahDrag.actorId === a.id) { _ahDrag.missed = true; continue }   // never rebuild under a live drag
      for (const old of document.querySelectorAll(".ah-panel[data-ah-actor]")) {
        if (old.getAttribute("data-ah-actor") !== key || !old.isConnected) continue
        const look = old.getAttribute("data-ah-look") || "classic"
        let nu; try { nu = ahBuildPanel(a, { v2: look === "new" }) } catch (e) { console.warn("[pendant-bridge] AH panel refresh failed", e); continue }
        nu.setAttribute("data-ah-actor", key); nu.setAttribute("data-ah-look", look)
        const host = old.parentElement
        old.replaceWith(nu)
        if (look === "new") ahV2DecorateNative(ahRowsHost(a, host), nu._ahCtx)
      }
    }
  }, 0)
}
function ahSaveFlagObj(actor, key, obj) {
  try {
    let cur = {}; try { cur = actor.getFlag(MOD, key) || {} } catch {}
    if (!cur || typeof cur !== "object") cur = {}
    obj = obj || {}
    const upd = {}
    for (const k in obj) upd["flags." + MOD + "." + key + "." + k] = obj[k]
    for (const k in cur) if (!(k in obj)) upd["flags." + MOD + "." + key + ".-=" + k] = null   // delete keys no longer present
    if (Object.keys(upd).length) ahQuietUpdate(actor, upd).catch(e => console.warn("[pendant-bridge] AH flag save failed", e))
  } catch (e) { console.warn("[pendant-bridge] AH flag save failed", e) }
}
function ahSavePlace(actor, place) { ahSaveFlagObj(actor, "ahPlace", place) }

/** Auto-pack every baggable bag unit into the grid (first-fit-decreasing). Returns a placement Map. */
function ahAutoPack(ctx) {
  const units = ctx.units.filter(u => ahCanBag(ctx, u.uid))
  units.sort((a, b) => ((b.shape ? b.shape.length : 1) - (a.shape ? a.shape.length : 1)) || String(a.uid).localeCompare(String(b.uid)))   // biggest first packs tighter
  const occ = new Set(), place = new Map()
  const fits = (cells) => { for (const c of cells) { const k = c.col + "," + c.row; if (!ctx.validSet.has(k) || occ.has(k)) return false } return true }
  // honour the container gate so Tidy can't pack what a drag/keyboard add would reject
  const separate = !!ctx.separate
  const conts = ahBagContainers(ctx).map(c => ({ cap: c.cap, types: c.types, class: c.class, used: 0 }))
  const pick = (u) => {   // true = accept (merged / no containers) · a container = accept+consume (separate) · null = reject
    if (!conts.length) return true
    const sp = u.spaces || 1
    if (!separate) return conts.some(c => ahFitsCont(ctx, u.itemId || u.uid, c)) ? true : null
    return conts.filter(c => ahFitsCont(ctx, u.itemId || u.uid, c) && c.used + sp <= c.cap)
      .sort((a, b) => (a.types ? a.types.length : 99) - (b.types ? b.types.length : 99))[0] || null
  }
  for (const u of units) {
    const slot = pick(u); if (!slot) continue   // no container accepts/has room → leave it loose
    let done = false
    for (const cell of ctx.validList) {
      for (let rot = 0; rot < 6; rot++) {
        const cells = ahCellsFor(u, cell, rot)
        if (fits(cells)) { for (const c of cells) occ.add(c.col + "," + c.row); place.set(u.uid, { col: cell.col, row: cell.row, rot }); done = true; break }
      }
      if (done) break
    }
    if (done && separate && slot !== true) slot.used += (u.spaces || 1)   // consume container capacity only when actually placed
  }
  return place
}
/** First valid anchor+rotation where one unit fits the bag (for the keyboard "stow" action). */
function ahFitOne(ctx, unit) {
  if (!ahBagAccepts(ctx, unit.uid)) return null
  for (const cell of ctx.validList) for (let rot = 0; rot < 6; rot++) {
    if (ahValid(ctx, ahCellsFor(unit, cell, rot), null)) return { col: cell.col, row: cell.row, rot }
  }
  return null
}
/** Keyboard "stow" (no drag): pack the unit into the bag if it fits, else equip it to a free slot. */
function ahStowItem(ctx, uid) {
  const u = ctx.unitById[uid]; if (!u) return
  if (ctx.separate) { if (ahStowSep(ctx, uid)) return }
  else { const fit = ahFitOne(ctx, u); if (fit) { ctx.placed.set(uid, fit); ahSavePlace(ctx.actor, ahPlaceObj(ctx)); return } }
  const realId = u.itemId || uid, m = ctx.metaById[realId]
  if (m && (ctx.bundleN[realId] || 1) <= 1) {
    const free = ahFreeBody(ctx, m)
    if (free.size) { let slot = null; for (const s of (m.equipSlots || [])) { const k = AH_SLOT_KEY[s] || s; if (free.has(k)) { slot = k; break } } if (!slot) slot = [...free][0]; ahEquipItem(ctx, realId, slot); return }
  }
  try {
    if (typeof ui !== "undefined" && ui.notifications) {
      let why = "no room in the bag and no free body slot"
      const conts = ahBagContainers(ctx)   // distinguish a type restriction from plain "no space"
      if (conts.length && !conts.some(c => ahFitsCont(ctx, realId, c))) why = "no equipped container can hold this kind of item"
      ui.notifications.warn(u.name + ": " + why + ".")
    }
  } catch {}
}
/** Keyboard "unpack" (no drag): pull a packed item back out to the loose tray. */
function ahUnplaceItem(ctx, uid) { if (!ctx.placed.has(uid)) return; if (ctx.separate) { ahAssignUnit(ctx, uid, null) } else { ctx.placed.delete(uid); ahPersistPlace(ctx) } }

// ════════════════════════════════════════════════════════════════════════════
// SEPARATE bag mode — one mini hex-grid per container (gated to cfg.bagMode === "separate").
// A "bin" is one piece of storage the actor has (a worn container item, an add-on gear
// container, or the Strength bonus). Units are ASSIGNED to a bin — flag `ahPlaceSep` =
// {uid: binId} (owner-writable, kept SEPARATE from merged's `ahPlace` so switching modes never
// clobbers the other) — and AUTO-PACKED within their bin (no manual per-cell arranging, which
// is what keeps the multi-grid drag robust: a drop only has to decide WHICH bin, never WHERE).
// Σ bin.cap === bagCapacity, so the panel's meter/overflow totals are identical to merged.
// Merged mode (the default) never enters any of this code — ctx.separate stays false.
// ════════════════════════════════════════════════════════════════════════════

/** The actor's storage as identified bins (stable id + label + colour + own geometry). Same set
 *  and caps as ahBagContainers, so Σ bin.cap === bagCapacity. */
/** The worn container ITEMS (each one is a bag), and what kind of bag each is (ah-carry-model.js):
 *  a pouch is small, a quiver takes arrows and bolts; anything else is a full pack of the world's size. */
function ahContIds(ctx) { return ahEquippedIds(ctx).filter(id => ctx.metaById[id] && ctx.metaById[id].carryType === "Container") }
function ahContSpec(ctx, id) {
  const m = ctx.metaById[id] || {}, b = m.bag || { cap: null, class: "Pack", types: null, takes: "" }
  return { cap: bagCap(b, ctx.capEach), class: b.class || "Pack", types: b.types || null, takes: b.takes || "" }
}
function ahContCapTotal(ctx) { let n = 0; for (const id of ahContIds(ctx)) n += ahContSpec(ctx, id).cap; return n }
/** The RealmScreen library item an actor's item came from (null for world items / unknown). */
function ahLibDef(item) { return libraryDefOf(item, (id) => game.items?.get(id)) }
function ahSepBins(ctx) {
  const bins = [], cat = ahGearCatalog()
  const capEach = Number(ctx.capEach) || 0
  if (capEach > 0) for (const id of ahContIds(ctx)) {
    const it = ctx.byId[id], sp = ahContSpec(ctx, id)
    if (sp.cap > 0) bins.push({ binId: "it:" + id, label: it ? it.name : "Container", kind: "container", cap: sp.cap, types: sp.types, class: sp.class, takes: sp.takes, zone: "bag", color: it ? it.color : "#7f8395" })
  }
  for (const g of ahGearList(ctx.actor)) {
    const c = cat[g.kind]; const cap = Number(c && c.storage) || 0
    if (cap > 0) bins.push({ binId: "gr:" + g.id, label: c.name, kind: "gear", cap, types: (c && c.types) || null, class: (c && c.class) || null, zone: "bag", color: ahColorFor("gear:" + g.id) })
  }
  if (bins.length) { const sb = ahStrBonus(ctx.actor, ctx.cfg || AH.cfg()); if (sb > 0) bins.push({ binId: "str", label: "Raw strength", kind: "str", cap: sb, types: null, class: "Pack", zone: "bag", color: "#8a6db0" }) }
  for (const b of bins) { const R = ahBagRows(b.cap); b.small = R < 4; b.geom = ahGeom(b.cap, R); const vc = ahValidCells(b.cap, R); b.validList = vc.list; b.validSet = vc.set }
  return bins
}
/** A Mount's bags (tack that is ON, or a cart's built-in bed) as bins — the same drag / pack / Tidy as a person's
 *  bag. binId "tk:<bag id>"; saddlebags & panniers take what a pack takes, frames/beds/hulls bulk cargo, a side
 *  harness long things only (same classes as the old Storage mount points). */
const AH_TACK_CLASS = { L: "Pack", R: "Pack", rear: "Vehicle", frame: "Vehicle", bed: "Vehicle", hull: "Vehicle", side: "Rack" }
function ahMountBins(ctx) {
  return mountBags(ctx.actor).map(b => {
    const key = String(b.id).split(":").pop(), itemId = String(b.id).indexOf(":") > 0 ? String(b.id).split(":")[0] : null
    const bin = { binId: "tk:" + b.id, label: b.label, kind: "tack", itemId, where: b.where || "", cap: Number(b.cap) || 0, types: null, class: b.longOnly ? "Rack" : (AH_TACK_CLASS[key] || "Vehicle"), zone: "bag", color: ahColorFor("tk:" + b.id) }
    const R = ahBagRows(bin.cap); bin.small = R < 4; bin.geom = ahGeom(bin.cap, R); const vc = ahValidCells(bin.cap, R); bin.validList = vc.list; bin.validSet = vc.set
    return bin
  })
}
/** Where an Anti-Hammer panel's "where is it" chips go: a Mount's panel sits in Tack & Bags, its rows in Cargo. */
function ahRowsHost(actor, host) {
  if (!isMount(actor) || !host) return host
  const app = host.closest && host.closest(".application")
  return (app && app.querySelector('.tab[data-tab="inventory"]')) || host
}
/** (v0.79) Off-body STORAGE bins — world containers the actor tracks (ahStash). Same bin machinery as the
 *  bag (drag/drop/pack via ctx.bins + ahPlaceSep, binId "world:<id>"), but zone:"storage" so they render in
 *  their OWN section and stay OUT of the bag capacity meter. Built ALWAYS (a chest needs no worn bag). */
function ahStorageBins(ctx) {
  const bins = [], wcat = ahWorldCatalog()
  for (const s of ahStash(ctx.actor)) {
    if (s.kind === "world") {
      const c = wcat[s.type]; if (!c) continue
      bins.push({ binId: "world:" + s.id, label: s.name || c.name, kind: "world", cap: c.cap, types: null, class: c.class, zone: "storage", location: s.location || "", color: ahColorFor("world:" + s.id) })
    } else if (s.kind === "mount") {
      const m = AH_MOUNT_CATALOG[s.type]; if (!m) continue
      for (const pt of m.points) {   // each CARGO attachment point is its own bin, grouped under the mount
        const pd = AH_MOUNT_POINTS[pt]; if (!pd || pd.kind !== "bin") continue
        bins.push({ binId: "mount:" + s.id + ":" + pt, label: pd.label, kind: "mount", cap: pd.cap, types: null, class: pd.class, zone: "storage", group: "mount:" + s.id, color: ahColorFor("mount:" + s.id + ":" + pt) })
      }
    }
  }
  for (const b of bins) { const R = ahBagRows(b.cap); b.small = R < 4; b.geom = ahGeom(b.cap, R); const vc = ahValidCells(b.cap, R); b.validList = vc.list; b.validSet = vc.set }
  return bins
}
/** First-fit-decreasing pack `units` into one bin's grid. Returns Map(uid → {col,row,rot}) of the
 *  units that fit (biggest shapes first → tighter packing). Used for both drawing AND fit-testing. */
function ahPackInto(bin, units) {
  const us = units.slice().sort((a, b) => ((b.shape ? b.shape.length : 1) - (a.shape ? a.shape.length : 1)) || String(a.uid).localeCompare(String(b.uid)))
  const occ = new Set(), out = new Map()
  const fits = (cells) => { for (const c of cells) { const k = c.col + "," + c.row; if (!bin.validSet.has(k) || occ.has(k)) return false } return true }
  for (const u of us) {
    let done = false
    for (const cell of bin.validList) { for (let rot = 0; rot < 6; rot++) { const cells = ahCellsFor(u, cell, rot); if (fits(cells)) { for (const c of cells) occ.add(c.col + "," + c.row); out.set(u.uid, { col: cell.col, row: cell.row, rot }); done = true; break } } if (done) break }
  }
  return out
}
// ── per-cell MANUAL placement within a bin (the merged-style "choose the exact hex + R to rotate",
//    now per container). `ahPlaceSep[uid]` is EITHER a bin-id STRING (auto-pack — legacy / Tidy /
//    keyboard-stow) OR an object `{bin,col,row,rot}` (the user dropped it on a specific hex). These
//    two readers normalise both forms; ahSepEntryEq compares them (idempotent saves / self-heal). ──
function ahSepBinOf(a) { return (typeof a === "string") ? a : (a && a.bin) || null }
function ahSepCellOf(a) { return (a && typeof a === "object" && a.col != null) ? { col: a.col, row: a.row, rot: a.rot | 0 } : null }
function ahSepEntryEq(a, b) {
  if (a === b) return true
  const sa = typeof a === "string", sb = typeof b === "string"
  if (sa || sb) return a === b
  if (!a || !b) return false
  return a.bin === b.bin && a.col === b.col && a.row === b.row && (a.rot | 0) === (b.rot | 0)
}
/** Occupied cells in `binId` from CURRENT placements (excludes `excludeUid` and overflow markers) —
 *  the free space a manual drop must fit into, WITHOUT rearranging the items already in the bin. */
function ahBinOcc(ctx, binId, excludeUid) {
  const m = new Set()
  ctx.placed.forEach((p, uid) => { if (uid === excludeUid || !p || p.bin !== binId || p.of || p.col == null) return; const u = ctx.unitById[uid]; if (!u) return; for (const c of ahCellsFor(u, p, p.rot)) m.add(c.col + "," + c.row) })
  return m
}
function ahBinFitsAt(bin, occ, item, anchor, rot) {
  for (const c of ahCellsFor(item, anchor, rot)) { const k = c.col + "," + c.row; if (!bin.validSet.has(k) || occ.has(k)) return false }
  return true
}
/** The anchor where `item` (at `rot`) fits in `bin`: the hovered cell, else the nearest open spot
 *  within 2 cells (so an edge/overhanging drop snaps in instead of vanishing — mirrors merged). */
function ahBinSnap(bin, occ, item, anchor, rot) {
  if (!anchor) return null
  if (ahBinFitsAt(bin, occ, item, anchor, rot)) return { col: anchor.col, row: anchor.row }
  for (let d = 1; d <= 2; d++) for (let dr = -d; dr <= d; dr++) for (let dc = -d; dc <= d; dc++) {
    if (Math.max(Math.abs(dr), Math.abs(dc)) !== d) continue
    if (ahBinFitsAt(bin, occ, item, { col: anchor.col + dc, row: anchor.row + dr }, rot)) return { col: anchor.col + dc, row: anchor.row + dr }
  }
  return null
}
/** Pack a bin honouring EXPLICIT per-cell placements first, then FFD the rest into the cells they
 *  leave free. `explicit` = Map(uid → {col,row,rot}) of requested cells (validated here — an out-of-
 *  grid / colliding request silently falls through to the auto pass). Returns Map(uid → {col,row,rot})
 *  of everything that fit; callers mark the leftovers as overflow. */
function ahPackBinPlaced(bin, units, explicit) {
  const occ = new Set(), out = new Map()
  const cellsOk = (cells) => { for (const c of cells) { const k = c.col + "," + c.row; if (!bin.validSet.has(k) || occ.has(k)) return false } return true }
  const claim = (cells) => { for (const c of cells) occ.add(c.col + "," + c.row) }
  // 1) explicit requested cells, stable order so collision resolution is deterministic
  const exUnits = units.filter(u => explicit && explicit.has(u.uid)).sort((a, b) => String(a.uid).localeCompare(String(b.uid)))
  const placedExplicit = new Set()
  for (const u of exUnits) {
    const req = explicit.get(u.uid), rot = req.rot | 0, cells = ahCellsFor(u, { col: req.col, row: req.row }, rot)
    if (cellsOk(cells)) { claim(cells); out.set(u.uid, { col: req.col, row: req.row, rot }); placedExplicit.add(u.uid) }
  }
  // 2) the rest — auto-pack FFD (biggest first) into the cells the explicit ones left free
  const auto = units.filter(u => !placedExplicit.has(u.uid)).sort((a, b) => ((b.shape ? b.shape.length : 1) - (a.shape ? a.shape.length : 1)) || String(a.uid).localeCompare(String(b.uid)))
  for (const u of auto) {
    let done = false
    for (const cell of bin.validList) { for (let rot = 0; rot < 6; rot++) { const cells = ahCellsFor(u, cell, rot); if (cellsOk(cells)) { claim(cells); out.set(u.uid, { col: cell.col, row: cell.row, rot }); done = true; break } } if (done) break }
  }
  return out
}
/** Where a held unit would land if dropped over `bin` with the cursor at `cell` (in the bin's grid).
 *  Returns {col,row,rot} (ALWAYS a concrete, fitting cell) or null if it can't go in at all (wrong
 *  type / bin full). Prefers the cursor cell (snap within 2 — what the player sees) and only falls
 *  back to the first free spot when the cursor is on a packed area, so preview === where it lands. */
function ahSepDropTarget(ctx, bin, uid, rot, cell) {
  const u = ctx.unitById[uid]; if (!u) return null
  if (bin.zone !== "storage" && !ahCanBag(ctx, uid)) return null   // (v0.79) a world chest may hold armour/shields; ahFitsCont gates it by class
  if (!ahFitsCont(ctx, u.itemId, bin)) return null
  const occ = ahBinOcc(ctx, bin.binId, uid)
  // HONOUR the chosen rotation: snap within 2 of the cursor at THIS rotation (so R visibly rotates
  // the preview, and a shape that won't fit at the cursor shows RED instead of silently re-rotating
  // to some other cell — that silent re-rotate was why "R wasn't working").
  if (cell) { const snap = ahBinSnap(bin, occ, u, cell, rot); return snap ? { col: snap.col, row: snap.row, rot } : null }
  // dropped on the card but off the grid (no cursor hex) → first free spot at the SAME rotation
  for (const c of bin.validList) if (ahBinFitsAt(bin, occ, u, c, rot)) return { col: c.col, row: c.row, rot }
  return null
}
/** Unit objects actually PACKED in `binId` (excluding `exceptUid` and non-drawn overflow markers). */
function ahSepUnitsIn(ctx, binId, exceptUid) {
  const out = []; ctx.placed.forEach((p, uid) => { if (uid !== exceptUid && p.bin === binId && !p.of) { const u = ctx.unitById[uid]; if (u) out.push(u) } }); return out
}
/** Can `uid` be assigned to `bin`? Type must be accepted AND the bin's current contents plus this
 *  unit must all still pack within the bin (geometry + capacity checked together via ahPackInto). */
function ahSepBinAccepts(ctx, bin, uid) {
  const u = ctx.unitById[uid]; if (!u) return false
  if (bin.zone !== "storage" && !ahCanBag(ctx, uid)) return false   // (v0.79) world chest may hold armour/shields; ahFitsCont gates by class
  if (!ahFitsCont(ctx, u.itemId, bin)) return false
  const trial = ahSepUnitsIn(ctx, bin.binId, uid); trial.push(u)
  return ahPackInto(bin, trial).size === trial.length
}
/** Mirror toggle (kill-switch). When true, `it:` (real container) bins read+write dnd5e's native
 *  system.container; when false the bag falls back to AH's own flag-only bins. */
function ahBinding(ctx) { try { return game.settings.get(MOD, "ahBindContainers") !== false } catch { return false } }
/** The real dnd5e container id an owned item points at (system.container), or null. Sync for owned. */
function ahItemContainer(ctx, itemId) { try { const it = ctx.actor && ctx.actor.items && ctx.actor.items.get(itemId); const c = it && it.system && it.system.container; return c || null } catch { return null } }
/** True when an item lives (per dnd5e system.container) inside a real container that AH has NO bin
 *  for — i.e. a container that isn't worn on the doll. Such items are hidden from AH (worn-only). */
function ahInUnmanagedContainer(ctx, itemId) {
  const cid = ahItemContainer(ctx, itemId); if (!cid) return false
  if (ctx.binById && ctx.binById["it:" + cid]) return false   // worn container → AH manages it (it: bin)
  try { const c = ctx.actor.items.get(cid); return !!(c && c.type === "container") } catch { return false }   // points at a real (un-worn) container
}
/** Short label for a container item's REAL dnd5e capacity (display-only, sync read), or "". */
function ahNativeCapLabel(ctx, containerId) {
  try {
    const it = ctx.actor && ctx.actor.items && ctx.actor.items.get(containerId), cap = it && it.system && it.system.capacity; if (!cap) return ""
    if (cap.count) return cap.count + " item" + (cap.count === 1 ? "" : "s")
    const w = cap.weight && Number(cap.weight.value); if (w > 0) return ahFmt(w) + " " + (cap.weight.units || "lb")
    return ""
  } catch { return "" }
}
/** Build ctx.placed for separate mode. Membership: when binding is ON, each `it:` (real container)
 *  bin is driven by the item's dnd5e system.container; AH-only bins (gr:/str) come from the
 *  ahPlaceSep flag. Binding OFF → the flag drives everything (legacy). Then auto-pack each bin; a
 *  valid-but-unfitting assignment is kept as a non-drawn overflow marker (its bin is remembered). */
function ahBuildSepPlaced(ctx) {
  let assign = {}; try { assign = ctx.actor.getFlag(MOD, "ahPlaceSep") || {} } catch {}
  if (!assign || typeof assign !== "object") assign = {}
  const bind = ahBinding(ctx), byBin = new Map(), cellByBin = new Map(), reqCell = new Map(), valid = []
  for (const u of ctx.units) {
    const uid = u.uid
    const a = assign[uid], aBin = ahSepBinOf(a), aCell = ahSepCellOf(a)       // entry is a bin-id string OR {bin,col,row,rot}
    const storedBin = aBin && ctx.binById[aBin]                              // (v0.79) a chest/mount may hold armour — only the BAG enforces worn-only
    if (!(storedBin && storedBin.zone === "storage") && !ahCanBag(ctx, uid)) continue
    let binId = null
    if (bind) {
      const cid = ahItemContainer(ctx, u.itemId)                             // real container = authoritative for it: bins
      if (cid && ctx.binById["it:" + cid]) binId = "it:" + cid
      else if (aBin && ctx.binById[aBin]) binId = aBin                       // flag fallback: AH-only bins (gr:/str) AND legacy it: bins not yet migrated to system.container (so old bags don't fall out when binding turns on; they migrate the next time the item is moved)
    } else if (aBin && ctx.binById[aBin]) binId = aBin                        // legacy: the flag drives everything
    if (!binId) continue
    const bin = ctx.binById[binId]
    if (!ahFitsCont(ctx, u.itemId, bin)) continue  // class / type / length not allowed by this bin
    valid.push({ uid, binId }); if (!byBin.has(binId)) { byBin.set(binId, []); cellByBin.set(binId, new Map()) }
    byBin.get(binId).push(u)
    // an explicit cell applies only if it was stored FOR this resolved bin (a moved item drops it)
    if (aCell && aBin === binId) { cellByBin.get(binId).set(uid, aCell); reqCell.set(uid, { bin: binId, col: aCell.col, row: aCell.row, rot: aCell.rot | 0 }) }
  }
  const placed = new Map()
  // explicit (player-chosen) cells claim their spot first; the rest auto-pack into what's left
  for (const bin of ctx.bins) ahPackBinPlaced(bin, byBin.get(bin.binId) || [], cellByBin.get(bin.binId) || new Map()).forEach((pos, uid) => placed.set(uid, { col: pos.col, row: pos.row, rot: pos.rot, bin: bin.binId }))
  // uids that carry an explicit requested cell → persisted as the object form (so manual placement
  // survives re-renders); everything else stays a bin-id string (auto-pack flows on the next build).
  ctx._sepEx = new Set(reqCell.keys())
  // valid-but-unpacked (bin capacity shrank) → non-drawn `of:true` marker: shows as loose but its
  // chosen bin (and explicit cell, if any) is remembered → re-packs there if room returns.
  for (const { uid, binId } of valid) if (!placed.has(uid)) { const rc = reqCell.get(uid); placed.set(uid, rc ? { bin: binId, of: true, col: rc.col, row: rc.row, rot: rc.rot } : { bin: binId, of: true }) }
  return placed
}
/** Assign one unit to a bin (binId) or make it loose (null) from an EXPLICIT user action. `cell`
 *  ({col,row,rot}) = the exact hex the player dropped it on → stored as the object form so manual
 *  placement persists; omit it for auto-pack (keyboard stow / un-assign). Mirror: a real `it:` bin
 *  writes the item's dnd5e system.container; AH-only bins (gr:/str) live in the ahPlaceSep flag —
 *  and each clears the other so there's a single source of truth. NEVER call during render. */
function ahAssignUnit(ctx, uid, binId, cell) {
  const u = ctx.unitById[uid], realId = (u && u.itemId) || uid, bind = ahBinding(ctx)
  if (bind) {
    const it = ctx.actor && ctx.actor.items && ctx.actor.items.get(realId)
    const target = (binId && binId.slice(0, 3) === "it:") ? binId.slice(3) : null   // real container id, else loose / AH-only bin
    if (it && it.system) { const cur = it.system.container || null; if (cur !== target) { try { Promise.resolve(it.update({ "system.container": target })).catch(e => console.warn("[pendant-bridge] AH container write failed", e)) } catch (e) { console.warn("[pendant-bridge] AH container write failed", e) } } }
  }
  // clone the stored flag (getFlag may return a frozen/source ref) so delete/assign actually take.
  let assign = {}; try { assign = { ...(ctx.actor.getFlag(MOD, "ahPlaceSep") || {}) } } catch {}
  if (!assign || typeof assign !== "object") assign = {}
  // What to store in the flag:
  //  - binding OFF: full membership (+ cell when supplied) for every bin.
  //  - binding ON: AH-only bins (gr:/str) store membership (+ cell); a real it: bin lives in
  //    system.container, so its flag entry is ONLY the cosmetic cell (and only when we have one).
  const isItBin = binId && binId.slice(0, 3) === "it:"
  const cellEntry = cell ? { bin: binId, col: cell.col, row: cell.row, rot: cell.rot | 0 } : null
  let entry = null
  if (binId) {
    if (!bind || !isItBin) entry = cellEntry || binId
    else entry = cellEntry   // binding it: → cell-only (null when no cell: membership is system.container)
  }
  if (entry != null) { if (!ahSepEntryEq(assign[uid], entry)) { assign[uid] = entry; ahSavePlaceSep(ctx.actor, assign) } }
  else if (uid in assign) { delete assign[uid]; ahSavePlaceSep(ctx.actor, assign) }
}
/** The {uid: entry} object to persist — derived from ctx.placed, INCLUDING overflow markers so a
 *  remembered-but-unfitting assignment is preserved across unrelated saves. A uid that holds an
 *  explicit (player-chosen) cell is written as the object form `{bin,col,row,rot}`; auto-packed
 *  units stay a bin-id string so Tidy/adds re-flow them. Must MATCH what ahAssignUnit writes so the
 *  self-heal comparison (ahSepEntryEq) never loops. */
function ahSepAssignObj(ctx) {
  const bind = ahBinding(ctx), ex = ctx._sepEx, o = {}
  ctx.placed.forEach((p, uid) => {
    if (!p || !p.bin) return
    const explicit = !!(ex && ex.has(uid)) && p.col != null   // landed at / remembers a chosen cell
    const isItBin = p.bin.slice(0, 3) === "it:"
    const cellEntry = explicit ? { bin: p.bin, col: p.col, row: p.row, rot: p.rot | 0 } : null
    if (bind && isItBin) {
      // membership = system.container. Keep a cosmetic cell once migrated; keep the legacy membership
      // string only while NOT yet migrated (no system.container), so legacy bags survive the switch.
      if (cellEntry) o[uid] = cellEntry
      else { const u = ctx.unitById[uid]; if (u && !ahItemContainer(ctx, u.itemId)) o[uid] = p.bin }
    } else {
      o[uid] = cellEntry || p.bin
    }
  })
  return o
}
function ahSavePlaceSep(actor, obj) { ahSaveFlagObj(actor, "ahPlaceSep", obj) }
/** Persist placements to the flag for the ACTIVE mode (keeps equip/outfit/stow paths mode-safe). */
function ahPersistPlace(ctx) { if (ctx.separate) ahSavePlaceSep(ctx.actor, ahSepAssignObj(ctx)); else ahSavePlace(ctx.actor, ahPlaceObj(ctx)) }
/** Tidy (separate): greedily assign every baggable unit to a fitting bin — specific-type bins
 *  first, emptier bins first. Returns a fresh {uid: binId} map (replaces the whole assignment). */
/** How particular a bag is: one that only takes some kinds (quiver) < a small one (pouch, purse) < a pack. */
function ahBinRank(b) { return b.types ? b.types.length : (b.class && b.class !== "Pack" && b.class !== "Vehicle" && b.class !== "Chest" ? 50 : 99) }
function ahAutoPackSep(ctx) {
  const inStorage = (uid) => { const p = ctx.placed.get(uid), b = p && ctx.binById && ctx.binById[p.bin]; return !!(b && b.zone === "storage") }   // (v0.79) Tidy packs the BAG only — never chests/mounts
  const bins = ctx.bins.filter(b => b.zone !== "storage").map(b => ({ binId: b.binId, types: b.types, class: b.class, cap: b.cap, validList: b.validList, validSet: b.validSet, packed: [] }))
  const units = ctx.units.filter(u => ahCanBag(ctx, u.uid) && !inStorage(u.uid)).sort((a, b) => ((b.shape ? b.shape.length : 1) - (a.shape ? a.shape.length : 1)) || String(a.uid).localeCompare(String(b.uid)))
  const used = (b) => b.packed.reduce((s, x) => s + (Number(x.spaces) || 1), 0)
  const assign = {}
  for (const u of units) {
    const cands = bins.filter(b => ahFitsCont(ctx, u.itemId, b))
      .sort((a, b) => (ahBinRank(a) - ahBinRank(b)) || ((b.cap - used(b)) - (a.cap - used(a))))   // the most particular bag first (a quiver, then a pouch), so the pack keeps its room
    for (const b of cands) { const trial = b.packed.concat([u]); if (ahPackInto(b, trial).size === trial.length) { b.packed.push(u); assign[u.uid] = b.binId; break } }
  }
  return assign
}
/** Apply a Tidy auto-pack: persist AH-only bins to the flag AND (when binding) mirror every item's
 *  dnd5e system.container in ONE batched update. Items not assigned to a real container are cleared. */
function ahApplyAutoPackSep(ctx) {
  const assign = ahAutoPackSep(ctx), bind = ahBinding(ctx)
  // (v0.79) preserve off-body STORAGE placements (Tidy re-packs only the bag, never chests/mounts)
  const flag = {}; let saved = {}; try { saved = ctx.actor.getFlag(MOD, "ahPlaceSep") || {} } catch {}
  for (const k of Object.keys(saved)) { const bid = ahSepBinOf(saved[k]); if (bid && (bid.slice(0, 6) === "world:" || bid.slice(0, 6) === "mount:")) flag[k] = saved[k] }
  for (const uid in assign) { const b = assign[uid]; if (!bind || b.slice(0, 3) !== "it:") flag[uid] = b }
  if (!bind) { ahSavePlaceSep(ctx.actor, flag); return }
  // per ITEM resolve ONE target container (a dnd5e item can't be split across containers): ANY it:
  // assignment among its units wins; otherwise loose (null). Deterministic regardless of unit order.
  const want = new Map()
  for (const u of ctx.units) {
    if (!ahCanBag(ctx, u.uid)) continue
    const b = assign[u.uid], target = (b && b.slice(0, 3) === "it:") ? b.slice(3) : null
    if (target) want.set(u.itemId, target)
    else if (!want.has(u.itemId)) want.set(u.itemId, null)
  }
  // an item bound to a real container must NOT also linger in the flag (one source of truth) —
  // prune both items this Tidy is sending to a container (want) and any already in one (system.container)
  for (const uid in flag) { const u = ctx.unitById[uid]; if (u && (want.get(u.itemId) || ahItemContainer(ctx, u.itemId))) delete flag[uid] }
  ahSavePlaceSep(ctx.actor, flag)
  const changes = []
  want.forEach((target, itemId) => { const it = ctx.actor.items.get(itemId); if (it && it.system) { const cur = it.system.container || null; if (cur !== target && (target == null || (ctx.binById && ctx.binById["it:" + target]))) changes.push({ _id: itemId, "system.container": target }) } })
  if (changes.length) Promise.resolve(ctx.actor.updateEmbeddedDocuments("Item", changes)).catch(e => console.warn("[pendant-bridge] AH tidy container batch failed", e))
}
/** AUTO-PLACE (2026-12-12, user: "auto place, but players can fit more if they sort it themselves"). Items
 *  that just arrived (flag newPack, set in preCreateItem) go into the first bag with room, the most particular
 *  bag first (a quiver before the pack), biggest first. Only these items: nothing already packed moves. It is a
 *  plain first-fit, so a player arranging by hand can fit more. What doesn't fit stays "not packed". The mark is
 *  cleared either way, so an item the player takes out later is never pushed back in. */
function ahAutoPlaceNew(ctx) {
  const fresh = new Set()
  for (const it of ctx.actor.items) { try { if (it.getFlag(MOD, "newPack")) fresh.add(it.id) } catch {} }
  if (!fresh.size) return
  const bins = ctx.bins.filter(b => b.zone !== "storage")
  const units = ctx.units.filter(u => fresh.has(u.itemId) && !ctx.placed.has(u.uid) && ahCanBag(ctx, u.uid))
    .sort((a, b) => ((b.shape ? b.shape.length : 1) - (a.shape ? a.shape.length : 1)) || String(a.uid).localeCompare(String(b.uid)))
  const free = (b) => b.cap - ahSepUnitsIn(ctx, b.binId).reduce((n, x) => n + (Number(x.spaces) || 1), 0)
  const bind = ahBinding(ctx), target = new Map()
  for (const u of units) {
    const cands = bins.filter(b => ahFitsCont(ctx, u.itemId, b)).sort((a, b) => (ahBinRank(a) - ahBinRank(b)) || (free(b) - free(a)))
    for (const b of cands) {
      if (!ahSepBinAccepts(ctx, b, u.uid)) continue
      ctx.placed.set(u.uid, { bin: b.binId })
      if (bind && b.binId.slice(0, 3) === "it:") target.set(u.itemId, b.binId.slice(3))
      break
    }
  }
  ahPersistPlace(ctx)
  const changes = [...fresh].map(id => { const c = { _id: id, ["flags." + MOD + ".-=newPack"]: null }; if (target.has(id)) c["system.container"] = target.get(id); return c })
  Promise.resolve(ctx.actor.updateEmbeddedDocuments("Item", changes)).catch(e => console.warn("[pendant-bridge] AH auto-place failed", e))
}
/** Keyboard stow (separate): assign the unit to the first fitting bin. Returns true on success. */
function ahStowSep(ctx, uid) {
  const u = ctx.unitById[uid]; if (!u) return false
  const cands = ctx.bins.filter(b => b.zone !== "storage" && ahFitsCont(ctx, u.itemId, b)).sort((a, b) => ahBinRank(a) - ahBinRank(b))   // (v0.79) keyboard-stow packs the BAG only (chests/mounts via drag)
  for (const bin of cands) { if (ahSepBinAccepts(ctx, bin, uid)) { ahAssignUnit(ctx, uid, bin.binId); return true } }
  return false
}
/** One bin's board SVG: its grid + auto-packed contents, plus a drop preview when it's hovered. */
function ahBinBoardSVG(ctx, bin) {
  const g = bin.geom
  const entries = []; ctx.placed.forEach((p, uid) => { if (p.bin === bin.binId && !p.of) { const u = ctx.unitById[uid]; if (u) entries.push({ uid, p, u }) } })
  const aria = bin.label + ", " + (entries.length ? entries.length + " packed" : "empty")
  const hgt = (ctx.v2 && bin.cap < 4 && g.ROWS === 4) ? g.originY + 1.5 * g.S * (bin.cap - 1) + g.S + 4 : g.height   // new look: a 2-space bin is 2 rows tall, not 4
  let s = '<svg class="ah-svg" role="img" aria-label="' + ahEscX(aria) + '" width="' + g.width.toFixed(0) + '" height="' + hgt.toFixed(0) + '">'
  for (const c of bin.validList) { const ct = ahCenter(g, c.col, c.row); s += ctx.v2 ? '<polygon class="ah2-cell" points="' + ahPts(ct.x, ct.y, g.S - 1) + '"/>' : '<polygon points="' + ahPts(ct.x, ct.y, g.S) + '" fill="rgba(0,0,0,0.26)" stroke="rgba(236,233,223,0.13)" stroke-width="2"/>' }
  for (const e of entries) {
    const centers = []
    for (const c of ahCellsFor(e.u, e.p, e.p.rot)) if (bin.validSet.has(c.col + "," + c.row)) centers.push(ahCenter(g, c.col, c.row))
    if (!centers.length) continue
    if (ctx.v2) { s += ahV2ItemSVG(g, centers, e.u, e.uid, ctx.canArrange, bin.binId); continue }
    const r = ahItemHexSVG(g, centers, e.u.color, e.uid, ctx.canArrange); s += r.svg
    s += '<text x="' + r.cx.toFixed(1) + '" y="' + (r.cy + 3).toFixed(1) + '" text-anchor="middle" font-size="10" font-weight="700" fill="#fff" stroke="rgba(0,0,0,.62)" stroke-width="2.6" stroke-linejoin="round" paint-order="stroke" style="pointer-events:none">' + ahEscX(ahMark(e.u.name)) + "</text>"
  }
  if (ctx.held && ctx.hoverBin === bin.binId) {
    // GREEN preview at the cursor's hex (snap within 2 — what you see is where it lands), at the
    // held rotation; falls back to the first free spot only when the cursor is on a packed area.
    const t = ahSepDropTarget(ctx, bin, ctx.held.id, ctx.held.rot, ctx.hoverCell)
    if (t) {
      const cs = ahCellsFor(ctx.held.item, { col: t.col, row: t.row }, t.rot)
      let hx = 0, hy = 0, hn = 0
      for (const c of cs) { if (!bin.validSet.has(c.col + "," + c.row)) continue; const ct = ahCenter(g, c.col, c.row); s += '<polygon points="' + ahPts(ct.x, ct.y, g.S) + '" fill="rgba(121,189,102,.45)" stroke="#79bd66" stroke-width="2.5" style="pointer-events:none"/>'; hx += ct.x; hy += ct.y; hn++ }
      if (hn) s += '<text x="' + (hx / hn).toFixed(1) + '" y="' + (hy / hn + 5).toFixed(1) + '" text-anchor="middle" font-size="15" font-weight="700" fill="#fff" stroke="rgba(0,0,0,.6)" stroke-width="3" stroke-linejoin="round" paint-order="stroke" style="pointer-events:none">✓</text>'
    } else {
      // red wash: won't fit (full, or wrong type for this container)
      for (const c of bin.validList) { const ct = ahCenter(g, c.col, c.row); s += '<polygon points="' + ahPts(ct.x, ct.y, g.S) + '" fill="rgba(216,97,95,.28)" stroke="#d8615f" stroke-width="2" style="pointer-events:none"/>' }
      const mid = bin.validList[Math.floor(bin.validList.length / 2)] || { col: 0, row: 0 }, ct0 = ahCenter(g, mid.col, mid.row)
      s += '<text x="' + ct0.x.toFixed(1) + '" y="' + (ct0.y + 5).toFixed(1) + '" text-anchor="middle" font-size="15" font-weight="700" fill="#fff" stroke="rgba(0,0,0,.6)" stroke-width="3" stroke-linejoin="round" paint-order="stroke" style="pointer-events:none">✕</text>'
    }
  }
  return s + "</svg>"
}

// ── the overhauled look ("ahLook" = new). Same placements, drag and actions as classic — only how
//    things are DRAWN changes: item pictures in the hexes, kind-coloured outlines, each bag listing
//    its own items, a flat loose shelf, and hover linking a hex to its row. ──
const AH_V2_KIND = { Weapon: "weapon", Armor: "armor", Clothing: "armor", Container: "gear", Tool: "tool", Consumable: "consumable", Treasure: "treasure", Cargo: "gear", Miscellaneous: "other" }
const AH_V2_KIND_LABEL = { Weapon: "Weapons", Armor: "Armour", Clothing: "Clothing", Container: "Containers", Tool: "Tools", Consumable: "Consumables", Treasure: "Treasure", Cargo: "Cargo", Miscellaneous: "Other" }
function ahV2Color(meta) { return "var(--ah2-k-" + (AH_V2_KIND[(meta && meta.carryType) || "Miscellaneous"] || "other") + ")" }
function ahV2ItemSVG(g, centers, u, uid, canArrange, binId) {
  // the picture sits in the hex nearest the shape's middle; the rest of the shape is tinted in the kind colour
  let mx = 0, my = 0; for (const c of centers) { mx += c.x; my += c.y } mx /= centers.length; my /= centers.length
  const S = g.S - 1
  const di = ' data-item="' + ahEscX(uid) + '" data-hl="' + ahEscX(u.itemId) + '"' + (canArrange ? ' style="--ic:' + u.color + ';cursor:grab"' : ' style="--ic:' + u.color + '"')
  let s = '<g class="ah2-it' + (ahV2IsLanded(uid) ? " ah2-land" : "") + '"' + di + "><title>" + ahEscX(u.name + (u.bundleQty != null ? " ×" + u.bundleQty : "") + " · " + ahFmt(u.spaces) + " space" + (u.spaces === 1 ? "" : "s")) + "</title>"
  // fills overlap slightly so one item reads as ONE piece (no seams between its own hexes)
  for (const c of centers) s += '<polygon class="ah2-fill" points="' + ahPts(c.x, c.y, g.S + 0.5) + '" data-item="' + ahEscX(uid) + '"/>'
  // outline only the shape's OUTER edges: edge i of a pointy-top hex faces the neighbour at angle 60i−60
  let d = ""
  const v = (c, i) => { const a = (60 * i - 90) * Math.PI / 180; return [c.x + (S + 0.5) * Math.cos(a), c.y + (S + 0.5) * Math.sin(a)] }
  for (const c of centers) for (let i = 0; i < 6; i++) {
    const a = (60 * i - 60) * Math.PI / 180, nx = c.x + g.HW * Math.cos(a), ny = c.y + g.HW * Math.sin(a)
    if (centers.some(o => Math.abs(o.x - nx) < 2 && Math.abs(o.y - ny) < 2)) continue
    const p1 = v(c, i), p2 = v(c, i + 1); d += "M" + p1[0].toFixed(1) + " " + p1[1].toFixed(1) + "L" + p2[0].toFixed(1) + " " + p2[1].toFixed(1)
  }
  s += '<path class="ah2-edge" d="' + d + '"/>'
  // the item's NAME on its shape (no pictures): short form, two lines before it is ever cut (ah-carry-model.js)
  const span = Math.max(...centers.map(c => c.x)) - Math.min(...centers.map(c => c.x)) + g.HW
  // write it on the widest row of the shape, so a tall or bent shape still gets its full width
  const rows = {}; for (const c of centers) (rows[Math.round(c.y)] = rows[Math.round(c.y)] || []).push(c.x)
  let ry = my, rw = 0, rx = mx
  for (const y of Object.keys(rows)) { const xs = rows[y], w = Math.max(...xs) - Math.min(...xs) + g.HW; if (w > rw || (w === rw && Math.abs(y - my) < Math.abs(ry - my))) { rw = w; ry = Number(y); rx = (Math.max(...xs) + Math.min(...xs)) / 2 } }
  const wide = rw || span, lab = hexLabel(u.name, wide), n = lab.lines.length
  const count = u.bundleQty != null ? (u.bundleQty > 1 ? u.bundleQty : 0) : (Number(u.qty) > 1 ? Number(u.qty) : 0)
  if (binId !== "ghost") {
    const lh = lab.small ? 8.4 : 9.6, y0 = ry + 3.2 - (n - 1) * lh / 2 - (count ? 2.5 : 0)
    lab.lines.forEach((ln, k) => { s += '<text class="ah2-name' + (lab.small ? " sm" : "") + '" x="' + rx.toFixed(1) + '" y="' + (y0 + k * lh).toFixed(1) + '" text-anchor="middle"' + (ln.length * (lab.small ? 4.3 : 5.4) > wide - 5 ? ' textLength="' + (wide - 5).toFixed(0) + '" lengthAdjust="spacingAndGlyphs"' : "") + ">" + ahEscX(ln) + "</text>" })   // a full word that is a hair too wide is squeezed, not cut
    if (count) s += '<text class="ah2-count" x="' + rx.toFixed(1) + '" y="' + (y0 + n * lh - 0.5).toFixed(1) + '" text-anchor="middle">×' + count + "</text>"
  }
  return s + "</g>"
}
function ahV2GhostHTML(ctx, held) {
  const g = { S: 13, HW: Math.sqrt(3) * 13 }
  const cells = ahCellsFor(held.item, { col: 3, row: 4 }, held.rot)
  const raw = cells.map(c => ({ x: g.HW * (c.col + 0.5 * (c.row & 1)), y: 1.5 * g.S * c.row }))
  const minX = Math.min(...raw.map(c => c.x)), minY = Math.min(...raw.map(c => c.y))
  const centers = raw.map(c => ({ x: c.x - minX + g.HW / 2 + 3, y: c.y - minY + g.S + 3 }))
  const w = Math.max(...centers.map(c => c.x)) + g.HW / 2 + 3, h = Math.max(...centers.map(c => c.y)) + g.S + 3
  return '<svg class="ah2-gsvg" width="' + w.toFixed(0) + '" height="' + h.toFixed(0) + '">' + ahV2ItemSVG(g, centers, held.item, "ghost", false, "ghost") + "</svg>"
    + '<span class="ah2-gname">' + ahEscX(held.item.name) + '<i>' + ahFmt(held.item.spaces) + " sp · wheel or R to turn</i></span>"
}
// ═══ body "C": figure between two columns of slot boxes, rows aligned (built from scratch for the new look) ═══
const AH_C_ROWS = [["Head", "Face"], ["Neck", "Back"], ["Clothes", "Chest"], ["LHand", "RHand"], ["Belt", "Feet"], ["LHip", "RHip"], ["LRing", "RRing"]]
const AH_C_HINT = { Head: "helmet, hood", Face: "mask, goggles", Neck: "amulet, symbol", Clothes: "clothing", Chest: "armour", LHand: "weapon, tool", RHand: "shield, torch", Feet: "boots", LRing: "ring", RRing: "ring", Belt: "belt item", LHip: "sheathe", RHip: "sheathe", Back: "pack, cloak" }
const AH_C_LOCKED = { Belt: "needs a belt", LHip: "needs a belt or sheath", RHip: "needs a belt or sheath", Back: "needs a pack or straps" }
function ahRenderBodyC(ctx) {
  const occ = ahOccupancy(ctx), caps = ahCaps(ctx), cat = ahGearCatalog(), gear = ahGearList(ctx.actor)
  const gearAt = { Belt: [], Back: [], Chest: [], LHip: [], RHip: [] }
  let hipSide = 0
  for (const g of gear) { const c = cat[g.kind]; const k = ahGearSlotKey(c); if (k === "Hip") (hipSide++ % 2 ? gearAt.RHip : gearAt.LHip).push(g); else if (k && gearAt[k]) gearAt[k].push(g) }
  const vb = ctx.validBody, vs = ctx.validSwap
  const st = (key) => (vb && vb.has(key) ? " valid" : "") + (vs && vs.has(key) ? " swap" : "")
  const itemChip = (id) => { const it = ctx.byId[id]; if (!it) return ""; const m = ctx.metaById[id] || {}; return '<button type="button" class="ahc-chip' + (ahV2IsLanded(id) ? " ah2-land" : "") + '" style="--kc:' + it.color + '" data-c-it="' + ahEscX(id) + '" title="' + ahEscX(it.name) + '">' + ahEscX(it.name) + (m.carryType === "Container" ? '<span class="ahc-bagmark" aria-hidden="true">›</span>' : "") + "</button>" }
  const gearChip = (g) => { const c = cat[g.kind]; return '<button type="button" class="ahc-chip gear" data-c-gear="' + ahEscX(g.id) + '" title="' + ahEscX(c.name + (c.storage ? " · +" + c.storage + " bag" : "")) + '">' + ahEscX(c.name) + "</button>" }
  const peg = (key, n) => (ctx.canArrange && game.user && game.user.isGM) ? Array.from({ length: n }, () => '<button type="button" class="ahc-peg" data-c-slot="' + key + '" aria-label="' + ahEscX("Add to " + (AH_SLOT_LABEL[key] || key)) + '">+</button>').join("") : ""
  const box = (key, side, row) => {
    const label = key === "Chest" ? "Armour" : (AH_SLOT_LABEL[key] || key)
    const pos = ' style="grid-row:' + row + '" data-slot="' + key + '"'
    const isHand = key === "LHand" || key === "RHand"
    // Back: several attachment points + back gear
    if (key === "Back") {
      const cap = caps.Back || 0, n = ctx.back.length, gl = gearAt.Back
      if (!cap && !n && !gl.length) return '<div class="ahc-slot ' + side + ' locked' + st(key) + '"' + pos + '><span class="ahc-k">Back</span><span class="ahc-v">' + AH_C_LOCKED.Back + "</span></div>"
      return '<div class="ahc-slot ' + side + ' multi' + (n || gl.length ? " filled" : " empty") + st(key) + '"' + pos + '><span class="ahc-k">Back<i class="' + (cap && n >= cap ? "full" : "") + '">' + n + " / " + cap + (cap && n >= cap ? " · full" : "") + '</i></span><div class="ahc-chips">' + ctx.back.map(itemChip).join("") + gl.map(gearChip).join("") + peg("Back", Math.max(0, cap - n)) + "</div></div>"
    }
    const id = occ[key], gl = gearAt[key] || []
    // covered by armour worn elsewhere (not a two-handed weapon's other hand)
    if (id && ctx.worn[id] && ctx.worn[id] !== key && !(isHand && (ctx.metaById[id] || {}).twoHanded)) {
      const it = ctx.byId[id] || {}
      return '<div class="ahc-slot ' + side + ' covered"' + pos + ' title="' + ahEscX(label + ", covered by " + (it.name || "armour")) + '"><span class="ahc-k">' + ahEscX(label) + '<i>covered</i></span><span class="ahc-v">' + ahEscX(it.name || "") + "</span></div>"
    }
    if (id) {
      const it = ctx.byId[id] || {}, m = ctx.metaById[id] || {}
      if (key === "RHand" && m.twoHanded && occ.LHand === id) return '<div class="ahc-slot ' + side + ' hand both"' + pos + '><span class="ahc-k">Off hand</span><span class="ahc-v">both hands · ' + ahEscX(it.name || "") + "</span></div>"
      const state = isHand ? (m.twoHanded ? "two-handed" : m.carryType === "Weapon" ? "holding" : "in hand") : ""
      const more = gl.length ? '<div class="ahc-chips">' + gl.map(gearChip).join("") + "</div>" : ""
      return '<div class="ahc-slot ' + side + ' filled' + (isHand ? " hand" : "") + (ahV2IsLanded(id) ? " ah2-land" : "") + st(key) + '" style="grid-row:' + row + ';--kc:' + it.color + '" data-slot="' + key + '" data-c-it="' + ahEscX(id) + '" tabindex="0" role="button" aria-label="' + ahEscX(label + ": " + (it.name || "")) + '"><span class="ahc-k">' + ahEscX(label) + (state ? "<i>" + state + "</i>" : "") + '</span><span class="ahc-v">' + ahEscX(it.name || "") + "</span>" + more + "</div>"
    }
    const cap = AH_GRANTABLE.indexOf(key) >= 0 ? (caps[key] || 0) : 1
    if (!cap && !AH_BASE_MOUNTS.has(key)) {   // not unlocked (no belt / sheath yet) — still shown so the rows stay aligned
      return '<div class="ahc-slot ' + side + (gl.length ? " multi filled" : " locked") + st(key) + '"' + pos + '><span class="ahc-k">' + ahEscX(label) + (gl.length ? "<i>gear</i>" : "") + "</span>" + (gl.length ? '<div class="ahc-chips">' + gl.map(gearChip).join("") + "</div>" : '<span class="ahc-v">' + AH_C_LOCKED[key] + "</span>") + "</div>"
    }
    const pick = ctx.canArrange ? ' data-c-slot="' + key + '" tabindex="0" role="button" aria-label="' + ahEscX("Add to " + label) + '"' : ""
    return '<div class="ahc-slot ' + side + ' empty' + (isHand ? " hand" : "") + st(key) + '"' + pos + pick + '><span class="ahc-k">' + ahEscX(label) + "</span>" + (gl.length ? '<div class="ahc-chips">' + gl.map(gearChip).join("") + "</div>" : '<span class="ahc-v">+ ' + (AH_C_HINT[key] || "add") + "</span>") + "</div>"
  }
  let h = '<div class="ahc-doll"><div class="ahc-fig"><img src="' + ahDollImg(ctx.actor) + '" alt="" draggable="false"></div>'
  AH_C_ROWS.forEach(([l, r], i) => { h += box(l, "l", i + 1) + box(r, "r", i + 1) })
  ctx.dollEl.innerHTML = h + "</div>"
}
function ahBodyCClick(ctx, e) {
  const t = e.target
  const it = t.closest && t.closest("[data-c-it]"); if (it) { e.preventDefault(); e.stopPropagation(); ahV2ItemMenu(ctx, it.getAttribute("data-c-it"), e.clientX, e.clientY); return }
  const gr = t.closest && t.closest("[data-c-gear]"); if (gr) { e.preventDefault(); e.stopPropagation(); ahV2GearMenu(ctx, gr.getAttribute("data-c-gear"), e.clientX, e.clientY); return }
  const sl = t.closest && t.closest("[data-c-slot]"); if (sl) { e.preventDefault(); e.stopPropagation(); ahV2SlotMenu(ctx, sl.getAttribute("data-c-slot"), e.clientX, e.clientY) }
}
// click an empty slot or a peg → what you have that fits there
function ahV2SlotMenu(ctx, key, x, y) {
  if (!ctx.canArrange) return
  const equipped = new Set(ahEquippedIds(ctx))
  const cands = ctx.items.filter(it => (ctx.bundleN[it.id] || 1) <= 1 && !equipped.has(it.id) && ctx.metaById[it.id] && ahFreeBody(ctx, ctx.metaById[it.id]).has(key))
  const where = (it) => { const p = ctx.placed.get(it.id); const b = p && !p.of && ctx.binById && ctx.binById[p.bin]; return b ? "in " + b.label : "not packed" }
  cands.sort((a, b) => (ctx.placed.has(a.id) ? 1 : 0) - (ctx.placed.has(b.id) ? 1 : 0) || (a.name || "").localeCompare(b.name || ""))
  const label = key === "Chest" ? "Armour" : (AH_SLOT_LABEL[key] || key)
  ahV2Menu(ctx, x, y, '<div class="ah2-menu-h"><span><b>' + ahEscX(label) + "</b><i>" + (key === "Back" ? Math.max(0, (ahCaps(ctx).Back || 0) - ctx.back.length) + " point(s) open" : "empty") + "</i></span></div>",
    [{ title: "Fits here", rows: cands.map(it => ({ label: it.name, sub: where(it), fn: () => { ahEquipItem(ctx, it.id, key); ahV2Land(it.id) } })) }], "Nothing you have fits here.")
}
// add-on gear (pouch, sheath, bandolier…): what it is + remove
function ahV2GearMenu(ctx, gid, x, y) {
  if (!ctx.canArrange) return
  const g = ahGearList(ctx.actor).find(z => z.id === gid); const c = g && ahGearCatalog()[g.kind]; if (!c) return
  ahV2Menu(ctx, x, y, '<div class="ah2-menu-h"><span><b>' + ahEscX(c.name) + "</b><i>" + ahEscX(ahGearBits(c).join(" · ")) + "</i></span></div>",
    [{ title: "", rows: [{ label: "Remove", sub: c.storage ? "its contents come out" : "", fn: () => { ahSetFlagQuiet(ctx.actor, "ahGear", ahGearList(ctx.actor).filter(z => z.id !== gid)) } }] }])
}
// the one menu shell (used by the item, slot and gear menus)
function ahV2Menu(ctx, x, y, headHTML, groups, emptyText) {
  document.querySelectorAll(".ah2-menu").forEach(n => n.remove())
  const menu = document.createElement("div"); menu.className = "ah2-menu"; menu.setAttribute("role", "menu")
  let h = headHTML, n = 0; const fns = {}
  for (const g of groups) {
    if (!g.rows.length) continue
    h += (g.title ? '<div class="ah2-menu-g">' + ahEscX(g.title) + "</div>" : (n ? '<div class="ah2-menu-sep"></div>' : ""))
    for (const r of g.rows) { fns[n] = r; h += '<button type="button" role="menuitem" class="ah2-menu-i' + (r.off ? " off" : "") + '" data-i="' + n + '"' + (r.off ? ' aria-disabled="true"' : "") + "><span>" + ahEscX(r.label) + "</span>" + (r.sub ? "<i>" + ahEscX(r.sub) + "</i>" : "") + "</button>"; n++ }
  }
  if (!n) h += '<div class="ah2-menu-none">' + ahEscX(emptyText || "Nothing to do with this right now.") + "</div>"
  menu.innerHTML = h
  ;(ctx.wrapEl || document.body).appendChild(menu)
  const vw = window.innerWidth, vh = window.innerHeight, mw = menu.offsetWidth, mh = menu.offsetHeight
  menu.style.left = Math.max(6, Math.min(x + 4, vw - mw - 6)) + "px"; menu.style.top = Math.max(6, Math.min(y + 4, vh - mh - 6)) + "px"
  const close = () => { menu.remove(); document.removeEventListener("pointerdown", onDoc, true); window.removeEventListener("keydown", onKey, true) }
  const onDoc = (e) => { if (!menu.contains(e.target)) close() }
  const items = () => [...menu.querySelectorAll(".ah2-menu-i:not(.off)")]
  const onKey = (e) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); return }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); const l = items(), i = l.indexOf(document.activeElement); const nx = l[(i + (e.key === "ArrowDown" ? 1 : l.length - 1)) % l.length]; if (nx) nx.focus() }
  }
  menu.addEventListener("click", (e) => { const b = e.target.closest(".ah2-menu-i"); if (!b || b.classList.contains("off")) return; const r = fns[b.getAttribute("data-i")]; close(); try { r && r.fn() } catch (er) { console.warn("[pendant-bridge] AH menu action failed", er) } })
  setTimeout(() => { document.addEventListener("pointerdown", onDoc, true); window.addEventListener("keydown", onKey, true); const f = items()[0]; if (f) f.focus({ preventScroll: true }) }, 0)
}
// ═══ the system's own inventory list: a "where" chip on every row (worn · on Back · in Backpack · not packed).
//     Click → the item's menu; drag the chip onto a body slot or a bag. Rows are the system's; we only add the chip. ═══
function ahV2WhereOf(ctx, id, unitsOf) {
  const s = ctx.worn[id]
  if (s) return { text: (s === "LHand" || s === "RHand") ? AH_SLOT_LABEL[s] : (s === "Belt" || s === "LHip" || s === "RHip") ? "on " + AH_SLOT_LABEL[s] : "worn · " + (s === "Chest" ? "Armour" : (AH_SLOT_LABEL[s] || s)) }
  if (ctx.back.indexOf(id) >= 0) return { text: "on Back" }
  const us = unitsOf[id] || []; if (!us.length) return null
  const packed = us.filter(u => { const p = ctx.placed.get(u.uid); return p && !p.of })
  const loose = us.find(u => packed.indexOf(u) < 0)
  const uid = (loose || us[0]).uid
  if (packed.length === us.length) { const names = [...new Set(packed.map(u => (ctx.binById[ctx.placed.get(u.uid).bin] || {}).label).filter(Boolean))]; return { text: "in " + names.join(", "), uid } }
  if (packed.length) return { text: packed.length + " of " + us.length + " packed", uid, np: true }
  const m = ctx.metaById[id] || {}
  return { text: m.baggable === false ? "not worn" : "not packed", uid, np: true }
}
function ahV2DecorateNative(host, ctx) {
  if (!host || !ctx) return
  host.querySelectorAll(".ah2-where").forEach(n => n.remove())
  const unitsOf = {}; for (const u of ctx.units) (unitsOf[u.itemId] = unitsOf[u.itemId] || []).push(u)
  for (const row of host.querySelectorAll("[data-item-id]")) {
    if (row.closest(".ah-panel")) continue
    const id = row.getAttribute("data-item-id"); if (!ctx.byId[id]) continue   // only things Anti-Hammer carries (physical items)
    const w = ahV2WhereOf(ctx, id, unitsOf); if (!w) continue
    const chip = document.createElement("button"); chip.type = "button"; chip.className = "ah2-where" + (w.np ? " np" : ""); chip.textContent = w.text
    chip.setAttribute("data-ah-it", id); chip.setAttribute("draggable", "false"); if (w.uid) chip.setAttribute("data-ah-uid", w.uid)
    chip.title = ctx.canArrange ? "Click: wear, pack or move it" + (w.uid ? " · or drag it onto a slot or a bag" : "") : w.text
    // on the row's own subtitle line when it has one (no extra row height), else after the name
    const sub = row.querySelector(".item-name .subtitle")
    if (sub) { chip.classList.add("inline"); sub.appendChild(chip) }
    else (row.querySelector(".item-name .name") || row.querySelector(".item-name") || row.querySelector(".name") || row).appendChild(chip)
  }
  host._ahWhereCtx = ctx
  if (host._ahWhereWired) return
  host._ahWhereWired = true
  host.addEventListener("pointerdown", (e) => {
    const c = e.target.closest && e.target.closest(".ah2-where"); if (!c || e.button !== 0) return
    e.stopPropagation()   // the chip is ours — don't start the system's own row drag / roll
    const cx = host._ahWhereCtx, uid = c.getAttribute("data-ah-uid")
    if (cx && cx.canArrange && uid && cx.unitById[uid]) ahDragItem(cx, uid, cx.placed.has(uid) ? "bag" : "tray", e)   // a plain click falls through to the item menu (drag's click → menu)
  }, true)
  host.addEventListener("click", (e) => {
    const c = e.target.closest && e.target.closest(".ah2-where"); if (!c) return
    e.preventDefault(); e.stopPropagation()
    if (c.hasAttribute("data-ah-uid")) return   // handled by the drag (released without moving → menu)
    const cx = host._ahWhereCtx; if (cx) ahV2ItemMenu(cx, c.getAttribute("data-ah-it"), e.clientX, e.clientY)
  }, true)
}
// ONE Add menu (bag "+ Add" and Storage "+ Add" both open it): wear it · store it somewhere · a mount.
// Full body locations are greyed with the reason; nothing is listed twice.
function ahV2AddMenu(ctx, x, y, focus) {
  if (!ctx.canArrange) return
  const actor = ctx.actor, catalog = ahGearCatalog(), load = ahWornLoad(actor), wl = (AH.cfg().wearLoad) || AH_WEARLOAD
  const rid = (p) => p + Math.random().toString(36).slice(2, 8)
  const wear = { title: "Wear it", rows: [] }
  for (const kind of ahGearOrder()) {
    const c = catalog[kind]; if (!c || (c.cat && c.cat !== "worn")) continue
    const sk = ahGearSlotKey(c), full = sk != null && (load[sk] || 0) >= ahWearCap(sk, wl)
    wear.rows.push({ label: c.name, sub: full ? sk + " full" : [sk || "", c.storage ? "+" + c.storage + " bag" : "", c.restrict || ""].filter(Boolean).join(" · "), off: full,
      fn: () => { if (sk != null && (ahWornLoad(actor)[sk] || 0) >= ahWearCap(sk, wl)) return; const list = ahGearList(actor).slice(); list.push({ id: rid("g"), kind }); ahSetFlagQuiet(actor, "ahGear", list) } })
  }
  const addStash = (entry) => { const list = ahStash(actor).slice(); list.push(entry); ahStashSave(actor, list) }
  const store = { title: "Store it somewhere", rows: [] }
  const wcat = ahWorldCatalog()
  for (const key of Object.keys(wcat).sort((a, b) => (wcat[a].cap - wcat[b].cap) || wcat[a].name.localeCompare(wcat[b].name))) { const c = wcat[key]; store.rows.push({ label: c.name, sub: c.cap + " spaces", fn: () => addStash({ id: rid("w"), kind: "world", type: key, name: c.name, location: "" }) }) }
  const mount = { title: "A mount", rows: [] }
  for (const key of Object.keys(AH_MOUNT_CATALOG)) { const m = AH_MOUNT_CATALOG[key]; mount.rows.push({ label: m.name, sub: "~" + m.cargo + " cargo", fn: () => addStash({ id: rid("m"), kind: "mount", type: key, name: m.name, location: "" }) }) }
  const head = '<div class="ah2-menu-h"><span><b>Add</b><i>' + ahEscX(Object.keys(wl).map(k => k + " " + (load[k] || 0) + "/" + wl[k]).join(" · ")) + "</i></span></div>"
  const gm = !!(game.user && game.user.isGM)   // bags out of thin air are the GM's to hand out; a player wears real container items
  ahV2Menu(ctx, x, y, gm ? head : '<div class="ah2-menu-h"><span><b>Add</b></span></div>', !gm ? [store, mount] : focus === "store" ? [store, mount, wear] : [wear, store, mount])
}
// Outfits: wear one · save what you have on · delete
function ahV2OutfitMenu(ctx, x, y) {
  if (!ctx.canArrange) return
  const outfits = ahOutfits(ctx.actor)
  ahV2Menu(ctx, x, y, '<div class="ah2-menu-h"><span><b>Outfits</b><i>' + (outfits.length ? outfits.length + " saved" : "none saved yet") + "</i></span></div>", [
    { title: outfits.length ? "Wear" : "", rows: outfits.map(o => ({ label: o.name || "Outfit", sub: (Object.keys(o.worn || {}).length + (o.back || []).length) + " pieces", fn: () => ahApplyOutfit(ctx, o) })) },
    { title: "", rows: [{ label: "Save what I'm wearing…", fn: () => ahSaveOutfit(ctx) }] },
    { title: outfits.length ? "Delete" : "", rows: outfits.map(o => ({ label: o.name || "Outfit", sub: "delete", fn: () => ahDeleteOutfit(ctx, o.id) })) },
  ])
}
// ═══ Storage (new look): chests, wagons, ships and mounts as cards like the bags. A hold bigger than
//     AH_V2_LIST_AT spaces is a searchable LIST (a 500-space ship as a grid was ~4,700 px wide). ═══
const AH_V2_LIST_AT = 60
function ahV2StashCard(ctx, s, host) {
  const own = ctx.canArrange
  const head = (label, sub, binId) => {
    const bh = document.createElement("div"); bh.className = "ah-bin-head"
    bh.innerHTML = (own ? '<button type="button" class="ah2-bin-nm" data-stash-menu="' + ahEscX(s.id) + '">' : '<span class="ah2-bin-nm">') + ahEscX(label) + (own ? "</button>" : "</span>") + (sub ? '<span class="ah2-bin-sub">' + ahEscX(sub) + "</span>" : "")
    if (binId) { const cs = document.createElement("span"); cs.className = "ah-bin-cap"; ctx.binCapEls[binId] = cs; bh.appendChild(cs) }
    return bh
  }
  const grid = (bin, card) => {
    if (bin.cap > AH_V2_LIST_AT) {
      const f = document.createElement("input"); f.type = "search"; f.className = "ah2-find"; f.placeholder = "Find in " + (s.name || bin.label) + "…"; f.value = (ctx.binFind && ctx.binFind[bin.binId]) || ""
      f.addEventListener("pointerdown", (e) => e.stopPropagation())
      f.addEventListener("input", () => { (ctx.binFind = ctx.binFind || {})[bin.binId] = f.value; const h = ctx.binHolders[bin.binId]; if (h) h.innerHTML = ahV2BigListHTML(ctx, bin) })
      card.appendChild(f)
    }
    const g = document.createElement("div"); g.className = "ah-bin-grid" + (bin.cap > AH_V2_LIST_AT ? " ah2-list" : ""); ctx.binHolders[bin.binId] = g; card.appendChild(g)
  }
  if (s.kind === "world") {
    const bin = ctx.binById["world:" + s.id]; if (!bin) return
    const c = ahWorldCatalog()[s.type] || {}
    const card = document.createElement("div"); card.className = "ah-bin world"; card.setAttribute("data-bin", bin.binId); ctx.binCards[bin.binId] = card
    card.appendChild(head(s.name || bin.label, [c.name && c.name !== s.name ? c.name : "", s.location ? s.location : ""].filter(Boolean).join(" · "), bin.binId))
    grid(bin, card); host.appendChild(card)
  } else if (s.kind === "mount") {
    const m = AH_MOUNT_CATALOG[s.type]; if (!m) return
    const card = document.createElement("div"); card.className = "ah-mount"
    card.appendChild(head(s.name || m.name, [s.name && s.name !== m.name ? m.name : "", s.location || ""].filter(Boolean).join(" · "), null))
    const riders = m.points.filter(pt => (AH_MOUNT_POINTS[pt] || {}).kind !== "bin")
    if (riders.length) { const r = document.createElement("div"); r.className = "ah-mount-rider"; r.textContent = riders.map(pt => AH_MOUNT_POINTS[pt].label).join(" · ") + " · rider"; card.appendChild(r) }
    const pts = document.createElement("div"); pts.className = "ah-mount-pts"
    for (const pt of m.points) {
      const pd = AH_MOUNT_POINTS[pt]; if (!pd || pd.kind !== "bin") continue
      const bin = ctx.binById["mount:" + s.id + ":" + pt]; if (!bin) continue
      const pc = document.createElement("div"); pc.className = "ah-bin pt"; pc.setAttribute("data-bin", bin.binId); ctx.binCards[bin.binId] = pc
      const ph = document.createElement("div"); ph.className = "ah-bin-head"; ph.innerHTML = '<span class="ah2-pt-nm">' + ahEscX(pd.label) + "</span>"
      const cs = document.createElement("span"); cs.className = "ah-bin-cap"; ctx.binCapEls[bin.binId] = cs; ph.appendChild(cs); pc.appendChild(ph)
      grid(bin, pc); pts.appendChild(pc)
    }
    card.appendChild(pts); host.appendChild(card)
  }
}
function ahV2BigListHTML(ctx, bin) {
  const q = String((ctx.binFind && ctx.binFind[bin.binId]) || "").trim().toLowerCase()
  const rows = []; ctx.placed.forEach((p, uid) => { if (!p || p.of || p.bin !== bin.binId) return; const u = ctx.unitById[uid]; if (u) rows.push(u) })
  if (!rows.length) return '<div class="ah2-none">Empty. Drag things onto it</div>'
  rows.sort((a, b) => (a.name || "").localeCompare(b.name || ""))
  const shown = q ? rows.filter(u => (u.name || "").toLowerCase().indexOf(q) >= 0) : rows
  return shown.map(u => '<div class="ah2-brow" data-item="' + ahEscX(u.uid) + '" style="--kc:' + u.color + '"><span>' + ahEscX(u.name) + (u.bundleQty != null && u.bundleQty > 1 ? " ×" + u.bundleQty : "") + "</span><i>" + ahFmt(u.spaces) + "</i></div>").join("")
    + (q && !shown.length ? '<div class="ah2-none">Nothing called "' + ahEscX(q) + '"</div>' : "")
}
async function ahV2Prompt(title, def) {
  try { const D = foundry && foundry.applications && foundry.applications.api && foundry.applications.api.DialogV2
    if (D && D.prompt) { const v = await D.prompt({ window: { title }, content: '<input type="text" name="n" value="' + ahEscX(def || "") + '" style="width:100%" autofocus>', ok: { label: "Save", callback: (e, btn) => (btn.form.elements.n.value || "").trim() }, rejectClose: false }); return v == null ? null : v }
  } catch {}
  try { const v = window.prompt(title, def || ""); return v == null ? null : v.trim() } catch { return null }
}
// a chest / wagon / mount: rename · say where it is · empty it · remove it
function ahV2StashMenu(ctx, sid, x, y) {
  const s = ahStash(ctx.actor).find(z => z.id === sid); if (!s) return
  const pre = s.kind === "world" ? ["world:" + s.id] : (AH_MOUNT_CATALOG[s.type] || { points: [] }).points.map(pt => "mount:" + s.id + ":" + pt)
  const inside = []; ctx.placed.forEach((p, uid) => { if (p && !p.of && pre.indexOf(p.bin) >= 0) inside.push(uid) })
  const n = inside.length, things = n + " thing" + (n === 1 ? "" : "s")
  const kindName = s.kind === "world" ? ((ahWorldCatalog()[s.type] || {}).name || "Container") : ((AH_MOUNT_CATALOG[s.type] || {}).name || "Mount")
  ahV2Menu(ctx, x, y, '<div class="ah2-menu-h"><span><b>' + ahEscX(s.name || kindName) + "</b><i>" + ahEscX(kindName + (s.location ? " · " + s.location : "") + " · " + things + " inside") + "</i></span></div>", [
    { title: "", rows: [
      { label: "Rename…", fn: async () => { const v = await ahV2Prompt("Name", s.name || kindName); if (v != null) ahStashEdit(ctx.actor, s.id, { name: v }) } },
      { label: s.location ? "Where is it? · " + s.location : "Where is it?…", sub: s.kind === "mount" ? "stable, camp…" : "camp, inn, ship…", fn: async () => { const v = await ahV2Prompt("Where is it?", s.location || ""); if (v != null) ahStashEdit(ctx.actor, s.id, { location: v }) } },
    ] },
    { title: "", rows: [
      ...(n ? [{ label: "Empty it", sub: things + " to not packed", fn: () => { for (const uid of inside) ctx.placed.delete(uid); ahPersistPlace(ctx) } }] : []),
      { label: "Remove", sub: n ? things + (n === 1 ? " comes out" : " come out") : "", fn: () => ahStashRemove(ctx.actor, s.id) },
    ] },
  ])
}
// where a bag is worn: "on Back" / "on Belt" / "Strength"
/** What a bag takes, in a few words ("arrows & bolts only", "small things"); "" = anything. */
function ahBinTakes(bin) { return takesLabel(bin) }
function ahV2BinWhere(ctx, bin) {
  if (bin.kind === "str") return "Strength bonus"
  if (bin.kind === "tack") return bin.where || ""
  if (bin.kind === "container") { const id = bin.binId.slice(3), s = ctx.worn[id] || (ctx.back.indexOf(id) >= 0 ? "Back" : null); return s ? "on " + (s === "Chest" ? "Armour" : (AH_SLOT_LABEL[s] || s)) : "" }
  if (bin.kind === "gear") { const g = ahGearList(ctx.actor).find(z => "gr:" + z.id === bin.binId); const k = g && ahGearSlotKey(ahGearCatalog()[g.kind]); return k ? "on " + k : "" }
  return ""
}
// click a bag's name: take it off / remove it, or empty it out
function ahV2BinMenu(ctx, binId, x, y) {
  const bin = ctx.binById && ctx.binById[binId]; if (!bin) return
  const inside = []; ctx.placed.forEach((p, uid) => { if (p && !p.of && p.bin === binId) inside.push(uid) })
  const rows = []
  if (bin.kind === "tack" && bin.itemId) { const ti = ctx.actor.items.get(bin.itemId); if (ti) rows.push({ label: "Take off " + ti.name, sub: inside.length ? "its bags empty out" : "", fn: () => mountTakeOff(ctx.actor, ti.id) }) }
  if (bin.kind === "container") rows.push({ label: "Take it off", sub: inside.length ? inside.length + (inside.length === 1 ? " thing comes out" : " things come out") : "", fn: () => ahUnequip(ctx, binId.slice(3)) })
  else if (bin.kind === "gear") rows.push({ label: "Remove", sub: inside.length ? inside.length + (inside.length === 1 ? " thing comes out" : " things come out") : "", fn: () => { ahSetFlagQuiet(ctx.actor, "ahGear", ahGearList(ctx.actor).filter(z => "gr:" + z.id !== binId)) } })
  if (inside.length) rows.push({ label: "Empty it", sub: "all to not packed", fn: () => { for (const uid of inside) ctx.placed.delete(uid); ahPersistPlace(ctx) } })
  ahV2Menu(ctx, x, y, '<div class="ah2-menu-h"><span><b>' + ahEscX(bin.label) + "</b><i>" + ahEscX([ahV2BinWhere(ctx, bin), ahFmt(bin.cap) + " spaces", ahBinTakes(bin)].filter(Boolean).join(" · ")) + "</i></span></div>", [{ title: "", rows }])
}
// unpacked things: one line under the bags (each name drags into a bag or opens its menu on click)
function ahV2NotPackedHTML(ctx, units) {
  const names = units.slice().sort((a, b) => (a.name || "").localeCompare(b.name || "")).map(u => {
    const m = ctx.metaById[u.itemId] || {}
    return '<button type="button" class="ah2-np-it" data-tray="' + ahEscX(u.uid) + '" style="--kc:' + u.color + '" title="' + ahEscX(u.name + " · " + ahFmt(u.spaces) + " space" + (u.spaces === 1 ? "" : "s") + (m.baggable === false ? " · worn only" : "")) + '">' + ahEscX(u.name) + (u.bundleQty != null && u.bundleQty > 1 ? " ×" + u.bundleQty : "") + "</button>"
  })
  return '<div class="ah2-np"><b>' + units.length + " not packed</b><span>" + names.join("") + "</span></div>"
}
let _ahV2Landed = null
function ahV2Land(uid) { _ahV2Landed = { uid: String(uid), t: Date.now() } }
function ahV2IsLanded(uid) { return !!(_ahV2Landed && _ahV2Landed.uid === String(uid) && Date.now() - _ahV2Landed.t < 1500) }
let _ahV2Toast = null
function ahV2ToastText(key, looseNow) {
  const t = _ahV2Toast; if (!t || t.key !== key || Date.now() - t.t > 2600) return ""
  const packed = Math.max(0, t.looseBefore - looseNow)
  return looseNow === 0 ? (packed ? "Packed " + packed + " · all tidy ✓" : "Already tidy ✓") : (packed ? "Packed " + packed + " · " + looseNow + " won't fit" : "Nothing else fits")
}
// two-part load bar: packed (solid) + loose (hatched); animates from the last value this actor showed
const _ahV2Meter = new Map()
function ahV2Meter(meter, key, packed, loose, cap, over) {
  const tot = Math.max(cap, packed + loose) || 1
  const pp = Math.min(100, (packed / tot) * 100), lp = Math.min(100 - pp, (loose / tot) * 100)
  const prev = _ahV2Meter.get(key) || { pp, lp }
  const a = document.createElement("div"); a.className = "ah2-mpack"; a.style.width = prev.pp + "%"
  const b = document.createElement("div"); b.className = "ah2-mloose" + (over ? " over" : ""); b.style.width = prev.lp + "%"
  if (cap > 0 && packed + loose > cap) { const mk = document.createElement("i"); mk.className = "ah2-mcap"; mk.style.left = (cap / tot * 100) + "%"; meter.appendChild(mk) }
  meter.prepend(b); meter.prepend(a); meter.classList.add("ah2-meter")
  meter.title = ahFmt(packed) + " packed · " + ahFmt(loose) + " not packed · bags hold " + ahFmt(cap)
  _ahV2Meter.set(key, { pp, lp })
  if (prev.pp !== pp || prev.lp !== lp) setTimeout(() => { a.style.width = pp + "%"; b.style.width = lp + "%" }, 30)
}
// one menu for any item (click a hex, a list row, a loose chip or a worn slot): wear it, pack it, store it, take it out, use it
function ahV2ItemMenu(ctx, uid, x, y) {
  document.querySelectorAll(".ah2-menu").forEach(n => n.remove())
  const u = ctx.unitById[uid], realId = u ? u.itemId : uid
  const it = ctx.byId[realId]; if (!it || !ctx.canArrange) return
  const m = ctx.metaById[realId] || { equipSlots: [] }
  const worn = !!ctx.worn[realId] || ctx.back.indexOf(realId) >= 0
  const p = u && ctx.placed.get(uid), inBin = p && !p.of ? p.bin : null
  const groups = []   // [{ title, rows:[{label, sub, off, fn}] }]
  const grp = (title) => { const g = { title, rows: [] }; groups.push(g); return g }
  if (worn) {
    const g = grp("On the body")
    const slot = ctx.worn[realId] || "Back"
    if (m.carryType === "Weapon" && !m.twoHanded) { const inHand = slot === "LHand" || slot === "RHand"; g.rows.push({ label: inHand ? "Sheathe" : "Draw", sub: inHand ? "belt / hip / back" : "to a free hand", fn: () => ahDrawSheathe(ctx, realId) }) }
    g.rows.push({ label: "Take off", sub: "not packed", fn: () => ahUnequip(ctx, realId) })
  } else if (!(u && u.bundleCount > 1)) {
    const free = ahFreeBody(ctx, m)
    const order = AH_DOLL_ORDER
    const keys = order.filter(k => free.has(k))
    if (keys.length) { const g = grp("Wear / hold"); for (const k of keys) g.rows.push({ label: AH_SLOT_LABEL[k] || k, fn: () => { ahEquipItem(ctx, realId, k); ahV2Land(realId) } }) }
  }
  if (u && !worn) {
    const bag = grp("Pack into"), store = grp("Store in")
    for (const b of (ctx.bins || [])) {
      if (b.binId === inBin) continue
      if (b.zone !== "storage" && !ahCanBag(ctx, uid)) continue   // wear-only things never go in a bag — don't list every bag as "can't hold"
      let fits = false; for (let r = 0; r < 6 && !fits; r++) if (ahSepDropTarget(ctx, b, uid, r, null)) fits = true
      let used = 0; ctx.placed.forEach((q, id2) => { if (q.bin === b.binId && !q.of) { const u2 = ctx.unitById[id2]; if (u2) used += Number(u2.spaces) || 0 } })
      const row = { label: b.label, sub: fits ? ahFmt(Math.max(0, b.cap - used)) + " free" : ((ahFitWhy(ctx, realId, b) || "no room")), off: !fits, fn: () => { ahAssignUnit(ctx, uid, b.binId); ahV2Land(uid) } }
      ;(b.zone === "storage" ? store : bag).rows.push(row)
    }
    if (inBin) grp("").rows.push({ label: "Take out", sub: "not packed", fn: () => ahUnplaceItem(ctx, uid) })
  }
  const canUse = (it.type === "consumable" && (it.qty || 0) >= 1) || (it.uses && it.uses.value > 0)
  if (canUse) grp("").rows.push({ label: it.uses ? "Use a charge" : "Use one", sub: it.uses ? it.uses.value + (it.uses.max ? "/" + it.uses.max : "") + " left" : "×" + (it.qty || 1) + " left", fn: () => ahUseItem(ctx.actor, realId) })
  const sp = u ? u.spaces : it.spaces
  ahV2Menu(ctx, x, y, '<div class="ah2-menu-h"><span><b>' + ahEscX(it.name) + "</b><i>" + ahEscX((AH_V2_KIND_LABEL[m.carryType] || "Item").replace(/s$/, "") + " · " + ahFmt(sp) + " space" + (sp === 1 ? "" : "s") + (m.size ? " · " + m.size : "")) + "</i></span></div>", groups)
}
function ahV2Hover(wrap) {
  let cur = null
  const set = (id) => {
    if (id === cur) return
    wrap.querySelectorAll(".ah2-hl").forEach(n => n.classList.remove("ah2-hl"))
    cur = id
    if (id) wrap.querySelectorAll('[data-hl="' + (globalThis.CSS && CSS.escape ? CSS.escape(id) : id) + '"]').forEach(n => n.classList.add("ah2-hl"))
  }
  wrap.addEventListener("mouseover", (e) => { const t = e.target.closest && e.target.closest("[data-hl]"); set(t ? t.getAttribute("data-hl") : null) })
  wrap.addEventListener("mouseleave", () => set(null))
}

// A drag holds the panel still: if the sheet tries to re-render mid-drag (e.g. an over-capacity
// self-heal setFlag), we skip the rebuild so the drag isn't orphaned onto a detached grid, then
// catch up once the drag ends.
const _ahDrag = { active: false, missed: false, actorId: null, cancel: null }
let _ahScrollTop = 0, _ahScrollActor = null   // (v0.82) keep the sheet's scroll place across the re-render every AH action triggers
// Safety net so a drag can NEVER permanently freeze the panel. If our document mouseup doesn't fire
// (e.g. the button was released OUTSIDE the Foundry window), the per-drag finish() never runs, so
// _ahDrag.active would stay true and ahInjectPanel would block every future rebuild → frozen panel.
// An "orphan" = the flag is set but no mouse button is held. A button-less mousemove detects exactly
// that (and NEVER a real in-progress drag, where a button is down), force-clearing the flag and
// catching up the render. A mouseup is a deferred belt-and-braces backstop that runs AFTER the
// per-drag finish() (so it no-ops on a normal drag). finish() still owns the real placement cleanup.
function ahReleaseStuckDrag() {
  if (!_ahDrag.active) return
  // prefer the active drag's own cancel → removes its move/up/keydown listeners + cleanly reverts
  // (no zombie listeners). Falls back to flag-clear + sheet re-render if no cancel is registered.
  if (typeof _ahDrag.cancel === "function") { try { _ahDrag.cancel(); return } catch {} }
  const aid = _ahDrag.actorId
  _ahDrag.active = false; _ahDrag.missed = false
  try { const a = aid && game.actors && game.actors.get(aid); if (a) ahRefreshPanels(a) } catch {}
}
if (typeof window !== "undefined") {
  window.addEventListener("pointermove", (e) => { if (_ahDrag.active && e.buttons === 0 && e.pointerType === "mouse") ahReleaseStuckDrag() })
  window.addEventListener("pointerup", () => setTimeout(ahReleaseStuckDrag, 0))
}
/** Spend one of a consumable (owner action): quantity − 1 (deletes the last one) + a chat line. */
const _ahUsing = new Set()
/** Item-level limited uses as {value,max,spent} or null. v5 stores system.uses = {max, spent,
 *  value (derived = max − spent, READ-ONLY), autoDestroy}. We gate on the official hasLimitedUses
 *  getter when present, and read the derived `value` (handles formula maxes after prepareData). */
function ahReadUses(it) {
  try {
    const u = it && it.system && it.system.uses; if (!u) return null
    const has = (typeof it.hasLimitedUses === "boolean") ? it.hasLimitedUses : (Number(u.max) > 0)
    if (!has) return null
    const max = Number(u.max), spent = Number(u.spent) || 0
    const value = (u.value != null && isFinite(Number(u.value))) ? Number(u.value) : (isFinite(max) ? Math.max(0, max - spent) : 0)
    if (!isFinite(max) && value <= 0) return null
    return { value, max: isFinite(max) && max > 0 ? max : null, spent }
  } catch { return null }
}
async function ahUseItem(actor, itemId) {
  const key = (actor && actor.id || "") + ":" + itemId
  if (_ahUsing.has(key)) return                     // re-entry guard: ignore rapid double-clicks
  const it = actor && actor.items.get(itemId); if (!it) return
  _ahUsing.add(key)
  try {
    const uses = ahReadUses(it)
    if (uses && uses.value > 0) {
      // CHARGED item (wand / N-use scroll): spend one charge — write `spent`, NEVER the derived value
      const u = it.system.uses, spent = Number(u.spent) || 0, max = Number(u.max) || uses.max || 0
      const nextSpent = spent + 1, drained = max > 0 && nextSpent >= max
      if (drained && u.autoDestroy) {               // last charge + auto-destroy → consume one copy, reset charges
        const qty = AH.itemQty(it)
        if (qty > 1) await it.update({ "system.quantity": qty - 1, "system.uses.spent": 0 })
        else await it.delete()
      } else {
        await it.update({ "system.uses.spent": nextSpent })
      }
      try { const left = Math.max(0, uses.value - 1); ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor }), content: "uses <b>" + ahEscX(it.name) + "</b> <span style=\"opacity:.65\">(" + left + " charge" + (left === 1 ? "" : "s") + " left)</span>" }) } catch {}
      return
    }
    // QUANTITY item (potion stack etc.): decrement, delete the last one (no ghost chip)
    const qty = AH.itemQty(it); if (qty <= 0) return
    const next = qty - 1, last = next <= 0
    if (last) await it.delete(); else await it.update({ "system.quantity": next })
    try { const tail = last ? ' <span style="opacity:.65">(last one)</span>' : ' <span style="opacity:.65">(' + next + " left)</span>"; ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor }), content: "uses <b>" + ahEscX(it.name) + "</b>" + tail }) } catch {}
  } catch (e) { console.warn("[pendant-bridge] AH use failed", e) }
  finally { _ahUsing.delete(key) }
}

// ── ammo auto-spend ─────────────────────────────────────────────────────────
// Firing a ranged weapon spends one matching ammo. dnd5e already does this when a
// weapon has ammunition configured (and the bag reflects it live) — so we ONLY step
// in when it doesn't, and only when the ammo is unambiguous. Best-effort + fully
// guarded; toggle off in the app if a sheet/version misbehaves.
function ahHasProp(props, p) { try { return props && (props.has ? props.has(p) : (Array.isArray(props) ? props.includes(p) : !!props[p])) } catch { return false } }
function ahIsRangedWeapon(item) {
  if (!item || item.type !== "weapon") return false
  const sys = item.system || {}
  const t = String((sys.type && sys.type.value) || sys.weaponType || "").toLowerCase()
  if (t === "simpler" || t === "martialr" || t === "ranged" || t === "siege") return true
  return ahHasProp(sys.properties, "amm") || ahHasProp(sys.properties, "ammunition")
}
/** Does this weapon ALREADY have ammo/consumption set up that dnd5e (or the player) handles?
 *  Broad + conservative across dnd5e v3 (system.consume) and v4/v5 (activities) — when in ANY
 *  doubt we treat it as configured and DON'T auto-spend (better to skip than to double-spend). */
function ahWeaponHasAmmoConfig(item) {
  try {
    const sys = item.system || {}
    if (sys.consume && sys.consume.target) return true                       // v3 linked consumption
    if (sys.ammunition && (sys.ammunition.target || sys.ammunition.type)) return true
    const acts = sys.activities
    if (acts) {
      const list = typeof acts.values === "function" ? Array.from(acts.values()) : Object.values(acts)
      for (const a of list) {
        const c = a && a.consumption; if (!c) continue
        if (Array.isArray(c.targets) ? c.targets.length : (c.targets || c.amount)) return true   // v4/v5: any consumption
      }
    }
  } catch { return true }   // any uncertainty → assume configured, don't auto-spend (fail to under-spend, never double)
  return false
}
/** The ammo to spend for a BARE ranged weapon: only the ONE ammo type a character carries (else null). */
function ahAmmoForWeapon(actor) {
  try {
    const ammo = actor.items.filter(i => i.type === "consumable" && (() => { const st = String((((i.system || {}).type) || {}).value || "").toLowerCase(); return st === "ammo" || st === "ammunition" })())
    return ammo.length === 1 ? ammo[0] : null
  } catch { return null }
}
const _ahAmmoFired = new Map()   // actor:weapon → last-fire ms, to de-dupe overlapping attack hooks
async function ahOnWeaponAttack(item) {
  try {
    if (!item || item.type !== "weapon" || !item.parent || item.parent.documentName !== "Actor") return
    const actor = item.parent
    if (!actor.isOwner) return                       // the rolling owner acts; the hook is client-local → fires once per client
    const cfg = AH.cfg(); if (!cfg.ammoAutoSpend) return
    if (!ahIsRangedWeapon(item)) return
    if (ahWeaponHasAmmoConfig(item)) return          // dnd5e / the player already spend it; the bag reflects live
    const key = actor.id + ":" + item.id, now = Date.now()
    if (now - (_ahAmmoFired.get(key) || 0) < 1200) return   // v4/v5 raises >1 attack hook per shot → spend once
    const ammo = ahAmmoForWeapon(actor); if (!ammo || AH.itemQty(ammo) <= 0) return
    _ahAmmoFired.set(key, now)
    await ahUseItem(actor, ammo.id)                  // guarded −1 (+ delete on last) + chat line
  } catch (e) { console.warn("[pendant-bridge] AH ammo auto-spend failed", e) }
}
/** Pull the fired Item out of whatever shape the dnd5e attack hook hands us (v3 item, v4/v5 activity). */
function ahAttackItem() {
  for (const a of arguments) {
    if (!a || typeof a !== "object") continue
    if (a.documentName === "Item") return a
    if (a.item && a.item.documentName === "Item") return a.item
    if (a.subject && a.subject.item && a.subject.item.documentName === "Item") return a.subject.item
    if (a.activity && a.activity.item) return a.activity.item
  }
  return null
}

// ── world-wide per-item-name DM overrides ───────────────────────────────────
// A rule keyed by lowercased item name overrides the derived metadata for EVERY
// copy of that item in the world (size/carryType/equipSlots/spaces/shape).
function ahItemRuleKey(item) { return String((item && item.name) || "").trim().toLowerCase() }
function ahItemRules() { try { return game.settings.get(MOD, "ahItemRules") || {} } catch { return {} } }
function ahRuleFor(item) { const k = ahItemRuleKey(item); if (!k) return null; const r = ahItemRules(); return (r && r[k]) || null }
/** The hex shape an item's bag footprint uses: the DM's custom shape, else auto from cell count. */
function ahEffectiveShape(item, cells) {
  let own = null; try { own = carryOverride(item, ahLibDef(item)) } catch {}
  if (own && Array.isArray(own.shape) && own.shape.length) return own.shape
  const rule = ahRuleFor(item)
  if (rule && Array.isArray(rule.shape) && rule.shape.length) return rule.shape
  const n = Math.max(1, cells | 0)
  let formed = null; try { if (AH.cfg().formSizes !== false) formed = formShape(AH.itemQty(item) > 1 ? "blob" : ahFormOf(item).style, n) } catch {}
  return formed || ahShapeFor(n, ahHashOf((item && item.id) || ""))
}
/** How long or bulky an item is (ah-carry-model.js itemForm), read off the dnd5e item. */
function ahFormOf(item) {
  try {
    const p = item && item.system && item.system.properties
    const props = p instanceof Set ? p : Array.isArray(p) ? new Set(p) : new Set(Object.keys(p || {}).filter(k => p[k]))
    return itemForm({ type: item.type, name: item.name, props })
  } catch { return { min: 0, style: "blob" } }
}
// ── stackable bundling ──────────────────────────────────────────────────────
// A big stack splits into BUNDLES of N: a quiver of 50 arrows at bundle 20 = three
// bundles (20·20·10), each its own slot-filler you pack separately. Effective size:
// per-item override (rule/flag, 0 = force off) wins; else the world default — but the
// global only auto-bundles naturally-stackable items (consumables / loot).
function ahBundleSize(item, cfg) {
  try {
    const whole = (v) => { const n = Math.floor(Number(v) || 0); return n > 0 ? n : 0 }   // bundle sizes are whole item counts
    const ov = carryOverride(item, ahLibDef(item)) || {}
    if (typeof ov.bundle === "number") return whole(ov.bundle)
    const rule = ahRuleFor(item) || {}
    if (typeof rule.bundle === "number") return whole(rule.bundle)
    const t = String((item && item.type) || "").toLowerCase()
    if (t === "consumable" || t === "loot") return whole(cfg && cfg.bundleSize)
    return 0
  } catch { return 0 }
}
/** The per-bundle footprint shape (the DM's designed shape, else a single hex). */
function ahBundleShape(item) { return ahEffectiveShape(item, 1) }
/** Bundling state for an item: { active, size, count, per (cells/bundle), perShape }. */
function ahBundleInfo(item, cfg) {
  // an explicit total-spaces override (per-item flag or world rule) wins → don't bundle,
  // so the unit split and the stored total never disagree.
  let hasSpacesOv = false
  try { if (AH.itemOverride(item) != null) hasSpacesOv = true; else { const r = ahRuleFor(item); if (r && r.spaces != null) hasSpacesOv = true } } catch {}
  const size = ahBundleSize(item, cfg)
  const qty = AH.itemQty(item)
  if (hasSpacesOv || !size || qty <= 1) return { active: false, size: 0, count: 1, per: 1, perShape: null }
  // count>=1: a single full bundle stays "active" so it still costs ONE bundle (per cells),
  // not the weight/size cost — otherwise a heavy sub-bundle stack could cost MORE than a split
  // one. The panel keeps count==1 on the plain itemId via its else-branch, so it stays equippable.
  const count = Math.max(1, Math.ceil(qty / size))
  let per = 1, perShape = null
  try { perShape = ahBundleShape(item); per = Array.isArray(perShape) && perShape.length ? perShape.length : 1 } catch {}
  return { active: true, size, count, per, perShape }
}

// ── rules engine: derive inventory metadata from a Foundry item ─────────────
// "Rules, not exceptions" — size/carryType/equipSlots/storage/grants from the
// item's existing dnd5e data. Pure, never throws, tolerant of v3 + v4 schemas.
// ── (v0.75) Carry Profile shared helpers — module-level so the bin/fit functions above can call
//    them at render time (TDZ-safe: only invoked long after module load). ─────────────────────────
const AH_WORNBAG_CLASSES = new Set(["Pocket", "Pouch", "Pack", "Quiver", "ScrollCase"])   // = a worn bag
const AH_PACK_CLASSES = new Set(["Pocket", "Pouch", "Pack", "Quiver"])                     // can't take long things
const AH_SIZE_PACKCOST = { Tiny: 1, Small: 1, Medium: 2, Large: 4, Huge: 6 }
/** Can a `length`-class item enter a container of storage-class `klass`? Long → no small bags;
 *  Oversized → only Rack/Vehicle/Ship/Saddle. Compact (and unknown/empty class) → anything. */
// Starter rule pack — explicit, curated, OVERRIDABLE defaults for common worn accessories. Replaces
// wornByName substring-guessing as the engine's source of truth (any DM rule/flag beats this). Applied
// in ahMeta only to non-armour/weapon/container carry types, so it never mis-slots e.g. "ring mail".
const AH_SEED_RULES = [
  { re: /\b(helmet|helm|greathelm|barbute|sallet|bascinet|skullcap|cap|hat|circlet|crown|diadem|coronet|tiara|hood|coif)\b/, p: { equipSlots: ["Head"] } },
  { re: /\b(mask|veil|visor|spectacles|goggles|eyepatch|blindfold)\b/, p: { equipSlots: ["Face"] } },
  { re: /\b(cloak|cape|mantle)\b/, p: { equipSlots: ["Back"] } },
  { re: /\b(boots|shoes|sandals|slippers|greaves|sabatons|footwear)\b/, p: { equipSlots: ["Feet"] } },
  { re: /\b(gloves|gauntlet|gauntlets|bracer|bracers|mittens?|vambrace)\b/, p: { equipSlots: ["Left Hand", "Right Hand"] } },
  { re: /\b(amulet|necklace|pendant|periapt|talisman|brooch|torc|locket|medallion|holy symbol|reliquary)\b/, p: { equipSlots: ["Neck"] } },
  { re: /\b(belt|girdle|sash|baldric)\b/, p: { equipSlots: ["Belt"] } },
  { re: /\b(ring)\b/, p: { equipSlots: ["Left Ring", "Right Ring"] } },
]
function ahSeedSlotsFor(name) { const n = String(name || "").toLowerCase(); for (const r of AH_SEED_RULES) if (r.re.test(n)) return r.p; return null }
function ahMeta(item) {
  const SLOT = { HEAD: "Head", FACE: "Face", NECK: "Neck", CHEST: "Chest", CLOTHES: "Clothes", BACK: "Back", BELT: "Belt", LHIP: "Left Hip", RHIP: "Right Hip", LHAND: "Left Hand", RHAND: "Right Hand", FEET: "Feet", LRING: "Left Ring", RRING: "Right Ring" }
  const NON_PHYSICAL = new Set(["feat", "spell", "class", "subclass", "background", "race", "feature", "facility", "summons"])
  const safe = (fn, d) => { try { const r = fn(); return r == null ? d : r } catch { return d } }
  const lc = (v) => (typeof v === "string" ? v : (v == null ? "" : String(v))).toLowerCase()
  const num = (v) => { const n = typeof v === "number" ? v : parseFloat(v); return Number.isFinite(n) ? n : null }
  const readWeightLb = (sys) => safe(() => { const w = sys && sys.weight; if (w == null) return null; if (typeof w === "object") return num(w.value); return num(w) }, null)
  const readSubtype = (sys) => safe(() => { const t = sys && sys.type; if (t && typeof t === "object" && t.value != null) return lc(t.value); if (typeof t === "string") return lc(t); if (sys && sys.armor && sys.armor.type != null) return lc(sys.armor.type); return "" }, "")
  const readProps = (sys) => safe(() => { const p = sys && sys.properties; const set = new Set(); if (!p) return set; if (p instanceof Set) { p.forEach((k) => set.add(lc(k))); return set } if (Array.isArray(p)) { for (const k of p) set.add(lc(k)); return set } if (typeof p.has === "function" && typeof p.forEach === "function") { p.forEach((k) => set.add(lc(k))); return set } if (typeof p === "object") { for (const k of Object.keys(p)) if (p[k] === true || p[k] === 1) set.add(lc(k)); return set } return set }, new Set())
  // (v0.75) Volume Size is now derived from CATEGORY (categorySizeDefault), not weight — weight alone
  // is a terrible size proxy (coiled rope reads heavy/large; a spear reads small). Weight, Volume
  // Size and Length Class are three INDEPENDENT properties now.
  const POLEARM_RE = /\b(pike|halberd|glaive|lance|quarterstaff|longspear|long spear|partisan|guisarme|naginata|poleaxe|polearm|pole arm|ranseur|bardiche)\b/
  const TREASURE_RE = /\b(gem|gemstone|jewel|jewelry|jewellery|diamond|ruby|emerald|sapphire|pearl|gold|silver|platinum|coin|coins|ingot|necklace|crown|tiara)\b/
  const LONG_NAME_RE = /\b(pike|halberd|lance|glaive|naginata|spear|trident|polearm|pole arm|quarterstaff|staff|staves|ladder|pole|oar|fishing\s?(rod|pole)|long\s?spear|partisan|ranseur|guisarme|bardiche|bill)\b/
  const COILABLE_RE = /\b(rope|hempen|silk\s?rope|chain|cable|tent|bedroll|blanket|net|tarp|canvas|sack|cord|twine)\b/
  const categorySizeDefault = (type, sub, props, name) => {
    switch (type) {
      case "weapon": { const twoH = props.has("two"), heavy = props.has("hvy"), reach = props.has("rch"); const isRanged = sub === "simpler" || sub === "martialr" || sub === "siege"; if (POLEARM_RE.test(name) || (twoH && reach)) return "Huge"; if (isRanged) { if (/\bsling\b/.test(name)) return "Tiny"; if (/\b(dart|dagger)\b/.test(name)) return "Small"; if (/\b(longbow|heavy crossbow|greatbow)\b/.test(name)) return "Large"; return "Medium" } if (twoH || heavy) return "Large"; return "Medium" }
      case "equipment": { if (sub === "heavy") return "Large"; if (sub === "light" || sub === "medium" || sub === "shield" || sub === "armor") return "Medium"; if (sub === "clothing" || sub === "rod") return "Small"; if (sub === "trinket" || sub === "ring" || sub === "wand") return "Tiny"; return "Small" }
      case "consumable": return "Tiny"
      case "tool": return "Small"
      case "loot": return "Small"
      case "container": case "backpack": { if (/\b(chest|crate|barrel|coffer|large)\b/.test(name)) return "Large"; if (/\b(pouch|satchel|sack|bag|case)\b/.test(name)) return "Small"; return "Medium" }
      default: return "Medium"
    }
  }
  const deriveCarryType = (sys, type, sub, size, name, wLb) => {
    switch (type) {
      case "weapon": return "Weapon"
      case "equipment": { if (["light", "medium", "heavy", "shield", "armor", "natural"].includes(sub)) return "Armor"; if (sub === "clothing") return "Clothing"; if (["trinket", "ring", "rod", "wand"].includes(sub)) return "Miscellaneous"; const ac = safe(() => num(sys && sys.armor && sys.armor.value), null); return ac != null && ac > 0 ? "Armor" : "Miscellaneous" }
      case "consumable": return "Consumable"
      case "tool": return "Tool"
      case "container": case "backpack": return "Container"
      case "loot": { const rarity = safe(() => lc(sys && sys.rarity), ""); if (rarity || TREASURE_RE.test(name)) return "Treasure"; const bulky = size === "Large" || size === "Huge" || (wLb != null && wLb >= 15); return bulky ? "Cargo" : "Miscellaneous" }
      default: return "Miscellaneous"
    }
  }
  // (v0.75) wornByName REMOVED — slot-from-name guessing was the weakest link (mis-slotted Circlet /
  // Coif / Crown / Helm of Telepathy, and "ring mail" → ring). Wearable accessories now seed their
  // slot from the explicit shipped rule pack AH_SEED_RULES (applied below, gated to non-armour/weapon
  // carry types so it never fights real derivation), with DM rules/flags overriding it.
  const deriveEquipSlots = (type, sub, name, props, cls) => {
    if (type === "weapon") {
      const two = props.has("two"), fin = props.has("fin"), thr = props.has("thr"), lgt = props.has("lgt"), amm = props.has("amm"), rch = props.has("rch")
      if (cls === "natural") return { equipSlots: [], twoHanded: false, needsBackPoint: false }
      if ((rch && two) || POLEARM_RE.test(name)) return { equipSlots: [SLOT.LHAND, SLOT.RHAND, SLOT.BACK], twoHanded: true, needsBackPoint: true }
      if (cls === "ranged" && (two || amm)) return { equipSlots: [SLOT.LHAND, SLOT.RHAND, SLOT.BACK], twoHanded: true, needsBackPoint: true }
      if ((lgt || fin || thr) && !two) return { equipSlots: [SLOT.BELT, SLOT.LHIP, SLOT.RHIP, SLOT.LHAND, SLOT.RHAND], twoHanded: false, needsBackPoint: false }
      if (two) return { equipSlots: [SLOT.LHAND, SLOT.RHAND, SLOT.BACK], twoHanded: true, needsBackPoint: true }
      if (cls === "ranged") return { equipSlots: [SLOT.BELT, SLOT.LHIP, SLOT.RHIP, SLOT.LHAND, SLOT.RHAND], twoHanded: false, needsBackPoint: false }
      return { equipSlots: [SLOT.LHIP, SLOT.RHIP, SLOT.LHAND, SLOT.RHAND], twoHanded: false, needsBackPoint: false }
    }
    if (type === "container" || type === "backpack") return { equipSlots: [SLOT.BACK], twoHanded: false, needsBackPoint: true }
    if (type === "equipment" || type === "armor") {
      if (sub === "shield") return { equipSlots: [SLOT.LHAND, SLOT.RHAND, SLOT.BACK], twoHanded: false, needsBackPoint: true }
      if (sub === "light" || sub === "medium" || sub === "heavy" || sub === "natural") return { equipSlots: [SLOT.CHEST], twoHanded: false, needsBackPoint: false }
      if (sub === "ring") return { equipSlots: [SLOT.LRING, SLOT.RRING], twoHanded: false, needsBackPoint: false }
      if (sub === "rod" || sub === "wand") return { equipSlots: [SLOT.BELT], twoHanded: false, needsBackPoint: false }
      if (sub === "clothing") return { equipSlots: [SLOT.CLOTHES], twoHanded: false, needsBackPoint: false }
      return { equipSlots: [], twoHanded: false, needsBackPoint: false }
    }
    if (type === "consumable" || type === "loot" || type === "tool") return { equipSlots: [], twoHanded: false, needsBackPoint: false }
    return { equipSlots: [], twoHanded: false, needsBackPoint: false }
  }
  const containersForSize = (size) => { switch (size) { case "Tiny": case "Small": return ["Any"]; case "Medium": return ["Backpack", "Chest", "Wagon"]; case "Large": return ["Large Pack", "Chest", "Wagon", "Cart", "Ship Cargo"]; case "Huge": return ["Cargo"]; default: return ["Backpack", "Chest", "Wagon"] } }
  const isLongItem = (type, name, props, twoHanded) => { if (COILABLE_RE.test(name)) return false; if (LONG_NAME_RE.test(name)) return true; if (type === "weapon" && props.has("rch") && (props.has("two") || twoHanded)) return true; return false }
  // (v0.75) Length Class — INDEPENDENT of weight/size. Gates storage (long things can't enter packs).
  const deriveLength = (type, name, props, twoHanded, cls) => {
    if (COILABLE_RE.test(name)) return "Compact"                            // rope/chain/tent coil or fold small
    if (POLEARM_RE.test(name)) return "Oversized"                           // pike/halberd/glaive — 8ft+
    if (LONG_NAME_RE.test(name)) return "Long"                              // spear/staff/trident/ladder
    if (type === "weapon") {
      if (props.has("rch") && (props.has("two") || twoHanded)) return "Long"  // reach two-hander
      if (cls === "ranged" && props.has("two")) return "Long"               // longbow / heavy crossbow / shortbow
    }
    return "Compact"
  }
  // (v0.75) storageTypes — which container CLASSES may hold this item (replaces the single `baggable`
  // boolean). Long/Oversized items are filtered out of pack-class containers via lengthAllows().
  const deriveStorageTypes = (carryType, type, sub, size, length, nm, slots) => storageFor({ carryType, type, sub, size, length, name: nm, slots })   // the table lives in ah-carry-model.js
  const deriveGrants = (type, sub, name) => safe(() => {
    if (type === "container" || type === "backpack") {
      // (v0.78) Back = ATTACHMENT POINTS (anchors), not inventory. A backpack is NET 0: it consumes the
      // 1 anchor it's slung from and provides 1 strap on top (so a bedroll/weapon still fits). A purpose-
      // built carry rig (harness/bandolier) is net +1 (provides 2).
      if (type === "backpack" || /back\s?pack|rucksack|knapsack/.test(name)) return { Back: 1 }
      if (/harness|baldric|bandolier/.test(name)) return { Back: 2 }
      return null   // satchel / pouch / chest just hold things
    }
    if (type === "equipment" || type === "armor") {
      // (v0.76) clothing/armour grant only the ATTACHMENT slots (Belt / Hips / Back). Head/Face/Neck/Feet
      // are INHERENT now, so they're never granted here — a helmet/mask/amulet/boots needs no shirt.
      switch (sub) {
        case "light": case "medium": return { Belt: 1, "Left Hip": 1, "Right Hip": 1, Back: 2 }
        case "heavy": return { "Left Hip": 1, "Right Hip": 1, Back: 2 }   // user spec: Back×2 + Hips (no belt; coverage handles feet)
        case "clothing": {
          if (/traveler|traveller|explorer|adventur/.test(name)) return { Belt: 1, Back: 1, "Left Hip": 1, "Right Hip": 1 }   // user: Belt + Back×1 + Hips
          if (/harness|bandolier|baldric/.test(name)) return { Belt: 1, "Left Hip": 1, "Right Hip": 1, Back: 2 }
          return { Belt: 1, Back: 1 }   // common clothes: a Belt + a Back point (so a pack can still sling over plain clothes)
        }
        default: {
          if (/harness|bandolier|baldric/.test(name)) return { Belt: 1, "Left Hip": 1, "Right Hip": 1, Back: 2 }
          return null
        }
      }
    }
    return null
  }, null)
  // (v0.76) per-armour COVERAGE: armour that includes a helmet/sabatons OCCUPIES Head/Feet so a
  // separate helmet/boots can't be worn over it. Keyed by base name (DM-overridable via coversSlots);
  // matches the user's table — unknown armour covers nothing (safe). `parts` = display-only labels.
  const armorCover = (sub, name) => {
    if (sub !== "light" && sub !== "medium" && sub !== "heavy") return null
    if (/breastplate/.test(name)) return null                                          // breastplate over clothing — covers nothing
    if (/half[\s-]?plate/.test(name)) return { slots: ["Head"], parts: ["Helmet"] }
    if (/\bplate\b|full[\s-]?plate/.test(name)) return { slots: ["Head", "Feet"], parts: ["Helmet", "Sabatons"] }
    if (/splint/.test(name)) return { slots: ["Head", "Feet"], parts: ["Helmet", "Sabatons"] }
    if (/chain ?mail/.test(name)) return { slots: ["Head", "Feet"], parts: ["Helmet", "Sabatons"] }
    if (/ring ?mail/.test(name)) return { slots: ["Head"], parts: ["Helmet"] }
    if (/scale ?(mail|armou?r)/.test(name)) return { slots: ["Head"], parts: ["Helmet"] }
    return null                                                                        // padded / leather / studded / hide / chain shirt → none
  }
  try {
    const type = lc(item && item.type), name = lc(item && item.name), sys = (item && item.system) || {}
    if (!type || NON_PHYSICAL.has(type)) return { size: null, weight: null, length: "Compact", carryType: "Miscellaneous", equipSlots: [], storageTypes: [], packedCost: 0, equippedCost: 0, allowedContainers: [], longItem: false, twoHanded: false, needsBackPoint: false, grantsSlots: null, covers: null, coversSlots: null, attachmentTypes: [], integratedEquipment: [], baggable: false, ignoreSlot: true, nonPhysical: true }
    const sub = readSubtype(sys), props = readProps(sys), wLb = readWeightLb(sys)
    const cls = safe(() => { const t = lc((sys && sys.type && sys.type.value) ?? (sys && sys.weaponType) ?? ""); if (t === "simplem" || t === "martialm") return "melee"; if (t === "simpler" || t === "martialr") return "ranged"; if (t === "natural") return "natural"; return "" }, "")
    let size = categorySizeDefault(type, sub, props, name)   // (v0.75) Volume Size from CATEGORY, not weight
    let carryType = deriveCarryType(sys, type, sub, size, name, wLb)
    const eq = deriveEquipSlots(type, sub, name, props, cls)
    let length = deriveLength(type, name, props, eq.twoHanded, cls)
    const _cov = armorCover(sub, name)
    let coversSlots = _cov ? _cov.slots.slice() : null, integratedEquipment = _cov ? _cov.parts.slice() : []
    let equipSlots = eq.equipSlots, needsBackPoint = eq.needsBackPoint
    // shipped starter rule pack (LOWEST override tier) — only for wearable accessories, never armour/
    // weapon/container (those already derive correctly), so it can't mis-slot e.g. "ring mail" → rings.
    if (carryType !== "Armor" && carryType !== "Weapon" && carryType !== "Container") {
      const seed = ahSeedSlotsFor(name)
      if (seed && Array.isArray(seed.equipSlots)) { equipSlots = seed.equipSlots.slice(); needsBackPoint = equipSlots.indexOf("Back") >= 0 && equipSlots.length === 1 }
    }
    // world-wide DM rule for this item's name → overrides the seed + derived rules
    let stOverride = null
    const rule = safe(() => ahRuleFor(item), null)
    if (rule) {
      if (rule.size) size = rule.size
      if (rule.carryType) carryType = rule.carryType
      if (Array.isArray(rule.equipSlots)) { equipSlots = rule.equipSlots.slice(); needsBackPoint = equipSlots.indexOf("Back") >= 0 && equipSlots.length === 1 }
      if (rule.length) length = rule.length; else if (typeof rule.longItem === "boolean") length = rule.longItem ? "Long" : "Compact"
      if (Array.isArray(rule.storageTypes)) stOverride = rule.storageTypes.slice()
      if (Array.isArray(rule.coversSlots)) coversSlots = rule.coversSlots.slice()
      if (Array.isArray(rule.integratedEquipment)) integratedEquipment = rule.integratedEquipment.slice()
    }
    // per-item DM override flag → most specific, wins over the world rule + seed + derived
    const ownOv = safe(() => { const f = item && item.flags && item.flags[MOD]; return (f && f.meta) || null }, null)
    const ov = safe(() => carryOverride(item, ahLibDef(item)), ownOv)   // the RealmScreen library item's settings, the item's own laid over them
    // a container is a KIND of bag (pouch / quiver / scroll case / pack): its size, what it takes, where it's worn
    let bag = null
    if (carryType === "Container" || (ov && ov.carryType === "Container")) {
      bag = bagSpec(name, ov && ov.bag)
      const slotsSet = (rule && Array.isArray(rule.equipSlots)) || (ov && Array.isArray(ov.equipSlots))
      if (bag.slots && !slotsSet) { equipSlots = bag.slots.slice(); needsBackPoint = false }
    }
    if (ov) {
      if (ov.size) size = ov.size
      if (ov.carryType) carryType = ov.carryType
      if (Array.isArray(ov.equipSlots)) { equipSlots = ov.equipSlots.slice(); needsBackPoint = equipSlots.indexOf("Back") >= 0 && equipSlots.length === 1 }
      if (ov.length) length = ov.length; else if (typeof ov.longItem === "boolean") length = ov.longItem ? "Long" : "Compact"
      if (Array.isArray(ov.storageTypes)) stOverride = ov.storageTypes.slice()
      if (Array.isArray(ov.coversSlots)) coversSlots = ov.coversSlots.slice()
      if (Array.isArray(ov.integratedEquipment)) integratedEquipment = ov.integratedEquipment.slice()
    }
    const storageTypes = stOverride || deriveStorageTypes(carryType, type, sub, size, length, name, equipSlots)
    const longItem = length !== "Compact"
    // baggable = fits in any WORN bag (pocket/pouch/pack/quiver/scroll case). Armor/clothing/containers
    // and long/oversized things don't — they're worn or only go in a chest/wagon/ship. DM-overridable.
    let baggable = storageTypes.some((k) => AH_WORNBAG_CLASSES.has(k))
    let ignoreSlot = false
    if (rule) { if (typeof rule.baggable === "boolean") baggable = rule.baggable; if (typeof rule.ignoreSlot === "boolean") ignoreSlot = rule.ignoreSlot }
    if (ov) { if (typeof ov.baggable === "boolean") baggable = ov.baggable; if (typeof ov.ignoreSlot === "boolean") ignoreSlot = ov.ignoreSlot }
    return { size, weight: wLb, length, carryType, equipSlots, storageTypes, packedCost: (AH_SIZE_PACKCOST[size] || 1), equippedCost: 0, allowedContainers: containersForSize(size), longItem, twoHanded: eq.twoHanded, needsBackPoint, grantsSlots: deriveGrants(type, sub, name), covers: coversSlots, coversSlots, attachmentTypes: [], integratedEquipment, baggable, ignoreSlot, bag: carryType === "Container" ? (bag || bagSpec(name, null)) : null, override: !!ownOv, fromLibrary: !!ov && !ownOv, nonPhysical: false }
  } catch {
    return { size: "Medium", weight: null, length: "Compact", carryType: "Miscellaneous", equipSlots: [], storageTypes: ["Pack", "Chest", "Vehicle"], packedCost: 1, equippedCost: 0, allowedContainers: ["Backpack", "Chest", "Wagon"], longItem: false, twoHanded: false, needsBackPoint: false, grantsSlots: null, covers: null, coversSlots: null, attachmentTypes: [], integratedEquipment: [], baggable: true, ignoreSlot: false, nonPhysical: false }
  }
}

/** Canonical Carry Profile for an item (point 12 — the one source of truth). Same projection as
 *  ahMeta; new callers use this clearer name, old callers keep reading ahMeta's aliased fields. */
function ahProfile(item) { return ahMeta(item) }

// ── body paperdoll (equip layer) ────────────────────────────────────────────
// Strict model: naked = Hands/Feet/Rings (+ Chest as the garment mount). Clothing
// & armor GRANT Head/Face/Neck/Belt/Hips/Back. Plate COVERS Head + Feet. Back
// points are granted by clothing/armor and consumed by packs/shields/bows/2-handers.
const AH_BODY_SLOTS = [  // key, label, x%, y%  (over the figure art; tuned via screenshots)
  ["Head", "Head", 50, 6], ["Face", "Face", 50, 13], ["Neck", "Neck", 50, 20],
  ["Clothes", "Clothes", 19, 35], ["Chest", "Armor", 50, 32], ["Back", "Back", 81, 27],
  ["Belt", "Belt", 50, 53], ["LHip", "L.Hip", 19, 51], ["RHip", "R.Hip", 81, 51],
  ["LHand", "Main hand", 11, 61], ["RHand", "Off hand", 89, 61],
  ["LRing", "Ring", 11, 72], ["RRing", "Ring", 89, 72], ["Feet", "Feet", 50, 95],
]
// Chest = armor mount, Clothes = clothing mount (so both can be worn at once). Both are
// always-available base mounts; the granted slots only appear once gear provides them.
// (v0.76) Head/Face/Neck are now INHERENT (everyone has them) so a helmet/mask/amulet can be worn
// without any clothing/armour granting the slot — headgear comes from headgear, not from a shirt.
const AH_BASE_CAP = { LHand: 1, RHand: 1, Feet: 1, LRing: 1, RRing: 1, Chest: 1, Clothes: 1, Head: 1, Face: 1, Neck: 1, Belt: 0, LHip: 0, RHip: 0, Back: 0 }
const AH_GRANTABLE = ["Belt", "LHip", "RHip", "Back"]
const AH_BASE_MOUNTS = new Set(["LHand", "RHand", "Feet", "LRing", "RRing", "Chest", "Clothes", "Head", "Face", "Neck"])
const AH_SLOT_KEY = { "Head": "Head", "Face": "Face", "Neck": "Neck", "Chest": "Chest", "Clothes": "Clothes", "Back": "Back", "Belt": "Belt", "Left Hip": "LHip", "Right Hip": "RHip", "Left Hand": "LHand", "Right Hand": "RHand", "Feet": "Feet", "Left Ring": "LRing", "Right Ring": "RRing" }
// Paperdoll layout: two tidy columns of labelled slot cards flanking the figure
// (replaces fragile absolute %-positions — no overlap, no per-art tuning).
const AH_DOLL_LEFT = ["Head", "Neck", "Clothes", "LHand", "Belt", "LHip", "LRing"]
const AH_DOLL_RIGHT = ["Face", "Back", "Chest", "RHand", "Feet", "RHip", "RRing"]
// square-tile doll renders one ordered grid (head → toe); locked/covered slots are filtered out
const AH_DOLL_ORDER = ["Head", "Face", "Neck", "Clothes", "Chest", "Back", "LHand", "RHand", "Belt", "LHip", "RHip", "Feet", "LRing", "RRing"]
const AH_SLOT_LABEL = { Head: "Head", Face: "Face", Neck: "Neck", Clothes: "Clothes", Chest: "Armor", Back: "Back", Belt: "Belt", LHip: "Left hip", RHip: "Right hip", LHand: "Main hand", RHand: "Off hand", Feet: "Feet", LRing: "Left ring", RRing: "Right ring" }
// Inline-SVG icon set (one monochrome family, inherits currentColor + the token palette) —
// replaces emoji so the panel renders identically on every OS and matches the forged dark theme.
const AH_ICON_PATHS = {
  head: '<path d="M5 13a7 7 0 0 1 14 0"/><path d="M3.5 13h17"/>',
  face: '<circle cx="8" cy="12" r="2.6"/><circle cx="16" cy="12" r="2.6"/><path d="M10.6 12h2.8"/>',
  neck: '<path d="M7 5l5 7 5-7"/><circle cx="12" cy="16.5" r="2.3"/>',
  clothes: '<path d="M9 4 4 7l2 3 2-1v8h8v-8l2 1 2-3-5-3-2 2.2z"/>',
  chest: '<path d="M7 5l5 2 5-2v8a5 5 0 0 1-10 0z"/><path d="M12 7v10"/>',
  back: '<rect x="6" y="7.5" width="12" height="12.5" rx="3"/><path d="M9 7.5V6a3 3 0 0 1 6 0v1.5"/><path d="M9.5 13h5"/>',
  belt: '<rect x="3" y="9.5" width="18" height="5" rx="1.4"/><rect x="10" y="9.5" width="4" height="5"/>',
  hip: '<path d="M7.5 9.5h9l-.8 8.5a2 2 0 0 1-2 1.8h-3.4a2 2 0 0 1-2-1.8z"/><path d="M9.5 9.5V8a2.5 2.5 0 0 1 5 0v1.5"/>',
  hand: '<path d="M12 3.5v9"/><path d="M8.5 8h7"/><circle cx="12" cy="16.5" r="3.6"/>',
  feet: '<path d="M9 4v8.5l-3 1.2V18a2 2 0 0 0 2 2h8.5a2.5 2.5 0 0 0 2.5-2.5c0-1.8-1.6-2.7-3.4-3.2L13 13.3V4z"/>',
  ring: '<circle cx="12" cy="14.5" r="4.6"/><path d="M9.6 10l2.4-3.6 2.4 3.6"/>',
  lock: '<rect x="5" y="11" width="14" height="8.5" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  spark: '<path d="M12 3l1.7 5L19 9.7 13.7 11.4 12 16.5l-1.7-5.1L5 9.7 10.3 8z"/>',
  plus: '<path d="M12 5.5v13M5.5 12h13"/>',
  undo: '<path d="M5 9.5h7.5a5 5 0 1 1 0 10H8"/><path d="M5 9.5 8 6.5M5 9.5 8 12.5"/>',
  check: '<path d="M5 12.5l4 4 10-10"/>',
  cross: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
  caret: '<path d="M7 10l5 5 5-5"/>',
  stack: '<path d="M12 3.5l8.5 4.5-8.5 4.5L3.5 8z"/><path d="M3.5 12.5 12 17l8.5-4.5"/>',
}
function ahIcon(name, cls) { const p = AH_ICON_PATHS[name]; if (!p) return ""; return '<svg class="' + (cls || "ah-ico") + '" viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + p + "</svg>" }
const AH_SLOT_ICON = { Head: "head", Face: "face", Neck: "neck", Clothes: "clothes", Chest: "chest", Back: "back", Belt: "belt", LHip: "hip", RHip: "hip", LHand: "hand", RHand: "hand", Feet: "feet", LRing: "ring", RRing: "ring" }
/** A small framed item-art thumbnail: the real Foundry image (item.img) over an item-colour tint,
 *  with the slot/type icon as a graceful fallback. A capturing "error" listener on the panel root
 *  removes a broken <img> so the fallback shows — no inline handlers, CSP-safe. */
function ahArtThumb(img, color, fallbackIcon) {
  return '<span class="ah-art" style="--ac:' + (color || "transparent") + '">'
    + '<span class="ah-art-ic">' + ahIcon(fallbackIcon) + "</span>"
    + (img ? '<img class="ah-art-img" src="' + ahEscX(img) + '" alt="" draggable="false">' : "")
    + "</span>"
}

// ── add-on storage gear (player-added belts/packs that grant slots + bag space) ──
// Stored on the actor flag `ahGear` = [{ id, kind }]. Each grants attachment points
// and/or hex storage on top of whatever real armor/clothing provides.
// Wearable container catalog: each declares the body SLOT it's worn on, its STORAGE
// (bag spaces it adds), and what it HOLDS (a type restriction, shown so players instantly
// know what each does). `holds` = a single equipped item (sheath/sling). Slot capacity,
// type enforcement, and mount/world containers come in later phases.
const AH_GEAR = {
  // — Belt —
  coinPurse:   { name: "Coin Purse",         slot: "Belt",       storage: 1,  class: "Pocket",     restrict: "Coins, gems & tiny things" },
  pouch:       { name: "Belt Pouch",         slot: "Belt",       storage: 2,  class: "Pouch" },
  bigPouch:    { name: "Large Belt Pouch",   slot: "Belt",       storage: 4,  class: "Pouch" },
  scrollCase:  { name: "Scroll Case",        slot: "Belt / Back", storage: 6, class: "ScrollCase", restrict: "Scrolls & papers", types: ["scroll"] },
  waterskin:   { name: "Waterskin",          slot: "Belt" },
  toolHolster: { name: "Tool Holster",       slot: "Belt",       storage: 2,  class: "Pouch",      restrict: "Small tools only", types: ["tool"] },
  // — Chest —
  bandolier:   { name: "Bandolier",          slot: "Chest",      storage: 4,  class: "Pouch",      restrict: "Potions, scrolls, ammo, small tools", types: ["potion", "scroll", "ammo", "tool"] },
  potionBand:  { name: "Potion Bandolier",   slot: "Chest",      storage: 6,  class: "Pouch",      restrict: "Potions & vials", types: ["potion"] },
  // — Back —
  satchel:     { name: "Satchel",            slot: "Back",       storage: 8,  class: "Pack" },
  backpack:    { name: "Backpack",           slot: "Back",       storage: 12, class: "Pack", grants: { Back: 1 } },
  bigBackpack: { name: "Large Backpack",     slot: "Back",       storage: 18, class: "Pack", grants: { Back: 1 } },
  huntingPack: { name: "Hunting / Frame Pack", slot: "Back",     storage: 24, class: "Pack", grants: { Back: 1 } },
  quiver:      { name: "Quiver",             slot: "Back",       storage: 4,  class: "Quiver",     restrict: "Arrows & bolts", types: ["ammo"] },
  boltCase:    { name: "Bolt Case",          slot: "Back",       storage: 4,  class: "Quiver",     restrict: "Arrows & bolts", types: ["ammo"] },
  // — single-item holders (worn; hold one equipped item, no bag space) —
  sheath:      { name: "Sheath",             slot: "Hip / Belt", holds: "a one-handed weapon", grants: { "Right Hip": 1 } },
  gwSling:     { name: "Great Weapon Sling", slot: "Back",       holds: "a two-handed weapon", grants: { Back: 1 } },
  shieldSling: { name: "Shield Sling",       slot: "Back",       holds: "a shield", grants: { Back: 1 } },
  // — legacy keys (kept so existing equipped gear doesn't vanish) —
  belt:        { name: "Belt",               slot: "Belt",       storage: 0,  grants: { Belt: 1 } },
  harness:     { name: "Harness",            slot: "Back",       storage: 0,  grants: { Back: 2, "Left Hip": 1, "Right Hip": 1 } },
  // — mount-worn (on a beast/vehicle, not the body — no slot, uncapped) — class "Vehicle" = bulk cargo
  saddlebags:    { name: "Saddlebags",        cat: "mount", storage: 16, class: "Vehicle" },
  bigSaddlebags: { name: "Large Saddlebags",  cat: "mount", storage: 24, class: "Vehicle" },
  packFrame:     { name: "Pack Frame",        cat: "mount", storage: 32, class: "Vehicle" },
  cargoHarness:  { name: "Cargo Harness",     cat: "mount", storage: 48, class: "Vehicle" },
  // — non-wearable / world (carried or placed — no slot, uncapped). Classed so they admit armour,
  //   long cargo, etc. per the item's storageTypes (a chest/wagon/ship is the home for bulky gear) —
  sack:        { name: "Sack",                cat: "world", storage: 8,   class: "Chest" },
  bigSack:     { name: "Large Sack",          cat: "world", storage: 16,  class: "Chest" },
  basket:      { name: "Basket",              cat: "world", storage: 12,  class: "Chest" },
  bucket:      { name: "Bucket",              cat: "world", storage: 4,   class: "Chest" },
  crate:       { name: "Crate",               cat: "world", storage: 24,  class: "Chest" },
  bigCrate:    { name: "Large Crate",         cat: "world", storage: 48,  class: "Chest" },
  barrel:      { name: "Barrel",              cat: "world", storage: 32,  class: "Chest" },
  chest:       { name: "Chest",               cat: "world", storage: 24,  class: "Chest" },
  bigChest:    { name: "Large Chest",         cat: "world", storage: 48,  class: "Chest" },
  trunk:       { name: "Trunk",               cat: "world", storage: 64,  class: "Chest" },
  cart:        { name: "Cart",                cat: "world", storage: 100, class: "Vehicle" },
  wagon:       { name: "Wagon",               cat: "world", storage: 200, class: "Vehicle" },
  coveredWagon:{ name: "Covered Wagon",       cat: "world", storage: 250, class: "Vehicle" },
  canoe:       { name: "Canoe",               cat: "world", storage: 80,  class: "Ship" },
  shipHold:    { name: "Ship Cargo Hold",     cat: "world", storage: 500, class: "Ship" },   // "unlimited" → a practical cap
}
const AH_GEAR_ORDER = ["coinPurse", "pouch", "bigPouch", "scrollCase", "waterskin", "toolHolster", "bandolier", "potionBand", "satchel", "backpack", "bigBackpack", "huntingPack", "quiver", "boltCase", "sheath", "gwSling", "shieldSling", "belt", "harness",
  "saddlebags", "bigSaddlebags", "packFrame", "cargoHarness",
  "sack", "bigSack", "basket", "bucket", "crate", "bigCrate", "barrel", "chest", "bigChest", "trunk", "cart", "wagon", "coveredWagon", "canoe", "shipHold"]
const AH_GEAR_CAT_LABEL = { worn: "Worn", mount: "Mount-worn", world: "Carried / placed" }
// (v0.80) MOUNTS — attachment points (a mini-paperdoll). Each cargo point IS a storage bin (binId
// "mount:<id>:<pt>"); rider points (saddle/howdah/draft harness) carry no cargo. Caps approximate the
// per-mount cargo totals; the user can tune later. `class` gates what fits: Pack=saddlebag gear,
// Vehicle=bulk cargo (incl. armour), Rack=long items (spear/shovel) on the side harness.
const AH_MOUNT_POINTS = {
  saddle:   { label: "Saddle",          kind: "rider" },
  howdah:   { label: "Howdah",          kind: "rider" },
  harness:  { label: "Harness",         kind: "rider" },
  bagL:     { label: "Left Saddlebag",  kind: "bin", class: "Pack",    cap: 8 },
  bagR:     { label: "Right Saddlebag", kind: "bin", class: "Pack",    cap: 8 },
  packframe:{ label: "Pack Frame",      kind: "bin", class: "Vehicle", cap: 16 },
  cargoL:   { label: "Left Cargo",      kind: "bin", class: "Vehicle", cap: 10 },
  cargoR:   { label: "Right Cargo",     kind: "bin", class: "Vehicle", cap: 10 },
  rear:     { label: "Rear Cargo",      kind: "bin", class: "Vehicle", cap: 6 },
  harnessL: { label: "Side Harness (L)", kind: "bin", class: "Rack",   cap: 2 },
  harnessR: { label: "Side Harness (R)", kind: "bin", class: "Rack",   cap: 2 },
}
const AH_MOUNT_CATALOG = {
  pony:        { name: "Pony",          cat: "Riding mounts",     cargo: 20,  points: ["saddle", "bagL", "bagR", "rear"] },
  ridingHorse: { name: "Riding Horse",  cat: "Riding mounts",     cargo: 30,  points: ["saddle", "bagL", "bagR", "rear", "harnessL", "harnessR"] },
  warhorse:    { name: "Warhorse",      cat: "Riding mounts",     cargo: 25,  points: ["saddle", "bagL", "bagR", "rear", "harnessL", "harnessR"] },
  camel:       { name: "Camel",         cat: "Riding mounts",     cargo: 40,  points: ["saddle", "bagL", "bagR", "rear", "harnessL", "harnessR"] },
  ridingOx:    { name: "Riding Ox",     cat: "Riding mounts",     cargo: 40,  points: ["saddle", "bagL", "bagR", "rear"] },
  mule:        { name: "Mule",          cat: "Pack animals",      cargo: 40,  points: ["packframe", "cargoL", "cargoR", "rear", "harnessL", "harnessR"] },
  donkey:      { name: "Donkey",        cat: "Pack animals",      cargo: 30,  points: ["packframe", "cargoL", "cargoR", "rear"] },
  draftHorse:  { name: "Draft Horse",   cat: "Pack animals",      cargo: 50,  points: ["harness", "packframe", "cargoL", "cargoR", "rear", "harnessL", "harnessR"] },
  elephant:    { name: "Elephant",      cat: "Large pack animals", cargo: 150, points: ["howdah", "packframe", "cargoL", "cargoR", "rear", "harnessL", "harnessR"] },
  fantasyMount:{ name: "Giant Lizard / Fantasy Mount", cat: "Large pack animals", cargo: 60, points: ["saddle", "packframe", "cargoL", "cargoR", "rear", "harnessL", "harnessR"] },
}
/** Display chips for a container: body slot · +storage · what it holds · granted slots. */
function ahGearBits(cat) {
  const bits = []
  if (cat.slot) bits.push(cat.slot)
  if (cat.storage) bits.push("+" + cat.storage + " bag")
  if (cat.holds) bits.push("holds " + cat.holds)
  for (const k of Object.keys(cat.grants || {})) bits.push("+" + cat.grants[k] + " " + k)
  if (cat.restrict) bits.push(cat.restrict)
  return bits
}
// How many wearable containers each body location holds (keeps the worn set small).
const AH_WEARLOAD = { Belt: 4, Back: 2, Chest: 2, Hip: 2 }
/** The body location a container occupies (from its slot label; first listed wins). null = unworn (sack). */
function ahGearSlotKey(cat) {
  const s = String((cat && cat.slot) || "").toLowerCase().split("/")[0].trim()
  if (s.indexOf("belt") === 0) return "Belt"
  if (s.indexOf("back") === 0) return "Back"
  if (s.indexOf("chest") === 0) return "Chest"
  if (s.indexOf("hip") === 0) return "Hip"
  return null
}
function ahWearCap(slotKey, wl) { const m = wl || AH_WEARLOAD; return slotKey && m[slotKey] != null ? m[slotKey] : Infinity }
/** Count of equipped containers per body location, e.g. { Belt: 2, Back: 1 }. */
function ahWornLoad(actor) {
  const cat = ahGearCatalog(), load = {}
  for (const g of ahGearList(actor)) { const sk = ahGearSlotKey(cat[g.kind]); if (sk) load[sk] = (load[sk] || 0) + 1 }
  return load
}
// DM custom gear (world setting) merged ON TOP of the built-ins, so the DM can add
// their own belts/packs (name + storage spaces + granted slots) from the app editor.
function ahGearDefs() { try { const d = game.settings.get(MOD, "ahGearDefs"); return (d && typeof d === "object") ? d : {} } catch { return {} } }
function ahGearCatalog() { return Object.assign({}, AH_GEAR, ahGearDefs()) }
function ahGearOrder() { const custom = Object.keys(ahGearDefs()).filter(k => !AH_GEAR[k]); return AH_GEAR_ORDER.concat(custom) }
function ahGearList(actor) { try { const cat = ahGearCatalog(), g = actor.getFlag(MOD, "ahGear"); return Array.isArray(g) ? g.filter(x => x && cat[x.kind]) : [] } catch { return [] } }
// (v0.79) Off-body STORAGE: world containers (chests/wagons/ships) the actor tracks — and later mounts.
// Per-actor for now (party-shared comes later). Each entry: {id, kind:"world"|"mount", type, name, location}.
// Stored as an ARRAY flag (arrays REPLACE on setFlag, so no -=key dance needed). Contents are placed via
// the normal ahPlaceSep system into bins whose binId is "world:<id>" (kept OUT of the bag capacity meter).
function ahStash(actor) { try { const g = actor.getFlag(MOD, "ahStash"); return Array.isArray(g) ? g.filter(x => x && x.id && x.type) : [] } catch { return [] } }
function ahStashSave(actor, arr) { try { Promise.resolve(ahSetFlagQuiet(actor, "ahStash", Array.isArray(arr) ? arr : [])).catch(e => console.warn("[pendant-bridge] AH stash save failed", e)) } catch (e) { console.warn("[pendant-bridge] AH stash save failed", e) } }
function ahStashEdit(actor, id, patch) { ahStashSave(actor, ahStash(actor).map(s => s.id === id ? Object.assign({}, s, patch) : s)) }
/** Remove a stash container AND return its contents to loose (prune any ahPlaceSep entries that point
 *  at its "world:<id>" bin, via the -=key deletion helper, so nothing is left orphaned). */
function ahStashRemove(actor, id) {
  ahStashSave(actor, ahStash(actor).filter(s => s.id !== id))
  try { const pl = actor.getFlag(MOD, "ahPlaceSep") || {}, wid = "world:" + id, mpfx = "mount:" + id + ":", np = {}; let ch = false
    for (const k of Object.keys(pl)) { const bid = ahSepBinOf(pl[k]); if (bid === wid || (bid && bid.indexOf(mpfx) === 0)) { ch = true; continue } np[k] = pl[k] }
    if (ch) ahSaveFlagObj(actor, "ahPlaceSep", np) } catch (e) { console.warn("[pendant-bridge] AH stash remove prune failed", e) }
}
/** The world-container types a player can place (derived from the AH_GEAR cat:"world" entries — they
 *  already carry a storage class + capacity). {key: {name, class, cap}}. */
function ahWorldCatalog() { const out = {}, cat = ahGearCatalog(); for (const k of Object.keys(cat)) { const c = cat[k]; if (c && c.cat === "world") out[k] = { name: c.name, class: c.class || "Chest", cap: Number(c.storage) || 0 } } return out }
function ahGearGrants(actor) {
  const out = {}, cat = ahGearCatalog()
  for (const g of ahGearList(actor)) { const c = cat[g.kind]; if (c && c.grants) for (const k of Object.keys(c.grants)) { const key = AH_SLOT_KEY[k] || k; out[key] = (out[key] || 0) + (Number(c.grants[k]) || 0) } }
  return out
}
function ahGearStorage(actor) { const cat = ahGearCatalog(); let n = 0; for (const g of ahGearList(actor)) n += (Number(cat[g.kind] && cat[g.kind].storage) || 0); return n }
/** Extra bag spaces granted by Strength (DM-configurable in the app; 0 when off / no STR). */
function ahStrBonus(actor, cfg) {
  if (!cfg || !cfg.strCapacity) return 0
  const ab = actor?.system?.abilities?.str
  if (!ab) return 0
  const score = Number(ab.value) || 0
  let basis
  if (cfg.strBasis === "score") basis = score
  else if (cfg.strBasis === "over10") basis = score - 10
  else basis = (ab.mod != null ? Number(ab.mod) : Math.floor((score - 10) / 2))   // "mod"
  return Math.max(0, Math.round((Number(cfg.strPer) || 0) * basis))
}

function ahDollGender(actor) {
  let g = ""; try { g = String(actor.system?.details?.gender || "").toLowerCase() } catch {}
  return (/female|woman|girl|she\/her/.test(g) || g === "f") ? "female" : "male"
}
function ahDollImg(actor) { return "modules/" + MOD + "/assets/paperdoll-" + ahDollGender(actor) + ".svg" }
/** Headless equip context for the equip/unequip commands (validated worn/back from the flag). */
function ahHeadlessCtx(actor) {
  const metaById = {}, byId = {}
  for (const it of actor.items) { byId[it.id] = true; try { metaById[it.id] = ahMeta(it) } catch { metaById[it.id] = { equipSlots: [] } } }
  const e = ahBuildEquip(actor, metaById, byId)
  return { actor, byId, metaById, worn: e.worn, back: e.back, placed: new Map() }
}
function ahEquippedIds(ctx) { return Object.keys(ctx.worn || {}).concat(ctx.back || []) }
function ahCaps(ctx) {
  const c = Object.assign({}, AH_BASE_CAP)
  for (const id of ahEquippedIds(ctx)) { const m = ctx.metaById[id]; const g = m && m.grantsSlots; if (g) for (const gk of Object.keys(g)) { const key = AH_SLOT_KEY[gk] || gk; if (AH_GRANTABLE.indexOf(key) >= 0) c[key] = (c[key] || 0) + g[gk] } }
  if (ctx.actor) { const gg = ahGearGrants(ctx.actor); for (const k of Object.keys(gg)) if (AH_GRANTABLE.indexOf(k) >= 0) c[k] = (c[k] || 0) + gg[k] }   // add-on storage gear
  // grants UNLOCK a single attachment point — only Back is genuinely multi-capacity, so
  // a second grantor on Head/Face/Neck/Belt/Hip doesn't advertise a 2nd (unusable) slot.
  for (const k of AH_GRANTABLE) if (k !== "Back" && c[k] > 1) c[k] = 1
  return c
}
/** Which worn item(s) grant each body slot — for the "granted by …" hints. */
function ahGrantSources(ctx) {
  const src = {}
  const add = (gk, name) => { const key = AH_SLOT_KEY[gk] || gk; if (AH_GRANTABLE.indexOf(key) >= 0) { (src[key] = src[key] || []); if (src[key].indexOf(name) < 0) src[key].push(name) } }
  for (const id of ahEquippedIds(ctx)) { const m = ctx.metaById[id]; const g = m && m.grantsSlots; if (g) { const nm = (ctx.byId[id] && ctx.byId[id].name) || ""; for (const gk of Object.keys(g)) add(gk, nm) } }
  if (ctx.actor) { const cat = ahGearCatalog(); for (const g of ahGearList(ctx.actor)) { const c = cat[g.kind]; if (c && c.grants) for (const gk of Object.keys(c.grants)) add(gk, c.name) } }
  return src
}
function ahOccupancy(ctx) {
  const occ = {}
  for (const id in (ctx.worn || {})) { const key = ctx.worn[id]; const m = ctx.metaById[id]
    if (m && m.twoHanded && (key === "LHand" || key === "RHand")) { occ.LHand = id; occ.RHand = id }
    else { occ[key] = id; if (m && m.covers) for (const cv of m.covers) { const ck = AH_SLOT_KEY[cv] || cv; occ[ck] = id } }
  }
  return occ
}
// (v0.77) Hands as STATE, not inventory slots: each hand reads empty | holding (a 1-handed weapon) |
// two (a two-handed item spans BOTH hands) | occupied (a held non-weapon — shield / torch / focus).
function ahHandStateOf(ctx, occ, key) {
  const id = occ[key]; if (!id) return { state: "empty" }
  const m = ctx.metaById[id], it = ctx.byId[id] || {}
  if (m && m.twoHanded) return { state: "two", id, name: it.name }
  if (m && m.carryType === "Weapon") return { state: "holding", id, name: it.name }
  return { state: "occupied", id, name: it.name }
}
function ahHandState(ctx) { const occ = ahOccupancy(ctx); return { left: ahHandStateOf(ctx, occ, "LHand"), right: ahHandStateOf(ctx, occ, "RHand") } }
function ahFreeBody(ctx, m) {
  const caps = ahCaps(ctx), occ = ahOccupancy(ctx), out = new Set()
  for (const sName of (m.equipSlots || [])) {
    const key = AH_SLOT_KEY[sName] || sName
    if (key === "Back") { if (ctx.back.length < caps.Back) out.add("Back") }
    else if (key === "LHand" || key === "RHand") { if (m.twoHanded) { if (!occ.LHand && !occ.RHand) { out.add("LHand"); out.add("RHand") } } else if (!occ[key]) out.add(key) }
    else { if ((caps[key] || 0) > 0 && !occ[key]) out.add(key) }
  }
  return out
}
/** Place a candidate worn/back set: FIXPOINT worn placement (resolves chained grants by
 *  recomputing caps/occ each round) + grantors-first back pass (a pack's straps raise Back for
 *  its siblings). `excluded` ids are skipped entirely (used for the covers pass). */
function ahPlaceWorn(sw, sb, byId, metaById, actor, excluded) {
  const worn = {}, back = []
  let remaining = Object.keys(sw).filter(id => byId[id] && metaById[id] && !excluded.has(id))
  let progress = true
  while (progress && remaining.length) {
    progress = false
    const occ = ahOccupancy({ worn, metaById }), caps = ahCaps({ worn, back, metaById, actor })
    const next = []
    for (const id of remaining) {
      const slot = sw[id], m = metaById[id]
      if (!(m.equipSlots || []).some(s => (AH_SLOT_KEY[s] || s) === slot)) continue   // invalid slot → drop
      let ok = true
      if (m.twoHanded && (slot === "LHand" || slot === "RHand")) { if (occ.LHand || occ.RHand) ok = false }
      else if (occ[slot]) ok = false
      else if (AH_GRANTABLE.indexOf(slot) >= 0 && (caps[slot] || 0) <= 0) ok = false
      if (ok) { worn[id] = slot; progress = true } else next.push(id)
    }
    remaining = next
  }
  const sbIds = sb.filter(id => byId[id] && metaById[id] && !excluded.has(id))
  sbIds.sort((a, b) => ((metaById[a].grantsSlots ? 0 : 1) - (metaById[b].grantsSlots ? 0 : 1)))
  for (const id of sbIds) { const caps2 = ahCaps({ worn, back, metaById, actor }); if (back.indexOf(id) < 0 && back.length < caps2.Back) back.push(id) }
  return { worn, back }
}
/** Validated equip state from the owner-written `ahEquip` flag ({worn:{id:slot}, back:[ids]}).
 *  TWO-PASS for robust covers: pass 1 discovers which worn items are COVERED by a co-equipped
 *  coverer (plate's helm/sabatons over a separate hat/boots); pass 2 re-places WITHOUT them, so a
 *  dropped coverer-victim's grants never leak into caps no matter what a coverer covers. */
function ahBuildEquip(actor, metaById, byId) {
  let saved = {}; try { saved = actor.getFlag(MOD, "ahEquip") || {} } catch {}
  const sw = (saved.worn && typeof saved.worn === "object") ? saved.worn : {}
  const sb = Array.isArray(saved.back) ? saved.back : []
  const r1 = ahPlaceWorn(sw, sb, byId, metaById, actor, new Set())
  const covered = new Set()
  for (const id of Object.keys(r1.worn)) {
    const slot = r1.worn[id]
    for (const oid of Object.keys(r1.worn)) {
      if (oid === id) continue
      const om = metaById[oid]
      if (om && Array.isArray(om.covers) && om.covers.some(c => (AH_SLOT_KEY[c] || c) === slot)) { covered.add(id); break }
    }
  }
  return covered.size ? ahPlaceWorn(sw, sb, byId, metaById, actor, covered) : r1   // coverers can't be covered → set is stable, no 3rd pass
}
/** The ONE client that should persist AUTOMATIC self-heal writes, so concurrent viewers don't
 *  duplicate them: an active GM if any (lowest user id wins), else the lowest-id active OWNER. */
function ahIsWriteAuthority(actor) {
  try {
    const me = game.user; if (!me) return false
    const low = (arr) => arr.reduce((a, b) => (String(a.id) <= String(b.id) ? a : b))
    const gms = game.users.filter(u => u.active && u.isGM)
    if (gms.length) return !!me.isGM && low(gms).id === me.id
    const owners = game.users.filter(u => u.active && actor && actor.testUserPermission && actor.testUserPermission(u, "OWNER"))
    if (!owners.length) return !!(actor && actor.isOwner)
    return low(owners).id === me.id
  } catch { return !!(game.user && game.user.isGM) }
}
/** Persist {worn, back} to the ahEquip flag, DELETING worn keys that are gone. setFlag does a
 *  recursive MERGE that never removes sub-keys, so removing an item from the `worn` OBJECT and
 *  re-saving left the old key in place → unequip / Strip silently failed for every worn slot
 *  (Back worked only because it's an ARRAY, which replaces). Mirrors ahSaveFlagObj (the v0.54 fix). */
function ahSaveEquipObj(actor, worn, back) {
  try {
    let cur = {}; try { cur = (actor.getFlag(MOD, "ahEquip") || {}).worn || {} } catch {}
    if (!cur || typeof cur !== "object") cur = {}
    worn = worn || {}
    const upd = {}; upd["flags." + MOD + ".ahEquip.back"] = Array.isArray(back) ? back.slice() : []
    for (const k in worn) upd["flags." + MOD + ".ahEquip.worn." + k] = worn[k]
    for (const k in cur) if (!(k in worn)) upd["flags." + MOD + ".ahEquip.worn.-=" + k] = null   // delete unequipped slots
    return ahQuietUpdate(actor, upd).catch(e => console.warn("[pendant-bridge] AH equip save failed", e))
  } catch (e) { console.warn("[pendant-bridge] AH equip save failed", e) }
}
function ahSaveEquip(ctx) { ahSaveEquipObj(ctx.actor, ctx.worn, ctx.back) }
function ahPlaceObj(ctx) { const o = {}; ctx.placed.forEach((p, id) => { o[id] = { col: p.col, row: p.row, rot: p.rot } }); return o }
// Mirror the slot state onto dnd5e's own `equipped` flag — an item is "equipped"
// on the sheet only when it's slotted on the body (per the locked rule).
function ahSetEquipped(ctx, id, on) {
  try {
    const it = ctx.actor.items.get(id); if (!it || !it.system) return
    const upd = {}
    if ("equipped" in it.system) upd["system.equipped"] = !!on
    if (on && ahBinding(ctx) && it.system.container) upd["system.container"] = null   // equipping pulls it out of any container (it's worn now, not bagged)
    if (Object.keys(upd).length) Promise.resolve(it.update(upd)).catch(e => console.warn("[pendant-bridge] AH equip write failed", e))
  } catch {}
}
function ahEquipItem(ctx, id, slotKey) {
  ctx.placed.delete(id)
  if (slotKey === "Back") { if (ctx.back.indexOf(id) < 0) ctx.back.push(id) } else ctx.worn[id] = slotKey
  ahSaveEquip(ctx); ahPersistPlace(ctx); ahSetEquipped(ctx, id, true)
}
function ahUnequip(ctx, id) { delete ctx.worn[id]; ctx.back = ctx.back.filter(x => x !== id); ahSaveEquip(ctx); ahSetEquipped(ctx, id, false) }
/** One-click DRAW (stow → free hand) / SHEATHE (hand → free belt/hip/back) for a one-handed weapon.
 *  Stays "equipped" either way — it just relocates on the body, so dnd5e's equipped flag is untouched. */
function ahDrawSheathe(ctx, id) {
  const m = ctx.metaById[id]; if (!m || m.twoHanded) return
  const cur = ctx.worn[id] || (ctx.back.indexOf(id) >= 0 ? "Back" : null); if (!cur) return
  const slots = (m.equipSlots || []).map(s => AH_SLOT_KEY[s] || s)
  const inHand = cur === "LHand" || cur === "RHand"
  const free = ahFreeBody(ctx, m)
  const want = inHand ? ["RHip", "LHip", "Belt", "Back"] : ["RHand", "LHand"]
  let target = null
  for (const s of want) { if (slots.indexOf(s) >= 0 && free.has(s) && s !== cur) { target = s; break } }
  if (!target) { try { if (typeof ui !== "undefined" && ui.notifications) ui.notifications.warn(inHand ? "No open belt, hip, or back slot to sheathe into." : "No free hand to draw to.") } catch {} return }
  delete ctx.worn[id]; ctx.back = ctx.back.filter(x => x !== id)
  if (target === "Back") ctx.back.push(id); else ctx.worn[id] = target
  ahSaveEquip(ctx)   // one write; still equipped, just relocated
}

/** Auto-equip the obvious WORN kit — clothes, armor, and non-weapon back items (packs, cloaks,
 *  bedrolls). Never weapons (the player places those). Grantors first so packs get a Back point. */
function ahSuitUp(ctx) {
  const isCand = (it) => {
    if (it.type === "weapon" || (ctx.bundleN[it.id] || 1) > 1) return false
    const m = ctx.metaById[it.id]; if (!m || !(m.equipSlots || []).length) return false
    if (m.carryType === "Clothing" || m.carryType === "Armor" || m.carryType === "Container") return true
    const slots = (m.equipSlots || []).map(s => AH_SLOT_KEY[s] || s)
    if (slots.length > 0 && slots.every(s => s === "Back")) return true   // cloak / bedroll
    return m.carryType === "Miscellaneous" && slots.length > 0 && slots.every(s => s === "Head" || s === "Face" || s === "Neck" || s === "Feet" || s === "LRing" || s === "RRing")   // hat, amulet, boots, ring
  }
  // clothing/armor first, then grantor packs, then plain back items (bedroll/cloak)
  const pri = (it) => { const m = ctx.metaById[it.id]; return (m.carryType === "Clothing" || m.carryType === "Armor") ? 0 : (m.grantsSlots ? 1 : 2) }
  let pending = ctx.items.filter(isCand).sort((a, b) => pri(a) - pri(b) || (a.name || "").localeCompare(b.name || ""))
  // FIXPOINT: keep equipping while any succeeds — a pack equips (raising Back) before its sibling.
  let any = false, progress = true
  while (progress && pending.length) {
    progress = false
    const next = []
    for (const it of pending) {
      if (ahEquippedIds(ctx).indexOf(it.id) >= 0) continue
      const m = ctx.metaById[it.id], free = ahFreeBody(ctx, m)
      if (!free.size) { next.push(it); continue }
      let slot = null; for (const s of (m.equipSlots || [])) { const k = AH_SLOT_KEY[s] || s; if (free.has(k)) { slot = k; break } }
      if (!slot) slot = [...free][0]
      if (slot === "Back") { if (ctx.back.indexOf(it.id) < 0) ctx.back.push(it.id) } else ctx.worn[it.id] = slot
      ctx.placed.delete(it.id); ahSetEquipped(ctx, it.id, true); any = true; progress = true
    }
    pending = next
  }
  if (any) { ahSaveEquip(ctx); ahPersistPlace(ctx) }
}
/** Unequip everything to loose. */
function ahStripAll(ctx) {
  const ids = ahEquippedIds(ctx); if (!ids.length) return
  ctx.worn = {}; ctx.back = []
  for (const id of ids) ahSetEquipped(ctx, id, false)
  ahSaveEquip(ctx)
}
// ── loadout presets ("outfits") ──────────────────────────────────────────────
function ahOutfits(actor) { try { const o = actor.getFlag(MOD, "ahOutfits"); return Array.isArray(o) ? o : [] } catch { return [] } }
async function ahPromptName(def) {
  try { const D = foundry && foundry.applications && foundry.applications.api && foundry.applications.api.DialogV2
    if (D) { const v = await D.prompt({ window: { title: "Name this outfit" }, content: '<input type="text" name="n" value="' + ahEscX(def) + '" style="width:100%" autofocus>', ok: { label: "Save", callback: (e, btn) => (btn.form.elements.n.value || "").trim() }, rejectClose: false }); return v == null ? null : v }
  } catch {}
  try { return await new Promise(res => { new Dialog({ title: "Name this outfit", content: '<input type="text" id="ah-otf-name" value="' + ahEscX(def) + '" style="width:100%">', buttons: { ok: { label: "Save", callback: (html) => { try { const v = html.find ? html.find("#ah-otf-name").val() : (html[0] || html).querySelector("#ah-otf-name").value; res((v || "").trim()) } catch { res(def) } } }, cancel: { label: "Cancel", callback: () => res(null) } }, default: "ok", close: () => res(null) }).render(true) }) } catch { return null }
}
async function ahSaveOutfit(ctx) {
  const name = await ahPromptName("Outfit " + (ahOutfits(ctx.actor).length + 1)); if (name == null) return
  const list = ahOutfits(ctx.actor).slice()
  list.push({ id: "o" + Math.random().toString(36).slice(2, 8), name: String(name || "Outfit").slice(0, 30), worn: Object.assign({}, ctx.worn), back: ctx.back.slice() })
  try { await ahSetFlagQuiet(ctx.actor, "ahOutfits", list) } catch (e) { console.warn("[pendant-bridge] AH outfit save failed", e) }
}
function ahApplyOutfit(ctx, outfit) {
  const prev = ahEquippedIds(ctx)
  ctx.worn = Object.assign({}, outfit.worn || {}); ctx.back = Array.isArray(outfit.back) ? outfit.back.slice() : []
  const now = ahEquippedIds(ctx)
  for (const id of prev) if (now.indexOf(id) < 0) ahSetEquipped(ctx, id, false)
  for (const id of now) { ahSetEquipped(ctx, id, true); ctx.placed.delete(id) }
  ahSaveEquip(ctx); ahPersistPlace(ctx)   // ahBuildEquip re-validates on rebuild
}
async function ahDeleteOutfit(ctx, oid) { try { await ahSetFlagQuiet(ctx.actor, "ahOutfits", ahOutfits(ctx.actor).filter(o => o.id !== oid)) } catch {} }

/** GAME-PANEL paperdoll: the figure is centred, framed by two columns of NAMED gear boxes
 *  (item name + slot + actions read at a glance — no icon-only tiles). Hovering/focusing a box
 *  lights the matching body region on the figure (markers wired in ahBuildPanel). */
function ahRenderDoll(ctx) {
  if (!ctx.dollEl) return
  if (ctx.mount) { ctx.dollEl.innerHTML = tackDollHTML(ctx.actor); return }   // a Mount: tack spots around the animal (scripts/mount.js)
  if (ctx.v2) return ahRenderBodyC(ctx)   // new look: body "C" (figure between two aligned columns), built from scratch
  const occ = ahOccupancy(ctx), caps = ahCaps(ctx), gsrc = ahGrantSources(ctx)
  let anyLocked = false
  const colHTML = (keys) => {
    const out = []
    for (const key of keys) {
      if (key === "Back") {
        const n = ctx.back.length, cap = caps.Back || 0
        if (cap <= 0 && n === 0) { anyLocked = true; continue }   // ungranted + empty → hidden (footnote)
        out.push(ahSlotCard(ctx, key, occ, caps, gsrc)); continue
      }
      const cap = AH_GRANTABLE.indexOf(key) >= 0 ? (caps[key] || 0) : 1
      const id = occ[key]
      // (v0.83) covered (e.g. plate over Head/Feet): SHOW the covering armour sitting in this slot — its
      // icon, locked — instead of hiding it, so it's clear WHY the slot is taken. Not a drop/pick/remove
      // target (free it by removing the armour from its own slot); never for a 2-handed weapon's off hand.
      if (id && ctx.worn[id] && ctx.worn[id] !== key && !(ctx.metaById[id] && ctx.metaById[id].twoHanded && (key === "LHand" || key === "RHand"))) {
        const cit = ctx.byId[id], clabel = AH_SLOT_LABEL[key] || key
        out.push('<div class="ah-slot ah-gb covered" style="border-top-color:' + (cit ? cit.color : "var(--ah-dim)") + '" title="' + ahEscX(clabel + ", covered by " + (cit ? cit.name : "armour")) + '" aria-label="' + ahEscX(clabel + ", covered by " + (cit ? cit.name : "armour")) + '">' + ahArtThumb(cit ? cit.img : null, cit ? cit.color : "", AH_SLOT_ICON[key]) + '<span class="ah-gb-tx"><span class="ah-gb-nm muted">' + ahEscX(cit ? cit.name : "") + '</span><span class="ah-gb-sl">' + ahEscX(clabel) + ' · covered</span></span><span class="ah-gb-cov" aria-hidden="true">' + ahIcon("lock") + "</span></div>")
        continue
      }
      if (!id && cap <= 0 && !AH_BASE_MOUNTS.has(key)) { anyLocked = true; continue }   // ungranted empty → hidden
      out.push(ahSlotCard(ctx, key, occ, caps, gsrc))
    }
    return out.join("")
  }
  const left = colHTML(AH_DOLL_LEFT), right = colHTML(AH_DOLL_RIGHT)
  let foot = ""
  // (covered slots are still hidden as boxes; the "Head & Feet covered by…" footnote was removed per request)
  if (anyLocked && ctx.canArrange) foot += '<span class="ah-doll-note">' + ahIcon("lock") + " Equip clothing or armor to unlock more slots</span>"
  ctx.dollEl.innerHTML =
    '<div class="ah-game">' +
      '<div class="ah-gcol l">' + left + "</div>" +
      '<div class="ah-gfig"><img class="ah-doll-img" src="' + ahDollImg(ctx.actor) + '" alt="" draggable="false"/></div>' +
      '<div class="ah-gcol r">' + right + "</div>" +
    "</div>" +
    (foot ? '<div class="ah-doll-foot">' + foot + "</div>" : "")
}
/** How many of the actor's not-worn items can actually go in this slot (matches the picker). */
function ahCountFits(ctx, key) {
  const used = new Set(ahEquippedIds(ctx)); let n = 0
  for (const it of ctx.items) {
    if (used.has(it.id) || (ctx.bundleN[it.id] || 1) > 1) continue
    { const pp = ctx.placed && ctx.placed.get(it.id); if (pp && !pp.of) continue }            // already packed in the bag → not "loose & fits here" (overflow markers are loose)
    const m = ctx.metaById[it.id]; if (m && ahFreeBody(ctx, m).has(key)) n++
  }
  return n
}
/** One NAMED gear box for the game-panel doll — icon · item name · slot label · inline actions.
 *  Renders filled / empty(+pick) / Back-multi. Ungranted-locked and covered slots are filtered out
 *  by ahRenderDoll (shown as a faint footnote), so they never reach here. Every drop/pick/remove/draw
 *  contract (data-slot · data-pick[role=button] · data-rm · data-draw · .valid/.swap) is preserved. */
function ahSlotCard(ctx, key, occ, caps, gsrc) {
  const label = AH_SLOT_LABEL[key] || key
  const ico = ahArtThumb(null, "", AH_SLOT_ICON[key])   // empty slot → muted slot-icon thumbnail (no item art)
  const gby = (gsrc && gsrc[key] && gsrc[key].length) ? " · granted by " + gsrc[key].join(", ") : ""
  const txt = (nm, sl, muted) => '<span class="ah-gb-tx"><span class="ah-gb-nm' + (muted ? " muted" : "") + '">' + ahEscX(nm) + '</span><span class="ah-gb-sl">' + ahEscX(sl) + "</span></span>"
  if (key === "Back") {
    const n = ctx.back.length, cap = caps.Back || 0, left = Math.max(0, cap - n)
    const valid = ctx.validBody && ctx.validBody.has("Back"), canAdd = ctx.canArrange && left > 0
    const cls = "ah-slot ah-gb back" + (n ? " filled" : " empty") + (valid ? " valid" : "")
    // the whole box opens the Back DROPDOWN (lists every equipped back item with a hover-× to remove,
    // shows slots left, and suggests items for the open slots) — no more per-item colour dots.
    const pick = ctx.canArrange ? ' role="button" tabindex="0" data-pick="Back"' : ""
    const hint = canAdd ? '<span class="ah-gb-plus" aria-hidden="true">+</span>' : (ctx.canArrange && n ? '<span class="ah-gb-plus" aria-hidden="true">⋯</span>' : "")
    if (n) {
      const lb = ctx.byId[ctx.back[0]] || {}
      const names = ctx.back.map(bid => (ctx.byId[bid] && ctx.byId[bid].name) || "").filter(Boolean).join(", ")
      const lead = lb.color || "var(--ah-dim)"
      const tip = "Back attachment points: " + n + "/" + cap + (left ? " · " + left + " open" : " · full") + (ctx.canArrange ? " · click to manage" : "") + gby
      return '<div class="' + cls + '" data-slot="Back"' + pick + ' style="border-top-color:' + lead + '" title="' + ahEscX(tip) + '" aria-label="' + ahEscX("Back attachment points, " + n + " of " + cap + " used" + (ctx.canArrange ? ", click to manage" : "")) + '">' + ahArtThumb(lb.img, lead, "back") + txt(names, n + "/" + cap + " anchor" + (cap === 1 ? "" : "s") + (left ? " · " + left + " open" : "")) + hint + "</div>"
    }
    return '<div class="' + cls + '" data-slot="Back"' + pick + ' title="' + ahEscX("Back attachment points: 0/" + cap + (canAdd ? " · click to add" : "") + gby) + '" aria-label="' + ahEscX("Back attachment points, empty, 0 of " + cap) + '">' + ico + txt("Anchors", "0/" + cap + (canAdd ? " · add" : ""), true) + hint + "</div>"
  }
  const id = occ[key]
  if (id) {
    const it = ctx.byId[id]
    // (v0.77) a two-handed weapon spans both hands: show it on the MAIN hand only; the OFF hand reads "Both hands"
    if (key === "RHand") { const tm = ctx.metaById[id]; if (tm && tm.twoHanded && occ.LHand === id) return '<div class="ah-slot ah-gb hand twohand-off" data-slot="RHand" data-handstate="two" title="' + ahEscX("Off hand, both hands on " + (it ? it.name : "")) + '" aria-label="' + ahEscX("Off hand, both hands on " + (it ? it.name : "")) + '"><span class="ah-gb-tx"><span class="ah-gb-nm muted">Both hands</span><span class="ah-gb-sl">Two-handed</span></span></div>' }
    const swap = (ctx.validSwap && ctx.validSwap.has(key)) ? " swap" : ""
    // one-handed weapon → a draw/sheathe quick-action (sheathe always offered; draw only if a hand is free)
    const dm = ctx.metaById[id]; let dsBtn = ""
    if (ctx.canArrange && dm && dm.carryType === "Weapon" && !dm.twoHanded) {
      const inHand = key === "LHand" || key === "RHand"
      // `occ` (the expanded occupancy passed in) sets BOTH hands for a 2-handed weapon, so this
      // hides "draw" when no hand is truly free instead of dead-clicking.
      if (inHand || !(occ.RHand && occ.LHand)) {
        dsBtn = '<button type="button" class="ah-gb-draw" data-draw="' + ahEscX(id) + '" aria-label="' + ahEscX((inHand ? "Sheathe " : "Draw ") + it.name) + '" title="' + (inHand ? "Sheathe: stow on belt, hip or back" : "Draw to a free hand") + '">' + (inHand ? "sheathe" : "draw") + "</button>"
      }
    }
    const rm = ctx.canArrange ? '<button type="button" class="ah-gb-x" data-rm="' + ahEscX(id) + '" aria-label="' + ahEscX("Remove " + it.name) + '" title="Remove">×</button>' : ""
    // (v0.77) hands read as STATE: lead the sub-label with Holding / Two-handed / Occupied (not "Main hand")
    const isHand = key === "LHand" || key === "RHand"
    const hSt = isHand ? (dm && dm.twoHanded ? "two" : (dm && dm.carryType === "Weapon" ? "holding" : "occupied")) : ""
    const hLbl = hSt === "two" ? "Two-handed" : hSt === "holding" ? "Holding" : hSt === "occupied" ? "Occupied" : label
    const cls = "ah-slot ah-gb filled" + swap + (isHand ? " hand" : "") + (ctx.v2 && ahV2IsLanded(id) ? " ah2-land" : "")
    const hAttr = isHand ? ' data-handstate="' + hSt + '"' : ""
    // real Foundry item art fills the slot; item colour tints the top border; the NAME reads at a glance
    return '<div class="' + cls + '"' + hAttr + ' data-slot="' + ahEscX(key) + '" style="border-top-color:' + it.color + '" title="' + ahEscX(it.name + ": " + (isHand ? hLbl + " (" + label + ")" : label) + (swap ? " · drop to swap" : gby)) + '" aria-label="' + ahEscX(it.name + ", " + (isHand ? hLbl + " in " + label : label)) + '">' + ahArtThumb(it.img, it.color, AH_SLOT_ICON[key]) + txt(it.name, isHand ? hLbl : label) + dsBtn + rm + (swap ? '<span class="ah-gb-swap" aria-hidden="true">↔</span>' : "") + "</div>"
  }
  // empty + available → picker target (click/Enter) AND drop target (data-slot)
  const valid = ctx.validBody && ctx.validBody.has(key)
  const fitN = ctx.canArrange ? ahCountFits(ctx, key) : 0
  const isHand = key === "LHand" || key === "RHand"   // (v0.77) an empty hand reads "Empty", not "N fit"
  const cls = "ah-slot ah-gb empty" + (valid ? " valid" : "") + (isHand ? " hand" : "")
  const hAttr = isHand ? ' data-handstate="empty"' : ""
  const sub = isHand ? "Empty" : (ctx.canArrange ? (fitN ? fitN + " fit" : "empty") : "empty")
  const pick = ctx.canArrange ? ' data-pick="' + ahEscX(key) + '" role="button" tabindex="0"' : ""
  return '<div class="' + cls + '"' + hAttr + ' data-slot="' + ahEscX(key) + '"' + pick + ' title="' + ahEscX((isHand ? "Empty hand · " : "") + "Add to " + label + (fitN ? " (" + fitN + " fit)" : "") + gby) + '" aria-label="' + ahEscX("Add to " + label + (fitN ? ", " + fitN + " items fit" : "")) + '">' + ico + txt(label, sub, true) + (ctx.canArrange ? '<span class="ah-gb-plus" aria-hidden="true">+</span>' : "") + "</div>"
}

/** Click an empty slot → a menu of fitting items (loose AND in the bag); click one to equip. */
function ahOpenSlotMenu(ctx, slotKey, anchorEl) {
  if (slotKey === "Back") return ahOpenBackMenu(ctx, anchorEl)   // Back holds several → a richer manage dropdown
  ahCloseMenu(ctx)
  const equipped = new Set(ahEquippedIds(ctx))   // bag items ARE candidates now (equip pulls them out)
  const cands = ctx.items.filter(it => (ctx.bundleN[it.id] || 1) <= 1 && !equipped.has(it.id) && ctx.metaById[it.id] && ahFreeBody(ctx, ctx.metaById[it.id]).has(slotKey))
  cands.sort((a, b) => (ctx.placed.has(a.id) ? 1 : 0) - (ctx.placed.has(b.id) ? 1 : 0) || (a.name || "").localeCompare(b.name || ""))   // loose first, then bag
  const menu = document.createElement("div"); menu.className = "ah-pickmenu"
  if (!cands.length) menu.innerHTML = '<div class="ah-pick-empty">Nothing you have fits here</div>'
  else for (const it of cands) {
    const b = document.createElement("button"); b.className = "ah-pick-it"
    b.innerHTML = ahArtThumb(it.img, it.color, AH_SLOT_ICON[slotKey]) + "<span>" + ahEscX(it.name) + "</span>" + (ctx.placed.has(it.id) ? '<em class="ah-pick-bag">in bag</em>' : "")
    b.addEventListener("click", (e) => { e.stopPropagation(); ahCloseMenu(ctx); ahEquipItem(ctx, it.id, slotKey) })
    menu.appendChild(b)
  }
  menu.setAttribute("aria-label", "Items that fit " + (AH_SLOT_LABEL[slotKey] || slotKey))
  // host on the .ah-slot CARD (a positioned div), never inside a native button (Back "+ add"),
  // so we don't nest button>menu>button — and the menu still anchors to the slot via position:absolute.
  const host = (anchorEl && anchorEl.closest && anchorEl.closest(".ah-slot")) || ctx.dollEl
  host.appendChild(menu); ctx._menu = menu
  ahWireMenu(menu, anchorEl, () => ahCloseMenu(ctx))
  setTimeout(() => {
    const onDoc = (e) => { if (ctx._menu && !ctx._menu.contains(e.target)) ahCloseMenu(ctx) }
    document.addEventListener("mousedown", onDoc); ctx._menuOff = () => document.removeEventListener("mousedown", onDoc)
  }, 0)
}
function ahCloseMenu(ctx) { if (ctx._menuOff) { ctx._menuOff(); ctx._menuOff = null } if (ctx._menu) { ctx._menu.remove(); ctx._menu = null } }
/** Back dropdown: a slot-count header, every equipped Back item (hover-× to take off), then the
 *  fitting items to fill any open slots. Replaces the old colour-dot remove buttons. */
function ahOpenBackMenu(ctx, anchorEl) {
  ahCloseMenu(ctx)
  const cap = (ahCaps(ctx).Back) || 0, n = ctx.back.length, left = Math.max(0, cap - n)
  const menu = document.createElement("div"); menu.className = "ah-pickmenu ah-backmenu"
  const head = document.createElement("div"); head.className = "ah-pick-head"
  head.textContent = "Back attachment points · " + n + " / " + cap + (left ? "  ·  " + left + " open" : "  ·  full")
  menu.appendChild(head)
  // equipped back items — each removable on hover
  for (const id of ctx.back) {
    const it = ctx.byId[id]; if (!it) continue
    const row = document.createElement("div"); row.className = "ah-pick-worn"
    row.innerHTML = ahArtThumb(it.img, it.color, "back") + '<span class="ah-pw-nm">' + ahEscX(it.name) + "</span>"
    const x = document.createElement("button"); x.type = "button"; x.className = "ah-pw-x"; x.textContent = "×"; x.title = "Take off"; x.setAttribute("aria-label", "Take " + it.name + " off the back")
    x.addEventListener("click", (e) => { e.stopPropagation(); ahUnequip(ctx, id) })   // re-render rebuilds the panel (closes the menu)
    row.appendChild(x); menu.appendChild(row)
  }
  // suggestions to fill the open slots (loose AND bag items that fit Back)
  if (left > 0) {
    if (n) { const d = document.createElement("div"); d.className = "ah-pick-div"; menu.appendChild(d) }
    const equipped = new Set(ahEquippedIds(ctx))
    const cands = ctx.items.filter(it => (ctx.bundleN[it.id] || 1) <= 1 && !equipped.has(it.id) && ctx.metaById[it.id] && ahFreeBody(ctx, ctx.metaById[it.id]).has("Back"))
      .sort((a, b) => (ctx.placed.has(a.id) ? 1 : 0) - (ctx.placed.has(b.id) ? 1 : 0) || (a.name || "").localeCompare(b.name || ""))
    if (!cands.length) { const e = document.createElement("div"); e.className = "ah-pick-empty"; e.textContent = n ? "Nothing else fits here" : "Nothing you have fits here"; menu.appendChild(e) }
    else for (const it of cands) {
      const b = document.createElement("button"); b.type = "button"; b.className = "ah-pick-it"
      b.innerHTML = ahArtThumb(it.img, it.color, "back") + "<span>" + ahEscX(it.name) + "</span>" + (ctx.placed.has(it.id) ? '<em class="ah-pick-bag">in bag</em>' : "")
      b.addEventListener("click", (e) => { e.stopPropagation(); ahCloseMenu(ctx); ahEquipItem(ctx, it.id, "Back") })
      menu.appendChild(b)
    }
  }
  menu.setAttribute("aria-label", "Back attachment points: manage anchored items and fill open anchors")
  const host = (anchorEl && anchorEl.closest && anchorEl.closest(".ah-slot")) || ctx.dollEl
  host.appendChild(menu); ctx._menu = menu
  ahWireMenu(menu, anchorEl, () => ahCloseMenu(ctx))
  setTimeout(() => {
    const onDoc = (e) => { if (ctx._menu && !ctx._menu.contains(e.target)) ahCloseMenu(ctx) }
    document.addEventListener("mousedown", onDoc); ctx._menuOff = () => document.removeEventListener("mousedown", onDoc)
  }, 0)
}
/** Give a popup the ARIA menu pattern: role=menu/menuitem, focus first item, arrow-key nav,
 *  Escape closes + returns focus to the trigger. */
function ahWireMenu(menu, trigger, close) {
  menu.setAttribute("role", "menu"); menu.setAttribute("tabindex", "-1")
  const items = Array.prototype.slice.call(menu.querySelectorAll("button:not([disabled])"))
  items.forEach(b => b.setAttribute("role", "menuitem"))
  setTimeout(() => { (items[0] || menu).focus() }, 0)
  menu.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); if (close) close(); if (trigger && trigger.focus) trigger.focus(); return }
    if (!items.length) return
    const i = items.indexOf(document.activeElement)
    if (e.key === "ArrowDown") { e.preventDefault(); (items[i + 1] || items[0]).focus() }
    else if (e.key === "ArrowUp") { e.preventDefault(); (items[i - 1] || items[items.length - 1]).focus() }
    else if (e.key === "Home") { e.preventDefault(); items[0].focus() }
    else if (e.key === "End") { e.preventDefault(); items[items.length - 1].focus() }
  })
}

/** "+ Add" storage gear → a menu of belts/packs/pouches; click adds one to the actor. */
/** (v0.79/0.80) Picker for the Storage section's "+ Add" — place a world container (chest/wagon/ship…)
 *  OR a mount (pony/horse/mule/elephant…). Mounts add a grouped set of attachment-point bins. */
function ahOpenWorldMenu(actor, anchorEl, triggerEl) {
  anchorEl.querySelectorAll(".ah-gear-menu").forEach(n => n.remove())
  const menu = document.createElement("div"); menu.className = "ah-gear-menu"
  const head = document.createElement("div"); head.className = "ah-gear-mhead"; head.textContent = "Place a container or mount"; menu.appendChild(head)
  const close = () => { menu.remove(); document.removeEventListener("mousedown", onDoc) }
  const add = (entry) => { const list = ahStash(actor).slice(); list.push(entry); ahStashSave(actor, list) }
  const cat = (label) => { const c = document.createElement("div"); c.className = "ah-gear-mcat"; c.textContent = label; menu.appendChild(c) }
  const item = (name, meta, onClick) => { const b = document.createElement("button"); b.className = "ah-gear-mi"; b.innerHTML = '<span class="ah-gear-mi-n">' + ahEscX(name) + '</span><span class="ah-gear-mi-m">' + ahEscX(meta) + "</span>"; b.addEventListener("click", (e) => { e.stopPropagation(); close(); onClick() }); menu.appendChild(b) }
  cat("Carried / placed")
  const wcat = ahWorldCatalog(), wkeys = Object.keys(wcat).sort((a, b) => (wcat[a].cap - wcat[b].cap) || wcat[a].name.localeCompare(wcat[b].name))
  for (const key of wkeys) { const c = wcat[key]; item(c.name, c.class + " · " + c.cap + " slots", () => add({ id: "w" + Math.random().toString(36).slice(2, 8), kind: "world", type: key, name: c.name, location: "" })) }
  let curCat = null
  for (const key of Object.keys(AH_MOUNT_CATALOG)) {
    const m = AH_MOUNT_CATALOG[key]
    if (m.cat !== curCat) { curCat = m.cat; cat(curCat) }
    item(m.name, m.points.length + " points · ~" + m.cargo + " cargo", () => add({ id: "m" + Math.random().toString(36).slice(2, 8), kind: "mount", type: key, name: m.name, location: "" }))
  }
  menu.setAttribute("aria-label", "Place a container or mount")
  const trigger = triggerEl || ((typeof document !== "undefined") ? document.activeElement : null)
  anchorEl.appendChild(menu)
  const onDoc = (e) => { if (!menu.contains(e.target)) close() }
  ahWireMenu(menu, trigger, close)
  setTimeout(() => { document.addEventListener("mousedown", onDoc) }, 0)
}
function ahOpenGearMenu(actor, anchorEl, triggerEl) {
  anchorEl.querySelectorAll(".ah-gear-menu").forEach(n => n.remove())
  const menu = document.createElement("div"); menu.className = "ah-gear-menu"
  const catalog = ahGearCatalog()
  const load = ahWornLoad(actor)   // containers already worn, per body location
  const wl = (AH.cfg().wearLoad) || AH_WEARLOAD   // DM-tunable per-location caps
  // header: how full each capped location is, so the player sees the limits at a glance
  const hbits = Object.keys(wl).map(k => k + " " + (load[k] || 0) + "/" + wl[k])
  const head = document.createElement("div"); head.className = "ah-gear-mhead"; head.textContent = hbits.join(" · "); menu.appendChild(head)
  let curCat = null
  for (const kind of ahGearOrder()) {
    const cat = catalog[kind]; if (!cat) continue
    const ccat = cat.cat || "worn"
    if (ccat !== curCat) { curCat = ccat; const ch = document.createElement("div"); ch.className = "ah-gear-mcat"; ch.textContent = AH_GEAR_CAT_LABEL[ccat] || ccat; menu.appendChild(ch) }
    const sk = ahGearSlotKey(cat), cap = ahWearCap(sk, wl), full = sk != null && (load[sk] || 0) >= cap
    const bits = ahGearBits(cat)
    const b = document.createElement("button"); b.className = "ah-gear-mi" + (full ? " full" : "")
    if (full) { b.disabled = true; b.setAttribute("aria-disabled", "true") }
    const tail = full ? ' <span class="ah-gear-mi-full">' + ahEscX(sk + " full") + "</span>" : ""
    b.innerHTML = '<span class="ah-gear-mi-n">' + ahEscX(cat.name) + tail + '</span>' + (bits.length ? '<span class="ah-gear-mi-m">' + ahEscX(bits.join(" · ")) + '</span>' : "")
    if (!full) b.addEventListener("click", async (e) => {
      e.stopPropagation()
      if (sk != null && (ahWornLoad(actor)[sk] || 0) >= ahWearCap(sk, wl)) return   // re-check: location filled meanwhile
      close()   // close on first add so a rapid second click can't over-cap the same location (TOCTOU)
      const list = ahGearList(actor).slice(); list.push({ id: "g" + Math.random().toString(36).slice(2, 8), kind })
      try { await ahSetFlagQuiet(actor, "ahGear", list) } catch (er) { console.warn("[pendant-bridge] AH gear add failed", er) }
    })
    menu.appendChild(b)
  }
  menu.setAttribute("aria-label", "Add storage gear")
  const trigger = triggerEl || ((typeof document !== "undefined") ? document.activeElement : null)
  anchorEl.appendChild(menu)
  const close = () => { menu.remove(); document.removeEventListener("mousedown", onDoc) }
  const onDoc = (e) => { if (!menu.contains(e.target)) close() }
  ahWireMenu(menu, trigger, close)
  setTimeout(() => { document.addEventListener("mousedown", onDoc) }, 0)
}
/** Saved-outfits dropdown (folds the old always-on outfit chip row): apply · delete · save current. */
function ahOpenOutfitMenu(ctx, anchorEl, triggerEl) {
  anchorEl.querySelectorAll(".ah-outfit-menu").forEach(n => n.remove())
  const menu = document.createElement("div"); menu.className = "ah-outfit-menu"; menu.setAttribute("aria-label", "Outfits")
  const outfits = ahOutfits(ctx.actor)
  if (!outfits.length) { const e = document.createElement("div"); e.className = "ah-om-empty"; e.textContent = "No saved outfits yet."; menu.appendChild(e) }
  for (const o of outfits) {
    const row = document.createElement("div"); row.className = "ah-om-row"   // wrapper (no nested button)
    const apply = document.createElement("button"); apply.type = "button"; apply.className = "ah-om-apply"; apply.textContent = o.name || "Outfit"; apply.setAttribute("aria-label", "Wear outfit " + (o.name || "Outfit"))
    apply.addEventListener("click", (e) => { e.stopPropagation(); ahApplyOutfit(ctx, o); close() }); row.appendChild(apply)
    const del = document.createElement("button"); del.type = "button"; del.className = "ah-om-x"; del.textContent = "×"; del.title = "Delete outfit"; del.setAttribute("aria-label", "Delete outfit " + (o.name || "Outfit"))
    del.addEventListener("click", (e) => { e.stopPropagation(); ahDeleteOutfit(ctx, o.id); row.remove() }); row.appendChild(del)
    menu.appendChild(row)
  }
  const save = document.createElement("button"); save.type = "button"; save.className = "ah-om-save"; save.innerHTML = ahIcon("plus") + " Save current as outfit"
  save.addEventListener("click", (e) => { e.stopPropagation(); ahSaveOutfit(ctx); close() }); menu.appendChild(save)
  const trigger = triggerEl || ((typeof document !== "undefined") ? document.activeElement : null)
  anchorEl.appendChild(menu)
  const close = () => { menu.remove(); document.removeEventListener("mousedown", onDoc) }
  const onDoc = (e) => { if (!menu.contains(e.target) && e.target !== triggerEl) close() }
  ahWireMenu(menu, trigger, close)
  setTimeout(() => { document.addEventListener("mousedown", onDoc) }, 0)
}

function ahMoveGhost(ctx, e) { const el = ctx.ghostEl; if (!el) return; el.style.left = (e.clientX + 12) + "px"; el.style.top = (e.clientY + 8) + "px" }
/** Unified drag of an item from the tray (from:'tray') or the bag (from:'bag') →
 *  drop on a body slot to equip, or into the bag to pack (R rotates). */
function ahDragItem(ctx, id, from, ev) {
  if (!ctx.canArrange || ctx.held || !ctx.unitById[id]) return
  ev.preventDefault()
  const it = ctx.unitById[id]
  const realId = it.itemId || id          // bundle uids ("itemId#k") resolve to the real item for equip
  const m = ctx.metaById[realId] || { equipSlots: [] }
  let origPlace = null
  if (from === "bag") { origPlace = ctx.placed.get(id); ctx.placed.delete(id) }
  ctx.held = { id, realId, item: it, rot: origPlace ? origPlace.rot : 0, from, origPlace }
  _ahDrag.active = true; _ahDrag.actorId = ctx.actor && ctx.actor.id   // hold THIS actor's panel still while dragging
  _ahDrag.cancel = () => finish(true)   // orphan backstop calls this → cleanly removes listeners + reverts (finish is hoisted)
  ctx.hover = null; ctx.hoverBin = null; ctx.hoverCell = null; ctx.hoverRot = null   // hoverCell/Rot = the cursor's hex + held rotation within the hovered bin (separate mode)
  ctx.validBody = ahFreeBody(ctx, m)
  // slots the item COULD take that are currently occupied → drop there to SWAP
  const occ0 = ahOccupancy(ctx); ctx.validSwap = new Set()
  for (const s of (m.equipSlots || [])) { const k = AH_SLOT_KEY[s] || s; if (k !== "Back" && occ0[k] && !ctx.validBody.has(k)) ctx.validSwap.add(k) }
  let ghostRot = -1
  // over a bag that won't take it, the ghost says why ("arrows & bolts only", "small things", "no room")
  const whyNot = () => { const b = ctx.hoverBin && ctx.binById && ctx.binById[ctx.hoverBin]; if (!b || ahSepDropTarget(ctx, b, ctx.held.id, ctx.held.rot, ctx.hoverCell)) return ""; const u = ctx.unitById[ctx.held.id]; return (ahFitWhy(ctx, u ? u.itemId : ctx.held.id, b) || "no room") }
  const paintGhost = () => { if (!ctx.ghostEl || !ctx.held) return; if (ctx.v2) { const why = ctx.separate ? whyNot() : "", key = ctx.held.rot + "|" + why; if (ghostRot !== key) { ghostRot = key; ctx.ghostEl.innerHTML = ahV2GhostHTML(ctx, ctx.held) + (why ? '<span class="ah2-gwhy">' + ahEscX(b2(why)) + "</span>" : ""); ctx.ghostEl.classList.toggle("no", !!why) } } else ctx.ghostEl.textContent = it.name }
  function b2(t) { return t.charAt(0).toUpperCase() + t.slice(1) }
  if (ctx.ghostEl) { paintGhost(); ctx.ghostEl.style.display = "block"; ahMoveGhost(ctx, ev) }
  if (ctx.wrapEl) ctx.wrapEl.classList.add("ah2-drag")
  // the moment it is picked up: which bags could take it (any turn of the shape), so they light up and the rest dim
  ctx.canBins = null
  if (ctx.separate && ctx.v2) { ctx.canBins = new Set(); for (const b of (ctx.bins || [])) { try { for (let r = 0; r < 6; r++) if (ahSepDropTarget(ctx, b, ctx.held.id, r, null)) { ctx.canBins.add(b.binId); break } } catch {} } }
  ahRenderDoll(ctx); ahRenderBoard(ctx); ahRenderTray(ctx)
  // coalesce hover-recompute + board redraw to one paint per frame (mousemove can fire >100/s)
  const sx = ev.clientX, sy = ev.clientY   // drag origin → a small movement threshold (below)
  let raf = 0, lastE = ev, moved = false   // seed lastE so R-rotate repaints even before the first move
  const draw = () => {
    raf = 0; if (!ctx.held || !lastE) return
    const host = ctx.separate ? (ctx.binsEl || ctx.storageEl) : ctx.holder
    if (host && !host.isConnected) { finish(true); return }
    paintGhost(); ahMoveGhost(ctx, lastE)
    if (ctx.separate) {   // multi-grid: detect WHICH bin the cursor is over (the ghost is pointer-events:none)
      const el = document.elementFromPoint(lastE.clientX, lastE.clientY)
      const be = el && el.closest && el.closest("[data-bin]")
      const hb = (be && ((ctx.binsEl && ctx.binsEl.contains(be)) || (ctx.storageEl && ctx.storageEl.contains(be)))) ? be.getAttribute("data-bin") : null   // only THIS actor's bins (bag + storage)
      // the cursor's exact hex IN that bin's own grid (per-bin geom + screen matrix → tracks the cursor)
      let hc = null
      if (hb) { const holder = ctx.binHolders && ctx.binHolders[hb]; const svg = holder && holder.querySelector(".ah-svg"); const bin = ctx.binById[hb]; hc = ahPixelCellGeom(svg, bin && bin.geom, lastE) }
      if (hb !== ctx.hoverBin || !ahCellEq(hc, ctx.hoverCell) || ctx.held.rot !== ctx.hoverRot) {   // repaint only when the target hex (or rotation) changes
        ctx.hoverBin = hb; ctx.hoverCell = hc; ctx.hoverRot = ctx.held.rot; ahRenderBoard(ctx); paintGhost()
      }
      return
    }
    ctx.hover = ahPixelCell(ctx, lastE); ahRenderBoard(ctx)
  }
  const schedule = () => { if (!raf) raf = requestAnimationFrame(draw) }
  const move = (e) => { if (!ctx.held) return; const host = ctx.separate ? (ctx.binsEl || ctx.storageEl) : ctx.holder; if (host && !host.isConnected) { finish(true); return } if (!moved && (Math.abs(e.clientX - sx) > 5 || Math.abs(e.clientY - sy) > 5)) moved = true; lastE = e; schedule() }
  // R rotates, Esc cancels. CAPTURE on window + preventDefault/stopPropagation so the key reaches us
  // BEFORE any Foundry/system/module keybind can swallow "R" (which was making rotate look dead).
  const key = (e) => { if (!ctx.held) return; if (e.key === "r" || e.key === "R") { e.preventDefault(); e.stopPropagation(); ctx.held.rot = (ctx.held.rot + 1) % 6; schedule() } else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); finish(true) } }
  // released WITHOUT a real drag (a click / let-go-too-soon) → pass no event so finish drops nothing
  // and cleanly reverts (bag item back to its bin, loose item stays loose). Only a genuine drag drops.
  // wheel while holding = rotate (both directions) — easier than finding R mid-drag
  const wheel = (e) => { if (!ctx.held) return; e.preventDefault(); e.stopPropagation(); ctx.held.rot = (ctx.held.rot + (e.deltaY > 0 ? 1 : 5)) % 6; schedule() }
  const up = (e) => {
    // new look: a plain click (no drag) opens the item's menu instead of doing nothing
    if (!moved && ctx.v2) { finish(true); ahV2ItemMenu(ctx, id, e.clientX, e.clientY); return }
    finish(false, moved ? e : null)
  }
  const cancelPtr = () => finish(true)
  function finish(cancel, e) {
    if (raf) { cancelAnimationFrame(raf); raf = 0 }
    _ahDrag.active = false; _ahDrag.cancel = null   // release the panel; setFlag re-renders below proceed normally
    document.removeEventListener("pointermove", move); document.removeEventListener("pointerup", up); document.removeEventListener("pointercancel", cancelPtr); window.removeEventListener("keydown", key, true); window.removeEventListener("wheel", wheel, true)
    if (ctx.ghostEl) ctx.ghostEl.style.display = "none"
    if (ctx.wrapEl) ctx.wrapEl.classList.remove("ah2-drag")
    ctx.canBins = null
    const held = ctx.held; ctx.held = null; const vb = ctx.validBody || new Set(); const vs = ctx.validSwap || new Set(); ctx.validBody = null; ctx.validSwap = null; const hc = ctx.separate ? null : (e ? ahPixelCell(ctx, e) : ctx.hover); ctx.hover = null; ctx.hoverBin = null; ctx.hoverCell = null; ctx.hoverRot = null
    if (!held) return
    let done = false
    if (!cancel && e) {
      const tgt = document.elementFromPoint(e.clientX, e.clientY)
      const slotEl = tgt && tgt.closest && tgt.closest("[data-slot]")
      const slot = slotEl && slotEl.getAttribute("data-slot")
      if (slot && vb.has(slot)) { ahEquipItem(ctx, held.realId, slot); ahV2Land(held.realId); done = true }
      else if (slot && vs.has(slot)) {   // swap: clear the occupant (+ other hand if 2-handed), then equip
        const occ = ahOccupancy(ctx), occId = occ[slot]; if (occId) ahUnequip(ctx, occId)
        const hm = ctx.metaById[held.realId]
        if (hm && hm.twoHanded && (slot === "LHand" || slot === "RHand")) { const oth = slot === "LHand" ? "RHand" : "LHand"; const o2 = ahOccupancy(ctx)[oth]; if (o2) ahUnequip(ctx, o2) }
        ahEquipItem(ctx, held.realId, slot); ahV2Land(held.realId); done = true
      }
      else if (ctx.separate) {   // multi-grid: assign to whichever bin the cursor was released over, at the exact hex
        const binEl = tgt && tgt.closest && tgt.closest("[data-bin]")
        const bin = binEl && ((ctx.binsEl && ctx.binsEl.contains(binEl)) || (ctx.storageEl && ctx.storageEl.contains(binEl))) && ctx.binById[binEl.getAttribute("data-bin")]   // only THIS actor's bins (bag + storage)
        if (bin) {
          const holder = ctx.binHolders && ctx.binHolders[bin.binId]; const svg = holder && holder.querySelector(".ah-svg")
          const cell = ahPixelCellGeom(svg, bin.geom, e)                       // recompute from the mouseup event (rAF could have staled the hover)
          const t = ahSepDropTarget(ctx, bin, held.id, held.rot, cell)         // the exact landing hex (same as the green preview)
          if (t) {
            ahAssignUnit(ctx, held.id, bin.binId, { col: t.col, row: t.row, rot: t.rot })   // store the chosen cell; mirror: it: bins also write system.container
            ahV2Land(held.id)
            ctx.placed.set(held.id, { col: t.col, row: t.row, rot: t.rot, bin: bin.binId })  // reflect NOW — if the flag write is a no-op (dropped on the same spot) nothing would re-render and the item would vanish until the next render
            ahRenderBoard(ctx); ahRenderTray(ctx)
            done = true
          }
        }
      }
      else if (hc && ahBagAccepts(ctx, held.id)) { const fit = ahSnapPlace(ctx, held.item, hc, held.rot); if (fit) { ctx.placed.set(held.id, { col: fit.col, row: fit.row, rot: held.rot }); ahSavePlace(ctx.actor, ahPlaceObj(ctx)); done = true } }
    }
    if (!done) { if (held.from === "bag" && held.origPlace) ctx.placed.set(held.id, held.origPlace); ahRenderDoll(ctx); ahRenderBoard(ctx); ahRenderTray(ctx) }
    if (_ahDrag.missed) { _ahDrag.missed = false; ahRefreshPanels(ctx.actor) }   // catch up a rebuild we skipped mid-drag (panel only)
  }
  document.addEventListener("pointermove", move); document.addEventListener("pointerup", up); document.addEventListener("pointercancel", cancelPtr); window.addEventListener("keydown", key, true)   // keydown on window/CAPTURE → R/Esc reach us before Foundry keybinds
  window.addEventListener("wheel", wheel, { capture: true, passive: false })
}

/** (2026-12-13) The Anti-Hammer layout as DATA for the player site (site-sync.js): the same steps as ahBuildPanel
 *  up to placement, with every write left out (no self-heal, no auto-place) so it is safe to run anywhere. */
function ahSiteParts(actor) {
  const cfg = AH.cfg(), sum = ahStateOf(actor)
  const capacity = Math.max(0, Math.round(sum.capacity))
  const items = sum.items.map(it => ({ id: it.id, name: it.name, type: it.type, img: it.img, qty: it.qty, spaces: it.spaces, shape: (Array.isArray(it.shape) && it.shape.length) ? it.shape : ahShapeFor(ahCellSize(it), ahHashOf(it.id)) }))
  const byId = {}; for (const it of items) byId[it.id] = it
  const metaById = {}; for (const it of items) { let m; try { m = ahMeta(actor.items.get(it.id)) } catch { m = null } metaById[it.id] = m || { equipSlots: [], carryType: "Miscellaneous", grantsSlots: null } }
  const ctx = { actor, items, byId, metaById, validList: [], validSet: new Set(), geom: ahGeom(0), canArrange: false, placed: new Map(), worn: {}, back: [],
    units: [], unitById: {}, bundleN: {}, cfg, capEach: capacity, v2: true }
  ctx.mount = isMount(actor); ctx.noBody = actor.type === "vehicle"
  const eq = ctx.mount || ctx.noBody ? { worn: {}, back: [] } : ahBuildEquip(actor, metaById, byId); ctx.worn = eq.worn; ctx.back = eq.back
  const wornSet = ctx.mount ? tackOnIds(actor) : new Set(ahEquippedIds(ctx))
  for (const it of items) {
    if (wornSet.has(it.id)) continue
    const real = actor.items.get(it.id), bi = real ? ahBundleInfo(real, cfg) : { active: false, count: 1 }
    const n = bi.active && bi.count > 1 ? bi.count : 1
    for (let k = 0; k < n; k++) { const uid = n > 1 ? it.id + "#" + k : it.id; const u = { uid, id: uid, itemId: it.id, name: it.name, shape: n > 1 ? bi.perShape : it.shape, spaces: n > 1 ? bi.per : it.spaces }; ctx.units.push(u); ctx.unitById[uid] = u }
    ctx.bundleN[it.id] = n
  }
  const baseBag = ahContCapTotal(ctx) + ahGearStorage(actor)
  const bagCapacity = ctx.mount ? mountBags(actor).reduce((n, b) => n + (Number(b.cap) || 0), 0) : (baseBag > 0 ? baseBag + ahStrBonus(actor, cfg) : 0)
  ctx.bagCapacity = bagCapacity
  const vc = ahValidCells(bagCapacity); ctx.validList = vc.list; ctx.validSet = vc.set; ctx.geom = ahGeom(bagCapacity)
  ctx.bins = ctx.mount ? ahMountBins(ctx) : (bagCapacity > 0 ? ahSepBins(ctx) : [])
  if (!ctx.mount) { const sb = ahStorageBins(ctx); if (sb.length) ctx.bins = ctx.bins.concat(sb) }
  ctx.binById = {}; for (const b of ctx.bins) ctx.binById[b.binId] = b
  ctx.separate = ctx.bins.length > 0
  if (ctx.separate && ahBinding(ctx)) ctx.units = ctx.units.filter(u => !ahInUnmanagedContainer(ctx, u.itemId))
  ctx.placed = ctx.separate ? ahBuildSepPlaced(ctx) : new Map()
  return { items, metaById, worn: ctx.worn, back: ctx.back, bins: ctx.bins.map(b => ({ binId: b.binId, label: b.label, kind: b.kind, cap: b.cap, types: b.types, zone: b.zone, location: b.location || "" })), placed: ctx.placed, units: ctx.units, ctx }
}
/** (2026-12-14) Apply one move a player made on the site (site-sync.js reads them from the site's queue).
 *  `op.to` = "slot:<site spot>" | "bag:<bin id>" | "" (carried loose). Uses the same equip / pack writes as the
 *  sheet and the antihammer.* commands, with the same rules (what the body spot takes, what the bag takes).
 *  Returns null when done, else why not (the player sees it on the site). */
const AH_FROM_SITE = { head: "Head", face: "Face", neck: "Neck", armour: "Chest", clothes: "Clothes", back: "Back", belt: "Belt", lhip: "LHip", rhip: "RHip", main: "LHand", off: "RHand", feet: "Feet", lring: "LRing", rring: "RRing" }
async function ahSiteApplyMove(actor, op) {
  const it = actor.items.get(op.item)
  if (!it) return "that item isn't there any more"
  const eq = ahHeadlessCtx(actor)
  const wasWorn = !!eq.worn[op.item] || eq.back.includes(op.item)
  if (op.to.startsWith("slot:")) {
    const slot = AH_FROM_SITE[op.to.slice(5)]
    if (!slot) return "unknown spot"
    if (eq.worn[op.item] === slot || (slot === "Back" && eq.back.includes(op.item))) return null
    delete eq.worn[op.item]; eq.back = eq.back.filter(x => x !== op.item)
    const m = eq.metaById[op.item] || { equipSlots: [] }
    if (!ahFreeBody(eq, m).has(slot)) return "it doesn't go there, or that spot is taken"
    const { ctx } = ahSiteParts(actor)
    for (const u of ctx.units.filter(u => u.itemId === op.item)) ahAssignUnit(ctx, u.uid, null)   // out of any bag
    if (slot === "Back") eq.back.push(op.item); else eq.worn[op.item] = slot
    await ahSaveEquipObj(actor, eq.worn, eq.back)
    try { if (it.system && ("equipped" in it.system)) await it.update({ "system.equipped": true }) } catch {}
  } else {
    if (wasWorn) {
      delete eq.worn[op.item]; eq.back = eq.back.filter(x => x !== op.item)
      await ahSaveEquipObj(actor, eq.worn, eq.back)
      try { if (it.system && ("equipped" in it.system)) await it.update({ "system.equipped": false }) } catch {}
    }
    const { ctx } = ahSiteParts(actor)
    const binId = op.to ? op.to.slice(4) : null, bin = binId ? ctx.binById[binId] : null
    if (binId && !bin) return "that bag isn't being worn"
    if (bin) { const why = ahFitWhy(ctx, op.item, bin); if (why) return String(why) }
    const units = ctx.units.filter(u => u.itemId === op.item)
    if (binId && !units.length) return "it can't go in a bag"
    for (const u of units) ahAssignUnit(ctx, u.uid, binId)
  }
  await ahRecomputeActor(actor)
  return null
}

function ahBuildPanel(actor, opts = {}) {
  const v2 = !!opts.v2   // the overhauled look (setting "ahLook" = new); same data + interactions
  const cfg = AH.cfg()
  const sum = ahStateOf(actor)            // stored authority (GM-computed), live fallback
  const isGM = !!game.user?.isGM
  const capacity = Math.max(0, Math.round(sum.capacity))

  // items + metadata (rules engine runs on the live Foundry item)
  const items = sum.items.map(it => ({ id: it.id, name: it.name, type: it.type, img: it.img, uses: it.uses || null, spaces: it.spaces, qty: it.qty, override: it.override, color: ahColorFor(it.id), shape: (Array.isArray(it.shape) && it.shape.length) ? it.shape : ahShapeFor(ahCellSize(it), ahHashOf(it.id)) }))
  const byId = {}; for (const it of items) byId[it.id] = it
  const metaById = {}; for (const it of items) { let m; try { m = ahMeta(actor.items.get(it.id)) } catch { m = null } metaById[it.id] = m || { equipSlots: [], carryType: "Miscellaneous", grantsSlots: null } }
  if (v2) for (const it of items) it.color = ahV2Color(metaById[it.id])   // colour = what KIND of thing it is (theme tokens), not a random hash
  const ctx = {
    actor, items, byId, metaById, validList: [], validSet: new Set(), geom: ahGeom(0),
    canArrange: !!(actor.isOwner || game.user?.isGM), placed: new Map(), worn: {}, back: [],
    held: null, hover: null, validBody: null, holder: null, trayEl: null, dollEl: null, ghostEl: null, bagCapacity: 0,
    units: [], unitById: {}, bundleN: {}, cfg, capEach: capacity,   // capEach + cfg drive the bagMode container gate
    v2, binLegendEls: v2 ? {} : null,
  }
  ctx.mount = isMount(actor); ctx.noBody = actor.type === "vehicle"   // a Mount gets a tack body; a plain dnd5e vehicle (cart, crate…) no body at all
  const eq = ctx.mount || ctx.noBody ? { worn: {}, back: [] } : ahBuildEquip(actor, metaById, byId); ctx.worn = eq.worn; ctx.back = eq.back
  // self-heal evicted gear (clear dnd5e equipped + prune the flag). When a GM is online the
  // GM's sheet-independent ahReconcileEquip handles this; this sheet-side path only fires when
  // NO GM is on, and then only on the single authority owner — so viewers never duplicate writes.
  if (ctx.canArrange && !ahAnyActiveGM() && ahIsWriteAuthority(actor)) {
    let savedEq = {}; try { savedEq = actor.getFlag(MOD, "ahEquip") || {} } catch {}
    const savedIds = new Set([...Object.keys(savedEq.worn || {}), ...(Array.isArray(savedEq.back) ? savedEq.back : [])])
    const nowIds = new Set(ahEquippedIds(ctx))
    let changed = savedIds.size !== nowIds.size
    for (const id of savedIds) if (!nowIds.has(id)) { changed = true; const it = actor.items.get(id); if (it && it.system && ("equipped" in it.system) && it.system.equipped) { try { it.update({ "system.equipped": false }) } catch {} } }
    if (changed) ahSaveEquip(ctx)
  }
  const wornSet = ctx.mount ? tackOnIds(actor) : new Set(ahEquippedIds(ctx))   // tack ON a slot is worn, never packed
  // expand each NON-worn item into bag UNITS: a bundled stackable becomes N separate
  // slot-fillers (uid "itemId#k"); everything else is one unit (uid === itemId).
  for (const it of items) {
    if (wornSet.has(it.id)) continue
    const real = actor.items.get(it.id)
    const bi = real ? ahBundleInfo(real, cfg) : { active: false, count: 1 }
    if (bi.active && bi.count > 1) {
      ctx.bundleN[it.id] = bi.count
      const qty = it.qty || 1
      for (let k = 0; k < bi.count; k++) {
        const uid = it.id + "#" + k
        const u = { uid, id: uid, itemId: it.id, name: it.name, img: it.img, uses: it.uses, color: it.color, shape: bi.perShape, spaces: bi.per, bundleIdx: k, bundleCount: bi.count, bundleQty: Math.min(bi.size, qty - k * bi.size) }
        ctx.units.push(u); ctx.unitById[uid] = u
      }
    } else {
      ctx.bundleN[it.id] = 1
      const u = { uid: it.id, id: it.id, itemId: it.id, name: it.name, img: it.img, uses: it.uses, color: it.color, shape: it.shape, spaces: it.spaces, qty: it.qty }
      ctx.units.push(u); ctx.unitById[u.uid] = u
    }
  }
  // the bag exists ONLY when a container is equipped; size = per-container slots × #containers
  const baseBag = ahContCapTotal(ctx) + ahGearStorage(actor)   // containers + add-on storage gear
  const bagCapacity = ctx.mount ? mountBags(actor).reduce((n, b) => n + (Number(b.cap) || 0), 0)   // a Mount: its tack bags (or a cart's bed)
    : (baseBag > 0 ? baseBag + ahStrBonus(actor, cfg) : 0)                // Strength upgrades a bag you actually have
  ctx.bagCapacity = bagCapacity
  const vc = ahValidCells(bagCapacity); ctx.validList = vc.list; ctx.validSet = vc.set; ctx.geom = ahGeom(bagCapacity)
  // SEPARATE bag mode: one mini-grid per container. Only when the toggle is on AND the actor has a
  // bag — otherwise ctx.separate stays false and every separate-mode branch below is skipped.
  ctx.separate = false
  // SEPARATE is the only mode now (one mini hex-grid per container) — the Merged single-pool bag
  // was removed at the user's request. Merged code below stays reachable only as a safety fallback
  // if an actor has a bag but somehow yields no bins (shouldn't happen: a bag needs a container).
  ctx.bins = ctx.mount ? ahMountBins(ctx) : (bagCapacity > 0 ? ahSepBins(ctx) : [])
  if (!ctx.mount) { const sb = ahStorageBins(ctx); if (sb.length) ctx.bins = ctx.bins.concat(sb) }   // (v0.79) off-body world containers — present even with no worn bag
  ctx.binById = {}; for (const b of ctx.bins) ctx.binById[b.binId] = b
  if (ctx.bins.length) { ctx.separate = true; ctx.binHolders = {}; ctx.binCards = {}; ctx.binCapEls = {} }
  // WORN-ONLY (binding): hide items dnd5e has inside a container we're NOT wearing (no it: bin).
  // They stay safe in that container and are managed on the normal sheet; AH never shows or touches
  // them, so it can't accidentally pull them out. Runs after bins exist (binById needed).
  if (ctx.separate && ahBinding(ctx)) ctx.units = ctx.units.filter(u => { if (!ahInUnmanagedContainer(ctx, u.itemId)) return true; delete ctx.unitById[u.uid]; return false })
  let savedPlace = {}; try { savedPlace = actor.getFlag(MOD, ctx.separate ? "ahPlaceSep" : "ahPlace") || {} } catch {}
  ctx.placed = ctx.separate ? ahBuildSepPlaced(ctx) : ahBuildPlaced(actor, ctx.unitById, vc.set)   // worn items have no unit → never packed
  { const drop = []; ctx.placed.forEach((p, id) => { const b = p && ctx.binById && ctx.binById[p.bin]; if (!(b && b.zone === "storage") && !ahCanBag(ctx, id)) drop.push(id) }); for (const id of drop) ctx.placed.delete(id) }   // worn-only gear can't stay packed (but a chest may hold armour — keep storage placements)
  if (ctx.separate && ctx.canArrange && ahIsWriteAuthority(actor)) ahAutoPlaceNew(ctx)
  // self-heal: if the live placements differ from the stored flag (worn-only gear removed, a bin
  // disappeared, or orphaned bundle uids after a quantity drop / item delete), persist the pruned
  // set so stale keys can't accumulate or silently revive when a uid reappears. Owner only.
  // SEPARATE: compare the DESIRED flag (gr:/str only when binding — it: membership lives in
  // system.container, not the flag) to the saved flag, so binding never triggers a render loop.
  let needHeal
  if (ctx.separate) { const want = ahSepAssignObj(ctx), wk = Object.keys(want), sk = Object.keys(savedPlace); needHeal = wk.length !== sk.length || wk.some(k => !ahSepEntryEq(want[k], savedPlace[k])) }   // ahSepEntryEq, not !==: entries can be {bin,col,row,rot} objects (a new ref each build → would loop)
  else needHeal = ctx.placed.size !== Object.keys(savedPlace).length
  if (ctx.canArrange && !ahAnyActiveGM() && ahIsWriteAuthority(actor) && needHeal) ahPersistPlace(ctx)

  // counts + space totals (overflow = baggable load that exceeds the bag)
  const wornN = Object.keys(ctx.worn).length + ctx.back.length
  let packedN = 0; ctx.placed.forEach(p => { if (!(p && p.of)) packedN++ })   // overflow markers aren't "packed"
  const looseN = ctx.units.filter(u => { const p = ctx.placed.get(u.uid); return !p || p.of }).length
  // bag load = bag units that actually belong in the bag (baggable + not exempt).
  let nonWornSpaces = 0
  for (const u of ctx.units) { const m = metaById[u.itemId] || {}; if (m.ignoreSlot || m.baggable === false) continue; const p = ctx.placed.get(u.uid); const pb = p && ctx.binById && ctx.binById[p.bin]; if (pb && pb.zone === "storage") continue; nonWornSpaces += (Number(u.spaces) || 0) }   // (v0.79) stowed off-body (chest/mount) → not bag load
  nonWornSpaces = Math.round(nonWornSpaces * 100) / 100
  const overflowPts = bagCapacity > 0 ? Math.max(0, Math.round((nonWornSpaces - bagCapacity) * 100) / 100) : 0
  const over = overflowPts > 0
  const meterPct = bagCapacity > 0 ? Math.min(100, Math.round((nonWornSpaces / bagCapacity) * 100)) : 0
  // new look: split the load into what's actually IN a bag vs carried loose (the old single number read "15/20" over an empty grid)
  let packedSpaces = 0
  if (v2) { ctx.placed.forEach((p, uid) => { if (!p || p.of) return; const b = ctx.binById && ctx.binById[p.bin]; if (!b || b.zone === "storage") return; const u = ctx.unitById[uid], m = u && metaById[u.itemId]; if (u && !(m && (m.ignoreSlot || m.baggable === false))) packedSpaces += Number(u.spaces) || 0 }); packedSpaces = Math.round(packedSpaces * 100) / 100 }
  // loose things that COULD go in a bag (wear-only / no-slot gear never "won't fit")
  const looseBagN = ctx.units.filter(u => { const p = ctx.placed.get(u.uid); if (p && !p.of) return false; const m = metaById[u.itemId] || {}; return !(m.ignoreSlot || m.baggable === false) }).length
  const looseSpaces = Math.max(0, Math.round((nonWornSpaces - packedSpaces) * 100) / 100)

  const wrap = document.createElement("div"); ctx.wrapEl = wrap
  wrap.className = "ah-panel" + (v2 ? " ah-v2" : "") + (over ? " is-over" : "")
  // a broken/missing item image (rare — Foundry assigns a default) → drop it so the fallback slot
  // icon shows. Capturing listener (error doesn't bubble) on the panel root covers every art img.
  wrap.addEventListener("error", (e) => { const t = e.target; if (t && t.tagName === "IMG" && t.classList && t.classList.contains("ah-art-img")) t.remove() }, true)
  wrap.setAttribute("role", "region"); wrap.setAttribute("aria-label", "Anti-Hammer Space")
  // no on-sheet title/stat header or GM capacity input — the maroon Body/Bag bands label the panel,
  // and bag capacity + item rules are edited in the app's TTRPG Rules tool

  // ── stacked zones: Body · Bag · Loose — each a clear header (replaces the gray eyebrows) ──
  const mkSec = (iconName, zoneCls, label, metaTxt) => {
    const s = document.createElement("div"); s.className = "ah-sec" + (zoneCls ? " " + zoneCls : "")   // zone class drives the icon hue (no inline style)
    s.innerHTML = '<span class="ah-sec-h"><span class="ah-sec-i">' + ahIcon(iconName) + "</span>" + ahEscX(label) + (metaTxt ? ' <span class="ah-sec-meta">' + ahEscX(metaTxt) + "</span>" : "") + '</span><span class="ah-sec-rule"></span><span class="ah-sec-ctl"></span>'
    return { sec: s, ctl: s.querySelector(".ah-sec-ctl") }
  }

  // BODY — game-panel doll (figure framed by named gear boxes) + Suit up / Strip / Outfits
  const bodySec = mkSec("clothes", "ah-sec-body", ctx.mount ? "Tack" : "Body", "")   // no "· N worn" — keeps Suit up/Strip/Outfits on the header line
  if (ctx.mount) { if (ctx.canArrange && mountIsAnimal(actor.system?.kind)) {   // a Mount: put every carried piece of tack on / take it all off (a cart has none)
    const up = document.createElement("button"); up.type = "button"; up.className = "ah-act"; up.innerHTML = ahIcon("spark") + " Tack up"; up.title = "Put every carried piece of tack on its spot"
    up.addEventListener("click", (e) => { e.stopPropagation(); mountTackUp(actor) })
    const off = document.createElement("button"); off.type = "button"; off.className = "ah-ghostbtn"; off.textContent = "Strip"; off.title = "Take all the tack off (it stays carried)"
    off.addEventListener("click", (e) => { e.stopPropagation(); mountStrip(actor) })
    bodySec.ctl.appendChild(up); bodySec.ctl.appendChild(off)
  } } else if (ctx.canArrange) {
    const suit = document.createElement("button"); suit.type = "button"; suit.className = "ah-act"; suit.innerHTML = ahIcon("spark") + " Suit up"; suit.title = "Auto-equip clothes, armor & packs (not weapons)"
    suit.addEventListener("click", (e) => { e.stopPropagation(); ahSuitUp(ctx) })
    const strip = document.createElement("button"); strip.type = "button"; strip.className = "ah-ghostbtn"; strip.textContent = "Strip"; strip.title = "Unequip everything to loose"
    strip.addEventListener("click", (e) => { e.stopPropagation(); ahStripAll(ctx) })
    const outf = document.createElement("button"); outf.type = "button"; outf.className = "ah-ghostbtn"; outf.innerHTML = "Outfits " + ahIcon("caret"); outf.title = "Saved outfits: apply, save, delete"
    outf.addEventListener("click", (e) => { e.stopPropagation(); if (v2) { const r = e.currentTarget.getBoundingClientRect(); ahV2OutfitMenu(ctx, r.left, r.bottom); return } ahOpenOutfitMenu(ctx, bodySec.ctl, outf) })
    bodySec.ctl.appendChild(suit); bodySec.ctl.appendChild(strip); bodySec.ctl.appendChild(outf)
  }
  // a "fit" wrapper holds Body+Bag+Loose at natural size; if the sheet gets too narrow to show them
  // all, ahFitScaleEl scales the whole block down uniformly (so the 3 sections stay synced) to fit.
  const fit = document.createElement("div"); fit.className = "ah-fit"
  const fitInner = document.createElement("div"); fitInner.className = "ah-fit-inner"
  fit.appendChild(fitInner); wrap.appendChild(fit)
  // Body + Bag sit SIDE BY SIDE; each zone is a shrink-to-content wrapper so its header band spans only
  // that section's content width, with a vertical rule on the right edge that hugs the last item.
  const zonesRow = document.createElement("div"); zonesRow.className = "ah-zones-row"; fitInner.appendChild(zonesRow)
  const bodyZone = document.createElement("div"); bodyZone.className = "ah-zone ah-zone-body"; zonesRow.appendChild(bodyZone)
  if (ctx.noBody) bodyZone.style.display = "none"   // a plain dnd5e vehicle (cart, crate, sack…) has no body to dress
  bodyZone.appendChild(bodySec.sec)
  const dollEl = document.createElement("div"); dollEl.className = "ah-doll"; ctx.dollEl = dollEl; bodyZone.appendChild(dollEl)

  // BAG — header carries the spaces readout + (GM) Add; content below
  const bagMetaTxt = bagCapacity > 0
    ? (v2 ? (ahFmt(packedSpaces) + " / " + ahFmt(bagCapacity) + " packed" + (looseSpaces > 0 ? " · " + ahFmt(looseSpaces) + " loose" : "")) : (ahFmt(nonWornSpaces) + " / " + ahFmt(bagCapacity)))
    : "no storage"   // keep it short so the band stays as narrow as the grids
  const bagSec = mkSec("back", "ah-sec-bag", "Bag", "· " + bagMetaTxt)
  if (v2) { const tx = ahV2ToastText(ahActorKey(actor), looseBagN); if (tx) { const t = document.createElement("span"); t.className = "ah2-toast"; t.textContent = tx; bagSec.sec.querySelector(".ah-sec-h").appendChild(t) } }
  if (isGM && !ctx.mount) {   // GM-only quick toggle for the experimental dnd5e-container binding (a Mount's bags are its tack, not containers) (also in Module Settings)
    const cur = ahBinding(ctx)
    const bind = document.createElement("button"); bind.type = "button"; bind.className = "ah-ghostbtn" + (cur ? " on" : ""); bind.setAttribute("aria-pressed", cur ? "true" : "false")
    bind.innerHTML = ahIcon(cur ? "check" : "stack") + (cur ? " Linked" : " Link to sheet")
    bind.title = cur ? "Bag grids ARE linked to dnd5e's real containers (experimental). Click to unlink (reverts to Anti-Hammer's own bins)." : "Link bag grids to dnd5e's real containers (experimental). Click to enable; try it on one character."
    bind.addEventListener("click", (e) => { e.stopPropagation(); try { game.settings.set(MOD, "ahBindContainers", !cur) } catch (err) { console.warn("[pendant-bridge] AH bind toggle failed", err) } })
    bagSec.ctl.appendChild(bind)
  }
  if (ctx.canArrange) {
    // (2026-12-12) no Tidy button: the user removed auto-sorting of the bags; players pack by hand
    if (!ctx.mount && isGM) {   // a Mount's bags come from its tack (Tack spots above), not the Add menu; made-up bags are GM-only
    const add = document.createElement("button"); add.type = "button"; add.className = "ah-ghostbtn"; add.innerHTML = ahIcon("plus") + " Add"; add.title = "Add a belt, backpack, pouch…"
    add.addEventListener("click", (e) => { e.stopPropagation(); if (v2) { const r = e.currentTarget.getBoundingClientRect(); ahV2AddMenu(ctx, r.left, r.bottom); return } ahOpenGearMenu(actor, bagSec.ctl, add) })
    bagSec.ctl.appendChild(add)
    }
  }
  const bagZone = document.createElement("div"); bagZone.className = "ah-zone ah-zone-bag"; zonesRow.appendChild(bagZone)
  bagZone.appendChild(bagSec.sec)

  const bagCol = document.createElement("div"); bagCol.className = "ah-bagcol"
  if (bagCapacity > 0) {
    if (over) { const ob = document.createElement("div"); ob.className = "ah-overflow"; ob.innerHTML = v2 ? ("Carrying <b>" + ahFmt(overflowPts) + "</b> more space" + (overflowPts === 1 ? "" : "s") + " than your bags hold. That's overflow.") : ("<b>Over capacity:</b> " + ahFmt(overflowPts) + " overflow point" + (overflowPts === 1 ? "" : "s")); bagCol.appendChild(ob) }
    const meter = document.createElement("div"); meter.className = "ah-meter" + (over ? " over" : (meterPct >= 100 ? " full" : ""))
    if (v2) ahV2Meter(meter, ahActorKey(actor), packedSpaces, looseSpaces, bagCapacity, over)
    else { const fill = document.createElement("div"); fill.className = "ah-meter-fill"; fill.style.width = meterPct + "%"; meter.appendChild(fill) }
    bagCol.appendChild(meter)
    if (ctx.separate) {
      // one labelled mini hex-grid per bin; drop an item onto a card to assign it there
      const bins = document.createElement("div"); bins.className = "ah-bins"; ctx.binsEl = bins
      for (const bin of ctx.bins) {
        if (bin.zone === "storage") continue   // (v0.79) world containers render in their own Storage section below

        const card = document.createElement("div"); card.className = "ah-bin" + (bin.kind === "str" ? " str" : "") + (bin.small ? " sm" : ""); card.setAttribute("data-bin", bin.binId); ctx.binCards[bin.binId] = card
        const bh = document.createElement("div"); bh.className = "ah-bin-head"
        const tlabel = bin.types ? (bin.types.length > 1 ? bin.types[0] + " +" + (bin.types.length - 1) : bin.types[0]) : ""
        const nativeCap = (ahBinding(ctx) && bin.kind === "container") ? ahNativeCapLabel(ctx, bin.binId.slice(3)) : ""   // real dnd5e capacity (display-only)
        const capSpan = document.createElement("span"); capSpan.className = "ah-bin-cap"; ctx.binCapEls[bin.binId] = capSpan
        if (v2) {
          // new look: the bag's name opens its menu; under it, where it's worn and what it takes
          const sub = [ahV2BinWhere(ctx, bin), ahBinTakes(bin)].filter(Boolean).join(" · ")
          bh.innerHTML = (ctx.canArrange && bin.kind !== "str" ? '<button type="button" class="ah2-bin-nm" data-bin-menu="' + ahEscX(bin.binId) + '">' : '<span class="ah2-bin-nm">') + ahEscX(bin.label) + (ctx.canArrange && bin.kind !== "str" ? "</button>" : "</span>") + (sub ? '<span class="ah2-bin-sub">' + ahEscX(sub) + "</span>" : "") + (nativeCap ? '<span class="ah-bin-native" title="dnd5e container capacity">' + ahEscX(nativeCap) + "</span>" : "")
          bh.appendChild(capSpan)
          card.appendChild(bh)
          const grid = document.createElement("div"); grid.className = "ah-bin-grid"; ctx.binHolders[bin.binId] = grid; card.appendChild(grid)
          bins.appendChild(card)
          continue
        }
        bh.innerHTML = '<i class="ah-bin-sw" style="background:' + bin.color + '"></i><span class="ah-bin-nm">' + ahEscX(bin.label) + "</span>" + (nativeCap ? '<span class="ah-bin-native" title="dnd5e container capacity">' + ahEscX(nativeCap) + "</span>" : "") + (bin.types ? '<span class="ah-bin-types" title="' + ahEscX("Holds only: " + bin.types.join(", ")) + '">' + ahEscX(tlabel) + "</span>" : "")
        bh.appendChild(capSpan)
        if (ctx.canArrange && bin.kind !== "str") {   // remove this container/gear (str bin has nothing to remove)
          const bx = document.createElement("button"); bx.type = "button"; bx.className = "ah-bin-x"; bx.textContent = "×"
          bx.title = bin.kind === "container" ? "Unequip" : "Remove"; bx.setAttribute("aria-label", (bin.kind === "container" ? "Unequip " : "Remove ") + bin.label)
          bx.addEventListener("click", (e) => {
            e.stopPropagation()
            if (bin.kind === "container") ahUnequip(ctx, bin.binId.slice(3))
            else { const gid = bin.binId.slice(3); Promise.resolve(ahSetFlagQuiet(actor, "ahGear", ahGearList(actor).filter(z => z.id !== gid))).catch(() => {}) }
          })
          bh.appendChild(bx)
        }
        card.appendChild(bh)
        const grid = document.createElement("div"); grid.className = "ah-bin-grid"; ctx.binHolders[bin.binId] = grid; card.appendChild(grid)
        bins.appendChild(card)
      }
      bagCol.appendChild(bins)
      if (v2) {   // what the colours mean: one small key under the bags, only the kinds this character carries
        const KEY = [["weapon", "Weapon"], ["armor", "Armour & clothes"], ["tool", "Tool"], ["consumable", "Consumable"], ["treasure", "Treasure"], ["gear", "Bag & cargo"], ["other", "Other"]]
        const have = new Set(); for (const id of Object.keys(ctx.metaById || {})) { const m = ctx.metaById[id]; have.add(AH_V2_KIND[(m && m.carryType) || "Miscellaneous"] || "other") }
        const rows = KEY.filter(k => have.has(k[0]))
        if (rows.length > 1) { const key = document.createElement("div"); key.className = "ah2-key"; key.setAttribute("aria-label", "What the colours mean"); key.innerHTML = rows.map(k => '<span><i style="background:var(--ah2-k-' + k[0] + ')"></i>' + k[1] + "</span>").join(""); bagCol.appendChild(key) }
      }
      if (ctx.canArrange) bins.addEventListener("pointerdown", (e) => { if (e.button !== 0 || e.target.closest("button")) return; const t = e.target.closest("[data-item]"); if (t) ahDragItem(ctx, t.getAttribute("data-item"), "bag", e) })
      if (v2 && ctx.canArrange) bins.addEventListener("click", (e) => { const b = e.target.closest("[data-bin-menu]"); if (b) { e.stopPropagation(); ahV2BinMenu(ctx, b.getAttribute("data-bin-menu"), e.clientX, e.clientY) } })
    } else {
      const scroll = document.createElement("div"); scroll.className = "ah-scroll"
      const holder = document.createElement("div"); holder.className = "ah-svgholder"; ctx.holder = holder; scroll.appendChild(holder); bagCol.appendChild(scroll)
    }
    const legend = document.createElement("div"); legend.className = "ah-legend"; if (!v2) { ctx.legendEl = legend; bagCol.appendChild(legend) }   // v2: each bag lists its own items under its grid
    if (ctx.canArrange) legend.addEventListener("click", (e) => { const u = e.target.closest("[data-use]"); if (u) { e.stopPropagation(); ahUseItem(actor, u.getAttribute("data-use")); return } const p = e.target.closest("[data-unpack]"); if (p) { e.stopPropagation(); ahUnplaceItem(ctx, p.getAttribute("data-unpack")) } })
  } else {
    const hint = document.createElement("div"); hint.className = "ah-bag-empty"; hint.textContent = ctx.canArrange ? "No storage yet. Use + Add (or equip a backpack) to start a bag." : "No storage."; bagCol.appendChild(hint)
  }
  // containers / gear chips. MERGED: the full list (the only place they're shown). SEPARATE: each
  // bin already IS its storage container, so here we only list gear that has no bin (sheaths /
  // slings / a plain belt) so it stays removable — no double-listing of packs/pouches.
  const catalog = ahGearCatalog()
  const gearList = ahGearList(actor)
  const contItems = ahEquippedIds(ctx).filter(id => metaById[id] && metaById[id].carryType === "Container")
  const gearChip = (g) => {
    const cat = catalog[g.kind]; if (!cat) return null
    const bits = ahGearBits(cat)
    const chip = document.createElement("span"); chip.className = "ah-cont-chip gear"
    chip.innerHTML = ahEscX(cat.name) + (bits.length ? ' <span class="ah-gear-n">' + ahEscX(bits.join(" · ")) + "</span>" : "")
    if (ctx.canArrange) { const x = document.createElement("button"); x.type = "button"; x.className = "ah-gear-x"; x.textContent = "×"; x.title = "Remove"; x.setAttribute("aria-label", "Remove " + cat.name); x.addEventListener("click", async () => { try { await ahSetFlagQuiet(actor, "ahGear", ahGearList(actor).filter(z => z.id !== g.id)) } catch (e) { console.warn("[pendant-bridge] AH gear remove failed", e) } }); chip.appendChild(x) }
    return chip
  }
  if (ctx.separate) {
    const nonBin = gearList.filter(g => catalog[g.kind] && !(Number(catalog[g.kind].storage) > 0))
    if (nonBin.length) {
      const cw = document.createElement("div"); cw.className = "ah-cont"
      const lbl = document.createElement("span"); lbl.className = "ah-gear-lbl"; lbl.textContent = "Also worn"; cw.appendChild(lbl)
      const row = document.createElement("div"); row.className = "ah-cont-row"
      for (const g of nonBin) { const c = gearChip(g); if (c) row.appendChild(c) }
      cw.appendChild(row); bagCol.appendChild(cw)
    }
  } else {
    const cw = document.createElement("div"); cw.className = "ah-cont"
    const lbl = document.createElement("span"); lbl.className = "ah-gear-lbl"; lbl.textContent = "Containers & storage"; cw.appendChild(lbl)
    const row = document.createElement("div"); row.className = "ah-cont-row"
    for (const id of contItems) {
      const it = byId[id]; if (!it) continue
      const chip = document.createElement("span"); chip.className = "ah-cont-chip worn"
      chip.innerHTML = '<i class="ah-cont-sw" style="background:' + it.color + '"></i>' + ahEscX(it.name) + ' <span class="ah-gear-n">+' + ahFmt(capacity) + " bag</span>"
      if (ctx.canArrange) { const x = document.createElement("button"); x.type = "button"; x.className = "ah-gear-x"; x.textContent = "×"; x.title = "Unequip"; x.setAttribute("aria-label", "Unequip " + it.name); x.addEventListener("click", (e) => { e.stopPropagation(); ahUnequip(ctx, id) }); chip.appendChild(x) }
      row.appendChild(chip)
    }
    for (const g of gearList) { const c = gearChip(g); if (c) row.appendChild(c) }
    if (!contItems.length && !gearList.length) { const e = document.createElement("span"); e.className = "ah-gear-empty"; e.textContent = ctx.canArrange ? "None yet. Use + Add above." : "None."; row.appendChild(e) }
    cw.appendChild(row); bagCol.appendChild(cw)
  }
  bagZone.appendChild(bagCol)

  // LOOSE — the not-worn-or-packed tray
  const looseMeta = looseN ? ("· " + looseN) : (ctx.canArrange ? "· all worn or packed" : "")   // short, so it fits the band
  const looseZone = document.createElement("div"); looseZone.className = "ah-zone ah-zone-loose"; fitInner.appendChild(looseZone)   // its own banded + red-bordered section, like Body/Bag
  const looseSec = mkSec("stack", "ah-sec-loose", "Loose", looseMeta)
  if (v2) looseZone.classList.add("ah2-npzone"); else looseZone.appendChild(looseSec.sec)   // new look: no Loose section — a "not packed" line under the bags
  const trayEl = document.createElement("div"); trayEl.className = "ah-tray-chips"; ctx.trayEl = trayEl; looseZone.appendChild(trayEl)

  // STORAGE — off-body world containers + mounts. Own banded section; bins live in ctx.bins (zone:"storage")
  // so they reuse the bag's drag/pack/board-render, but stay OUT of the bag meter. World = one container
  // card; a mount = a card grouping its attachment-point bins (each cargo point is its own bin).
  const stashEntries = ctx.mount ? [] : ahStash(actor)
  if (!ctx.mount && (ctx.canArrange || stashEntries.length)) {
    const stZone = document.createElement("div"); stZone.className = "ah-zone ah-zone-storage"; fitInner.appendChild(stZone)
    const stSec = mkSec("box", "ah-sec-storage", "Storage", stashEntries.length ? ("· " + stashEntries.length) : "")
    if (ctx.canArrange) {
      const add = document.createElement("button"); add.type = "button"; add.className = "ah-ghostbtn"; add.innerHTML = ahIcon("plus") + " Add"; add.title = "Place a chest, wagon, ship or mount…"
      add.addEventListener("click", (e) => { e.stopPropagation(); if (v2) { const r = e.currentTarget.getBoundingClientRect(); ahV2AddMenu(ctx, r.left, r.bottom, "store"); return } ahOpenWorldMenu(actor, stSec.ctl, add) })
      stSec.ctl.appendChild(add)
    }
    stZone.appendChild(stSec.sec)
    const stCol = document.createElement("div"); stCol.className = "ah-bagcol"
    if (stashEntries.length) {
      const sbins = document.createElement("div"); sbins.className = "ah-bins"; ctx.storageEl = sbins   // (v0.79) so the drag recognizes storage cards as drop targets (separate subtree from the bag)
      const nameLoc = (s, host, defName) => {
        const nm = document.createElement("input"); nm.type = "text"; nm.className = "ah-bin-name"; nm.value = s.name || defName || ""; nm.title = "Name"; nm.setAttribute("aria-label", "Name")
        nm.addEventListener("pointerdown", (e) => e.stopPropagation()); nm.addEventListener("change", () => { const v = nm.value.trim(); if (v !== (s.name || "")) ahStashEdit(actor, s.id, { name: v }) })
        const loc = document.createElement("input"); loc.type = "text"; loc.className = "ah-bin-loc"; loc.value = s.location || ""; loc.placeholder = "where / whose?"; loc.title = "Where it is, or its name (a steed)"; loc.setAttribute("aria-label", "Location")
        loc.addEventListener("pointerdown", (e) => e.stopPropagation()); loc.addEventListener("change", () => { const v = loc.value.trim(); if (v !== (s.location || "")) ahStashEdit(actor, s.id, { location: v }) })
        host.appendChild(nm); host.appendChild(loc)
      }
      const removeBtn = (s) => { const bx = document.createElement("button"); bx.type = "button"; bx.className = "ah-bin-x"; bx.textContent = "×"; bx.title = "Remove (contents go loose)"; bx.setAttribute("aria-label", "Remove " + (s.name || s.type)); bx.addEventListener("click", (e) => { e.stopPropagation(); ahStashRemove(actor, s.id) }); return bx }
      const ptBin = (binId, label, host) => {   // one attachment-point / container sub-grid (registered for board render + drag)
        const bin = ctx.binById[binId]; if (!bin) return
        const card = document.createElement("div"); card.className = "ah-bin pt"; card.setAttribute("data-bin", binId); ctx.binCards[binId] = card
        const ph = document.createElement("div"); ph.className = "ah-bin-head"; const cs = document.createElement("span"); cs.className = "ah-bin-cap"; ctx.binCapEls[binId] = cs
        ph.innerHTML = '<span class="ah-bin-nm">' + ahEscX(label) + "</span>"; ph.appendChild(cs); card.appendChild(ph)
        const g = document.createElement("div"); g.className = "ah-bin-grid"; ctx.binHolders[binId] = g; card.appendChild(g)
        host.appendChild(card)
      }
      for (const s of stashEntries) {
        if (v2) { ahV2StashCard(ctx, s, sbins); continue }   // new look: same bins, new cards (name opens a menu; big holds are a list)
        if (s.kind === "world") {
          const bin = ctx.binById["world:" + s.id]; if (!bin) continue
          const card = document.createElement("div"); card.className = "ah-bin world"; card.setAttribute("data-bin", bin.binId); ctx.binCards[bin.binId] = card
          const bh = document.createElement("div"); bh.className = "ah-bin-head"; bh.innerHTML = '<i class="ah-bin-sw" style="background:' + bin.color + '"></i>'
          if (ctx.canArrange) nameLoc(s, bh, bin.label); else bh.innerHTML += '<span class="ah-bin-nm">' + ahEscX(bin.label) + "</span>" + (s.location ? '<span class="ah-bin-loc-ro">' + ahEscX(s.location) + "</span>" : "")
          const cs = document.createElement("span"); cs.className = "ah-bin-cap"; ctx.binCapEls[bin.binId] = cs; bh.appendChild(cs)
          if (ctx.canArrange) bh.appendChild(removeBtn(s))
          card.appendChild(bh)
          const g = document.createElement("div"); g.className = "ah-bin-grid"; ctx.binHolders[bin.binId] = g; card.appendChild(g)
          sbins.appendChild(card)
        } else if (s.kind === "mount") {
          const m = AH_MOUNT_CATALOG[s.type]; if (!m) continue
          const card = document.createElement("div"); card.className = "ah-mount"
          const bh = document.createElement("div"); bh.className = "ah-bin-head"; bh.innerHTML = '<i class="ah-bin-sw" style="background:' + ahColorFor("mount:" + s.id) + '"></i>'
          if (ctx.canArrange) nameLoc(s, bh, m.name); else bh.innerHTML += '<span class="ah-bin-nm">' + ahEscX(s.name || m.name) + "</span>" + (s.location ? '<span class="ah-bin-loc-ro">' + ahEscX(s.location) + "</span>" : "")
          bh.innerHTML += '<span class="ah-mount-type">' + ahEscX(m.name) + "</span>"
          if (ctx.canArrange) bh.appendChild(removeBtn(s))
          card.appendChild(bh)
          const body = document.createElement("div"); body.className = "ah-mount-pts"
          const riders = m.points.filter(pt => (AH_MOUNT_POINTS[pt] || {}).kind !== "bin")
          if (riders.length) { const r = document.createElement("div"); r.className = "ah-mount-rider"; r.textContent = riders.map(pt => AH_MOUNT_POINTS[pt].label).join(" · ") + " · rider"; body.appendChild(r) }
          for (const pt of m.points) { const pd = AH_MOUNT_POINTS[pt]; if (pd && pd.kind === "bin") ptBin("mount:" + s.id + ":" + pt, pd.label, body) }
          card.appendChild(body)
          sbins.appendChild(card)
        }
      }
      stCol.appendChild(sbins)
      if (ctx.canArrange) sbins.addEventListener("pointerdown", (e) => { if (e.button !== 0 || e.target.closest("button, input")) return; const t = e.target.closest("[data-item]"); if (t) ahDragItem(ctx, t.getAttribute("data-item"), "bag", e) })
      if (v2 && ctx.canArrange) sbins.addEventListener("click", (e) => { const b = e.target.closest("[data-stash-menu]"); if (b) { e.stopPropagation(); ahV2StashMenu(ctx, b.getAttribute("data-stash-menu"), e.clientX, e.clientY) } })
    } else {
      const hint = document.createElement("div"); hint.className = "ah-bag-empty"; hint.textContent = v2 ? "No chests, wagons or mounts yet." : "Nothing yet. Use + Add to place a chest, wagon, ship or mount."; stCol.appendChild(hint)
    }
    stZone.appendChild(stCol)
  }

  // floating drag label
  const ghost = document.createElement("div"); ghost.className = "ah-ghost"; ghost.style.display = "none"; ctx.ghostEl = ghost; wrap.appendChild(ghost)

  if (ctx.canArrange) {
    trayEl.addEventListener("pointerdown", (e) => { if (e.button !== 0 || e.target.closest("[data-use]")) return; const t = e.target.closest("[data-tray]"); if (t) ahDragItem(ctx, t.getAttribute("data-tray"), "tray", e) })
    trayEl.addEventListener("click", (e) => {
      const cat = e.target.closest(".ah-tcat")
      if (cat) {   // toggle a category pill → show/hide its items inline (state persists across re-renders)
        const g = cat.getAttribute("data-cat"); const set = _ahTrayOpen[actor.id] || (_ahTrayOpen[actor.id] = new Set())
        const nowOpen = !set.has(g); if (nowOpen) set.add(g); else set.delete(g)
        cat.classList.toggle("open", nowOpen); cat.setAttribute("aria-expanded", nowOpen ? "true" : "false")
        trayEl.querySelectorAll(".ah-tray-it").forEach(it => { if (it.getAttribute("data-cat") === g) it.classList.toggle("collapsed", !nowOpen) })
        return
      }
      const u = e.target.closest("[data-use]"); if (u) { e.stopPropagation(); ahUseItem(actor, u.getAttribute("data-use")) }
    })
    trayEl.addEventListener("keydown", (e) => { if (e.key !== "Enter" && e.key !== " ") return; if (e.target.closest("[data-use]")) return; const t = e.target.closest("[data-tray]"); if (t) { e.preventDefault(); ahStowItem(ctx, t.getAttribute("data-tray")) } })   // keyboard stow
    if (ctx.holder) ctx.holder.addEventListener("pointerdown", (e) => { if (e.button !== 0) return; const t = e.target.closest("[data-item]"); if (t) ahDragItem(ctx, t.getAttribute("data-item"), "bag", e) })
    dollEl.addEventListener("click", (e) => {
      if (ctx.mount) {   // a tack spot → what fits there (Anti-Hammer's own menu)
        const sl = e.target.closest("[data-pbm-slot]"); if (!sl) return
        e.preventDefault(); e.stopPropagation()
        const m = tackMenu(actor, sl.getAttribute("data-pbm-slot"))
        ahV2Menu(ctx, e.clientX, e.clientY, '<div class="ah2-menu-h"><span><b>' + m.head + "</b></span></div>", m.groups)
        return
      }
      if (ctx.v2) { ahBodyCClick(ctx, e); return }
      if (e.target.closest(".ah-pickmenu")) return   // events inside an open picker are the menu's own
      const dr = e.target.closest("[data-draw]"); if (dr) { e.preventDefault(); e.stopPropagation(); ahDrawSheathe(ctx, dr.getAttribute("data-draw")); return }
      const rm = e.target.closest("[data-rm]"); if (rm) { e.preventDefault(); e.stopPropagation(); ahUnequip(ctx, rm.getAttribute("data-rm")); return }
      if (ctx.v2) { const f = e.target.closest(".ah-gb.filled[data-slot]"); if (f && !f.hasAttribute("data-pick")) { const wid = ahOccupancy(ctx)[f.getAttribute("data-slot")]; if (wid) { e.preventDefault(); e.stopPropagation(); ahV2ItemMenu(ctx, wid, e.clientX, e.clientY); return } } }
      const pk = e.target.closest("[data-pick]"); if (pk) { e.preventDefault(); e.stopPropagation(); ahOpenSlotMenu(ctx, pk.getAttribute("data-pick"), pk) }
    })
    dollEl.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" && e.key !== " ") return
      if (ctx.v2) { const t = e.target.closest("[data-c-it],[data-c-gear],[data-c-slot]"); if (t) { e.preventDefault(); const r = t.getBoundingClientRect(); ahBodyCClick(ctx, { target: t, clientX: r.left + 20, clientY: r.bottom - 4, preventDefault() {}, stopPropagation() {} }) } return }
      if (e.target.closest(".ah-pickmenu")) return   // don't let a menuitem keydown bubble up and re-open the picker
      if (e.target.closest("[data-rm]")) return   // a dot/remove button activates itself — don't ALSO open the add picker for the Back box it sits in
      const pk = e.target.closest("[data-pick]"); if (pk && pk.getAttribute("role") === "button") { e.preventDefault(); ahOpenSlotMenu(ctx, pk.getAttribute("data-pick"), pk) }   // role=button slot DIVs only (native buttons self-fire)
    })
  }
  ahRenderDoll(ctx); ahRenderBoard(ctx); ahRenderTray(ctx)

  // (the on-sheet GM "Tune items" panel was removed — item size/type/spaces/slots are edited in the
  // app's TTRPG Rules → Anti-Hammer tool)

  wrap._ahCtx = ctx                 // the dnd5e list's "where" chips (new look) act through this panel's state
  if (v2) ahV2Hover(wrap)          // point at an item anywhere → its hexes + its row light up together
  else ahFitObserve(fit)            // classic: scale the Body/Bag/Loose block down to fit when the sheet is too narrow
  return wrap
}

// ── fit-to-width: when the sheet is too narrow to show Body+Bag (+Loose) at full size, scale the
//    whole block down UNIFORMLY (all three sections synced) to the largest scale that still fits,
//    instead of clipping or scrolling. CSS can't do this, so a ResizeObserver drives a transform. ──
let _ahFitObs = null
const _ahFitEls = new Set()
function ahFitScaleEl(fit) {
  try {
    if (!fit || !fit.isConnected) return
    const inner = fit.querySelector(".ah-fit-inner"); if (!inner) return
    const avail = fit.clientWidth
    // React to WIDTH changes only. Skip the same width (the height we set below would re-fire the
    // observer) AND a 2-cycle: setting the height can toggle the sheet's vertical scrollbar, which
    // bounces the available width between two values — settle instead of oscillating forever.
    if (avail <= 0 || avail === fit._ahW1 || avail === fit._ahW2) return
    fit._ahW2 = fit._ahW1; fit._ahW1 = avail
    // measure the natural (unscaled) width of the side-by-side zones at full size
    inner.style.width = ""; inner.style.transform = "none"; fit.style.height = ""
    const zones = inner.querySelector(".ah-zones-row")
    const natural = Math.max(inner.scrollWidth, zones ? zones.scrollWidth : 0)
    let scale = (natural > avail) ? avail / natural : 1
    if (scale < 0.3) scale = 0.3
    if (scale < 1) {
      inner.style.width = Math.ceil(natural) + "px"   // give the content its full width (Loose wraps at this width), then shrink it visually to fit
      inner.style.transform = "scale(" + scale + ")"
      fit.style.height = Math.ceil(inner.scrollHeight * scale) + "px"   // collapse the box to the scaled height (no gap below)
    }
  } catch (e) { console.warn("[pendant-bridge] AH fit-scale failed", e) }
}
function ahFitObserve(fit) {
  try {
    if (typeof ResizeObserver === "undefined") return
    if (!_ahFitObs) _ahFitObs = new ResizeObserver(es => { for (const e of es) ahFitScaleEl(e.target) })
    for (const el of _ahFitEls) if (!el.isConnected) { try { _ahFitObs.unobserve(el) } catch {} _ahFitEls.delete(el) }   // drop panels that were rebuilt/removed
    fit._ahW1 = -1; fit._ahW2 = -1; _ahFitEls.add(fit); _ahFitObs.observe(fit)
    requestAnimationFrame(() => ahFitScaleEl(fit))   // initial pass once laid out
  } catch (e) { console.warn("[pendant-bridge] AH fit-observe failed", e) }
}

function ahInjectPanel(app, html) {
  const actor = app?.actor || (app?.document?.documentName === "Actor" ? app.document : null)
  if (!actor) return
  if (actor.type === "group" || actor.type === "party") return   // containers of actors, not carriers
  // Don't rebuild this actor's panel out from under an in-progress drag — defer until it ends.
  if (_ahDrag.active && _ahDrag.actorId === actor.id) { _ahDrag.missed = true; return }
  const root = (html instanceof HTMLElement) ? html : (html && html[0]) ? html[0] : null
  if (!root || typeof root.querySelector !== "function") return
  // A re-render replaces sheet content, but ApplicationV2 can patch in place —
  // clear any prior panel first so we never stack duplicates.
  root.querySelectorAll(".ah-panel").forEach(n => n.remove())
  // ONLY the INVENTORY tab — its CONTENT panel, never the nav link and never the
  // always-visible sheet body (which would show the bag on every tab). If a sheet
  // has no recognizable inventory tab we inject nothing rather than bleed elsewhere.
  const host = isMount(actor) ? root.querySelector('.tab[data-tab="tack"]') : ahInventoryHost(root)   // a Mount: its Tack & Bags tab
  if (!host) return
  // which look: a sheet can pin one (data-ah-look — the dev harness shows both side by side), else the client setting
  let look = root.getAttribute && root.getAttribute("data-ah-look")
  if (!look) { try { look = game.settings.get(MOD, "ahLook") } catch { look = "new" } }
  if (isMount(actor)) look = "new"   // the tack body only exists in the new look
  let panel
  try { panel = ahBuildPanel(actor, { v2: look === "new" }) } catch (e) { console.warn("[pendant-bridge] AH panel build failed", e); return }
  panel.setAttribute("data-ah-actor", ahActorKey(actor)); panel.setAttribute("data-ah-look", look === "new" ? "new" : "classic")
  host.appendChild(panel)   // at the BOTTOM of the Inventory tab, below the native dnd5e item list
  if (look === "new") ahV2DecorateNative(ahRowsHost(actor, host), panel._ahCtx)   // each dnd5e inventory row says where the thing is
  // (v0.82) keep the player's scroll place: every AH action setFlag→re-renders the sheet, which otherwise
  // snaps to the top (jarring on a long inventory). Track the scroll container's position (never saving 0,
  // so the re-render's reset can't clobber it) and restore it after a RE-render (not the first open).
  try {
    const sp = ahScrollParent(host)
    if (sp) {
      if (!sp._ahScrollHook) { sp._ahScrollHook = true; sp.addEventListener("scroll", () => { if (sp.scrollTop > 0) { _ahScrollTop = sp.scrollTop; _ahScrollActor = actor.id } }, { passive: true }) }
      else if (_ahScrollActor === actor.id && _ahScrollTop > 0) { const t = _ahScrollTop; requestAnimationFrame(() => { try { if (Math.abs(sp.scrollTop - t) > 2) sp.scrollTop = t } catch {} }) }
    }
  } catch {}
}
/** Nearest scrollable ancestor of `el` (the sheet's scrolling content area), or null. */
function ahScrollParent(el) {
  let n = el
  while (n && n !== document.body && n !== document.documentElement) {
    let s = null; try { s = getComputedStyle(n) } catch {}
    if (s && /(auto|scroll)/.test(s.overflowY) && n.scrollHeight > n.clientHeight + 4) return n
    n = n.parentElement
  }
  return null
}
/** Find the actor sheet's INVENTORY tab content container (not the clickable nav tab). */
function ahInventoryHost(root) {
  for (const sel of ['.tab[data-tab="inventory"]', 'section[data-tab="inventory"]',
    'div[data-tab="inventory"]', '.tab-body[data-tab="inventory"]', '.tab.inventory',
    '[data-tab-contents-for="inventory"]', '.tidy-tab.inventory']) {   // last two = Tidy5e (classic + quadrone)
    const el = root.querySelector(sel); if (el) return el
  }
  // last resort: any [data-tab="inventory"] that is a real content container —
  // skip <a>/nav items (the clickable tab) and anything without children.
  for (const el of root.querySelectorAll('[data-tab="inventory"]')) {
    if (el.tagName === "A") continue
    if (/\b(item|control|nav|sheet-tabs)\b/i.test(el.getAttribute("class") || "")) continue
    if (el.children && el.children.length) return el
  }
  return null
}

/** Re-render open Actor sheets so a rule/capacity change shows live. */
function ahRerenderSheets() {
  try { for (const w of Object.values(ui.windows || {})) { const d = w?.document || w?.actor; if (d?.documentName === "Actor" && typeof w.render === "function") w.render(false) } } catch {}
  try { const inst = foundry?.applications?.instances; if (inst?.values) for (const a of inst.values()) { const d = a?.document || a?.actor; if (d?.documentName === "Actor" && typeof a.render === "function") a.render(false) } } catch {}
}

// ──────────────────────────────────────────────────────────────
// World-map grid overlay (driven by the COA World Map tool)
// ──────────────────────────────────────────────────────────────
// The app pushes a FLATTENED grid (overlay.set) which we store as a scene flag
// and draw on the canvas, aligned to the scene background. Pure geometry below
// is a verbatim port of the app's grid math (gridGeom/cellCenter, 'center'
// origin for every flattened level) so the overlay reproduces the app exactly.
// Visibility: each account switches it on/off for itself (the eye's Grid switch, my-view.js).

const OVL_MAX_EFFDIV = 8000, OVL_SQRT3 = Math.sqrt(3)
const OVL_HEX_FLAT = [], OVL_HEX_POINT = []
for (let k = 0; k < 6; k++) {
  OVL_HEX_FLAT.push([Math.cos(k * Math.PI / 3), Math.sin(k * Math.PI / 3)])
  OVL_HEX_POINT.push([Math.cos((k * 60 - 90) * Math.PI / 180), Math.sin((k * 60 - 90) * Math.PI / 180)])
}
const ovlState = { layer: null }
let ovlRaf = 0

function ovlColor(hex, fallback) {
  if (typeof hex === "string") {
    let h = hex.replace("#", "")
    if (h.length === 3) h = h.split("").map(c => c + c).join("")
    const n = parseInt(h, 16)
    if (Number.isFinite(n)) return n
  }
  return fallback
}
// One flattened level's layout in scene coords. rect = the background rect
// {x0,y0,cw,ch}. Always centred origin (matches the app's draw loop).
function ovlGeom(shape, effDiv, offX, offY, rect) {
  const div = Math.max(1, Math.min(OVL_MAX_EFFDIV, Math.round(effDiv || 8)))
  const { x0, y0, cw, ch } = rect
  const ox = x0 + cw / 2 + (offX || 0) * cw, oy = y0 + ch / 2 + (offY || 0) * ch
  if (shape === "hex-h") { const r = cw / (1.5 * div + 0.5); return { shape, r, colStep: 1.5 * r, rowStep: OVL_SQRT3 * r, m: r, div, ox, oy } }
  if (shape === "hex-v") { const r = cw / (OVL_SQRT3 * (div + 0.5)); return { shape, r, colStep: OVL_SQRT3 * r, rowStep: 1.5 * r, m: r, div, ox, oy } }
  const cell = cw / div; return { shape: "square", cell, half: cell / 2, m: cell / 2, div, ox, oy }
}
function ovlCellCenter(g, i, j) {
  if (g.shape === "square") return { cx: g.ox + (i + 0.5) * g.cell, cy: g.oy + (j + 0.5) * g.cell }
  if (g.shape === "hex-h") return { cx: g.ox + i * g.colStep, cy: g.oy + j * g.rowStep + (i % 2 ? g.rowStep / 2 : 0) }
  return { cx: g.ox + i * g.colStep + (j % 2 ? g.colStep / 2 : 0), cy: g.oy + j * g.rowStep }
}
function ovlCellPoly(g, cx, cy) {
  if (g.shape === "square") { const h = g.half; return [cx - h, cy - h, cx + h, cy - h, cx + h, cy + h, cx - h, cy + h] }
  const offs = g.shape === "hex-h" ? OVL_HEX_FLAT : OVL_HEX_POINT, r = g.r, p = []
  for (let k = 0; k < 6; k++) p.push(cx + offs[k][0] * r, cy + offs[k][1] * r)
  return p
}

function ovlGetPayload(scene) { try { return scene?.getFlag(MOD, "overlay") || null } catch { return null } }
function ovlShared(scene) { try { return scene?.getFlag(MOD, "overlayShared") === true } catch { return false } }
// Who sees it: each account, with the Grid switch in the eye's column (scripts/my-view.js) — players too.
// (The old GM-only Off / Just me / Everyone pill is gone; a scene's old "everyone" flag no longer matters.)
function ovlVisible(scene) { return seeing("grid") }
function ovlParent() { return canvas?.interface || canvas?.stage || null }

function ovlEnsureLayer() {
  const parent = ovlParent(); if (!parent) return
  if (ovlState.layer && !ovlState.layer.destroyed && ovlState.layer.parent === parent) return
  if (ovlState.layer && !ovlState.layer.destroyed) { try { ovlState.layer.destroy({ children: true }) } catch {} }
  const layer = new PIXI.Container()
  try { layer.eventMode = "none" } catch {}        // never intercept clicks (PIXI v7 / Foundry v11+)
  try { layer.interactive = false } catch {}
  layer.interactiveChildren = false
  layer.zIndex = 9000                              // above tokens for guaranteed visibility; lower this to sit under tokens
  parent.sortableChildren = true
  parent.addChild(layer)
  ovlState.layer = layer
}

function ovlScheduleDraw() {
  if (ovlRaf) return
  ovlRaf = requestAnimationFrame(() => { ovlRaf = 0; try { ovlDraw() } catch (e) { console.warn("[pendant-bridge] overlay draw failed", e) } })
}

function ovlDraw() {
  ovlEnsureLayer()
  const layer = ovlState.layer; if (!layer) return
  for (const c of layer.removeChildren()) { try { c.destroy({ children: true }) } catch {} }
  const scene = canvas?.scene
  if (!scene || !canvas?.ready) return
  const payload = ovlGetPayload(scene)
  if (!payload || !Array.isArray(payload.levels) || !ovlVisible(scene)) return

  const dims = sceneDimensions(scene)
  const rect = { x0: dims.sceneX, y0: dims.sceneY, cw: dims.sceneWidth, ch: dims.sceneHeight }
  if (!(rect.cw > 0) || !(rect.ch > 0)) return
  const scale = canvas.stage?.scale?.x || 1
  const rx0 = rect.x0, ry0 = rect.y0, rx1 = rect.x0 + rect.cw, ry1 = rect.y0 + rect.ch
  // Visible window in scene coords (cull), clamped to the background rect.
  let vx0 = rx0, vy0 = ry0, vx1 = rx1, vy1 = ry1
  try {
    const scr = canvas.app.screen
    const a = canvas.stage.toLocal(new PIXI.Point(0, 0))
    const b = canvas.stage.toLocal(new PIXI.Point(scr.width, scr.height))
    vx0 = Math.max(rx0, Math.min(a.x, b.x)); vy0 = Math.max(ry0, Math.min(a.y, b.y))
    vx1 = Math.min(rx1, Math.max(a.x, b.x)); vy1 = Math.min(ry1, Math.max(a.y, b.y))
  } catch {}
  if (vx1 <= vx0 || vy1 <= vy0) return

  const g = new PIXI.Graphics()
  for (const lvl of payload.levels) {
    if (lvl.visible === false) continue
    const effDiv = Math.max(1, Math.min(OVL_MAX_EFFDIV, Math.round(lvl.effDiv || 8)))
    const screenCell = (rect.cw / effDiv) * scale
    if (screenCell < (lvl.revealPx || 4)) continue                       // LOD: too small → hide (zoom in to reveal)
    if (lvl.hidePx && lvl.hidePx > 0 && screenCell > lvl.hidePx) continue // upper zoom bound
    const geom = ovlGeom(lvl.shape, effDiv, lvl.offX, lvl.offY, rect)
    const m = geom.m
    // Terrain fills (under the gridlines), pre-resolved to hex colours by the app.
    const fop = Math.max(0, Math.min(1, lvl.fillOpacity == null ? 0.5 : lvl.fillOpacity))
    const fills = lvl.fills || {}
    if (fop > 0) {
      for (const key in fills) {
        const ci = key.indexOf(","); if (ci < 0) continue
        const i = +key.slice(0, ci), j = +key.slice(ci + 1)
        if (!Number.isFinite(i) || !Number.isFinite(j)) continue
        const c = ovlCellCenter(geom, i, j)
        if (c.cx < vx0 - m || c.cx > vx1 + m || c.cy < vy0 - m || c.cy > vy1 + m) continue
        const col = ovlColor(fills[key], null); if (col == null) continue
        g.beginFill(col, fop); g.drawPolygon(ovlCellPoly(geom, c.cx, c.cy)); g.endFill()
      }
    }
    // Gridlines: constant SCREEN thickness (÷scale) — matches the app.
    const lw = Math.max(0.25, Math.min(6, lvl.lineWidth || 1)) / scale
    g.lineStyle(lw, ovlColor(lvl.color, 0xffd166), Math.max(0, Math.min(1, lvl.opacity == null ? 0.6 : lvl.opacity)))
    if (geom.shape === "square") {
      const cell = geom.cell
      const iA = Math.ceil((vx0 - geom.ox) / cell), iB = Math.floor((vx1 - geom.ox) / cell)
      for (let i = iA; i <= iB; i++) { const x = geom.ox + i * cell; if (x < rx0 - 0.01 || x > rx1 + 0.01) continue; g.moveTo(x, vy0); g.lineTo(x, vy1) }
      const jA = Math.ceil((vy0 - geom.oy) / cell), jB = Math.floor((vy1 - geom.oy) / cell)
      for (let j = jA; j <= jB; j++) { const y = geom.oy + j * cell; if (y < ry0 - 0.01 || y > ry1 + 0.01) continue; g.moveTo(vx0, y); g.lineTo(vx1, y) }
    } else {
      const cs = geom.colStep, rs = geom.rowStep
      const iA = Math.floor((vx0 - geom.ox) / cs) - 2, iB = Math.ceil((vx1 - geom.ox) / cs) + 2
      const jA = Math.floor((vy0 - geom.oy) / rs) - 2, jB = Math.ceil((vy1 - geom.oy) / rs) + 2
      for (let i = iA; i <= iB; i++) for (let j = jA; j <= jB; j++) {
        const c = ovlCellCenter(geom, i, j)
        if (c.cx < vx0 - m || c.cx > vx1 + m || c.cy < vy0 - m || c.cy > vy1 + m) continue
        g.drawPolygon(ovlCellPoly(geom, c.cx, c.cy))
      }
    }
  }
  // Clip everything to the background rect (trims hex cells / off-image lines).
  const mask = new PIXI.Graphics(); mask.beginFill(0xffffff); mask.drawRect(rx0, ry0, rect.cw, rect.ch); mask.endFill()
  layer.addChild(g); layer.addChild(mask); g.mask = mask
}

// GM-only floating toggle (bottom-left, above the connection pill). Cycles
// Off → Just me → Everyone. Only shown when the active scene carries an overlay.
// The old GM pill (Off / Just me / Everyone) is replaced by the eye's Grid switch (my-view.js): take it
// off the page if an older version left it there.
function ovlUpdateToggle() { document.getElementById("pendant-bridge-overlay-toggle")?.remove() }

function ovlInit() {
  Hooks.on("canvasReady", () => { ovlState.layer = null; ovlScheduleDraw(); ovlUpdateToggle() })
  Hooks.on("canvasPan", () => ovlScheduleDraw())
  Hooks.on("pendantGridSeen", () => ovlScheduleDraw())
  Hooks.on("canvasTearDown", () => { ovlState.layer = null })
  Hooks.on("updateScene", (scene, changes) => {
    if (!scene?.active) return
    const flagged = changes && changes.flags && (MOD in changes.flags)
    const geomChg = changes && ("grid" in changes || "background" in changes || "width" in changes || "height" in changes || "padding" in changes)
    if (flagged || geomChg) { ovlScheduleDraw(); ovlUpdateToggle() }
  })
  if (canvas?.ready) { ovlScheduleDraw(); ovlUpdateToggle() }
}

// ──────────────────────────────────────────────────────────────
// Boot
// ──────────────────────────────────────────────────────────────

Hooks.once("ready", () => {
  bridge.reconcile()
  ovlInit()

  // Inject the Anti-Hammer bag onto every Actor sheet, across sheet generations.
  const onSheet = (app, html) => { try { ahInjectPanel(app, html) } catch (e) { console.warn("[pendant-bridge] AH inject failed", e) } }
  for (const h of ["renderActorSheet", "renderActorSheetV2", "renderApplicationV2"]) Hooks.on(h, onSheet)

  // GM client = the single authority. Re-persist a bag whenever an input changes,
  // so the stored value every surface reads stays correct. (ahRecomputeActor is
  // itself GM-gated, so these hooks are harmless no-ops on players' clients.)
  const itemActor = (it) => (it?.parent?.documentName === "Actor" ? it.parent : null)
  // a NEW item on an actor (bought, handed over, a starting kit) is marked so the sheet puts it in a bag
  // with room the next time it draws (ahAutoPlaceNew). Set before the item saves, so no extra update.
  Hooks.on("preCreateItem", (it) => { try { if (it?.parent?.documentName === "Actor" && AH.counted(it, AH.cfg())) it.updateSource({ ["flags." + MOD + ".newPack"]: true }) } catch {} })
  Hooks.on("createItem", (it) => { const a = itemActor(it); if (a) ahRecomputeActor(a) })
  Hooks.on("updateItem", (it) => { const a = itemActor(it); if (a) ahRecomputeActor(a) })
  Hooks.on("deleteItem", (it) => { const a = itemActor(it); if (a) ahRecomputeActor(a) })
  Hooks.on("createActor", (a) => ahRecomputeActor(a))
  Hooks.on("updateActor", (a, changes) => { if (ahCapacityChanged(changes)) ahRecomputeActor(a) })
  // a quiet (render:false) Anti-Hammer write → rebuild only the panel, here and on every other client
  Hooks.on("updateActor", (a, changes, options) => { if (options && options.render === false && changes && changes.flags && changes.flags[MOD]) ahRefreshPanels(a) })

  // Ammo auto-spend: when a ranged weapon is fired, spend a matching ammo if dnd5e didn't.
  // The attack hook is client-local (fires once, on the roller), so no cross-client de-dupe needed.
  for (const h of ["dnd5e.rollAttack", "dnd5e.rollAttackV2", "dnd5e.postRollAttackV2"]) {
    try { Hooks.on(h, function () { const it = ahAttackItem.apply(null, arguments); if (it) ahOnWeaponAttack(it) }) } catch (e) { console.warn("[pendant-bridge] AH attack hook " + h + " failed", e) }
  }

  ahRecomputeAll()   // seed/refresh every bag's stored state on boot (GM only)
  ahRerenderSheets()
})

// Expose for debugging from the Foundry console.
globalThis.PendantBridge = bridge
globalThis.PendantBridge.ahSummary = (actor) => AH.actorSummary(actor, AH.cfg())   // debugging + the harness: what the cockpit receives
// one item's Anti-Hammer footprint — the Mount / Vehicle sheet packs its bags with the same spaces (scripts/mount.js)
globalThis.PendantBridge.ahItemFoot = (it) => {
  const cfg = AH.cfg(); if (!AH.counted(it, cfg)) return { counted: false, spaces: 0, long: false }
  let rule = null; try { rule = ahRuleFor(it) } catch {}
  const ov = AH.itemOverride(it), eff = ov != null ? ov : (rule && rule.spaces != null ? Number(rule.spaces) : null)
  let m = null; try { m = ahMeta(it) } catch {}
  return { counted: true, spaces: AH.itemSpaces(it, cfg, eff), long: !!(m && (m.longItem || m.length === "Long" || m.length === "Oversized")) }
}

// ══════════════════════════════════════════════════════════════
// Shown on the sheet: a thing a character is known for (a crown they never take off…), set in RealmScreen
// (Actors page › On the sheet) and kept on the actor: flags.pendant-bridge.sheetPills = [{ id, name, img, text, size, layout }].
// size = picture width in px (side) / picture height (top); layout = "side" (picture left, name right) | "top".
// Everything about its look lives in that flag, so RealmScreen changes it without a module update.
// Drawn as a card at the front of dnd5e's big-pill row (creature type, race, background) on the Details tab,
// in that row's own look. Hover = picture, name and text; click = the picture big. Not tied to Anti-Hammer.
// ══════════════════════════════════════════════════════════════
function pbSheetPills(actor) {
  let v = []; try { v = actor.getFlag(MOD, "sheetPills") || [] } catch {}
  return (Array.isArray(v) ? v : []).filter(p => p && (p.name || p.img)).map(p => ({ id: String(p.id || ""), name: String(p.name || ""), img: String(p.img || ""), text: String(p.text || ""),
    size: Math.max(40, Math.min(400, Number(p.size) || PB_PILL_SIZE)), layout: p.layout === "top" ? "top" : "side" }))
}
const PB_PILL_SIZE = 160
const pbPillEsc = (t) => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
/** Keep only plain text plus underline / bold / italic / line breaks from RealmScreen's little editor. */
function pbPillText(html) {
  const keep = { U: "u", B: "b", STRONG: "b", I: "i", EM: "i" }
  const box = document.createElement("div"); box.innerHTML = String(html || "")
  const walk = (n) => [...n.childNodes].map(c => {
    if (c.nodeType === 3) return pbPillEsc(c.textContent)
    if (c.nodeType !== 1) return ""
    if (c.tagName === "BR") return "<br>"
    const inner = walk(c), t = keep[c.tagName]
    if (t) return "<" + t + ">" + inner + "</" + t + ">"
    return (c.tagName === "DIV" || c.tagName === "P") ? inner + "<br>" : inner
  }).join("")
  return walk(box).replace(/(<br>)+$/, "")
}
function pbPillTip(p) {
  return '<div class="pb-pill-tip">' + (p.img ? '<img src="' + pbPillEsc(resolveImg(p.img)) + '" alt="">' : "") + "<b>" + pbPillEsc(p.name) + "</b>" + (p.text ? "<p>" + pbPillText(p.text) + "</p>" : "") + "</div>"
}
function pbPillHTML(p, i) {
  const top = p.layout === "top", sz = p.size
  const imgCss = top ? "width:100%;max-height:" + sz + "px" : "width:" + sz + "px;max-height:" + Math.round(sz * 0.65) + "px"
  const boxCss = top ? "" : "min-height:" + Math.max(76, Math.round(sz * 0.65) + 12) + "px"
  return '<div class="pill-lg texture pb-sheet-pill' + (top ? " pb-pill-top" : "") + '" style="' + boxCss + '" data-pb-pill="' + i + '" role="button" tabindex="0" aria-label="' + pbPillEsc(p.name) + '" data-tooltip-html="' + pbPillEsc(pbPillTip(p)) + '" data-tooltip-direction="LEFT">' +
    (p.img ? '<img class="pb-sheet-pill-img" style="' + imgCss + '" src="' + pbPillEsc(resolveImg(p.img)) + '" alt="" draggable="false">' : "") +
    '<div class="name name-stacked"><span class="title">' + pbPillEsc(p.name) + "</span></div></div>"
}
function pbShowPill(p) {
  if (!p || !p.img) return
  try {
    const IP = foundry?.applications?.apps?.ImagePopout ?? globalThis.ImagePopout
    new IP({ src: resolveImg(p.img), window: { title: p.name || "" } }).render(true)
  } catch (e) { console.warn("[pendant-bridge] sheet pill picture failed", e) }
}
function pbDressSheet(app, html) {
  const actor = app && (app.actor || (app.document && app.document.documentName === "Actor" ? app.document : null)); if (!actor) return
  const root = (html instanceof HTMLElement) ? html : (html && html[0]) ? html[0] : (app.element instanceof HTMLElement ? app.element : (app.element && app.element[0]) || null); if (!root) return
  root.querySelectorAll(".pb-sheet-pill").forEach(n => n.remove())
  const row = root.querySelector(".pills-lg"); if (!row) return
  const list = pbSheetPills(actor); if (!list.length) return
  row.insertAdjacentHTML("afterbegin", list.map(pbPillHTML).join(""))
  row.querySelectorAll(".pb-sheet-pill").forEach(el => {
    const open = (e) => { e.preventDefault(); e.stopPropagation(); pbShowPill(list[Number(el.dataset.pbPill)]) }
    el.addEventListener("click", open)
    el.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") open(e) })
  })
}
for (const h of ["renderActorSheet", "renderActorSheetV2"]) Hooks.on(h, (app, html) => { try { pbDressSheet(app, html) } catch (e) { console.warn("[pendant-bridge] sheet pill failed", e) } })

// (2026-12-13) player sheets + inventories → the player site (site-sync.js); hands over the read-only AH reader
installSiteSync({ ahParts: ahSiteParts, applyMove: ahSiteApplyMove, resolveImg })
