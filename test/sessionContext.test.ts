import type { ContextSnapshot } from '../src/lib/sessionContext'
import { describe, expect, it } from 'vitest'
import { contextMoments, describeContext } from '../src/lib/sessionContext'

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

describe('motor harmony', () => {
  it('is named with the vibration, only when a toy has it on', () => {
    expect(describeContext(snap({ vibe: { sources: ['Generated motion'], edge: null, harmony: true } })).vmode).toEqual(['Generated motion', 'Motor harmony'])
    expect(describeContext(snap({ vibe: { sources: ['Generated motion'], edge: 'keep', harmony: false } })).vmode).toEqual(['Generated motion', 'Keeps going on an edge'])
    expect(describeContext(snap({ vibe: { sources: ['Generated motion'], edge: null } })).vmode).toEqual(['Generated motion'])
  })
})

describe('what the achievements count time for', () => {
  const kerfus = { floating: true, window: false, cyd: false }

  it('nothing while nothing plays and nothing moves', () => {
    expect(contextMoments(snap({ kerfus, heart: { connected: true, steer: 'push', guard: false }, filters: ['Echo'] }))).toEqual([])
    expect(contextMoments(snap({ playing: 'video' }))).toEqual([])
    expect(contextMoments(snap({ playing: 'video', kerfus }))).toEqual(['kerfus'])
    expect(contextMoments(snap({ motion: { source: 'manual', direct: false, mood: null }, kerfus }))).toEqual(['kerfus'])
  })

  it('counts Kerfus on the CYD as Kerfus too', () => {
    expect(contextMoments(snap({ playing: 'audio', kerfus: { floating: false, window: false, cyd: true } }))).toEqual(['kerfus', 'kerfus-cyd'])
    expect(contextMoments(snap({ playing: 'video', kerfus: { floating: false, window: true, cyd: false } }))).toEqual(['kerfus'])
  })

  it('a modifier, but not a script that is only shifted in time', () => {
    expect(contextMoments(snap({ playing: 'video', tweaks: [{ axis: null, labels: ['+120 ms'] }, { axis: 'Twist', labels: ['-40 ms'] }] }))).toEqual([])
    expect(contextMoments(snap({ playing: 'video', tweaks: [{ axis: null, labels: ['+120 ms', 'Half speed'] }] }))).toEqual(['mod'])
    expect(contextMoments(snap({ playing: 'video', filters: ['Echo'] }))).toEqual(['mod'])
  })

  it('heart-rate steering only with a monitor connected and a mode picked', () => {
    expect(contextMoments(snap({ playing: 'video', heart: { connected: false, steer: 'calm', guard: true } }))).toEqual([])
    expect(contextMoments(snap({ playing: 'video', heart: { connected: true, steer: 'off', guard: true } }))).toEqual([])
    expect(contextMoments(snap({ playing: 'video', heart: { connected: true, steer: 'calm', guard: false } }))).toEqual(['steer'])
  })

  it('the mood by its id, with "Let playhound move it" and no programme', () => {
    const motion = { source: 'session', direct: false, mood: 'Teasing', moodId: 'teasing' }
    expect(contextMoments(snap({ motion }))).toEqual(['mood:teasing'])
    expect(contextMoments(snap({ motion, programme: 'Slow tease' }))).toEqual([])
    expect(contextMoments(snap({ motion: { ...motion, source: 'music' } }))).toEqual([])
    expect(contextMoments(snap({ motion: { source: 'session', direct: false, mood: 'Teasing' } }))).toEqual([])
  })
})
