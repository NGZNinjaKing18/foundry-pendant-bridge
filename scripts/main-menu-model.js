/* global document, window, matchMedia, requestAnimationFrame, cancelAnimationFrame, Audio */
// ── Foundry main menus ──────────────────────────────────────────────────────
//
// The screen every Foundry account sees after logging in: pictures and looping
// videos stacked as layers, a stack of buttons in the GM's own fonts, and the
// times of the week when a different menu takes over (a campaign's game night).
// Built on RealmScreen's Main menu page; the bridge (scripts/main-menu.js)
// shows it, with or without RealmScreen running.
//
// THIS FILE IS SHARED: a byte-for-byte copy lives in the bridge as
// scripts/main-menu-model.js (tests/mainMenuModel.test.mjs checks they match).
// Pure and dependency-free.
//
// Units: the menu is a 16:9 picture that covers the screen.
//   layer.x / y / w   % of its width / height / width; the height follows the picture
//   key.x / y         extra move, % of width / height · key.s / o  size % / opacity % · key.t seconds
//   buttons.x / y     where the stack's anchor sits, % · size = text height, % of the menu's height
//   times             days 0–6 (Sunday first), start / end "HH:MM" (end before start = past midnight),
//                     every = 1 weekly · 2 every other week … · from = a date in the first week it runs

export const ACTIONS = ['play', 'settings', 'bypass', 'character', 'calendar', 'campaign', 'link', 'logout']
export const ACTION_LABEL = {
  play: 'Play', settings: 'Settings', bypass: 'Bypass (DM only)', character: 'My characters',
  calendar: 'Calendar', campaign: 'Campaign page', link: 'Web link', logout: 'Log out',
}
export const GM_ONLY_ACTIONS = new Set(['bypass'])
export const FONTS = ['garineldo', 'garineldo1', 'garineldo2', 'prida', 'foundry']
export const FONT_LABEL = { garineldo: 'Garineldo', garineldo1: 'Garineldo No. 1', garineldo2: 'Garineldo No. 2', prida: 'Prida 65', foundry: 'Foundry’s own' }
export const ENTRY_TYPES = ['none', 'fade', 'rise', 'drop', 'left', 'right', 'zoom']
export const REPEATS = ['loop', 'bounce', 'once']
export const ALIGNS = ['left', 'center', 'right']
export const LIMITS = { menus: 24, layers: 40, slides: 60, keys: 12, buttons: 10, times: 24, label: 40, texts: 16, spots: 12, glows: 12 }
export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const list = (v) => (Array.isArray(v) ? v : [])
const str = (v, max = 80) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
const num = (v, lo, hi, dflt) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n * 100) / 100)) : dflt }
const pick = (v, opts, dflt) => (opts.includes(v) ? v : dflt)
const ident = (v, k, p) => str(v, 32).replace(/[^A-Za-z0-9_-]/g, '') || `${p}${k}`
const colour = (v, dflt) => (/^#[0-9a-f]{6}$/i.test(String(v || '')) ? String(v).toLowerCase() : dflt)
const hhmm = (v, dflt) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(v || '')); return m && +m[1] < 24 && +m[2] < 60 ? `${m[1].padStart(2, '0')}:${m[2]}` : dflt }
const isoDate = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : '')

