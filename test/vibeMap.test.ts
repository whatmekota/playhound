import { describe, expect, it } from 'vitest'
import {
  applyCurve,
  axisOfSource,
  canInvert,
  HARMONY_STEPS,
  harmonyLevel,
  knownHarmony,
  knownSource,
  localSpeed,
  mapVibe,
  musicLevel,
  orientLevel,
  pickVibeScript,
  planMotors,
  quantize,
  scriptFastSpeed,
  scriptSpeedLevel,
  shouldSend,
  smoothLevel,
  speedToLevel,
  strokePulse,
  vibeScriptFrom,
} from '../src/lib/vibeMap'

describe('curves and mapping', () => {
  it('keeps the ends fixed for every curve', () => {
    for (const c of ['linear', 'gentle', 'punchy'] as const) {
      expect(applyCurve(0, c)).toBe(0)
      expect(applyCurve(1, c)).toBe(1)
    }
    expect(applyCurve(0.5, 'gentle')).toBeLessThan(0.5)
    expect(applyCurve(0.5, 'punchy')).toBeGreaterThan(0.5)
  })

  it('goes fully quiet inside the dead zone instead of sitting at the floor', () => {
    expect(mapVibe(0, { min: 0.2, max: 1, curve: 'linear' })).toBe(0)
    expect(mapVibe(0.01, { min: 0.2, max: 1, curve: 'linear' })).toBe(0)
    expect(mapVibe(Number.NaN, { min: 0.2, max: 1, curve: 'linear' })).toBe(0)
  })

  it('maps into the range', () => {
    const s = { min: 0.2, max: 0.8, curve: 'linear' as const }
    expect(mapVibe(1, s)).toBeCloseTo(0.8)
    expect(mapVibe(0.5, s)).toBeCloseTo(0.5)
    expect(mapVibe(0.05, s)).toBeCloseTo(0.23)
  })

  it('tolerates min and max given the wrong way round', () => {
    expect(mapVibe(1, { min: 0.9, max: 0.3, curve: 'linear' })).toBeCloseTo(0.9)
  })

  it('scales by effective intensity last, so an edge goes below the floor', () => {
    const s = { min: 0.4, max: 1, curve: 'linear' as const }
    expect(mapVibe(1, s, 0.5)).toBeCloseTo(0.5)
    expect(mapVibe(0.5, s, 0.15)).toBeCloseTo(0.7 * 0.15)
    expect(mapVibe(1, s, 0)).toBe(0)
  })
})

describe('script speed', () => {
  const strokes = Array.from({ length: 21 }, (_, i) => ({ at: i * 500, pos: i % 2 ? 1 : 0 }))

  it('measures distance per second around the playhead', () => {
    // Full range every 500 ms: 2 units a second.
    expect(localSpeed(strokes, 5000)).toBeCloseTo(2)
    expect(localSpeed(strokes, 5000, 250)).toBeCloseTo(2)
  })

  it('is zero on a still stretch and before the script starts', () => {
    const still = [{ at: 0, pos: 0.5 }, { at: 10_000, pos: 0.5 }]
    expect(localSpeed(still, 5000)).toBe(0)
    expect(localSpeed(strokes, -5000)).toBe(0)
    expect(localSpeed([], 0)).toBe(0)
  })

  it('counts only the part of a segment inside the window', () => {
    const slow = [{ at: 0, pos: 0 }, { at: 10_000, pos: 1 }]
    // 0.1 units/s everywhere along the segment.
    expect(localSpeed(slow, 5000, 1000)).toBeCloseTo(0.1)
    // Half the window hangs past the end of the script.
    expect(localSpeed(slow, 10_000, 1000)).toBeCloseTo(0.05)
  })

  it('saturates without pinning', () => {
    expect(speedToLevel(0)).toBe(0)
    expect(speedToLevel(1.2)).toBeCloseTo(1 - Math.exp(-1))
    expect(speedToLevel(3)).toBeLessThan(1)
    expect(speedToLevel(3)).toBeGreaterThan(speedToLevel(2))
  })
})

describe('music', () => {
  it('lifts on the beat and sits a little lower between', () => {
    expect(musicLevel(0.5, null)).toBe(0.5)
    expect(musicLevel(0.5, 0)).toBeGreaterThan(0.5)
    expect(musicLevel(0.5, 0.9)).toBeLessThan(0.5)
    expect(musicLevel(1, 0)).toBe(1)
  })
})

