import type { ContextSnapshot } from '../src/lib/sessionContext'
import { describe, expect, it } from 'vitest'
import { describeContext } from '../src/lib/sessionContext'

function snap(over: Partial<ContextSnapshot> = {}): ContextSnapshot {
  return {
    plugin: null,
    programme: null,
    clips: null,
    slideshow: false,
    wall: false,
    motion: null,
    playing: null,
    binaural: false,
    hypno: false,
    kerfus: { floating: false, window: false, cyd: false },
    tweaks: [],
    filters: [],
    heart: { connected: false, steer: 'off', guard: false },
    vibe: null,
    ...over,
  }
}

describe('what was going on, in words', () => {
  it('a plain video only when nothing else drove it', () => {
    expect(describeContext(snap({ playing: 'video' })).act).toEqual(['Video'])
    expect(describeContext(snap({ playing: 'audio' })).act).toEqual(['Audio'])
    expect(describeContext(snap({ playing: 'video', programme: 'Slow tease', slideshow: true })).act).toEqual(['Programme: Slow tease', 'Slideshow'])
    expect(describeContext(snap()).act).toEqual([])
  })

  it('names generated motion by what it follows', () => {
    const motion = (source: string, direct = false, mood: string | null = null) => describeContext(snap({ motion: { source, direct, mood } })).act
    expect(motion('session', false, 'Edgy')).toEqual(['Let playhound move it: Edgy'])
    expect(motion('music')).toEqual(['Moving to the music'])
    expect(motion('manual', true)).toEqual(['Stroke pad or gamepad'])
    expect(motion('manual')).toEqual(['Manual strokes'])
    // A programme's own arc is the programme.
    expect(describeContext(snap({ programme: 'Tease', motion: { source: 'session', direct: false, mood: 'Edgy' } })).act).toEqual(['Programme: Tease'])
    expect(describeContext(snap({ plugin: 'Gacha', motion: { source: 'manual', direct: true, mood: null } })).act).toEqual(['Plugin: Gacha', 'Stroke pad or gamepad'])
  })

  it('effects, modifiers without the timing offset, heart steering and vibration', () => {
    const c = describeContext(snap({
      binaural: true,
      kerfus: { floating: true, window: false, cyd: true },
      tweaks: [{ axis: null, labels: ['Double strokes', '+50 ms'] }, { axis: 'Twist', labels: ['Inverted'] }],
      filters: ['Wobble'],
      heart: { connected: true, steer: 'push', guard: true },
      vibe: { sources: ['Script speed', 'Script speed', 'Music loudness'], edge: 'rise' },
    }))
    expect(c.fx).toEqual(['Binaural beats', 'Kerfus', 'Kerfus on the CYD'])
    expect(c.mod).toEqual(['Double strokes', 'Twist: Inverted', 'Wobble reshapes the stroke'])
    expect(c.steer).toEqual(['Intensity up as arousal rises', 'Edges from heart rate'])
    expect(c.vmode).toEqual(['Script speed', 'Music loudness', 'Goes up on an edge'])
    // Without a heart-rate monitor, nothing steered.
    expect(describeContext(snap({ heart: { connected: false, steer: 'calm', guard: true } })).steer).toEqual([])
  })
})