const VIDEO_RE = /\.(mp4|webm|mov|m4v|ogv)(?:$|[?#])/i
export const isVideo = (ref) => { const s = String(ref || ''); try { return VIDEO_RE.test(decodeURIComponent(s)) } catch { return VIDEO_RE.test(s) } }
const AUDIO_RE = /\.(mp3|ogg|oga|wav|m4a|aac|flac|opus|webm)(?:$|[?#])/i
export const isAudio = (ref) => { const s = String(ref || ''); try { return AUDIO_RE.test(decodeURIComponent(s)) } catch { return AUDIO_RE.test(s) } }

/* ── music: one track per menu, faded in; players' own volume slider scales it ── */
function normalizeMusic(mu) {
  const m = isObj(mu) ? mu : {}
  const src = str(m.src, 600)
  return { src: isAudio(src) ? src : '', name: str(m.name, 80), volume: num(m.volume, 0, 100, 50), fade: num(m.fade, 0, 30, 3), loop: m.loop !== false }
}

function normalizeKey(k) {
  if (!isObj(k)) return null
  return { t: num(k.t, 0, 600, 0), x: num(k.x, -400, 400, 0), y: num(k.y, -400, 400, 0), s: num(k.s, 1, 1000, 100), r: num(k.r, -3600, 3600, 0), o: num(k.o, 0, 100, 100) }
}

/* ── slideshow: ONE layer holding many pictures that take turns, each with its own caption ── */
export const SLIDE_MOVES = ['in', 'up', 'down', 'left', 'right', 'none']
export const SLIDE_MOVE_LABEL = { in: 'Push in', up: 'Rise', down: 'Sink', left: 'Drift left', right: 'Drift right', none: 'Still' }
const MOVE_POSE = { in: [0, 0, 106], up: [0, -2.2, 103], down: [0, 2, 103], left: [-2.4, 0, 103], right: [2.4, 0, 103], none: [0, 0, 100] }
export const CAPTION_DEFAULT = { on: true, x: 72, y: 84, size: 3.4, font: 'garineldo', color: '#f4ead2', line: '#eadfc4', accent: '#d0b040', backing: 70 }
function normalizeSlide(sl, k) {
  if (!isObj(sl)) return null
  const src = str(sl.src, 600)
  if (!src) return null
  return {
    id: ident(sl.id, k, 'sl'), src, name: str(sl.name, 60),
    x: num(sl.x, -300, 300, 50), y: num(sl.y, -300, 300, 0), w: num(sl.w, 1, 600, 40),
    move: pick(sl.move, SLIDE_MOVES, 'in'),
    title: str(sl.title, 60), line: str(sl.line, 120),
  }
}
function normalizeSlides(l, k) {
  const sh = isObj(l.show) ? l.show : {}, c = isObj(l.caption) ? l.caption : {}, e = isObj(l.enter) ? l.enter : {}
  return {
    id: ident(l.id, k, 'l'), kind: 'slides', src: '', name: str(l.name, 60) || 'Slideshow', depth: num(l.depth, -100, 100, 0),
    x: 0, y: 0, w: 100, r: 0, o: num(l.o, 0, 100, 100),
    enter: { type: pick(e.type, ENTRY_TYPES, 'fade'), delay: num(e.delay, 0, 30, 0), dur: num(e.dur, 0.05, 30, 0.8) },
    motion: { keys: [], loop: 4, repeat: 'loop', smooth: true },
    show: { dur: num(sh.dur, 3, 60, 10), fade: num(sh.fade, 0.3, 10, 3) },
    caption: {
      on: c.on !== false, x: num(c.x, 0, 100, CAPTION_DEFAULT.x), y: num(c.y, 0, 100, CAPTION_DEFAULT.y), size: num(c.size, 1, 12, CAPTION_DEFAULT.size),
      font: pick(c.font, FONTS, CAPTION_DEFAULT.font), color: colour(c.color, CAPTION_DEFAULT.color), line: colour(c.line, CAPTION_DEFAULT.line),
      accent: colour(c.accent, CAPTION_DEFAULT.accent), backing: num(c.backing, 0, 100, CAPTION_DEFAULT.backing),
    },
    slides: list(l.slides).map(normalizeSlide).filter(Boolean).slice(0, LIMITS.slides),
  }
}

function normalizeLayer(l, k) {
  if (!isObj(l)) return null
  if (l.kind === 'slides') return normalizeSlides(l, k)
  const src = str(l.src, 600)
  if (!src) return null
  const e = isObj(l.enter) ? l.enter : {}
  const m = isObj(l.motion) ? l.motion : {}
  const keys = list(m.keys).map(normalizeKey).filter(Boolean).sort((a, b) => a.t - b.t).slice(0, LIMITS.keys)
  return {
    id: ident(l.id, k, 'l'), src, name: str(l.name, 60), depth: num(l.depth, -100, 100, 0),
    x: num(l.x, -300, 300, 0), y: num(l.y, -300, 300, 0), w: num(l.w, 1, 600, 100), r: num(l.r, -360, 360, 0), o: num(l.o, 0, 100, 100),
    enter: { type: pick(e.type, ENTRY_TYPES, 'fade'), delay: num(e.delay, 0, 30, 0), dur: num(e.dur, 0.05, 30, 0.8) },
    motion: {
      keys,
      loop: num(m.loop, 0.1, 600, Math.max(4, keys.length ? keys[keys.length - 1].t : 0)),
      repeat: pick(m.repeat, REPEATS, 'loop'),
      smooth: m.smooth !== false,
    },
  }
}

function normalizeButton(b, k) {
  if (!isObj(b)) return null
  const action = pick(b.action, ACTIONS, 'play')
  const out = { id: ident(b.id, k, 'b'), label: str(b.label, LIMITS.label) || ACTION_LABEL[action].replace(/ \(.*\)$/, ''), action }
  if (action === 'link') out.href = /^https?:\/\//i.test(String(b.href || '')) ? str(b.href, 500) : ''
  if (action === 'campaign') out.campaign = str(b.campaign, 80)   // RealmScreen's campaign id: its page in Foundry
  out.size = num(b.size, 30, 400, 100)        // % of the list's text size (PLAY bigger than the rest)
  return out
}

/* ── words on the menu ──────────────────────────────────────────────────────
 * text  the words; with fill next / last, {campaign} {session} {when} are filled in (the Discord look's words)
 * x / y = the box's top-left, % · w = its width, % (lines wrap) · size = % of the menu's height
 * spacing = letter spacing, % of the size · line = line height, % · ink = soaks into the paper under it
 * fill online = the accounts logged into Foundry right now, one per line with their colour; text = the heading over them */
export const TEXT_FILLS = ['none', 'next', 'last', 'online']
function normalizeText(t, k) {
  if (!isObj(t)) return null
  const e = isObj(t.enter) ? t.enter : {}
  return {
    id: ident(t.id, k, 't'), text: String(t.text ?? '').replace(/\r/g, '').slice(0, 400),
    fill: pick(t.fill, TEXT_FILLS, 'none'), deco: pick(t.deco, DECOS, 'none'),
    x: num(t.x, -50, 150, 10), y: num(t.y, -50, 150, 10), w: num(t.w, 2, 200, 40),
    size: num(t.size, 0.5, 30, 5), font: pick(t.font, FONTS, 'garineldo'), color: colour(t.color, '#f2f2f2'),
    align: pick(t.align, ALIGNS, 'left'), spacing: num(t.spacing, -10, 80, 0), line: num(t.line, 70, 250, 120),
    o: num(t.o, 0, 100, 100), ink: t.ink === true, shadow: t.shadow === true,
    enter: { type: pick(e.type, ENTRY_TYPES, 'fade'), delay: num(e.delay, 0, 30, 0), dur: num(e.dur, 0.05, 30, 0.8) },
  }
}

/* ── click areas: invisible boxes over the art (the book opens your character…) ── */
function normalizeSpot(sp, k) {
  if (!isObj(sp)) return null
  const action = pick(sp.action, ACTIONS, 'character')
  const out = { id: ident(sp.id, k, 's'), label: str(sp.label, LIMITS.label), action,
    x: num(sp.x, -50, 150, 40), y: num(sp.y, -50, 150, 40), w: num(sp.w, 1, 200, 20), h: num(sp.h, 1, 200, 20), glow: sp.glow !== false }
  if (action === 'link') out.href = /^https?:\/\//i.test(String(sp.href || '')) ? str(sp.href, 500) : ''
  if (action === 'campaign') out.campaign = str(sp.campaign, 80)
  return out
}

export const BUTTONS_DEFAULT = {
  x: 80, y: 50, align: 'center', size: 4.2, gap: 3.2, font: 'garineldo', color: '#f2f2f2', hover: '#ffffff', shadow: true,
  items: [
    { id: 'b1', label: 'Play', action: 'play' },
    { id: 'b2', label: 'Settings', action: 'settings' },
    { id: 'b3', label: 'Bypass', action: 'bypass' },
  ],
}

function normalizeButtons(b) {
  const s = isObj(b) ? b : BUTTONS_DEFAULT
  return {
    x: num(s.x, 0, 100, 80), y: num(s.y, 0, 100, 50), align: pick(s.align, ALIGNS, 'center'),
    size: num(s.size, 1, 20, 4.2), gap: num(s.gap, 0, 20, 3.2), font: pick(s.font, FONTS, 'garineldo'),
    color: colour(s.color, '#f2f2f2'), hover: colour(s.hover, '#ffffff'), shadow: s.shadow !== false,
    deco: pick(s.deco, DECOS, 'none'), decoAlways: s.decoAlways === true, glow: num(s.glow, 0, 100, 0),
    items: list(s.items).map(normalizeButton).filter(Boolean).slice(0, LIMITS.buttons),
  }
}

export function normalizeMenu(m, k = 0) {
  const raw = isObj(m) ? m : {}
  return {
    id: ident(raw.id, k, 'm'),
    name: str(raw.name, 60) || 'Menu',
    bg: colour(raw.bg, '#0b0c0e'),
    layers: list(raw.layers).map(normalizeLayer).filter(Boolean).slice(0, LIMITS.layers),
    buttons: normalizeButtons(raw.buttons),
    texts: list(raw.texts).map(normalizeText).filter(Boolean).slice(0, LIMITS.texts),
    spots: list(raw.spots).map(normalizeSpot).filter(Boolean).slice(0, LIMITS.spots),
    fx: normalizeFx(raw.fx),
    music: normalizeMusic(raw.music),
    sounds: normalizeSounds(raw.sounds),
    frame: normalizeFrame(raw.frame),
    react: normalizeReact(raw.react),
  }
}

function normalizeTime(t, k, menuIds) {
  if (!isObj(t)) return null
  const menu = str(t.menu, 32)
  if (!menuIds.has(menu)) return null
  const days = [...new Set(list(t.days).map(Number).filter(d => Number.isInteger(d) && d >= 0 && d <= 6))].sort()
  return {
    id: ident(t.id, k, 't'), menu, days,
    start: hhmm(t.start, '18:00'), end: hhmm(t.end, '23:00'),
    every: Math.round(num(t.every, 1, 8, 1)), from: isoDate(t.from),
    // a campaign's game night: the menu stays locked (no Play) until `unlock`, and Play starts that campaign's session
    campaign: str(t.campaign, 64), campaignName: str(t.campaignName, 60),
    lock: t.lock === true, unlock: hhmm(t.unlock, hhmm(t.start, '18:00')),
  }
}

/* ── effects: light cycles, fog, rain ──────────────────────────────────────
 * fx.light  the sun's day and each moon's own cycle, from RealmScreen's planet (the one the World Map
 *           sits on): baked once into cfg.sky when sent (bakeSky in src/renderer/src/lib/menuSky.mjs).
 *           day = real seconds one planet day lasts on the menu · night = darkest the night gets, % ·
 *           moon = how strongly moonlight shows, %
 * fx.fog    amount %, speed %, dir (degrees it drifts toward, 0 = right, 90 = down), size % (cloud size),
 *           patch % (0 = an even haze, 100 = separate clumps), decks (1–3 layers drifting at their own pace),
 *           colour, height (% from the top it starts), edge (how soft that start is, %)
 * fx.rain   amount %, speed %, slant degrees, size % (streak length), width % (streak thickness),
 *           opacity %, colour
 * fx.specks floating specks: kind dust (drifts) · snow (falls) · embers (rise) · fireflies (wander and blink);
 *           amount %, size %, speed %, dir (degrees the wind pushes, 0 = right), opacity %, colour
 * fx.wisps  will-o'-the-wisps: a few soft lights that wander slowly in a band (top–bottom, % of the height),
 *           swell and fade, and come back somewhere else; amount = how many, size %, speed %, opacity %, colour
 * fx.glow   candle glow: soft lights at points (x, y %, r = radius % of width) that flicker; colour,
 *           strength %, flicker % (how much it wavers), speed %
 * area      on every effect: mode all (everywhere) · in (only where painted) · out (everywhere but where
 *           painted), mask = the painting (a PNG data URL, white = painted; stretched over the menu; '' = nothing
 *           painted yet, so 'in' shows it nowhere and 'out' everywhere)
 * cfg.sky   { at (ms, when baked), frac (hour of day then, 0–1), sun: [[r,g,b,a]…] over one day,
 *             moons: [{ name, tint, days (its loop, in planet days), cast: [0–255…] over the loop }] } */

export const AREA_MODES = ['all', 'in', 'out']
export const MASK_W = 320, MASK_H = 180
const AREA = { mode: 'all', mask: '' }
export const FX_DEFAULT = {
  light: { on: false, day: 120, night: 80, moon: 100, area: AREA },
  fog: { on: false, amount: 45, speed: 30, dir: 0, size: 100, patch: 50, decks: 2, color: '#dfe3e8', height: 35, edge: 15, area: AREA },
  rain: { on: false, amount: 50, speed: 60, slant: 12, size: 100, width: 100, opacity: 45, color: '#c9d3e0', area: AREA },
  glow: { on: false, color: '#ffb45a', strength: 60, flicker: 50, speed: 50, points: [] },
  wisps: { on: false, amount: 4, size: 100, speed: 25, opacity: 70, color: '#bfe3ff', top: 45, bottom: 75, area: AREA },
  specks: { on: false, kind: 'dust', amount: 40, size: 100, speed: 30, dir: 0, opacity: 60, color: '#f4f1e8', area: AREA },
}
export const SPECK_KINDS = ['dust', 'snow', 'embers', 'fireflies']

function normalizeArea(a) {
  const x = isObj(a) ? a : {}
  const mask = typeof x.mask === 'string' && x.mask.length < 600_000 && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(x.mask) ? x.mask : ''
  return { mode: pick(x.mode, AREA_MODES, 'all'), mask }
}

function normalizeFx(fx) {
  const f = isObj(fx) ? fx : {}
  const l = isObj(f.light) ? f.light : {}, g = isObj(f.fog) ? f.fog : {}, r = isObj(f.rain) ? f.rain : {}
  return {
    light: { on: l.on === true, day: num(l.day, 5, 86400, 120), night: num(l.night, 0, 100, 80), moon: num(l.moon, 0, 300, 100), area: normalizeArea(l.area) },
    glow: (() => {
      const c = isObj(f.glow) ? f.glow : {}
      return {
        on: c.on === true, color: colour(c.color, '#ffb45a'), strength: num(c.strength, 0, 100, 60), flicker: num(c.flicker, 0, 100, 50), speed: num(c.speed, 0, 100, 50),
        points: list(c.points).filter(isObj).slice(0, LIMITS.glows).map((q, k) => ({ id: ident(q.id, k, 'g'), x: num(q.x, -20, 120, 50), y: num(q.y, -20, 120, 50), r: num(q.r, 1, 100, 10) })),
      }
    })(),
    fog: {
      on: g.on === true, amount: num(g.amount, 0, 100, 45), speed: num(g.speed, 0, 100, 30), dir: num(g.dir, -180, 360, 0),
      size: num(g.size, 20, 400, 100), patch: num(g.patch, 0, 100, 50), decks: Math.round(num(g.decks, 1, 3, 2)),
      color: colour(g.color, '#dfe3e8'), height: num(g.height, 0, 100, 35), edge: num(g.edge, 0, 60, 15), area: normalizeArea(g.area),
    },
    wisps: (() => {
      const p = isObj(f.wisps) ? f.wisps : {}
      return {
        on: p.on === true, amount: Math.round(num(p.amount, 1, 12, 4)), size: num(p.size, 20, 400, 100), speed: num(p.speed, 0, 100, 25),
        opacity: num(p.opacity, 5, 100, 70), color: colour(p.color, '#bfe3ff'), top: num(p.top, 0, 100, 45), bottom: num(p.bottom, 0, 100, 75),
        area: normalizeArea(p.area),
      }
    })(),
    specks: (() => {
      const p = isObj(f.specks) ? f.specks : {}
      return {
        on: p.on === true, kind: pick(p.kind, SPECK_KINDS, 'dust'), amount: num(p.amount, 0, 100, 40), size: num(p.size, 20, 400, 100),
        speed: num(p.speed, 0, 100, 30), dir: num(p.dir, -180, 360, 0), opacity: num(p.opacity, 5, 100, 60), color: colour(p.color, '#f4f1e8'),
        area: normalizeArea(p.area),
      }
    })(),
    rain: {
      on: r.on === true, amount: num(r.amount, 0, 100, 50), speed: num(r.speed, 0, 100, 60), slant: num(r.slant, -45, 45, 12),
      size: num(r.size, 20, 400, 100), width: num(r.width, 25, 600, 100), opacity: num(r.opacity, 5, 100, 45),
      color: colour(r.color, '#c9d3e0'), area: normalizeArea(r.area),
    },
  }
}

const byte = (v) => Math.max(0, Math.min(255, Math.round(Number(v) || 0)))
function normalizeSky(k) {
  if (!isObj(k) || !Array.isArray(k.sun) || k.sun.length < 2) return null
  const sun = k.sun.slice(0, 288).map(c => (Array.isArray(c) ? [byte(c[0]), byte(c[1]), byte(c[2]), num(c[3], 0, 1, 0)] : [0, 0, 0, 0]))
  const moons = list(k.moons).slice(0, 8).filter(isObj).map(m => ({
    name: str(m.name, 40), tint: colour(m.tint, '#e2e8f4'), days: num(m.days, 0.1, 2000, 29.5),
    cast: list(m.cast).slice(0, 6000).map(byte),
  })).filter(m => m.cast.length > 1)
  return { at: Number.isFinite(Number(k.at)) ? Number(k.at) : 0, frac: num(k.frac, 0, 1, 0.5), sun, moons }
}

/** The light at a moment: { sun: [r,g,b,a], moons: [cast 0–1 …] }. t = ms (Date.now()). */
export function skyAt(sky, light, t) {
  const days = ((t - sky.at) / 1000) / Math.max(1, light.day)
  const read = (arr, x) => {                                    // x = 0..1 round the loop, linear between samples
    const n = arr.length, p = (((x % 1) + 1) % 1) * n, i = Math.floor(p) % n, j = (i + 1) % n, w = p - Math.floor(p)
    return [arr[i], arr[j], w]
  }
  const [a, b, w] = read(sky.sun, sky.frac + days)
  const sun = [0, 1, 2, 3].map(k => a[k] + (b[k] - a[k]) * w)
  const moons = sky.moons.map(m => { const [c, d, v] = read(m.cast, days / m.days); return (c + (d - c) * v) / 255 })
  return { sun, moons }
}

/* ── the effects on screen (RealmScreen's page and Foundry draw them with this same code) ──────────── */

const fogTiles = new Map()
/** A seamless fog picture (canvas data URL), cached per colour and patchiness. */
function fogTile(color, patch) {
  const key = color + ':' + patch
  if (fogTiles.has(key)) return fogTiles.get(key)
  const N = 256, cv = document.createElement('canvas'); cv.width = N; cv.height = N
  const ctx = cv.getContext('2d'), img = ctx.createImageData(N, N)
  const rgb = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16))
  let seed = 7
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }
  const octs = [4, 8, 16, 32].map(g => { const a = []; for (let i = 0; i < g * g; i++) a.push(rnd()); return { g, a } })
  const sm = (x) => x * x * (3 - 2 * x)
  // patch 0 → an even haze (low cut, wide ramp); 100 → separate clumps (high cut, tight ramp)
  const lo = 0.05 + 0.45 * (patch / 100), span = 0.75 - 0.5 * (patch / 100)
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    let v = 0, amp = 0.55, tot = 0
    for (const { g, a } of octs) {
      const fx = (x / N) * g, fy = (y / N) * g, x0 = Math.floor(fx), y0 = Math.floor(fy), tx = sm(fx - x0), ty = sm(fy - y0)
      const at = (i, j) => a[((j % g + g) % g) * g + ((i % g + g) % g)]
      const top = at(x0, y0) + (at(x0 + 1, y0) - at(x0, y0)) * tx, bot = at(x0, y0 + 1) + (at(x0 + 1, y0 + 1) - at(x0, y0 + 1)) * tx
      v += (top + (bot - top) * ty) * amp; tot += amp; amp *= 0.5
    }
    v /= tot
    const o = (y * N + x) * 4
    img.data[o] = rgb[0]; img.data[o + 1] = rgb[1]; img.data[o + 2] = rgb[2]
    img.data[o + 3] = Math.round(255 * Math.max(0, Math.min(1, (v - lo) / span)))
  }
  ctx.putImageData(img, 0, 0)
  const url = cv.toDataURL('image/png')
  fogTiles.set(key, url)
  return url
}