describe('smoothing and sending', () => {
  it('rises faster than it falls', () => {
    const up = smoothLevel(0, 1, 50, 80, 250)
    const down = 1 - smoothLevel(1, 0, 50, 80, 250)
    expect(up).toBeGreaterThan(down)
    expect(smoothLevel(0.3, 0.9, 0)).toBe(0.3)
  })

  it('rate-limits and ignores tiny changes', () => {
    const g = { value: 0.5, at: 1000 }
    expect(shouldSend({ value: null, at: 0 }, 0.5, 0)).toBe(true)
    expect(shouldSend(g, 0.9, 1050)).toBe(false)
    expect(shouldSend(g, 0.51, 1200)).toBe(false)
    expect(shouldSend(g, 0.6, 1200)).toBe(true)
    expect(shouldSend(g, 0.5, 5000)).toBe(false)
  })

  it('always lets a stop or a full-on through once the interval allows', () => {
    expect(shouldSend({ value: 0.01, at: 0 }, 0, 200)).toBe(true)
    expect(shouldSend({ value: 0.99, at: 0 }, 1, 200)).toBe(true)
    expect(shouldSend({ value: 0.01, at: 0 }, 0, 50)).toBe(false)
  })

  it('quantizes and clamps', () => {
    expect(quantize(0.503)).toBe(0.5)
    expect(quantize(-1)).toBe(0)
    expect(quantize(2)).toBe(1)
  })
})

describe('script speed scaled to the script itself', () => {
  /** Strokes between 0 and `depth` at `perSec` half-strokes a second, from `from` ms for `ms`. */
  function strokes(from: number, ms: number, perSec: number, depth = 0.9) {
    const out: { at: number, pos: number }[] = []
    const step = 1000 / perSec
    for (let t = 0, i = 0; t <= ms; t += step, i++)
      out.push({ at: from + t, pos: i % 2 ? depth : 0 })
    return out
  }

  it('keeps a brisk script from pinning the toy: calm parts sit well below the peaks', async () => {
    const { scriptFastSpeed, scriptSpeedLevel } = await import('~/lib/vibeMap')
    // 30 s at ~140 strokes a minute, then 30 s at ~70.
    const actions = [...strokes(0, 30000, 4.7), ...strokes(30200, 30000, 2.35)]
    const fast = scriptFastSpeed(actions)
    const hi = scriptSpeedLevel(localSpeed(actions, 15000), fast)
    const calm = scriptSpeedLevel(localSpeed(actions, 45000), fast)
    expect(hi).toBeGreaterThan(0.8)
    expect(hi).toBeLessThanOrEqual(1)
    expect(calm).toBeLessThan(0.55)
    expect(calm).toBeGreaterThan(0.3)
    // The fixed scale pins the calm part near the top too.
    expect(speedToLevel(localSpeed(actions, 45000))).toBeGreaterThan(0.8)
  })

  it('falls back to the fixed scale for scripts too short to measure', async () => {
    const { scriptFastSpeed, scriptSpeedLevel } = await import('~/lib/vibeMap')
    expect(scriptFastSpeed([{ at: 0, pos: 0 }, { at: 500, pos: 1 }])).toBeNull()
    expect(scriptSpeedLevel(1.2, null)).toBeCloseTo(speedToLevel(1.2))
  })
})

describe('feeling each stroke', () => {
  it('dips toward the top of a stroke by the pulse amount', () => {
    expect(strokePulse(0.8, 0, 0.5)).toBeCloseTo(0.8)
    expect(strokePulse(0.8, 1, 0.5)).toBeCloseTo(0.4)
    expect(strokePulse(0.8, 1, 0)).toBeCloseTo(0.8)
  })

  it('pulses through the smoothing on a steady 143 spm triangle, and is flat without it', () => {
    const half = 60000 / 143 / 2
    const actions = Array.from({ length: 200 }, (_, i) => ({ at: Math.round(i * half), pos: i % 2 ? 94 : 6 }))
    const fast = scriptFastSpeed(actions)
    const range = { min: 0.1, max: 1, curve: 'linear' as const }
    const swing = (pulse: number) => {
      let smooth = 0
      const seen: number[] = []
      for (let t = 0; t < 20000; t += 50) {
        let level = scriptSpeedLevel(localSpeed(actions, t), fast)
        if (pulse > 0) {
          const i = Math.min(actions.length - 2, Math.floor(t / half))
          const f = (t - actions[i].at) / (actions[i + 1].at - actions[i].at)
          level = strokePulse(level, (actions[i].pos + (actions[i + 1].pos - actions[i].pos) * f) / 100, pulse)
        }
        smooth = pulse > 0 ? smoothLevel(smooth, mapVibe(level, range), 50, 30, 60) : smoothLevel(smooth, mapVibe(level, range), 50)
        if (t > 5000)
          seen.push(smooth)
      }
      return Math.max(...seen) - Math.min(...seen)
    }
    expect(swing(0)).toBeLessThan(0.02)
    expect(swing(0.5)).toBeGreaterThan(0.25)
  })
})

