import type { MoodFrame, MoodId, MoodInput, MoodStyle, MoveKind } from '~/lib/sessionMoods'
import { createPinia, setActivePinia } from 'pinia'
import { describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { KEYS } from '~/lib/persist'
import { cleanCustomMoods, createMoodGenerator, MOOD_LIMITS, MOOD_STYLES, MOODS, newCustomMood, PLAIN_STYLE, seededRandom, styleOf } from '~/lib/sessionMoods'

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

describe('your own moods', () => {
  /** A saved mood gone wrong: hand-edited, or from some other build. */
  const wild = {
    speed: [2, -1],
    depth: [Number.NaN, 5],
    curve: 1e9,
    swing: -3,
    wander: 'far',
    shapes: { sine: -1, wobble: 4, sharp: 1e6 },
    every: [0, 0],
    glide: Number.POSITIVE_INFINITY,
    sway: 9,
    swayPeriod: [0, 1e9],
    pause: 7,
    pauseSec: [0, -2],
    tease: 1,
    burst: 1,
    build: [0, 1e9],
  }

  it('cleans what storage gives back, so a bad one is still a mood within limits', () => {
    const moods = cleanCustomMoods([
      null,
      'nope',
      { id: 'playful', label: 'Not a preset', style: {} },
      { id: 'my-a', label: '   A   very\nlong name that goes on and on   ', icon: 'i-carbon-skull', style: wild },
      { id: 'my-a', label: 'Twice', style: {} },
      { label: 'No id', style: {} },
      { id: 'my-b', label: '', style: 'broken' },
    ])
    expect(moods.map(m => m.id)).toEqual(['my-a', 'my-b'])
    const [a, b] = moods
    expect(a.label).toBe('A very long name that go')
    expect(a.icon).toBe('i-carbon-favorite')
    expect(b.label).toBe('My mood')
    expect(b.style).toEqual(PLAIN_STYLE)
    const s = a.style
    for (const band of [s.speed, s.depth, s.every, s.pauseSec, s.swayPeriod, s.build!]) {
      expect(band.every(Number.isFinite)).toBe(true)
      expect(band[0]).toBeLessThanOrEqual(band[1])
    }
    expect(s.speed).toEqual([0, 1])
    expect(s.depth).toEqual([0, 1])
    expect(s.curve).toBe(MOOD_LIMITS.curve[1])
    expect(s.swing).toBe(0)
    expect(s.wander).toBe(PLAIN_STYLE.wander)
    expect(s.shapes).toEqual({ sharp: MOOD_LIMITS.weight[1] })
    expect(s.every[0]).toBeGreaterThanOrEqual(MOOD_LIMITS.every[0])
    expect(s.pauseSec[0]).toBeGreaterThanOrEqual(MOOD_LIMITS.pauseSec[0])
    // Not a number at all (infinite here): what a plain mood has.
    expect(s.glide).toBe(PLAIN_STYLE.glide)
    expect([s.pause, s.tease, s.burst]).toEqual([0.5, 0.5, 0.5])
    expect(cleanCustomMoods({ not: 'a list' })).toEqual([])
  })

  it('still keeps to the user\'s speeds and depths, at the wildest a mood can be', () => {
    const style = cleanCustomMoods([{ id: 'my-w', label: 'W', style: wild }])[0].style
    const gen = createMoodGenerator(seededRandom(2))
    const rand = seededRandom(9)
    let lo = Infinity
    let hi = -Infinity
    let deepest = 0
    for (let i = 0; i < 20 * 60 * 30; i++) {
      const f = gen.step('my-w', DT, { ...USER, intensity: rand(), phase: i % 9000 < 4500 ? 'build' : 'peak' }, style)!
      lo = Math.min(lo, f.spm)
      hi = Math.max(hi, f.spm)
      deepest = Math.max(deepest, f.depth)
      expect(f.center - f.depth / 2).toBeGreaterThanOrEqual(-1e-9)
      expect(f.center + f.depth / 2).toBeLessThanOrEqual(1 + 1e-9)
    }
    expect(lo).toBeGreaterThanOrEqual(USER.minSpm)
    expect(hi).toBeLessThanOrEqual(USER.maxSpm)
    expect(deepest).toBeLessThanOrEqual(USER.maxDepth)
  })

  it('copies a preset without sharing anything with it; from scratch is Balanced written out', () => {
    const playful = MOODS.find(m => m.id === 'playful')!
    const copy = newCustomMood({ ...playful, style: MOOD_STYLES.playful }, MOODS.map(m => m.label))
    expect(copy.label).toBe('My playful')
    expect(copy.id).toMatch(/^my-/)
    expect(copy.style).toEqual(MOOD_STYLES.playful)
    copy.style.speed[1] = 0.1
    copy.style.shapes.saw = 5
    expect(MOOD_STYLES.playful.speed[1]).toBe(0.8)
    expect(MOOD_STYLES.playful.shapes.saw).toBeUndefined()
    // A second copy gets a name of its own.
    expect(newCustomMood({ ...playful, style: MOOD_STYLES.playful }, ['My playful']).label).toBe('My playful 2')
    // Balanced has no style: copying it, or nothing, starts plain.
    expect(newCustomMood({ ...MOODS[0], style: null }, []).style).toEqual(PLAIN_STYLE)
    expect(newCustomMood(null, []).label).toBe('My mood')
    // Plain feels like Balanced: the intensity straight onto the band, no surprises.
    const gen = createMoodGenerator(seededRandom(1))
    const fs = Array.from({ length: 60 * 30 }, () => gen.step('my-plain', DT, { ...USER, intensity: 0.5 }, PLAIN_STYLE)!)
    expect(new Set(fs.map(f => f.doing))).toEqual(new Set(['move']))
    expect(fs[fs.length - 1].spm).toBeCloseTo((USER.minSpm + USER.maxSpm) / 2)
  })

  it('gives a mood that is gone the plain mapping', () => {
    const mine = cleanCustomMoods([{ id: 'my-x', label: 'X', style: MOOD_STYLES.intense }])
    expect(styleOf('my-x', mine)).toEqual(MOOD_STYLES.intense)
    expect(styleOf('tease', mine)).toBe(MOOD_STYLES.tease)
    expect(styleOf('my-x', [])).toBeNull()
    expect(styleOf('balanced', mine)).toBeNull()
    expect(createMoodGenerator().step('my-x', DT, { ...USER, intensity: 0.5 }, styleOf('my-x', []))).toBeNull()
  })

  it('feels a change made while it runs: building switched on starts climbing', () => {
    const gen = createMoodGenerator(seededRandom(4))
    const style: MoodStyle = { ...MOOD_STYLES.relaxed }
    const step = () => gen.step('my-r', DT, { ...USER, intensity: 0.7, phase: 'build' }, style)!
    for (let i = 0; i < 90 * 30; i++)
      step()
    const before = step().spm
    // Faster band: felt at once (gliding, not jumping), not at the next move.
    style.speed = [0.9, 1]
    const spm = Array.from({ length: 10 * 30 }, () => step().spm)
    expect(spm[spm.length - 1]).toBeGreaterThan(before + 20)
    style.build = [30, 30]
    const doing = Array.from({ length: 4 * 60 * 30 }, () => step().doing)
    expect(doing).toContain('build')
    expect(doing).toContain('backoff')
  })
})

describe('your own moods, kept', () => {
  async function fresh(saved: Record<string, unknown>) {
    localStorage.clear()
    for (const [k, v] of Object.entries(saved))
      localStorage.setItem(k, JSON.stringify(v))
    vi.resetModules()
    setActivePinia(createPinia())
    return import('~/composables/useSessionMood')
  }

  it('loads only clean moods, and a picked mood that is gone leaves Balanced', async () => {
    const m = await fresh({
      [KEYS.motionMoods.key]: [{ id: 'my-1', label: 'Slow one', icon: 'i-carbon-sun', style: { speed: [0.9, 0.1] } }, { id: 'relaxed', label: 'x' }],
      [KEYS.motionMood.key]: 'my-gone',
    })
    expect(m.customMoods.value.map(c => c.id)).toEqual(['my-1'])
    expect(m.customMoods.value[0].style.speed).toEqual([0.1, 0.9])
    expect(m.sessionMood.value).toBe('balanced')
    expect(m.allMoods.value.map(c => c.id)).toEqual([...MOODS.map(p => p.id), 'my-1'])
  })

  it('makes, changes and deletes a mood; deleting the picked one goes back to Balanced, Undo brings it back', async () => {
    const m = await fresh({})
    const mood = m.useSessionMood()
    const made = mood.createMood('intense')!
    expect(mood.moodId.value).toBe(made.id)
    expect(mood.mood.value).toMatchObject({ label: 'My intense', custom: true })
    expect(m.sessionStyle.value).toEqual(MOOD_STYLES.intense)

    mood.updateMood(made.id, { label: '  Hard  ', style: { ...made.style, speed: [0.2, 3] } })
    expect(mood.mood.value.label).toBe('Hard')
    expect(m.sessionStyle.value!.speed).toEqual([0.2, 1])
    await nextTick()
    expect(JSON.parse(localStorage.getItem(KEYS.motionMoods.key)!)[0].label).toBe('Hard')

    const removed = mood.removeMood(made.id)!
    expect(mood.moodId.value).toBe('balanced')
    expect(m.sessionStyle.value).toBeNull()
    mood.restoreMood(removed)
    expect(mood.moodId.value).toBe(made.id)
    expect(mood.custom.value).toHaveLength(1)

    // From scratch; and a preset never changes.
    const plain = mood.createMood()!
    expect(plain.style).toEqual(PLAIN_STYLE)
    mood.updateMood('relaxed', { label: 'Mine now' })
    expect(mood.all.value.find(x => x.id === 'relaxed')!.label).toBe('Relaxed')
  })
})
