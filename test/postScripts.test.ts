import { describe, expect, it } from 'vitest'
import { classifyPostScripts, pickVideo, scriptsForVideo, setFits } from '~/lib/postScripts'

const axes = (names: string[]) => Object.fromEntries(classifyPostScripts(names).map(s => [s.filename, s.suffix]))

describe('classifyPostScripts', () => {
  it('reads axes against the sibling scripts, not the video', () => {
    expect(axes(['Heart Pie.funscript', 'Heart Pie.roll.funscript', 'Heart Pie.twist.funscript'])).toEqual({
      'Heart Pie.funscript': 'default',
      'Heart Pie.roll.funscript': 'roll',
      'Heart Pie.twist.funscript': 'twist',
    })
  })

  it('understands axis tails without a stroke sibling', () => {
    expect(axes(['Song_L0.funscript', 'Song_R1.funscript', 'Song (pitch).funscript', 'Song - surge.funscript'])).toEqual({
      'Song_L0.funscript': 'l0',
      'Song_R1.funscript': 'r1',
      'Song (pitch).funscript': 'pitch',
      'Song - surge.funscript': 'surge',
    })
  })

  it('keeps a restim set together, with or without a plain script', () => {
    expect(axes(['Euphoria.alpha.funscript', 'Euphoria.beta.funscript', 'Euphoria.volume.funscript'])).toEqual({
      'Euphoria.alpha.funscript': 'alpha',
      'Euphoria.beta.funscript': 'beta',
      'Euphoria.volume.funscript': 'volume',
    })
    expect(new Set(classifyPostScripts(['Euphoria.alpha.funscript', 'Euphoria.volume.funscript']).map(s => s.base))).toEqual(new Set(['Euphoria']))
  })

  it('does not take a word ending in an axis name for one', () => {
    expect(axes(['Rabbit Hole.funscript'])['Rabbit Hole.funscript']).toBe('default')
    expect(axes(['Bankroll.funscript'])['Bankroll.funscript']).toBe('default')
  })
})

describe('scriptsForVideo', () => {
  const two = classifyPostScripts(['Miku Rabbit Hole.funscript', 'Miku Rabbit Hole.roll.funscript', 'Sanae Heart Pie.funscript'])

  it('loads a single set whatever the video is called', () => {
    const one = classifyPostScripts(['Song.roll.funscript', 'Song.funscript'])
    expect(scriptsForVideo(one, { title: 'v1234_final_1080p' }).map(s => s.filename)).toEqual(['Song.funscript', 'Song.roll.funscript'])
  })

  it('picks the set sharing the most words with the video', () => {
    expect(scriptsForVideo(two, { title: '[Krayzee] Rabbit Hole', index: 0, count: 2 }).map(s => s.filename))
      .toEqual(['Miku Rabbit Hole.funscript', 'Miku Rabbit Hole.roll.funscript'])
  })

  it('falls back to post order, then to everything', () => {
    expect(scriptsForVideo(two, { title: 'part2.mp4', index: 1, count: 2 }).map(s => s.filename)).toEqual(['Sanae Heart Pie.funscript'])
    expect(scriptsForVideo(two, { title: 'part2.mp4', index: 0, count: 3 })).toHaveLength(3)
  })

  it('gives each video of a folder the sets named closest to it', () => {
    const rem = classifyPostScripts(['rem hj.funscript', 'rem hj full.funscript', 'rem(oni) hj.funscript'])
    const titles = ['rem(oni).mp4', 'rem.mp4']
    expect(scriptsForVideo(rem, { title: 'rem(oni).mp4', index: 0, count: 2, titles }).map(s => s.filename)).toEqual(['rem(oni) hj.funscript'])
    expect(scriptsForVideo(rem, { title: 'rem.mp4', index: 1, count: 2, titles }).map(s => s.filename)).toEqual(['rem hj.funscript', 'rem hj full.funscript'])
  })

  it('falls back when the names settle nothing', () => {
    expect(scriptsForVideo(two, { title: 'a.mp4', index: 1, count: 2, titles: ['a.mp4', 'b.mp4'] }).map(s => s.filename)).toEqual(['Sanae Heart Pie.funscript'])
  })
})

