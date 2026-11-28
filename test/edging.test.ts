import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'
import { createEdgeEnvelope, EDGE_FALL_SEC, EDGE_PRESETS, presetOf, vibeLevel } from '../src/lib/edging'
import { KEYS } from '../src/lib/persist'
import { useSessionControlStore } from '../src/stores/sessionControlStore'

const T = { cooldownSec: 10, rebuildSec: 10, depth: 0.8 }
const at = (s: number) => s * 1000

describe('edge envelope', () => {
  it('is idle until called', () => {
    const e = createEdgeEnvelope()
    expect(e.sample(0, T)).toEqual({ holdBack: 0, phase: 'idle', remainingSec: 0 })
  })

  it('falls, holds at depth, rebuilds, then goes idle', () => {
    const e = createEdgeEnvelope()
    e.trigger(at(0), T)
    expect(e.sample(at(0.5), T).phase).toBe('falling')
    const hold = e.sample(at(EDGE_FALL_SEC + 5), T)
    expect(hold.phase).toBe('holding')
    expect(hold.holdBack).toBeCloseTo(0.8)
    const mid = e.sample(at(EDGE_FALL_SEC + 10 + 5), T)
    expect(mid.phase).toBe('rebuilding')
    expect(mid.holdBack).toBeGreaterThan(0.2)
    expect(mid.holdBack).toBeLessThan(0.6)
    expect(e.sample(at(EDGE_FALL_SEC + 21), T).phase).toBe('idle')
  })

  it('with no fall time, holds at depth the moment it is called', () => {
    const e = createEdgeEnvelope()
    const now = { ...T, fallSec: 0 }
    e.trigger(at(0), now)
    expect(e.sample(at(0), now)).toMatchObject({ holdBack: 0.8, phase: 'holding' })
    e.release(at(2), now)
    expect(e.sample(at(7), now).phase).toBe('rebuilding')
  })

  it('never jumps: consecutive samples stay close', () => {
    const e = createEdgeEnvelope()
    e.trigger(0, T)
    let prev = 0
    for (let ms = 0; ms < at(EDGE_FALL_SEC + 21); ms += 16) {
      const h = e.sample(ms, T).holdBack
      expect(Math.abs(h - prev)).toBeLessThan(0.03)
      prev = h
    }
  })

  it('a second press restarts the hold without dipping first', () => {
    const e = createEdgeEnvelope()
    e.trigger(0, T)
    const before = e.sample(at(EDGE_FALL_SEC + 12), T).holdBack // rebuilding
    e.trigger(at(EDGE_FALL_SEC + 12), T)
    const after = e.sample(at(EDGE_FALL_SEC + 12) + 16, T).holdBack
    expect(after).toBeGreaterThanOrEqual(before - 0.001)
    expect(e.sample(at(EDGE_FALL_SEC + 12 + EDGE_FALL_SEC + 3), T).phase).toBe('holding')
  })

  it('release ends the hold early and rebuilds from there', () => {
    const e = createEdgeEnvelope()
    e.trigger(0, T)
    e.release(at(4), T)
    expect(e.sample(at(5), T).phase).toBe('rebuilding')
    expect(e.sample(at(15), T).phase).toBe('idle')
  })
})

describe('soft start (startAtDepth)', () => {
  const SOFT = { cooldownSec: 0, rebuildSec: 2, depth: 0.8 }

  it('begins at the hold depth with no fall, and is back to full travel after the rebuild', () => {
    const e = createEdgeEnvelope()
    e.startAtDepth(at(5), SOFT)
    const first = e.sample(at(5), SOFT)
    expect(first.holdBack).toBeCloseTo(0.8)
    expect(first.phase).toBe('rebuilding')
    expect(e.sample(at(6), SOFT).holdBack).toBeCloseTo(0.4)
    expect(e.sample(at(7.01), SOFT)).toEqual({ holdBack: 0, phase: 'idle', remainingSec: 0 })
  })

  it('a second start (another seek) begins again from the depth', () => {
    const e = createEdgeEnvelope()
    e.startAtDepth(at(0), SOFT)
    expect(e.sample(at(1.5), SOFT).holdBack).toBeLessThan(0.2)
    e.startAtDepth(at(1.5), SOFT)
    expect(e.sample(at(1.5), SOFT).holdBack).toBeCloseTo(0.8)
  })
})