const fill = (el, z) => { el.style.cssText = `position:absolute;inset:0;pointer-events:none;z-index:${z}`; return el }

/** Is any of the effect shown at all? ('Where I paint' with nothing painted = nowhere.) */
const anywhere = (area) => !(area && area.mode === 'in' && !area.mask)

/** Limit an element to an effect's area (and, for fog, to below where it starts). */
function applyArea(el, area, grad = null) {
  const m = area && area.mode !== 'all' && area.mask ? `url("${area.mask}")` : null
  let img = null, comp = null, wk = null
  if (m && area.mode === 'in') { img = grad ? [m, grad] : [m]; comp = 'intersect'; wk = 'source-in' }
  else if (m && area.mode === 'out') { img = [grad || 'linear-gradient(#000, #000)', m]; comp = 'subtract'; wk = 'source-out' }
  else if (grad) img = [grad]
  if (!img) return
  const v = img.join(', ')
  el.style.maskImage = v; el.style.webkitMaskImage = v
  el.style.maskSize = '100% 100%'; el.style.webkitMaskSize = '100% 100%'
  el.style.maskRepeat = 'no-repeat'; el.style.webkitMaskRepeat = 'no-repeat'
  if (comp) { el.style.maskComposite = comp; el.style.webkitMaskComposite = wk }
}

/**
 * Start a menu's effects inside `stage` (a positioned box the size of the menu). z = the z-index to stack
 * them from (over the layers, under the buttons). { light: false } leaves the light cycle off (editing).
 * → stop()
 */