describe('sources', () => {
  it('reads the axis a source follows, and drops sources it does not know', () => {
    expect(axisOfSource('axis-R0')).toBe('R0')
    expect(axisOfSource('script-speed')).toBeNull()
    expect(knownSource('axis-R2')).toBe('axis-R2')
    expect(knownSource('from-the-future')).toBeNull()
  })
})

describe('strongest at the bottom', () => {
  it('turns a position over: full at the bottom of the stroke, quiet at the top', () => {
    expect(orientLevel(0, 'script-position', true)).toBe(1)
    expect(orientLevel(1, 'script-position', true)).toBe(0)
    expect(orientLevel(0.25, 'script-position', true)).toBeCloseTo(0.75)
    expect(mapVibe(orientLevel(0.1, 'script-position', true), { min: 0.1, max: 1, curve: 'linear' })).toBeCloseTo(0.91)
    // Quiet at the top, as the bottom is the right way up.
    expect(mapVibe(orientLevel(1, 'script-position', true), { min: 0.1, max: 1, curve: 'linear' })).toBe(0)
    expect(orientLevel(1.2, 'motion', true)).toBe(0)
    expect(orientLevel(0.3, 'axis-R0', true)).toBeCloseTo(0.7)
  })

  it('leaves the level alone when off, which settings saved before it are', () => {
    expect(orientLevel(0.3, 'script-position', false)).toBe(0.3)
    expect(orientLevel(0.3, 'script-position', undefined)).toBe(0.3)
  })

  it('only turns over positions: speed, loudness and intensity would buzz hardest at rest', () => {
    expect(['script-position', 'motion', 'axis-L1', 'axis-R2'].every(s => canInvert(s as any))).toBe(true)
    expect(['script-speed', 'music', 'session', 'off'].some(s => canInvert(s as any))).toBe(false)
    expect(orientLevel(0.8, 'script-speed', true)).toBe(0.8)
    expect(orientLevel(0.8, 'music', true)).toBe(0.8)
  })

  it('plays a vibe script as written: it says how hard, not where', () => {
    expect(orientLevel(0.8, 'script-position', true, true)).toBe(0.8)
    // An axis is no script: it still turns over.
    expect(orientLevel(0.8, 'axis-R0', true, true)).toBeCloseTo(0.2)
  })
})

