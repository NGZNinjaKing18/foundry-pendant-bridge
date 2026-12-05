import { test } from 'node:test'
import assert from 'node:assert/strict'
import { normalizeProfile, personalLevel, setMark, PROFILE_DEFAULT } from '../scripts/audio-profile.js'

const P = { floor: 0.02, background: 0.25, ceiling: 0.8, set: true }

test('never calibrated: every volume plays as it is', () => {
  for (const b of [0, 0.1, 0.5, 0.9, 1]) assert.equal(personalLevel(PROFILE_DEFAULT, b), b)
  assert.equal(personalLevel(null, 0.4), 0.4)
})

test('half volume lands on the player\'s background', () => {
  assert.ok(Math.abs(personalLevel(P, 0.5) - 0.25) < 1e-9)
})

test('silent stays silent; the quietest sound is just above can\'t-hear; full is just under too loud', () => {
  assert.equal(personalLevel(P, 0), 0)
  const q = personalLevel(P, 0.001)
  assert.ok(q > 0.02 && q < 0.03, `quietest ${q}`)
  const top = personalLevel(P, 1)
  assert.ok(top < 0.8 && top > 0.7, `loudest ${top}`)
})

test("a quiet track stays a few steps under background, even with a very low can't-hear", () => {
  const low = { floor: 0.001, background: 0.3, ceiling: 0.9, set: true }    // turned the tone all the way down
  const v = personalLevel(low, 0.3)                                         // a menu track the DM set to 30 %
  assert.ok(Math.abs(20 * Math.log10(v / 0.3) - 20 * Math.log10(0.6)) < 1e-6, `30 % → ${v}`)   // 4.4 dB under background
  assert.ok(personalLevel(low, 0.25) > 0.1)
})

test('louder in, louder out', () => {
  let last = 0
  for (let b = 0.05; b <= 1.0001; b += 0.05) { const v = personalLevel(P, b); assert.ok(v > last); last = v }
})

test('profiles stay in order: can\'t hear < background < too loud', () => {
  const p = normalizeProfile({ floor: 0.9, background: 0.1, ceiling: 0.2, set: true })
  assert.ok(p.floor < p.background && p.background < p.ceiling)
  for (const k of ['floor', 'background', 'ceiling']) assert.ok(p[k] >= 0 && p[k] <= 1)
})

test('moving one mark pushes the others out of its way', () => {
  const a = setMark(P, 'floor', 0.5)
  assert.equal(a.floor, 0.5); assert.ok(a.background > 0.5 && a.ceiling > a.background)
  const b = setMark(P, 'ceiling', 0.1)
  assert.equal(b.ceiling, 0.1); assert.ok(b.background < 0.1 && b.floor < b.background)
  assert.equal(setMark(P, 'background', 0.4).background, 0.4)
})

test('the scale runs in decibels and goes both ways', async () => {
  const { gainToPos, posToGain } = await import('../scripts/audio-profile.js')
  assert.equal(gainToPos(1), 1); assert.equal(gainToPos(0), 0)
  assert.ok(Math.abs(gainToPos(0.1) - 2 / 3) < 1e-9)          // −20 dB is two thirds of the way up
  for (const x of [0.1, 0.4, 0.75, 1]) assert.ok(Math.abs(gainToPos(posToGain(x)) - x) < 1e-9)
})

test('can\'t hear = just under the average of the two runs; too loud = where they stopped', async () => {
  const { heardToFloor, tooLoudToCeiling } = await import('../scripts/audio-profile.js')
  const f = heardToFloor([0.01, 0.0141])
  assert.ok(f < 0.0119 && f > 0.009, `floor ${f}`)
  assert.equal(heardToFloor([]), PROFILE_DEFAULT.floor)
  assert.equal(tooLoudToCeiling(0.7), 0.7); assert.equal(tooLoudToCeiling(5), 1)
})

test('Foundry\'s own volumes: a normal playlist track lands on background; nothing changes uncalibrated', async () => {
  const { foundryVolumes } = await import('../scripts/audio-profile.js')
  assert.equal(foundryVolumes(PROFILE_DEFAULT), null)
  const v = foundryVolumes(P)
  assert.ok(Math.abs(v.music * 0.5 - 0.25) < 1e-9)            // track at Foundry's default 0.5 × music = background
  assert.ok(v.ambient < v.music && v.interface > v.music)
  for (const k of ['music', 'ambient', 'interface']) assert.ok(v[k] > 0 && v[k] <= 1)
})

test('Hear it here: the slider\'s resting place is background, full is just under too loud, zero is silent', async () => {
  const { listenLevel, LISTEN_REST } = await import('../scripts/audio-profile.js')
  assert.equal(listenLevel(PROFILE_DEFAULT, 0.6), 0.6)
  assert.ok(Math.abs(listenLevel(P, LISTEN_REST) - 0.25) < 1e-9)
  assert.equal(listenLevel(P, 0), 0)
  const top = listenLevel(P, 1); assert.ok(top > 0.7 && top < 0.8)
})