describe('edge presets', () => {
  const at = (s: number) => s * 1000
  it('a Stop comes all the way down in its own short fall, and is told from your own settings', () => {
    const stop = EDGE_PRESETS.find(p => p.id === 'stop')!
    const e = createEdgeEnvelope()
    e.trigger(at(0), stop)
    expect(e.sample(at(0.15), stop).holdBack).toBeGreaterThan(0.4)
    expect(e.sample(at(0.31), stop)).toMatchObject({ holdBack: 1, phase: 'holding' })
    expect(presetOf(stop)?.id).toBe('stop')
    expect(presetOf({ ...stop, cooldownSec: 21 })).toBeNull()
    // Settings saved before there was a fall time are the default edge.
    expect(presetOf({ cooldownSec: 20, rebuildSec: 25, depth: 0.85 })?.id).toBe('back-off')
  })
})

describe('vibration during an edge', () => {
  it('backs off with the strokes by default', () => {
    expect(vibeLevel(0.8, 0)).toBeCloseTo(0.8)
    expect(vibeLevel(0.8, 0.5)).toBeCloseTo(0.4)
    expect(vibeLevel(0.8, 1, 'follow')).toBe(0)
  })

  it('keeps going at the knob level', () => {
    expect(vibeLevel(0.6, 0, 'keep')).toBeCloseTo(0.6)
    expect(vibeLevel(0.6, 0.85, 'keep')).toBeCloseTo(0.6)
  })

  it('goes up towards full as the strokes back off, and back down as the edge ends', () => {
    expect(vibeLevel(0.6, 0, 'rise')).toBeCloseTo(0.6)
    expect(vibeLevel(0.6, 0.5, 'rise')).toBeCloseTo(0.8)
    expect(vibeLevel(0.6, 1, 'rise')).toBeCloseTo(1)
    // The same curve as the strokes', mirrored, all through an edge.
    const e = createEdgeEnvelope()
    e.trigger(0, T)
    for (let ms = 0; ms < at(EDGE_FALL_SEC + 21); ms += 250) {
      const h = e.sample(ms, T).holdBack
      expect(vibeLevel(0.5, h, 'rise') - 0.5).toBeCloseTo(0.5 * h)
    }
  })

  it('never passes full, whatever the knob says', () => {
    expect(vibeLevel(1.6, 0, 'keep')).toBe(1)
    expect(vibeLevel(1.6, 0.9, 'rise')).toBe(1)
  })

  it('takes an older setting with none as backing off', () => {
    expect(vibeLevel(0.8, 0.5, undefined)).toBeCloseTo(0.4)
    expect(vibeLevel(0.8, 0.5, 'loud' as any)).toBeCloseTo(0.4)
  })
})

describe('vibration during an edge, as saved', () => {
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
  })

  it('gives settings saved before the choice existed the old behaviour', () => {
    localStorage.setItem(KEYS.edgeSettings.key, JSON.stringify({ enabled: true, fallSec: 1, cooldownSec: 20, rebuildSec: 25, depth: 0.85 }))
    const control = useSessionControlStore()
    expect(control.settings.vibe).toBe('follow')
    expect(control.settings.depth).toBe(0.85)
  })

  it('scales vibration by the choice while an edge runs, and panic still clears it', () => {
    const control = useSessionControlStore()
    control.setIntensityScale(0.5)
    control.settings = { ...control.settings, vibe: 'rise', fallSec: 0 }
    control.edge('ui')
    expect(control.holdBack).toBeCloseTo(0.85)
    expect(control.effectiveIntensity).toBeCloseTo(0.075)
    expect(control.vibeIntensity).toBeCloseTo(0.925)
    control.reset()
    expect(control.vibeIntensity).toBeCloseTo(0.5)
  })
})