export function startEffects(stage, menu, sky, z, { light = true } = {}) {
  const fx = menu.fx || FX_DEFAULT
  const els = [], ticks = []
  const add = (el) => { stage.appendChild(el); els.push(el); return el }
  if (fx.fog.on && fx.fog.amount > 0 && anywhere(fx.fog.area)) {
    const g = fx.fog
    const tile = fogTile(g.color, g.patch)
    const grad = g.height > 0 ? `linear-gradient(to bottom, transparent 0%, transparent ${Math.max(0, g.height - g.edge)}%, #000 ${Math.min(100, g.height + g.edge)}%, #000 100%)` : null
    const rad = g.dir * Math.PI / 180, dx = Math.cos(rad), dy = Math.sin(rad)
    // each deck a different size and pace, so the fog churns as it drifts
    const DECKS = [[1, 0.6, 1], [0.6, 1, 0.75], [1.6, 0.4, 0.6]].slice(0, g.decks)
    const decks = DECKS.map(([size, sp, op]) => {
      const el = add(fill(document.createElement('div'), z))
      el.style.backgroundImage = `url("${tile}")`
      el.style.opacity = String((g.amount / 100) * op)
      applyArea(el, g.area, grad)
      return { el, size, sp }
    })
    ticks.push((t, w) => {
      for (const d of decks) {
        const px = w * 0.9 * d.size * (g.size / 100), py = px * 0.55
        const go = (t / 1000) * (g.speed / 100) * (w / 10) * d.sp
        d.el.style.backgroundSize = `${px}px ${py}px`
        d.el.style.backgroundPosition = `${(go * dx) % px}px ${(go * dy) % py}px`
      }
    })
  }
  if (fx.rain.on && fx.rain.amount > 0 && anywhere(fx.rain.area)) {
    const r = fx.rain
    const cv = add(fill(document.createElement('canvas'), z + 1))
    applyArea(cv, r.area)
    const ctx = cv.getContext('2d')
    const n = Math.round(30 + r.amount * 4)
    const drops = Array.from({ length: n }, () => ({ x: Math.random(), y: Math.random(), l: 0.6 + Math.random() * 0.8, v: 0.7 + Math.random() * 0.6 }))
    const slant = Math.tan(r.slant * Math.PI / 180)
    let last = 0
    ticks.push((t, w, h) => {
      if (cv.width !== Math.round(w) || cv.height !== Math.round(h)) { cv.width = Math.round(w); cv.height = Math.round(h) }
      const dt = last ? Math.min(0.05, (t - last) / 1000) : 0; last = t
      const fall = (0.4 + 1.6 * r.speed / 100) * dt
      ctx.clearRect(0, 0, w, h)
      ctx.strokeStyle = r.color; ctx.lineWidth = Math.max(0.5, (w / 1400) * (r.width / 100)); ctx.lineCap = 'round'
      ctx.globalAlpha = r.opacity / 100; ctx.beginPath()
      for (const d of drops) {
        d.y += fall * d.v; d.x += fall * d.v * slant * (h / w)
        if (d.y > 1.05) { d.y = -0.05; d.x = Math.random() * 1.2 - 0.1 }
        const len = h * 0.035 * d.l * (r.size / 100), x = d.x * w, y = d.y * h
        ctx.moveTo(x, y); ctx.lineTo(x - slant * len, y - len)
      }
      ctx.stroke()
    })
  }
  const sp = fx.specks
  if (sp && sp.on && sp.amount > 0 && anywhere(sp.area)) {
    // soft dots that drift on the wind: dust hangs, snow falls, embers rise, fireflies wander and blink
    const cv = add(fill(document.createElement('canvas'), z + 1))
    applyArea(cv, sp.area)
    const ctx = cv.getContext('2d')
    const n = Math.round(6 + sp.amount * (sp.kind === 'fireflies' ? 0.6 : 1.6))
    const fall = { dust: 0.02, snow: 0.35, embers: -0.3, fireflies: 0 }[sp.kind]
    const rad = sp.dir * Math.PI / 180, wx = Math.cos(rad), wy = Math.sin(rad)
    const dots = Array.from({ length: n }, () => ({ x: Math.random(), y: Math.random(), r: 0.5 + Math.random(), v: 0.5 + Math.random(), ph: Math.random() * 6.283, d: 0.3 + Math.random() * 0.7 }))
    let last = 0
    ticks.push((t, w, h) => {
      if (cv.width !== Math.round(w) || cv.height !== Math.round(h)) { cv.width = Math.round(w); cv.height = Math.round(h) }
      const dt = last ? Math.min(0.05, (t - last) / 1000) : 0; last = t
      const go = (0.02 + 0.25 * sp.speed / 100) * dt, sec = t / 1000
      ctx.clearRect(0, 0, w, h)
      const base = Math.max(0.6, w / 900) * (sp.size / 100)
      for (const d of dots) {
        const wob = Math.sin(sec * 0.7 * d.v + d.ph)
        d.x += go * d.v * (wx * 0.6 + wob * 0.25)
        d.y += go * d.v * (wy * 0.6 + fall * 3 + Math.cos(sec * 0.5 * d.v + d.ph) * 0.15)
        if (d.x > 1.03) d.x = -0.03; else if (d.x < -0.03) d.x = 1.03
        if (d.y > 1.03) { d.y = -0.03; d.x = Math.random() } else if (d.y < -0.03) { d.y = 1.03; d.x = Math.random() }
        let a = (sp.opacity / 100) * d.d
        if (sp.kind === 'fireflies') a *= Math.max(0, Math.sin(sec * 0.9 * d.v + d.ph)) ** 2
        else if (sp.kind === 'embers') a *= 0.6 + 0.4 * Math.sin(sec * 4 * d.v + d.ph)
        if (a <= 0.01) continue
        const rr = base * d.r * (sp.kind === 'snow' ? 1.6 : sp.kind === 'fireflies' ? 1.4 : 1) * (0.6 + d.d * 0.6)
        const x = d.x * w, y = d.y * h
        const g = ctx.createRadialGradient(x, y, 0, x, y, rr * 3)
        g.addColorStop(0, sp.color); g.addColorStop(0.3, sp.color); g.addColorStop(1, sp.color + '00')
        ctx.globalAlpha = a; ctx.fillStyle = g
        ctx.beginPath(); ctx.arc(x, y, rr * 3, 0, 6.2832); ctx.fill()
      }
      ctx.globalAlpha = 1
    })
  }
  const wi = fx.wisps
  if (wi && wi.on && anywhere(wi.area)) {
    // will-o'-the-wisps: each lives a while — fades up, wanders, swells and dims, fades out — then comes back elsewhere
    const cv = add(fill(document.createElement('canvas'), z + 1))
    applyArea(cv, wi.area)
    const ctx = cv.getContext('2d')
    const lo = Math.min(wi.top, wi.bottom) / 100, hi = Math.max(wi.top, wi.bottom) / 100
    const born = (w, t, first) => Object.assign(w, { x: 0.05 + Math.random() * 0.9, y: lo + Math.random() * (hi - lo), t0: t - (first ? Math.random() * 12000 : 0), life: 9000 + Math.random() * 9000, ph: Math.random() * 6.283, v: 0.6 + Math.random() * 0.8, r: 0.7 + Math.random() * 0.6 })
    const now0 = Date.now()
    const ws = Array.from({ length: wi.amount }, () => born({}, now0, true))
    let last = 0
    ticks.push((t, w, h) => {
      if (cv.width !== Math.round(w) || cv.height !== Math.round(h)) { cv.width = Math.round(w); cv.height = Math.round(h) }
      const dt = last ? Math.min(0.05, (t - last) / 1000) : 0; last = t
      ctx.clearRect(0, 0, w, h)
      ctx.globalCompositeOperation = 'lighter'
      const sec = t / 1000, go = (0.004 + 0.03 * wi.speed / 100) * dt
      for (const q of ws) {
        const age = (t - q.t0) / q.life
        if (age >= 1) { born(q, t, false); continue }
        q.x += go * q.v * Math.sin(sec * 0.23 * q.v + q.ph)
        q.y += go * q.v * 0.5 * Math.cos(sec * 0.31 * q.v + q.ph * 1.3)
        q.y = Math.max(lo, Math.min(hi, q.y))
        const life = Math.sin(Math.PI * age) ** 1.5                                // fade up, hold, fade out
        const pulse = 0.65 + 0.35 * Math.sin(sec * 1.3 * q.v + q.ph)
        const a = (wi.opacity / 100) * life * pulse
        if (a <= 0.01) continue
        const R = Math.max(2, w / 260) * (wi.size / 100) * q.r * (0.85 + 0.15 * pulse)
        const x = q.x * w, y = q.y * h
        const g = ctx.createRadialGradient(x, y, 0, x, y, R * 7)
        g.addColorStop(0, '#ffffff'); g.addColorStop(0.08, wi.color); g.addColorStop(0.3, wi.color + '55'); g.addColorStop(1, wi.color + '00')
        ctx.globalAlpha = a; ctx.fillStyle = g
        ctx.beginPath(); ctx.arc(x, y, R * 7, 0, 6.2832); ctx.fill()
      }
      ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over'
    })
  }
  if (light && fx.light.on && sky && anywhere(fx.light.area)) {
    const sunEl = add(fill(document.createElement('div'), z + 2))
    applyArea(sunEl, fx.light.area)
    const moonEls = sky.moons.map(m => {
      const el = add(fill(document.createElement('div'), z + 3)); el.style.background = m.tint; el.style.mixBlendMode = 'soft-light'
      applyArea(el, fx.light.area)
      return el
    })
    ticks.push((t) => {
      const s = skyAt(sky, fx.light, t)
      const dark = s.sun[3] / 0.98 * (fx.light.night / 100)
      sunEl.style.background = `rgb(${s.sun[0] | 0},${s.sun[1] | 0},${s.sun[2] | 0})`
      sunEl.style.opacity = String(dark)
      const nightness = Math.max(0, Math.min(1, (s.sun[3] - 0.2) / 0.5))
      s.moons.forEach((c, i) => { moonEls[i].style.opacity = String(Math.min(0.85, c * nightness * 0.6 * (fx.light.moon / 100))) })
    })
  }
  const gl = fx.glow
  if (gl && gl.on && gl.points.length && gl.strength > 0) {
    // candle glow: a warm light at each point, wavering — every point on its own beat, over the night wash
    const pts = gl.points.map((q, i) => {
      const el = add(fill(document.createElement('div'), z + 4))
      el.style.inset = 'auto'
      el.style.left = `${q.x - q.r}%`; el.style.top = `calc(${q.y}% - ${q.r}cqw)`      // r is % of the width, so the circle stays round
      el.style.width = `${q.r * 2}cqw`; el.style.height = `${q.r * 2}cqw`
      el.style.borderRadius = '50%'
      el.style.background = `radial-gradient(circle, ${gl.color} 0%, ${gl.color}88 22%, ${gl.color}00 70%)`
      el.style.mixBlendMode = 'screen'
      return { el, ph: i * 2.399 + 1 }
    })
    ticks.push((t) => {
      const s = t / 1000 * (0.4 + 2.6 * gl.speed / 100)
      for (const p of pts) {
        const n = 0.5 * Math.sin(s * 3.1 + p.ph) + 0.3 * Math.sin(s * 7.3 + p.ph * 1.7) + 0.2 * Math.sin(s * 13.7 + p.ph * 0.6)   // −1..1
        const k = 1 - (gl.flicker / 100) * 0.45 * (1 - n)
        p.el.style.opacity = String(Math.max(0, (gl.strength / 100) * k))
        p.el.style.transform = `scale(${1 + (gl.flicker / 100) * 0.06 * n})`
      }
    })
  }
  if (!ticks.length) return () => {}
  let raf = 0, alive = true
  const loop = (t) => {
    if (!alive) return
    const w = stage.clientWidth || 1, h = stage.clientHeight || 1
    for (const f of ticks) f(Date.now(), w, h, t)
    raf = requestAnimationFrame(loop)
  }
  raf = requestAnimationFrame(loop)
  return () => { alive = false; cancelAnimationFrame(raf); els.forEach(el => el.remove()) }
}

