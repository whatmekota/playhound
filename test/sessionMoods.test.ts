import type { MoodFrame, MoodId, MoodInput, MoveKind } from '~/lib/sessionMoods'
import { describe, expect, it } from 'vitest'
import { createMoodGenerator, MOODS, seededRandom } from '~/lib/sessionMoods'

const USER: Omit<MoodInput, 'intensity'> = { minSpm: 20, maxSpm: 130, minDepth: 0.35, maxDepth: 0.95, center: 0.5 }
const DT = 1 / 30

/** A run of `minutes` at a steady intensity, a frame at a time. */
function run(mood: MoodId, minutes: number, intensity = 0.6, seed = 7): MoodFrame[] {
  const gen = createMoodGenerator(seededRandom(seed))
  const out: MoodFrame[] = []
  for (let i = 0; i < minutes * 60 / DT; i++)
    out.push(gen.step(mood, DT, { ...USER, intensity, phase: 'build' })!)
  return out
}

const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length
/** How many times it started something new. */
function changes(frames: MoodFrame[]): number {
  let n = 0
  for (let i = 1; i < frames.length; i++) {
    if (frames[i].doing !== frames[i - 1].doing || Math.abs(frames[i].spm - frames[i - 1].spm) > 2)
      n++
  }
  return n
}

describe('session moods', () => {
  it('leaves Balanced to the plain mapping', () => {
    expect(createMoodGenerator().step('balanced', DT, { ...USER, intensity: 0.5 })).toBeNull()
  })

  it('stays inside the user\'s speeds and depths, and on the axis', () => {
    const rand = seededRandom(3)
    for (const mood of MOODS.filter(m => m.id !== 'balanced')) {
      const gen = createMoodGenerator(seededRandom(11))
      const seen = { spmLo: Infinity, spmHi: -Infinity, depthLo: Infinity, depthHi: -Infinity, bottom: Infinity, top: -Infinity }
      for (let i = 0; i < 20 * 60 * 30; i++) {
        // The session's intensity moves on as the phases go by.
        const intensity = Math.floor(i / 3000) % 2 ? rand() : 0.85
        const f = gen.step(mood.id, DT, { ...USER, intensity, phase: i % 9000 < 4500 ? 'build' : 'peak' })!
        seen.spmLo = Math.min(seen.spmLo, f.spm)
        seen.spmHi = Math.max(seen.spmHi, f.spm)
        seen.depthLo = Math.min(seen.depthLo, f.depth)
        seen.depthHi = Math.max(seen.depthHi, f.depth)
        seen.bottom = Math.min(seen.bottom, f.center - f.depth / 2)
        seen.top = Math.max(seen.top, f.center + f.depth / 2)
      }
      expect(seen.spmLo).toBeGreaterThanOrEqual(USER.minSpm)
      expect(seen.spmHi).toBeLessThanOrEqual(USER.maxSpm)
      expect(seen.depthLo).toBeGreaterThanOrEqual(0)
      expect(seen.depthHi).toBeLessThanOrEqual(USER.maxDepth)
      expect(seen.bottom).toBeGreaterThanOrEqual(-1e-9)
      expect(seen.top).toBeLessThanOrEqual(1 + 1e-9)
    }
  })

  it('feels different from one mood to the next', () => {
    const relaxed = run('relaxed', 30)
    const playful = run('playful', 30)
    const intense = run('intense', 30)
    const tease = run('tease', 30)
    const spm = (fs: MoodFrame[]) => mean(fs.map(f => f.spm))
    expect(spm(relaxed)).toBeLessThan(spm(playful))
    expect(spm(playful)).toBeLessThan(spm(intense))
    // Relaxed changes its mind far less often than Playful.
    expect(changes(relaxed) * 2).toBeLessThan(changes(playful))
    const did = (fs: MoodFrame[]) => new Set<MoveKind>(fs.map(f => f.doing))
    expect(did(playful)).toEqual(new Set(['move', 'pause', 'tease', 'burst']))
    expect(did(intense).has('tease')).toBe(false)
    // Tease climbs and backs right off, over and over.
    expect(did(tease).has('backoff')).toBe(true)
    const backoffs = tease.filter((f, i) => f.doing === 'backoff' && tease[i - 1]?.doing !== 'backoff').length
    expect(backoffs).toBeGreaterThanOrEqual(15)
    expect(tease.some(f => f.depth === 0)).toBe(true)
  })

  it('glides between moves rather than jumping', () => {
    for (const mood of ['playful', 'tease'] as const) {
      const fs = run(mood, 20)
      // Starting, the stroke's middle sets out from the centre.
      expect(fs[0].center).toBeCloseTo(USER.center)
      let spmStep = 0
      let centreStep = 0
      for (let i = 1; i < fs.length; i++) {
        spmStep = Math.max(spmStep, Math.abs(fs[i].spm - fs[i - 1].spm))
        centreStep = Math.max(centreStep, Math.abs(fs[i].center - fs[i - 1].center))
      }
      // Generous: the engine ramps on top of this. Never a step change.
      expect(spmStep).toBeLessThan(6)
      expect(centreStep).toBeLessThan(0.03)
    }
  })

  it('changes the stroke shape only as a stroke starts over', () => {
    const gen = createMoodGenerator(seededRandom(5))
    let phase = 0
    let shape = gen.shapeAt(phase)
    let changed = 0
    for (let i = 0; i < 10 * 60 * 30; i++) {
      const f = gen.step('playful', DT, { ...USER, intensity: 0.6 })!
      const before = phase
      phase = (phase + Math.PI * 2 * (f.spm / 60) * DT) % (Math.PI * 2)
      const next = gen.shapeAt(phase)
      if (next !== shape) {
        changed++
        expect(phase).toBeLessThan(before)
      }
      shape = next
    }
    expect(changed).toBeGreaterThan(5)
  })

  it('plays the same run again from the same seed', () => {
    expect(run('playful', 2, 0.5, 42)).toEqual(run('playful', 2, 0.5, 42))
    expect(run('playful', 2, 0.5, 42)).not.toEqual(run('playful', 2, 0.5, 43))
  })
})