describe('which motor follows what', () => {
  const edge = [{ feature: 0, kind: 'vibrate' }, { feature: 1, kind: 'vibrate' }]
  const toy = { source: 'script-speed' as const }

  it('gives a two-vibrator toy\'s second motor the second vibe script, with nothing set', () => {
    expect(planMotors(edge, toy, true)).toEqual([
      { feature: 0, source: 'script-speed', vibe: 'V0', harmony: 0 },
      { feature: 1, source: 'script-speed', vibe: 'V1', harmony: 0 },
    ])
    expect(planMotors(edge, { source: 'script-position' }, true).map(p => p.vibe)).toEqual(['V0', 'V1'])
  })

  it('keeps the whole toy on one strength with one vibe script, one motor, or a source that is not the script', () => {
    expect(planMotors(edge, toy, false)).toEqual([])
    expect(planMotors([{ feature: 0, kind: 'vibrate' }], toy, true)).toEqual([])
    expect(planMotors(edge, { source: 'music' }, true)).toEqual([])
  })

  it('leaves rotation on the first script: the second is for a second vibrator', () => {
    expect(planMotors([{ feature: 0, kind: 'vibrate' }, { feature: 1, kind: 'rotate' }], toy, true)).toEqual([])
    const lapis = [{ feature: 0, kind: 'rotate' }, { feature: 1, kind: 'vibrate' }, { feature: 2, kind: 'vibrate' }, { feature: 3, kind: 'vibrate' }]
    expect(planMotors(lapis, toy, true).map(p => p.vibe)).toEqual(['V0', 'V0', 'V1', 'V0'])
  })

  it('lets a motor\'s own source win, and still splits by source with one script', () => {
    const twist = { source: 'script-speed' as const, motors: { 1: 'axis-R0' as const } }
    expect(planMotors(edge, twist, false).map(p => p.source)).toEqual(['script-speed', 'axis-R0'])
    expect(planMotors(edge, twist, true).map(p => [p.source, p.vibe])).toEqual([['script-speed', 'V0'], ['axis-R0', 'V1']])
    // A source saved by a later version is the toy's.
    expect(planMotors(edge, { source: 'music', motors: { 0: 'from-the-future' as any } }, false)).toEqual([])
  })

  it('plays a motor\'s own vibe script, else the other one', () => {
    expect(pickVibeScript('V1', { V0: 'first', V1: 'second' })).toBe('second')
    expect(pickVibeScript('V0', { V0: 'first', V1: 'second' })).toBe('first')
    expect(pickVibeScript('V0', { V0: null, V1: 'second' })).toBe('second')
    expect(pickVibeScript('V1', { V0: 'first', V1: null })).toBe('first')
    expect(pickVibeScript('V0', {})).toBeNull()
  })
})