describe('pickVideo', () => {
  const folder = ['NIKKE-trailer-4K.mp4', 'remote_control.mp4', 'S085_001 papa.mp4', 'STARS-804 Sense Cut - Chapter 1.mp4']

  it('finds the post video in a big folder by the script names', () => {
    expect(pickVideo(folder, ['S085_001.funscript', 'S085_001.roll.funscript'])).toBe(2)
  })

  it('leaves the choice alone when nothing stands out', () => {
    expect(pickVideo(folder, ['something else.funscript'])).toBe(-1)
    expect(pickVideo(['a part.mp4', 'b part.mp4'], ['part.funscript'])).toBe(-1)
    expect(pickVideo(['only.mp4'], ['only.funscript'])).toBe(-1)
  })
})

describe('one set of scripts in a link holding several videos', () => {
  // A studio folder shared in a reply: the post's script is for one scene of another studio, none of these.
  const studio = [
    'VRBANGERS_Mira Luv_study_my_body_8K.mp4',
    'VRBANGERS_hard_cock_inspection_services_part_2_8K.mp4',
    'VRBANGERS_super_blow_8K.mp4',
    'VRBANGERS_euphoria_8K.mp4',
    'VRBANGERS_nymph_boutique_8K.mp4',
  ]
  const series = ['BJ Battle 3 - Kenzie vs Lara.mp4', 'BJ Battle 4 - Eula vs Tifa.mp4', 'BJ Battle 5 - Rem vs Ram.mp4', 'BJ Battle 6 - Zero Two vs Ichigo.mp4']

  it('gives the set to no video of a folder it names none of', () => {
    for (const i of studio.keys())
      expect(setFits('NaughtyAmericaVR_My_Girlfriend_Nicole Aniston', studio, i)).toBe(false)
  })

  it('gives it to its own video in a series, not to every one sharing the series\' words', () => {
    expect(series.map((_, i) => setFits('BJ Battle 4 - Eula vs Tifa', series, i))).toEqual([false, true, false, false])
  })

  it('gives it to each version of its video (qualities, edits), and not to the others', () => {
    const titles = ['Rabbit Hole 1080p.mp4', 'Rabbit Hole 4K.mp4', 'Sanae Heart Pie.mp4', 'Lamb Sauce.mp4', 'Megumin Explosion.mp4']
    expect(titles.map((_, i) => setFits('Rabbit Hole', titles, i))).toEqual([true, true, false, false, false])
  })

  it('still finds its videos where they are most of the folder', () => {
    const titles = ['Clip 1080p.mp4', 'Clip 4K.mp4', 'Other thing.mp4']
    expect(titles.map((_, i) => setFits('Clip', titles, i))).toEqual([true, true, false])
  })

  it('gives it to every video of a small link whose names say nothing (a few parts, numbered uploads)', () => {
    const titles = ['a1b2c3.mp4', 'd4e5f6.mp4']
    expect([0, 1].map(i => setFits('Song', titles, i))).toEqual([true, true])
  })

  it('gives scriptsForVideo nothing for a folder video the set is not for, and the set for the one it is', () => {
    const set = classifyPostScripts(['BJ Battle 4 - Eula vs Tifa.funscript', 'BJ Battle 4 - Eula vs Tifa.roll.funscript'])
    expect(scriptsForVideo(set, { title: series[0], index: 0, count: series.length, titles: series })).toEqual([])
    expect(scriptsForVideo(set, { title: series[1], index: 1, count: series.length, titles: series }).map(s => s.filename))
      .toEqual(['BJ Battle 4 - Eula vs Tifa.funscript', 'BJ Battle 4 - Eula vs Tifa.roll.funscript'])
    // A link of one video takes the set, whatever it is called.
    expect(scriptsForVideo(set, { title: 'v1234.mp4', index: 0, count: 1, titles: ['v1234.mp4'] })).toHaveLength(2)
  })
})
