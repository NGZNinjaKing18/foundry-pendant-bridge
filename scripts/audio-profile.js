// ── audio-profile.js — each player's own sound levels (pure; tests in tests/audio-profile.test.mjs) ──
//
// A player calibrates once (scripts/audio-calibrator.js): the level they CAN'T HEAR (floor), where BACKGROUND
// music should sit, and what is TOO LOUD (ceiling) — each a gain 0–1 as heard on their own speakers.
// personalLevel() then maps a sound's own volume through that: 50 % (the level a menu or playlist sets for
// "background") lands on the player's background, quieter slides toward just-audible, louder toward just
// under too-loud. The steps between are in decibels, so they sound even. Never calibrated → the volume as is.

export const PROFILE_DEFAULT = { floor: 0.03, background: 0.3, ceiling: 0.9, set: false }
const GAP = 0.02   // the three marks stay at least this far apart, in order

const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d)
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))

/** A clean profile: numbers 0–1, floor < background < ceiling. */
export function normalizeProfile(raw) {
  const r = raw && typeof raw === 'object' ? raw : {}
  let floor = clamp(num(r.floor, PROFILE_DEFAULT.floor), 0, 1 - 2 * GAP)
  let ceiling = clamp(num(r.ceiling, PROFILE_DEFAULT.ceiling), floor + 2 * GAP, 1)
  const background = clamp(num(r.background, PROFILE_DEFAULT.background), floor + GAP, ceiling - GAP)
  return { floor, background, ceiling, set: r.set === true }
}

const toDb = (g) => 20 * Math.log10(Math.max(g, 1e-4))
const fromDb = (d) => Math.pow(10, d / 20)

/**
 * The player's own volume for a sound whose volume is `base` (0–1, 0.5 = background). → gain 0–1.
 * 0 stays silent; 0.5 = background; 1 = 1 dB under too loud. Under 0.5 a sound stays as far under background as
 * its own volume says (0.25 = 6 dB under), never below just audible (3 dB over can't-hear) — not stretched down
 * toward can't-hear, which made a track the DM set to 30 % all but silent for anyone with a very low can't-hear.
 */
export function personalLevel(profile, base) {
  const b = clamp(num(base, 0), 0, 1)
  const p = normalizeProfile(profile)
  if (!p.set) return b
  if (b <= 0) return 0
  const low = toDb(p.floor) + 3, mid = toDb(p.background), high = toDb(p.ceiling) - 1
  const lo = Math.min(low, mid), hi = Math.max(high, mid)
  const d = b <= 0.5 ? Math.max(lo, mid + 20 * Math.log10(b / 0.5)) : mid + (hi - mid) * ((b - 0.5) / 0.5)
  return clamp(fromDb(d), 0, 1)
}

/** Moving one mark keeps the other two in order around it (the one moved wins). */
export function setMark(profile, key, value) {
  const p = normalizeProfile(profile)
  const v = clamp(num(value, p[key]), 0, 1)
  const out = { ...p, [key]: v }
  if (key === 'floor') { out.background = Math.max(out.background, v + GAP); out.ceiling = Math.max(out.ceiling, out.background + GAP) }
  if (key === 'ceiling') { out.background = Math.min(out.background, v - GAP); out.floor = Math.min(out.floor, out.background - GAP) }
  if (key === 'background') { out.floor = Math.min(out.floor, v - GAP); out.ceiling = Math.max(out.ceiling, v + GAP) }
  return normalizeProfile(out)
}

// ── the scale the scene draws: quiet → loud, even steps in decibels (−60 dB … full) ──
const RANGE_DB = 60
/** Gain 0–1 → place on the scale 0–1. */
export function gainToPos(g) { return clamp((toDb(clamp(num(g, 0), 0, 1)) + RANGE_DB) / RANGE_DB, 0, 1) }
/** Place on the scale 0–1 → gain 0–1. */
export function posToGain(x) { return clamp(fromDb(clamp(num(x, 0), 0, 1) * RANGE_DB - RANGE_DB), 0, 1) }

/** The "can't hear" mark from the levels a player first heard the rising sound at (two runs): their average in
 *  decibels, 1.5 dB under — the edge just below hearing it. */
export function heardToFloor(runs) {
  const r = (Array.isArray(runs) ? runs : [runs]).map(Number).filter(v => Number.isFinite(v) && v > 0)
  if (!r.length) return PROFILE_DEFAULT.floor
  const avg = r.reduce((a, v) => a + toDb(v), 0) / r.length
  return clamp(fromDb(avg - 1.5), 0.0005, 1)
}
/** The "too loud" mark: where they stopped the rising sound. */
export function tooLoudToCeiling(heard) { return clamp(num(heard, PROFILE_DEFAULT.ceiling), 0.01, 1) }

// ── where the profile sets the "normal" for each kind of sound; players still turn any of them up or down ──
const FOUNDRY_NORMAL = 0.5   // a playlist / ambient sound's own volume when the DM leaves it at Foundry's default
/**
 * Foundry's three volume settings (core globalPlaylistVolume / globalAmbientVolume / globalInterfaceVolume) that put
 * a normal-volume playlist track on the player's background, ambient sounds a little under it and interface sounds
 * (dice, notifications, the menu's hover / click) a little over. Foundry multiplies each sound's own volume by
 * these. → { music, ambient, interface } (0–1), or null when they haven't calibrated.
 */
export function foundryVolumes(profile) {
  const p = normalizeProfile(profile)
  if (!p.set) return null
  const at = (base) => clamp(personalLevel(p, base) / FOUNDRY_NORMAL, 0, 1)
  return { music: at(0.5), ambient: at(0.42), interface: at(0.62) }
}

/**
 * RealmScreen's music (Hear it here): its slider's resting place (0.8, the default) is the player's background;
 * up from there reaches just under too loud, down reaches silence. Not calibrated → the slider is the volume.
 */
export const LISTEN_REST = 0.8
export function listenLevel(profile, slider) {
  const s = clamp(num(slider, LISTEN_REST), 0, 1)
  const p = normalizeProfile(profile)
  if (!p.set) return s
  const base = s <= LISTEN_REST ? (s / LISTEN_REST) * 0.5 : 0.5 + ((s - LISTEN_REST) / (1 - LISTEN_REST)) * 0.5
  return personalLevel(p, base)
}