describe('motor harmony', () => {
  const edge = [{ feature: 0, kind: 'vibrate' }, { feature: 1, kind: 'vibrate' }]
  const lapis = [{ feature: 0, kind: 'rotate' }, { feature: 1, kind: 'vibrate' }, { feature: 2, kind: 'vibrate' }, { feature: 3, kind: 'vibrate' }]

  it('sets a strength a little above or below, never past the ceiling', () => {
    expect(harmonyLevel(0.5, 0.2)).toBeCloseTo(0.6)
    expect(harmonyLevel(0.5, -0.3)).toBeCloseTo(0.35)
    expect(harmonyLevel(0.9, 0.3, 1)).toBe(1)
    expect(harmonyLevel(0.6, 0.3, 0.7)).toBe(0.7)
    // The default ceiling is full strength.
    expect(harmonyLevel(0.95, 0.3)).toBe(1)
    // Minus keeps the gap right to the top.
    expect(harmonyLevel(1, -0.1)).toBeCloseTo(0.9)
  })

  it('a stopped toy stays stopped, whatever the harmony', () => {
    for (const h of HARMONY_STEPS) {
      expect(harmonyLevel(0, h)).toBe(0)
      expect(harmonyLevel(0, h, 0.5)).toBe(0)
      expect(harmonyLevel(-0.2, h)).toBe(h ? 0 : -0.2)
      // What pause, panic and a quiet source map to.
      expect(harmonyLevel(mapVibe(0, { min: 0.3, max: 1, curve: 'linear' }), h)).toBe(0)
      expect(harmonyLevel(mapVibe(0.8, { min: 0.3, max: 1, curve: 'linear' }, 0), h, 0)).toBe(0)
    }
  })

  it('with no harmony the strength comes back untouched', () => {
    for (const v of [0, 0.013, 0.5, 0.123456789, 0.999, 1])
      expect(harmonyLevel(v, 0, 0.2)).toBe(v)
    expect(harmonyLevel(0.5, Number.NaN)).toBe(0.5)
    expect(harmonyLevel(0.5, undefined as any)).toBe(0.5)
  })

  it('is never above the toy\'s ceiling or below nothing, for every step, level, ceiling and intensity', () => {
    for (const h of HARMONY_STEPS) {
      for (const max of [0.2, 0.5, 0.75, 1]) {
        for (const intensity of [0, 0.25, 0.5, 1, 1.5]) {
          const cfg = { min: 0.1, max, curve: 'linear' as const }
          const top = max * Math.max(0, Math.min(1, intensity))
          for (let level = 0; level <= 1.0001; level += 0.05) {
            const mapped = mapVibe(level, cfg, intensity)
            const out = harmonyLevel(mapped, h, top)
            expect(out).toBeGreaterThanOrEqual(0)
            expect(out).toBeLessThanOrEqual(top + 1e-12)
            expect(out).toBeLessThanOrEqual(1)
            if (mapped === 0)
              expect(out).toBe(0)
            // Below never raises, above never lowers.
            if (h < 0)
              expect(out).toBeLessThanOrEqual(mapped)
            if (h > 0)
              expect(out).toBeGreaterThanOrEqual(mapped)
          }
        }
      }
    }
    // A harmony from outside the steps counts as 30% at most; a ceiling that is no number adds nothing.
    expect(harmonyLevel(0.5, 5)).toBeCloseTo(0.65)
    expect(harmonyLevel(0.5, -5)).toBeCloseTo(0.35)
    expect(harmonyLevel(0.5, 0.3, Number.NaN)).toBe(0.5)
    expect(harmonyLevel(0.5, -0.2, Number.NaN)).toBeCloseTo(0.4)
  })

  it('reads only the steps there are', () => {
    for (const h of HARMONY_STEPS)
      expect(knownHarmony(h)).toBe(h)
    for (const odd of [0.15, '0.1', Number.NaN, undefined, null, 5, -1, {}, true])
      expect(knownHarmony(odd)).toBe(0)
  })

  it('splits a two-vibrator toy by itself, the second motor set apart from the first', () => {
    expect(planMotors(edge, { source: 'music' }, false)).toEqual([])
    expect(planMotors(edge, { source: 'music', harmony: { 1: 0.2 } }, false)).toEqual([
      { feature: 0, source: 'music', vibe: 'V0', harmony: 0 },
      { feature: 1, source: 'music', vibe: 'V0', harmony: 0.2 },
    ])
    // Whatever each motor follows, its own source included.
    expect(planMotors(edge, { source: 'motion', motors: { 1: 'session' }, harmony: { 1: -0.3 } }, false).map(p => [p.source, p.harmony]))
      .toEqual([['motion', 0], ['session', -0.3]])
  })

  it('off, absent or nonsense leaves the toy on one strength, as before', () => {
    expect(planMotors(edge, { source: 'music', harmony: {} }, false)).toEqual([])
    expect(planMotors(edge, { source: 'music', harmony: { 1: 0 } }, false)).toEqual([])
    expect(planMotors(edge, { source: 'music', harmony: { 1: 0.15, 0: 'x' as any } }, false)).toEqual([])
    expect(planMotors(edge, { source: 'music', harmony: undefined }, true)).toEqual([])
    // Without it, a plan is what it always was, with no harmony anywhere.
    const twist = { source: 'script-speed' as const, motors: { 1: 'axis-R0' as const } }
    expect(planMotors(edge, twist, false).map(p => p.harmony)).toEqual([0, 0])
    expect(planMotors(lapis, { source: 'script-speed' }, true).map(p => p.harmony)).toEqual([0, 0, 0, 0])
  })

  it('never applies to the first vibrator, a rotation or oscillation motor, or a toy with one motor', () => {
    expect(planMotors(edge, { source: 'music', harmony: { 0: 0.2 } }, false)).toEqual([])
    expect(planMotors([{ feature: 0, kind: 'vibrate' }, { feature: 1, kind: 'rotate' }], { source: 'music', harmony: { 1: 0.2 } }, false)).toEqual([])
    expect(planMotors([{ feature: 0, kind: 'vibrate' }, { feature: 1, kind: 'oscillate' }], { source: 'music', harmony: { 0: 0.2, 1: 0.2 } }, false)).toEqual([])
    expect(planMotors([{ feature: 0, kind: 'rotate' }, { feature: 1, kind: 'rotate' }], { source: 'music', harmony: { 1: 0.2 } }, false)).toEqual([])
    expect(planMotors([{ feature: 0, kind: 'vibrate' }], { source: 'music', harmony: { 0: 0.3 } }, false)).toEqual([])
    // Split for another reason, those motors still get none.
    const mixed = [{ feature: 0, kind: 'vibrate' }, { feature: 1, kind: 'rotate' }, { feature: 2, kind: 'oscillate' }]
    expect(planMotors(mixed, { source: 'music', motors: { 1: 'axis-R0' }, harmony: { 0: 0.3, 1: 0.3, 2: 0.3 } }, false).map(p => p.harmony)).toEqual([0, 0, 0])
    // Lapis: a rotator, then three vibrators. The first vibrator is what the others are set apart from.
    expect(planMotors(lapis, { source: 'music', harmony: { 0: 0.1, 1: 0.1, 2: 0.2, 3: -0.2 } }, false).map(p => p.harmony)).toEqual([0, 0, 0.2, -0.2])
  })

  it('never applies to a motor playing its own vibe script', () => {
    const own = planMotors(edge, { source: 'script-speed', harmony: { 1: 0.2 } }, true)
    expect(own.map(p => [p.vibe, p.harmony])).toEqual([['V0', 0], ['V1', 0]])
    expect(planMotors(edge, { source: 'script-position', harmony: { 1: -0.3 } }, true).map(p => p.harmony)).toEqual([0, 0])
    // Two scripts, but the toy follows the music: no script on that motor, so the harmony stays.
    expect(planMotors(edge, { source: 'music', harmony: { 1: 0.2 } }, true).map(p => p.harmony)).toEqual([0, 0.2])
    // One script on both motors is a toy setting like the floor and ceiling: it stays too.
    expect(planMotors(edge, { source: 'script-speed', harmony: { 1: 0.2 } }, false).map(p => [p.vibe, p.harmony])).toEqual([['V0', 0], ['V0', 0.2]])
    // On the Lapis the second vibrator has the second script; the third is still set apart.
    expect(planMotors(lapis, { source: 'script-speed', harmony: { 2: 0.2, 3: 0.2 } }, true).map(p => p.harmony)).toEqual([0, 0, 0, 0.2])
  })

  it('through range, intensity and smoothing: the second motor settles that much under the first, and an edge takes both down alike', () => {
    const cfg = { min: 0.1, max: 1, curve: 'linear' as const }
    const settle = (h: number, intensity: number) => {
      let smooth = 0
      for (let t = 0; t < 3000; t += 50)
        smooth = smoothLevel(smooth, harmonyLevel(mapVibe(0.5, cfg, intensity), h, cfg.max * intensity), 50)
      return quantize(smooth)
    }
    expect(settle(0, 1)).toBeCloseTo(0.55)
    expect(settle(-0.2, 1)).toBeCloseTo(0.44)
    expect(settle(-0.2, 1) / settle(0, 1)).toBeCloseTo(0.8, 1)
    // Half the intensity halves both and keeps them as far apart.
    expect(settle(0, 0.5)).toBeCloseTo(0.275, 1)
    expect(settle(-0.2, 0.5)).toBeCloseTo(0.22)
    // Intensity right down (an edge that stops vibration): both at nothing.
    expect(settle(-0.2, 0)).toBe(0)
    expect(settle(0.3, 0)).toBe(0)
    // Above meets the ceiling at the top, and never passes it.
    let smooth = 0
    for (let t = 0; t < 3000; t += 50)
      smooth = smoothLevel(smooth, harmonyLevel(mapVibe(1, { ...cfg, max: 0.6 }), 0.3, 0.6), 50)
    expect(quantize(smooth)).toBe(0.6)
  })
})

describe('a vibe track from a stroke script', () => {
  it('swells at the bottom of each stroke and goes quiet through a hold', () => {
    const strokes = Array.from({ length: 40 }, (_, i) => ({ at: i * 300, pos: i % 2 ? 0.9 : 0.1 }))
    const hold = [...strokes, { at: 39 * 300 + 6000, pos: 0.9 }]
    const out = vibeScriptFrom(hold, { min: 0.1, max: 1, curve: 'linear', pulse: 0.6 })
    const mid = out.filter(a => a.at > 3000 && a.at < 9000)
    const bottoms = mid.filter(a => strokes.find(s => s.at === a.at)?.pos === 0.1).map(a => a.pos)
    const tops = mid.filter(a => strokes.find(s => s.at === a.at)?.pos === 0.9).map(a => a.pos)
    expect(Math.min(...bottoms)).toBeGreaterThan(Math.max(...tops))
    expect(out.filter(a => a.at > 39 * 300 + 1500 && a.at < 39 * 300 + 4500).every(a => a.pos === 0)).toBe(true)
    expect(out.every(a => a.pos >= 0 && a.pos <= 100)).toBe(true)
  })
})
