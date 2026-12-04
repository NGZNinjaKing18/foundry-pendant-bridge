/* global document, requestAnimationFrame, cancelAnimationFrame */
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

export const ACTIONS = ['play', 'settings', 'bypass', 'character', 'calendar', 'link', 'logout']
export const ACTION_LABEL = {
  play: 'Play', settings: 'Settings', bypass: 'Bypass (DM only)', character: 'My character',
  calendar: 'Calendar', link: 'Web link', logout: 'Log out',
}
export const GM_ONLY_ACTIONS = new Set(['bypass'])
export const FONTS = ['garineldo', 'garineldo1', 'garineldo2', 'prida', 'foundry']
export const FONT_LABEL = { garineldo: 'Garineldo', garineldo1: 'Garineldo No. 1', garineldo2: 'Garineldo No. 2', prida: 'Prida 65', foundry: 'Foundry’s own' }
export const ENTRY_TYPES = ['none', 'fade', 'rise', 'drop', 'left', 'right', 'zoom']
export const REPEATS = ['loop', 'bounce', 'once']
export const ALIGNS = ['left', 'center', 'right']
export const LIMITS = { menus: 24, layers: 24, keys: 12, buttons: 10, times: 24, label: 40 }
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

function normalizeKey(k) {
  if (!isObj(k)) return null
  return { t: num(k.t, 0, 600, 0), x: num(k.x, -400, 400, 0), y: num(k.y, -400, 400, 0), s: num(k.s, 1, 1000, 100), r: num(k.r, -3600, 3600, 0), o: num(k.o, 0, 100, 100) }
}

function normalizeLayer(l, k) {
  if (!isObj(l)) return null
  const src = str(l.src, 600)
  if (!src) return null
  const e = isObj(l.enter) ? l.enter : {}
  const m = isObj(l.motion) ? l.motion : {}
  const keys = list(m.keys).map(normalizeKey).filter(Boolean).sort((a, b) => a.t - b.t).slice(0, LIMITS.keys)
  return {
    id: ident(l.id, k, 'l'), src, name: str(l.name, 60),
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
    fx: normalizeFx(raw.fx),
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
  }
}

/* ── effects: light cycles, fog, rain ──────────────────────────────────────
 * fx.light  the sun's day and each moon's own cycle, from RealmScreen's planet (the one the World Map
 *           sits on): baked once into cfg.sky when sent (bakeSky in src/renderer/src/lib/menuSky.mjs).
 *           day = real seconds one planet day lasts on the menu · night = darkest the night gets, % ·
 *           moon = how strongly moonlight shows, %
 * fx.fog    drifting fog: amount %, speed (screen widths a minute ×100), colour, height (% from the top it starts)
 * fx.rain   amount %, speed %, slant degrees, colour
 * cfg.sky   { at (ms, when baked), frac (hour of day then, 0–1), sun: [[r,g,b,a]…] over one day,
 *             moons: [{ name, tint, days (its loop, in planet days), cast: [0–255…] over the loop }] } */

export const FX_DEFAULT = {
  light: { on: false, day: 120, night: 80, moon: 100 },
  fog: { on: false, amount: 45, speed: 30, color: '#dfe3e8', height: 35 },
  rain: { on: false, amount: 50, speed: 60, slant: 12, color: '#c9d3e0' },
}

function normalizeFx(fx) {
  const f = isObj(fx) ? fx : {}
  const l = isObj(f.light) ? f.light : {}, g = isObj(f.fog) ? f.fog : {}, r = isObj(f.rain) ? f.rain : {}
  return {
    light: { on: l.on === true, day: num(l.day, 5, 86400, 120), night: num(l.night, 0, 100, 80), moon: num(l.moon, 0, 300, 100) },
    fog: { on: g.on === true, amount: num(g.amount, 0, 100, 45), speed: num(g.speed, 0, 100, 30), color: colour(g.color, '#dfe3e8'), height: num(g.height, 0, 100, 35) },
    rain: { on: r.on === true, amount: num(r.amount, 0, 100, 50), speed: num(r.speed, 0, 100, 60), slant: num(r.slant, -45, 45, 12), color: colour(r.color, '#c9d3e0') },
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
/** A seamless fog picture (canvas data URL), cached per colour. */
function fogTile(color) {
  if (fogTiles.has(color)) return fogTiles.get(color)
  const N = 256, cv = document.createElement('canvas'); cv.width = N; cv.height = N
  const ctx = cv.getContext('2d'), img = ctx.createImageData(N, N)
  const rgb = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16))
  let seed = 7
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }
  const octs = [4, 8, 16, 32].map(g => { const a = []; for (let i = 0; i < g * g; i++) a.push(rnd()); return { g, a } })
  const sm = (x) => x * x * (3 - 2 * x)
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
    img.data[o + 3] = Math.round(255 * Math.max(0, Math.min(1, (v - 0.35) / 0.4)))
  }
  ctx.putImageData(img, 0, 0)
  const url = cv.toDataURL('image/png')
  fogTiles.set(color, url)
  return url
}

