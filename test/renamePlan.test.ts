import { describe, expect, it } from 'vitest'
import { companionName, namedAfter, ownsCompanion, renamePlan } from '../src/lib/renamePlan'

describe('renaming a video with its files', () => {
  it('keeps each script\'s axis or take and each subtitle\'s language', () => {
    const plan = renamePlan('Clip.mp4', 'Scene One', ['Clip.funscript', 'clip.twist.funscript', 'Clip (Bounce).funscript', 'Clip.en.srt', 'Clip.eng.forced.vtt'])
    expect(plan).toEqual({
      base: 'Scene One',
      steps: [
        { from: 'Clip.mp4', to: 'Scene One.mp4' },
        { from: 'Clip.funscript', to: 'Scene One.funscript' },
        { from: 'clip.twist.funscript', to: 'Scene One.twist.funscript' },
        { from: 'Clip (Bounce).funscript', to: 'Scene One (Bounce).funscript' },
        { from: 'Clip.en.srt', to: 'Scene One.en.srt' },
        { from: 'Clip.eng.forced.vtt', to: 'Scene One.eng.forced.vtt' },
      ],
    })
    expect(companionName('a.b.funscript', 'a.b', 'c')).toBe('c.funscript')
  })

  it('refuses an empty or unchanged name, and leaves out what a file name can\'t hold', () => {
    expect(renamePlan('Clip.mp4', '  ', [])).toBeTypeOf('string')
    expect(renamePlan('Clip.mp4', 'Clip', [])).toBeTypeOf('string')
    expect(renamePlan('Clip.mp4', 'a/b: c?', [])).toMatchObject({ base: 'ab c' })
    // A change of case only is a rename too.
    expect(renamePlan('clip.mp4', 'Clip', [])).toMatchObject({ steps: [{ to: 'Clip.mp4' }] })
  })

  it('takes a script as the video\'s own only when named after it and no other video', () => {
    expect(namedAfter('Clipper.funscript', 'clip')).toBe(false)
    expect(namedAfter('Clip [PMV].funscript', 'clip')).toBe(true)
    const videos = new Set(['clip', 'clip 2'])
    const other = (own: string) => (b: string) => b !== own && videos.has(b)
    expect(ownsCompanion('Clip (alt).funscript', 'clip', other('clip'))).toBe(true)
    expect(ownsCompanion('Clip 2.funscript', 'clip', other('clip'))).toBe(false)
    expect(ownsCompanion('Clip 2 (alt).funscript', 'clip', other('clip'))).toBe(false)
    expect(ownsCompanion('Clip 2 (alt).funscript', 'clip 2', other('clip 2'))).toBe(true)
    // Two videos of the same name share it: neither takes it.
    expect(ownsCompanion('Clip.funscript', 'clip', b => b === 'clip')).toBe(false)
  })
})