/* ── the live note: next session / last time ───────────────────────────────
 * cfg.live = { games: [{ campaign, weekday 0–6, time "HH:MM", number, from }] — every campaign with a weekly
 *              schedule; number = the session the start at/after `from` (ms) will be, and it counts up each week
 *              after — so Foundry keeps it right with RealmScreen closed · last: { campaign, number, at } } */
function normalizeLive(v) {
  if (!isObj(v)) return null
  const games = list(v.games).filter(isObj).slice(0, 12).map(g => ({
    campaign: str(g.campaign, 60), weekday: Math.round(num(g.weekday, 0, 6, 5)), time: hhmm(g.time, '19:00'),
    number: Math.round(num(g.number, 0, 100000, 1)), from: Number.isFinite(Number(g.from)) ? Number(g.from) : 0,
  }))
  const l = isObj(v.last) ? v.last : null
  return { games, last: l ? { campaign: str(l.campaign, 60), number: Math.round(num(l.number, 0, 100000, 0)), at: Number(l.at) || 0 } : null }
}

/** The ms offset of a time zone from UTC at a moment (positive east). */
function tzOffset(ms, tz) {
  try {
    const f = new Intl.DateTimeFormat('en-US', { timeZone: tz || undefined, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23' })
    const p = Object.fromEntries(f.formatToParts(new Date(ms)).map(x => [x.type, x.value]))
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second) - Math.floor(ms / 1000) * 1000
  } catch { return -new Date(ms).getTimezoneOffset() * 60000 }
}

/** The next start of a weekly game at/after `now` (ms), its weekday + time read in the GM's time zone. */
export function nextWeekly(weekday, time, now, tz) {
  const [hh, mm] = time.split(':').map(Number)
  for (let k = 0; k <= 7; k++) {
    const wc = wallClock(new Date(now + k * 864e5), tz)
    if (wc.dow !== weekday) continue
    const guess = wc.day * 864e5 + (hh * 60 + mm) * 60000           // that wall time, as if it were UTC
    const at = guess - tzOffset(guess, tz)
    const fixed = guess - tzOffset(at, tz)                           // once more, for a clock change in between
    if (fixed >= now) return fixed
  }
  return null
}

/** The soonest scheduled game: { campaign, number, at } or null. */
export function nextGame(live, now, tz) {
  let best = null
  for (const g of (live && live.games) || []) {
    const at = nextWeekly(g.weekday, g.time, now, tz)
    if (at == null) continue
    const weeks = g.from ? Math.max(0, Math.round((at - nextWeekly(g.weekday, g.time, g.from, tz)) / (7 * 864e5))) : 0
    if (!best || at < best.at) best = { campaign: g.campaign, number: g.number + weeks, at }
  }
  return best
}

/** A text's words on the screen: {campaign} {session} {when} filled for next / last; '' when there's nothing to say. */
export function textWords(t, live, now = Date.now(), tz = '', locale = undefined) {
  if (t.fill === 'none' || t.fill === 'online') return t.text
  const g = t.fill === 'next' ? nextGame(live, now, tz) : (live && live.last)
  if (!g) return ''
  const d = new Date(g.at)
  const when = t.fill === 'next'
    ? `${d.toLocaleDateString(locale, { weekday: 'long' })} at ${d.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' })}`
    : d.toLocaleDateString(locale, { weekday: 'long', month: 'long', day: 'numeric' })
  return t.text.replace(/\{campaign\}/g, g.campaign).replace(/\{session\}/g, `Session ${g.number}`).replace(/\{when\}/g, when)
}

/** Words with fill online: the heading and one row per account logged in ({ name, color, gm }). */
export function onlineRows(t, players) {
  const rows = (Array.isArray(players) ? players : []).filter(isObj).map(p => ({ name: str(p.name, 40), color: colour(p.color, '#d8d8d8'), gm: p.gm === true })).filter(p => p.name)
  return { head: t.text.trim(), rows }
}

/** The CSS a text box gets (both RealmScreen's page and Foundry). family = the font's CSS family. */
export function textCss(t, family) {
  return {
    left: `${t.x}%`, top: `${t.y}%`, width: `${t.w}%`, fontFamily: family, fontSize: `${t.size}cqh`, color: t.color,
    textAlign: t.align, letterSpacing: `${t.spacing / 100}em`, lineHeight: String(t.line / 100), opacity: String(t.o / 100),
    mixBlendMode: t.ink ? 'multiply' : 'normal', textShadow: t.shadow ? '0 0 .5em rgba(0,0,0,.55), 0 .06em .12em rgba(0,0,0,.6)' : 'none',
    whiteSpace: 'pre-wrap',
  }
}

/* ── dressing: ornaments, the frame, and how the menu answers the mouse ─────
 * buttons.deco  none · line (grows under the hovered one) · flourish (a scroll under it) · diamond (a mark beside it)
 * buttons.decoAlways  show it on every button (dim), not only the hovered one · buttons.glow  hover glow, %
 * text.deco     none · line · flourish · diamond, under the words
 * layer.depth   −100…100: how far it slides as the mouse moves (+ = nearer, moves more)
 * menu.frame    { style none · double · corners · ornate, color, opacity %, inset (% of height), vignette % }
 * menu.react    { parallax % (layers follow the mouse), lean % (the view leans toward the hovered button),
 *                 light % (a soft light where you hover), leave none · fade · zoom · fog (after PLAY), leaveDur s } */
export const DECOS = ['none', 'line', 'flourish', 'diamond']
export const FRAMES = ['none', 'double', 'corners', 'ornate']
export const LEAVES = ['none', 'fade', 'zoom', 'fog']
export const FRAME_DEFAULT = { style: 'none', color: '#d9ceb6', opacity: 70, inset: 2.5, vignette: 0 }
export const REACT_DEFAULT = { parallax: 0, lean: 0, light: 0, leave: 'fade', leaveDur: 1.2 }
function normalizeFrame(f) {
  const x = isObj(f) ? f : {}
  return { style: pick(x.style, FRAMES, 'none'), color: colour(x.color, '#d9ceb6'), opacity: num(x.opacity, 0, 100, 70), inset: num(x.inset, 0, 15, 2.5), vignette: num(x.vignette, 0, 100, 0) }
}
function normalizeReact(r) {
  const x = isObj(r) ? r : {}
  return { parallax: num(x.parallax, 0, 100, 0), lean: num(x.lean, 0, 100, 0), light: num(x.light, 0, 100, 0), leave: pick(x.leave, LEAVES, 'fade'), leaveDur: num(x.leaveDur, 0.2, 6, 1.2) }
}

const ORN = {
  line: (c) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 12" preserveAspectRatio="none"><defs><linearGradient id="g"><stop offset="0" stop-color="${c}" stop-opacity="0"/><stop offset=".5" stop-color="${c}"/><stop offset="1" stop-color="${c}" stop-opacity="0"/></linearGradient></defs><rect x="0" y="5.4" width="200" height="1.2" fill="url(#g)"/></svg>`,
  flourish: (c) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 24"><g fill="none" stroke="${c}" stroke-width="1.3" stroke-linecap="round"><path id="h" d="M91 12 C76 12 66 6 52 7 C40 8 37 18 45 19 C51 20 52 13 47 13 M52 7 C38 4 22 11 4 12"/><use href="#h" transform="translate(200 0) scale(-1 1)"/></g><path d="M100 6 L106 12 L100 18 L94 12 Z" fill="${c}"/><circle cx="86" cy="12" r="1.6" fill="${c}"/><circle cx="114" cy="12" r="1.6" fill="${c}"/></svg>`,
  diamond: (c) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M12 3 L19 12 L12 21 L5 12 Z" fill="none" stroke="${c}" stroke-width="1.4"/><path d="M12 9 L15 12 L12 15 L9 12 Z" fill="${c}"/></svg>`,
  corner: (c) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><g fill="none" stroke="${c}" stroke-linecap="round"><path d="M3 78 V3 H78" stroke-width="1.6"/><path d="M11 50 V11 H50" stroke-width=".9"/><path d="M3 3 C20 3 30 12 27 23 C25 31 15 31 15 24 C15 19 21 18 22 22" stroke-width="1.4"/><path d="M50 11 C60 11 64 6 70 6 M11 50 C11 60 6 64 6 70" stroke-width=".9"/></g><path d="M36 33 L40 37 L36 41 L32 37 Z" fill="${c}"/></svg>`,
}
/** An ornament as a CSS url() (an SVG drawn in that colour). */
export const ornamentUrl = (kind, color) => (ORN[kind] ? `url("data:image/svg+xml,${encodeURIComponent(ORN[kind](color))}")` : 'none')

/** Where a button's ornament sits (style for one absolutely placed span inside the button). side: 'a' | 'b' for diamonds. */
export function buttonDecoStyle(b, side = 'a') {
  const bg = { backgroundImage: ornamentUrl(b.deco, b.hover), backgroundRepeat: 'no-repeat', backgroundSize: '100% 100%', position: 'absolute', pointerEvents: 'none' }
  if (b.deco === 'line') return { ...bg, left: '-0.4em', right: '-0.4em', bottom: '-0.28em', height: '0.32em' }
  if (b.deco === 'flourish') {
    const h = b.align === 'left' ? { left: '0' } : b.align === 'right' ? { right: '0' } : { left: '50%', marginLeft: '-2.2em' }
    return { ...bg, ...h, bottom: '-0.62em', width: '4.4em', height: '0.53em' }
  }
  if (b.deco === 'diamond') {
    const at = (b.align === 'right' || (b.align === 'center' && side === 'b')) ? { right: '-0.95em' } : { left: '-0.95em' }
    return { ...bg, ...at, top: '50%', marginTop: '-0.3em', width: '0.6em', height: '0.6em' }
  }
  return null
}
/** How many ornament spans a button gets (diamonds sit on both sides of a centred list). */
export const buttonDecoSides = (b) => (b.deco === 'none' ? [] : b.deco === 'diamond' && b.align === 'center' ? ['a', 'b'] : ['a'])

/** The ornament under a piece of words. */
export function textDecoStyle(t) {
  if (!t.deco || t.deco === 'none') return null
  const w = t.deco === 'diamond' ? 0.55 : t.deco === 'line' ? 6 : 4.4, h = t.deco === 'diamond' ? 0.55 : t.deco === 'line' ? 0.25 : 0.53
  const m = t.align === 'left' ? '0.1em 0 0 0' : t.align === 'right' ? '0.1em 0 0 auto' : '0.1em auto 0'
  return { display: 'block', width: `${w}em`, height: `${h}em`, margin: m, backgroundImage: ornamentUrl(t.deco, t.color), backgroundRepeat: 'no-repeat', backgroundSize: '100% 100%' }
}

/** Draw the frame + vignette into `stage` at z. → remove() */
export function startFrame(stage, menu, z) {
  const f = menu.frame || FRAME_DEFAULT
  const els = []
  const add = (el) => { stage.appendChild(el); els.push(el); return el }
  if (f.vignette > 0) {
    const v = add(fill(document.createElement('div'), z))
    v.style.background = `radial-gradient(ellipse at 50% 50%, transparent 45%, rgba(0,0,0,${(f.vignette / 100) * 0.85}) 100%)`
  }
  if (f.style !== 'none') {
    const box = add(fill(document.createElement('div'), z + 1))
    box.style.opacity = String(f.opacity / 100)
    const i = f.inset
    const line = (pad, w) => {
      const el = document.createElement('div')
      el.style.cssText = `position:absolute;inset:${pad}cqh;border:${w}px solid ${f.color};pointer-events:none`
      box.appendChild(el)
    }
    if (f.style === 'double' || f.style === 'ornate') { line(i, 1); line(i + 0.9, 1) }
    if (f.style === 'corners' || f.style === 'ornate') {
      const s = f.style === 'ornate' ? 11 : 9
      ;[['left', 'top', 1, 1], ['right', 'top', -1, 1], ['left', 'bottom', 1, -1], ['right', 'bottom', -1, -1]].forEach(([hx, vy, sx, sy]) => {
        const el = document.createElement('div')
        el.style.cssText = `position:absolute;${hx}:${i - 0.6}cqh;${vy}:${i - 0.6}cqh;width:${s}cqh;height:${s}cqh;pointer-events:none;background:${ornamentUrl('corner', f.color)} no-repeat center/100% 100%;transform:scale(${sx},${sy})`
        box.appendChild(el)
      })
    }
    if (f.style === 'ornate') {
      ;['top', 'bottom'].forEach((vy) => {
        const el = document.createElement('div')
        el.style.cssText = `position:absolute;left:50%;${vy}:${i - 1.4}cqh;width:26cqh;height:3.2cqh;margin-left:-13cqh;pointer-events:none;background:${ornamentUrl('flourish', f.color)} no-repeat center/100% 100%${vy === 'bottom' ? ';transform:scaleY(-1)' : ''}`
        box.appendChild(el)
      })
    }
  }
  return () => els.forEach(el => el.remove())
}

/**
 * The menu answering the mouse: layers slide by depth (parallax), the view leans toward the hovered button,
 * a soft light follows the hover. layers = [{ el, depth }], buttons = [el…]; light drawn at z. → stop()
 */
export function startReact(stage, menu, { layers = [], buttons = [], z = 0 } = {}) {
  const r = menu.react || REACT_DEFAULT
  if (!(r.parallax > 0 || r.lean > 0 || r.light > 0)) return () => {}
  if (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches) return () => {}
  let mx = 0, my = 0, tx = 0, ty = 0, cx = 0, cy = 0, lean = 0, leanTo = 0, hx = 0.5, hy = 0.5, glow = 0, glowTo = 0
  const lightEl = r.light > 0 ? fill(document.createElement('div'), z) : null
  if (lightEl) { lightEl.style.mixBlendMode = 'screen'; lightEl.style.opacity = '0'; stage.appendChild(lightEl) }
  const onMove = (e) => {
    const b = stage.getBoundingClientRect()
    if (!b.width) return
    mx = Math.max(-1, Math.min(1, ((e.clientX - b.left) / b.width) * 2 - 1))
    my = Math.max(-1, Math.min(1, ((e.clientY - b.top) / b.height) * 2 - 1))
  }
  const offs = buttons.map((el) => {
    const enter = () => {
      const b = stage.getBoundingClientRect(), q = el.getBoundingClientRect()
      if (!b.width) return
      hx = (q.left + q.width / 2 - b.left) / b.width; hy = (q.top + q.height / 2 - b.top) / b.height
      leanTo = 1; glowTo = 1
    }
    const leave = () => { leanTo = 0; glowTo = 0 }
    el.addEventListener('pointerenter', enter); el.addEventListener('pointerleave', leave)
    el.addEventListener('focus', enter); el.addEventListener('blur', leave)
    return () => { el.removeEventListener('pointerenter', enter); el.removeEventListener('pointerleave', leave); el.removeEventListener('focus', enter); el.removeEventListener('blur', leave) }
  })
  window.addEventListener('pointermove', onMove)
  for (const { el } of layers) el.style.willChange = 'translate, scale'   // moved on the GPU, not re-drawn every frame
  let raf = 0, alive = true, last = 0
  const loop = (t) => {
    if (!alive) return
    const dt = last ? Math.min(0.1, (t - last) / 1000) : 0.016; last = t
    const k = 1 - Math.exp(-dt * 3), kl = 1 - Math.exp(-dt * 1.6)
    tx += (mx - tx) * k; ty += (my - ty) * k
    lean += (leanTo - lean) * kl; glow += (glowTo - glow) * (1 - Math.exp(-dt * 4))
    cx += ((hx - 0.5) * lean - cx) * kl; cy += ((hy - 0.5) * lean - cy) * kl
    const w = stage.clientWidth || 1, h = stage.clientHeight || 1
    const P = (r.parallax / 100) * 0.03, L = r.lean / 100
    for (const { el, depth } of layers) {
      const d = (depth || 0) / 100
      const px = -tx * w * P * d + cx * w * L * 0.05 * (0.5 + Math.max(0, d) * 0.5), py = -ty * h * P * d + cy * h * L * 0.05 * (0.5 + Math.max(0, d) * 0.5)
      el.style.translate = `${px.toFixed(2)}px ${py.toFixed(2)}px`
      el.style.scale = String(1 + lean * L * 0.035)
    }
    if (lightEl) {
      lightEl.style.background = `radial-gradient(circle at ${(hx * 100).toFixed(1)}% ${(hy * 100).toFixed(1)}%, ${(menu.buttons && menu.buttons.hover) || '#ffffff'}55 0%, transparent 32%)`
      lightEl.style.opacity = String(glow * (r.light / 100))
    }
    raf = requestAnimationFrame(loop)
  }
  raf = requestAnimationFrame(loop)
  return () => {
    alive = false; cancelAnimationFrame(raf)
    window.removeEventListener('pointermove', onMove); offs.forEach(f => f())
    lightEl?.remove()
    for (const { el } of layers) { el.style.translate = ''; el.style.scale = ''; el.style.willChange = '' }
  }
}

/** The way out after PLAY: animate `root` (the whole menu) away. → a Promise that settles when it's gone. */
export function leaveMenu(root, stage, menu) {
  const r = menu.react || REACT_DEFAULT
  const ms = r.leaveDur * 1000
  if (r.leave === 'none' || typeof root.animate !== 'function' || (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches)) return Promise.resolve()
  root.style.pointerEvents = 'none'
  const done = (a) => new Promise(res => { a.onfinish = res; a.oncancel = res })
  if (r.leave === 'zoom') {
    stage.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.18)' }], { duration: ms, easing: 'cubic-bezier(.5,0,.8,.4)', fill: 'forwards' })
    return done(root.animate([{ opacity: 1 }, { opacity: 1, offset: 0.35 }, { opacity: 0 }], { duration: ms, easing: 'ease-in', fill: 'forwards' }))
  }
  if (r.leave === 'fog') {
    const fogC = (menu.fx && menu.fx.fog && menu.fx.fog.color) || '#d4d9e0'
    const veil = fill(document.createElement('div'), 9999)
    veil.style.background = `${fogC} url("${fogTile(fogC, 60)}") center/60% 60%`
    stage.appendChild(veil)
    veil.animate([{ opacity: 0 }, { opacity: 1 }], { duration: ms * 0.55, easing: 'ease-in', fill: 'forwards' })
    return done(root.animate([{ opacity: 1 }, { opacity: 1, offset: 0.55 }, { opacity: 0 }], { duration: ms, easing: 'ease-out', fill: 'forwards' }))
  }
  return done(root.animate([{ opacity: 1 }, { opacity: 0 }], { duration: ms, easing: 'ease-in-out', fill: 'forwards' }))
}

/* ── button sounds: a hover and a click sound per menu ──────────────────────
 * menu.sounds = { hover, click, volume % } · hover / click: '' (none) or an audio file ref like the music
 * (uploaded to Foundry on send). Foundry scales them by each player's own Interface volume. */
const soundRef = (v) => { const s = str(v, 600); return s && isAudio(s) ? s : '' }
function normalizeSounds(x) {
  const o = isObj(x) ? x : {}
  return { hover: soundRef(o.hover), click: soundRef(o.click), volume: num(o.volume, 0, 100, 60) }
}

/**
 * Hover and click sounds on the menu's buttons (and click areas). urlOf(ref) → a playable URL for a file ref
 * (Foundry: already its path). volume() → 0–1 the player's own volume (default 1). → stop()
 */
export function startSounds(menu, els, { urlOf = (r) => r, volume = () => 1 } = {}) {
  const s = menu.sounds
  if (!s || (!s.hover && !s.click) || !els.length) return () => {}
  const cache = new Map()
  const play = (ref) => {
    if (!ref) return
    const v = (s.volume / 100) * Math.max(0, Math.min(1, volume()))
    if (v <= 0) return
    let a = cache.get(ref)
    if (!a) { const u = urlOf(ref); if (!u) return; a = new Audio(u); a.preload = 'auto'; cache.set(ref, a) }
    try { const n = a.cloneNode(); n.volume = v; n.play().catch(() => {}) } catch { /* */ }
  }
  const offs = els.map((el) => {
    const enter = () => play(s.hover), click = () => play(s.click)
    el.addEventListener('pointerenter', enter); el.addEventListener('click', click)
    return () => { el.removeEventListener('pointerenter', enter); el.removeEventListener('click', click) }
  })
  return () => offs.forEach(f => f())
}

export const MENUS_DEFAULT = { on: false, main: 'm1', tz: '', bar: { idle: 10, fade: 2 }, menus: [], times: [] }

/** Whatever is saved, as a known shape. */
export function normalizeMenus(raw) {
  const r = isObj(raw) ? raw : {}
  const seen = new Set()
  const menus = list(r.menus).map(normalizeMenu).filter(m => !seen.has(m.id) && seen.add(m.id)).slice(0, LIMITS.menus)
  const ids = new Set(menus.map(m => m.id))
  const bar = isObj(r.bar) ? r.bar : {}
  return {
    on: r.on === true,
    main: ids.has(r.main) ? r.main : (menus[0] ? menus[0].id : ''),
    tz: str(r.tz, 64),
    bar: { idle: num(bar.idle, 0, 100, 10), fade: num(bar.fade, 0, 10, 2) },
    menus,
    times: list(r.times).map((t, k) => normalizeTime(t, k, ids)).filter(Boolean).slice(0, LIMITS.times),
    sky: normalizeSky(r.sky),
    live: normalizeLive(r.live),
    // The Foundry actors linked to a RealmScreen character (filled in when RealmScreen sends): My characters
    // shows only these. null = not known (an older RealmScreen) → every owned actor.
    linked: Array.isArray(r.linked) ? [...new Set(r.linked.map(x => str(x, 64)).filter(Boolean))].slice(0, 2000) : null,
  }
}

/** Every file the menus use, for the uploader. */
export function menuFiles(raw) {
  return [...new Set(normalizeMenus(raw).menus.flatMap(m => [...layerFiles(m), m.music.src, m.sounds.hover, m.sounds.click].filter(Boolean)))]
}

/** The picture / video files of one menu's layers (a slideshow's pictures included). */
export function layerFiles(menu) {
  return menu.layers.flatMap(l => (l.kind === 'slides' ? l.slides.map(x => x.src) : [l.src])).filter(Boolean)
}

/** The fonts the menus' buttons use (not Foundry's own). */
export function menuFonts(raw) {
  return [...new Set(normalizeMenus(raw).menus.flatMap(m => [m.buttons.font, ...m.layers.filter(l => l.kind === 'slides').map(l => l.caption.font)]).filter(f => f !== 'foundry'))]
}

/* ── when ───────────────────────────────────────────────────────────────── */

const toMin = (s) => { const [h, m] = s.split(':').map(Number); return h * 60 + m }
const dayNum = (y, mo, d) => Math.round(Date.UTC(y, mo - 1, d) / 864e5)
const dowOf = (n) => ((n % 7) + 11) % 7   // day 0 (1970-01-01) was a Thursday

/** The wall clock in a time zone: { day (days since 1970-01-01), dow (0 = Sunday), min (minutes into the day) }. */
export function wallClock(date, tz) {
  let parts = null
  try {
    const f = new Intl.DateTimeFormat('en-US', { timeZone: tz || undefined, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' })
    parts = Object.fromEntries(f.formatToParts(date).map(p => [p.type, p.value]))
  } catch { parts = null }
  const y = parts ? +parts.year : date.getFullYear(), mo = parts ? +parts.month : date.getMonth() + 1, d = parts ? +parts.day : date.getDate()
  const h = parts ? +parts.hour % 24 : date.getHours(), mi = parts ? +parts.minute : date.getMinutes()
  const day = dayNum(y, mo, d)
  return { day, dow: dowOf(day), min: h * 60 + mi }
}

function weekOn(t, startDay) {
  if (t.every <= 1 || !t.from) return true
  const [y, mo, d] = t.from.split('-').map(Number)
  const f = dayNum(y, mo, d)
  const weeks = Math.floor((startDay - (f - dowOf(f))) / 7)
  return weeks >= 0 && weeks % t.every === 0
}

/** Is this time window running at this wall clock? */
export function timeActive(t, wc) {
  const s = toMin(t.start), e = toMin(t.end)
  if (s === e) return false
  if (s < e) return t.days.includes(wc.dow) && wc.min >= s && wc.min < e && weekOn(t, wc.day)
  // past midnight: tonight's start, or the tail of last night's
  if (t.days.includes(wc.dow) && wc.min >= s && weekOn(t, wc.day)) return true
  const prev = (wc.dow + 6) % 7
  return t.days.includes(prev) && wc.min < e && weekOn(t, wc.day - 1)
}

/** The menu showing at `date`: the first time window running, else the everyday menu. → menu or null. */
export function menuAt(raw, date = new Date()) {
  const cfg = normalizeMenus(raw)
  if (!cfg.menus.length) return null
  const wc = wallClock(date, cfg.tz)
  const t = cfg.times.find(x => timeActive(x, wc))
  const id = t ? t.menu : cfg.main
  return cfg.menus.find(m => m.id === id) || cfg.menus[0]
}

/**
 * Is the menu showing now locked? Only a time window with lock on is. → null (no lock) or
 * { key (this night's window — an early unlock is saved against it, so next week locks again), locked,
 *   unlockMin (minutes after midnight), minsLeft, campaign, campaignName, time (the window's id) }
 */
export function lockAt(raw, date = new Date()) {
  const cfg = normalizeMenus(raw)
  const wc = wallClock(date, cfg.tz)
  const t = cfg.times.find(x => timeActive(x, wc))
  if (!t || !t.lock) return null
  const s = toMin(t.start), e = toMin(t.end), u = toMin(t.unlock)
  const startDay = s < e || wc.min >= s ? wc.day : wc.day - 1              // the evening this window opened
  const now = wc.day * 1440 + wc.min
  const at = startDay * 1440 + u + (u < s ? 1440 : 0)                       // an unlock before the start time = after midnight
  const opensAt = Math.floor(date.getTime() / 60000) * 60000 + (at - now) * 60000   // the real moment it opens (ms), any zone
  return { key: `${t.id}:${startDay}`, locked: now < at, unlockMin: u, minsLeft: Math.max(0, at - now), opensAt, campaign: t.campaign, campaignName: t.campaignName, time: t.id }
}

/** When a lock opens, on the VIEWER's own clock: "7:00 PM", or "Sat 2:00 AM" when that's another day for them.
 *  `timeZone` only for tests; leave it out to use this browser's zone. */
export function opensLabel(lk, now = new Date(), { locale, timeZone } = {}) {
  if (!lk?.opensAt) return ''
  const at = new Date(lk.opensAt)
  const day = (d) => d.toLocaleDateString('en-CA', { timeZone })
  const time = at.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit', timeZone })
  return day(at) === day(now) ? time : `${at.toLocaleDateString(locale, { weekday: 'short', timeZone })} ${time}`
}

/** "7:00 PM" for minutes after midnight. */
export function clockLabel(min, locale = undefined) {
  const d = new Date(Date.UTC(2000, 0, 1, Math.floor(min / 60), min % 60))
  return d.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' })
}

/** "Fri 19:00–23:30 · every other week" */
export function timeLabel(t) {
  const days = t.days.length === 7 ? 'Every day' : t.days.length ? t.days.map(d => WEEKDAYS[d]).join(', ') : 'No days'
  const every = t.every === 1 ? 'weekly' : t.every === 2 ? 'every other week' : `every ${t.every} weeks`
  return `${days} ${t.start}–${t.end} · ${every}`
}

/* ── motion (Web Animations) ───────────────────────────────────────────── */

export function poseStyle(k) {
  const p = k || {}
  return {
    transform: `translate(${p.x || 0}cqw, ${p.y || 0}cqh) scale(${(p.s ?? 100) / 100}) rotate(${p.r || 0}deg)`,
    opacity: (p.o ?? 100) / 100,
  }
}

const ENTRY_FROM = {
  fade: { opacity: 0 },
  rise: { opacity: 0, transform: 'translateY(14cqh)' },
  drop: { opacity: 0, transform: 'translateY(-14cqh)' },
  left: { opacity: 0, transform: 'translateX(-24cqw)' },
  right: { opacity: 0, transform: 'translateX(24cqw)' },
  zoom: { opacity: 0, transform: 'scale(.6)' },
}

export function entryFrames(layer) {
  const from = ENTRY_FROM[layer.enter.type]
  return from ? [from, { opacity: 1, transform: 'none' }] : null
}

export function motionFrames(layer) {
  const m = layer.motion
  if (!m || !m.keys.length) return null
  const loop = Math.max(m.loop, m.keys[m.keys.length - 1].t, 0.1)
  const ease = m.smooth ? 'ease-in-out' : 'linear'
  const frames = m.keys.map(k => ({ offset: Math.min(1, k.t / loop), easing: ease, ...poseStyle(k) }))
  if (frames[0].offset > 0) frames.unshift({ offset: 0, easing: ease, ...poseStyle(null) })
  if (frames[frames.length - 1].offset < 1) frames.push({ ...frames[frames.length - 1], offset: 1 })
  return {
    frames,
    timing: {
      duration: loop * 1000,
      iterations: m.repeat === 'once' ? 1 : Infinity,
      direction: m.repeat === 'bounce' ? 'alternate' : 'normal',
      fill: 'both',
      delay: (layer.enter.type === 'none' ? 0 : layer.enter.delay + layer.enter.dur) * 1000,
    },
  }
}

/* ── slideshow drawing (Foundry and the editor both use this) ─────────────── */

/**
 * Keyframes for slide i of n (the loop is n × dur). At each change the old picture fades out first and the new one
 * fades in just behind it (they overlap only a third of the fade, both faint) — never two pictures at full strength.
 */
export function slideKeys(i, n, show, move) {
  const D = show.dur, F = Math.min(show.fade, D / 2), P = n * D, s = i * D, e = s + D
  const [mx, my, ms] = MOVE_POSE[move] || MOVE_POSE.in
  const k = (t, o, f) => ({ t, x: +(mx * f).toFixed(2), y: +(my * f).toFixed(2), s: +(100 + (ms - 100) * f).toFixed(2), r: 0, o })
  if (n === 1) return [k(0, 100, 0), k(D, 100, 1)]
  const outA = e - F, outB = e - 0.35 * F, inA = s - 0.65 * F
  if (i === 0) return [k(0, 100, 0.15), k(outA, 100, 0.85), k(outB, 0, 1), k(P - 0.65 * F, 0, 0), k(P, 100, 0.15)]
  return [k(0, 0, 0), k(inA, 0, 0), k(s, 100, 0.15), k(outA, 100, 0.85), k(outB, 0, 1), k(P, 0, 0)]
}
/** The caption rides with its picture: in once the picture is fully in, out just before the picture starts to go. */
export function captionKeys(i, n, show) {
  const D = show.dur, F = Math.min(show.fade, D / 2), P = n * D, s = i * D, C = Math.min(0.6, F * 0.4), outA = s + D - F
  const k = (t, o) => ({ t, x: 0, y: 0, s: 100, r: 0, o })
  if (n === 1) return [k(0, 100), k(D, 100)]
  if (i === 0) return [k(0, 0), k(C, 100), k(outA - C, 100), k(outA, 0), k(P, 0)]
  return [k(0, 0), k(s, 0), k(s + C, 100), k(outA - C, 100), k(outA, 0), k(P, 0)]
}
function keysToFrames(keys, P) {
  return keys.map(k => ({ offset: Math.min(1, k.t / P), easing: 'ease-in-out', ...poseStyle(k) }))
}

/**
 * Draw a slideshow layer into `host` (a box that fills the 16:9 menu).
 *   urlOf(src) → what the img can load · family → the caption's CSS font-family
 *   still = a slide index to show on its own, unmoving (the editor while editing); null = run the show
 * → stop() that removes it.
 */
export function buildSlides(host, layer, { urlOf = (r) => r, family = 'serif', still = null, delay = 0 } = {}) {
  const n = layer.slides.length, P = n * layer.show.dur, c = layer.caption
  const els = [], anims = []
  const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
  layer.slides.forEach((sl, i) => {
    if (still != null && i !== still) return
    const pic = document.createElement('div')
    pic.className = 'pbm-slide'; pic.dataset.slide = sl.id
    Object.assign(pic.style, { position: 'absolute', left: `${sl.x}%`, top: `${sl.y}%`, width: `${sl.w}%`, transformOrigin: '50% 50%', pointerEvents: 'none' })
    const img = document.createElement('img')
    img.alt = ''; img.decoding = 'async'; img.draggable = false; img.src = urlOf(sl.src)
    Object.assign(img.style, { display: 'block', width: '100%', height: 'auto', userSelect: 'none' })
    pic.appendChild(img); host.appendChild(pic); els.push(pic)
    let cap = null
    if (c.on && (sl.title || sl.line)) {
      cap = document.createElement('div')
      cap.className = 'pbm-caption'
      const sz = c.size
      Object.assign(cap.style, {
        position: 'absolute', left: `${c.x}%`, top: `${c.y}%`, translate: '-50% 0', textAlign: 'center', whiteSpace: 'nowrap', pointerEvents: 'none',
        fontFamily: family, color: c.color, padding: `${sz * 0.35}cqh ${sz * 1.6}cqh ${sz * 0.45}cqh`,
        background: c.backing ? `radial-gradient(closest-side, rgba(8,4,5,${(c.backing / 100) * 0.85}), rgba(8,4,5,${(c.backing / 100) * 0.5}) 60%, transparent)` : 'none',
        textShadow: '0 0 .5em rgba(0,0,0,.95), 0 .06em .14em rgba(0,0,0,.95)',
      })
      if (sl.title) {
        const t = document.createElement('div'); t.textContent = sl.title
        Object.assign(t.style, { fontSize: `${sz}cqh`, lineHeight: '1.1', letterSpacing: '.06em' })
        cap.appendChild(t)
      }
      if (sl.title && sl.line) {
        const r = document.createElement('div')
        Object.assign(r.style, { display: 'flex', alignItems: 'center', justifyContent: 'center', gap: `${sz * 0.25}cqh`, margin: `${sz * 0.14}cqh 0 ${sz * 0.12}cqh` })
        const bar = () => { const e = document.createElement('div'); Object.assign(e.style, { width: `${sz * 2.6}cqh`, height: '1px', background: c.accent, opacity: '.85' }); return e }
        const d = document.createElement('div')
        Object.assign(d.style, { width: `${sz * 0.22}cqh`, height: `${sz * 0.22}cqh`, background: c.accent, transform: 'rotate(45deg)' })
        r.append(bar(), d, bar())
        cap.appendChild(r)
      }
      if (sl.line) {
        const ln = document.createElement('div'); ln.textContent = sl.line
        Object.assign(ln.style, { fontSize: `${sz * 0.5}cqh`, lineHeight: '1.25', letterSpacing: '.05em', color: c.line })
        cap.appendChild(ln)
      }
      host.appendChild(cap); els.push(cap)
    }
    if (still != null || reduced || typeof pic.animate !== 'function' || n < 1) return
    const timing = { duration: P * 1000, iterations: Infinity, fill: 'both', delay }
    anims.push(pic.animate(keysToFrames(slideKeys(i, n, layer.show, sl.move), P), timing))
    if (cap) anims.push(cap.animate(keysToFrames(captionKeys(i, n, layer.show), P), timing))
  })
  // a still slide: show it plainly, fully in
  return () => { anims.forEach(a => { try { a.cancel() } catch { /* gone */ } }); els.forEach(e => e.remove()) }
}