const fill = (el, z) => { el.style.cssText = `position:absolute;inset:0;pointer-events:none;z-index:${z}`; return el }

/**
 * Start a menu's effects inside `stage` (a positioned box the size of the menu). z = the z-index to stack
 * them from (over the layers, under the buttons). { light: false } leaves the light cycle off (editing).
 * → stop()
 */
export function startEffects(stage, menu, sky, z, { light = true } = {}) {
  const fx = menu.fx || FX_DEFAULT
  const els = [], ticks = []
  const add = (el) => { stage.appendChild(el); els.push(el); return el }
  if (fx.fog.on && fx.fog.amount > 0) {
    const tile = fogTile(fx.fog.color)
    const mask = `linear-gradient(to bottom, transparent 0%, transparent ${Math.max(0, fx.fog.height - 15)}%, #000 ${fx.fog.height + 15}%, #000 100%)`
    const decks = [[1, 0.6, 1], [0.6, 1, 0.75]].map(([size, sp, op]) => {
      const el = add(fill(document.createElement('div'), z))
      el.style.backgroundImage = `url("${tile}")`
      el.style.opacity = String((fx.fog.amount / 100) * op)
      el.style.maskImage = mask; el.style.webkitMaskImage = mask
      return { el, size, sp }
    })
    ticks.push((t, w) => {
      for (const d of decks) {
        const px = w * 0.9 * d.size
        d.el.style.backgroundSize = `${px}px ${px * 0.55}px`
        d.el.style.backgroundPosition = `${((t / 1000) * (fx.fog.speed / 100) * (w / 60) * d.sp * 6) % px}px 0px`
      }
    })
  }
  if (fx.rain.on && fx.rain.amount > 0) {
    const cv = add(fill(document.createElement('canvas'), z + 1))
    const ctx = cv.getContext('2d')
    const n = Math.round(30 + fx.rain.amount * 4)
    const drops = Array.from({ length: n }, () => ({ x: Math.random(), y: Math.random(), l: 0.6 + Math.random() * 0.8, v: 0.7 + Math.random() * 0.6 }))
    const slant = Math.tan(fx.rain.slant * Math.PI / 180)
    let last = 0
    ticks.push((t, w, h) => {
      if (cv.width !== Math.round(w) || cv.height !== Math.round(h)) { cv.width = Math.round(w); cv.height = Math.round(h) }
      const dt = last ? Math.min(0.05, (t - last) / 1000) : 0; last = t
      const fall = (0.4 + 1.6 * fx.rain.speed / 100) * dt
      ctx.clearRect(0, 0, w, h)
      ctx.strokeStyle = fx.rain.color; ctx.lineWidth = Math.max(1, w / 1400); ctx.globalAlpha = 0.45; ctx.beginPath()
      for (const d of drops) {
        d.y += fall * d.v; d.x += fall * d.v * slant * (h / w)
        if (d.y > 1.05) { d.y = -0.05; d.x = Math.random() * 1.2 - 0.1 }
        const len = h * 0.035 * d.l, x = d.x * w, y = d.y * h
        ctx.moveTo(x, y); ctx.lineTo(x - slant * len, y - len)
      }
      ctx.stroke()
    })
  }
  if (light && fx.light.on && sky) {
    const sunEl = add(fill(document.createElement('div'), z + 2))
    const moonEls = sky.moons.map(m => { const el = add(fill(document.createElement('div'), z + 3)); el.style.background = m.tint; el.style.mixBlendMode = 'soft-light'; return el })
    ticks.push((t) => {
      const s = skyAt(sky, fx.light, t)
      const dark = s.sun[3] / 0.98 * (fx.light.night / 100)
      sunEl.style.background = `rgb(${s.sun[0] | 0},${s.sun[1] | 0},${s.sun[2] | 0})`
      sunEl.style.opacity = String(dark)
      const nightness = Math.max(0, Math.min(1, (s.sun[3] - 0.2) / 0.5))
      s.moons.forEach((c, i) => { moonEls[i].style.opacity = String(Math.min(0.85, c * nightness * 0.6 * (fx.light.moon / 100))) })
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
  }
}

/** Every file the menus use, for the uploader. */
export function menuFiles(raw) {
  return [...new Set(normalizeMenus(raw).menus.flatMap(m => m.layers.map(l => l.src)))]
}

/** The fonts the menus' buttons use (not Foundry's own). */
export function menuFonts(raw) {
  return [...new Set(normalizeMenus(raw).menus.map(m => m.buttons.font).filter(f => f !== 'foundry'))]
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
