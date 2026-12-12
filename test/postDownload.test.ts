import { describe, expect, it } from 'vitest'
import { matchScripts, scriptMapOf } from '~/lib/mediaFiles'
import { baseNameFor, creatorToSave, downloadNames, videoExtFor, withCopyNumber } from '~/lib/postDownload'
import { classifyPostScripts, scriptsForVideo } from '~/lib/postScripts'
import { scriptTakes, takeLabel } from '~/lib/scriptTakes'

describe('baseNameFor', () => {
  it('drops the extension and characters Windows refuses', () => {
    expect(baseNameFor('Alcina Dimitrescu 4k FULL VIDEO - Wutboi.mp4')).toBe('Alcina Dimitrescu 4k FULL VIDEO - Wutboi')
    expect(baseNameFor('What? A "video": 1/2*')).toBe('What A video 12')
    expect(baseNameFor('  ...  ')).toBe('video')
  })
})

describe('videoExtFor', () => {
  it('prefers the title, then the content type', () => {
    expect(videoExtFor('clip.MKV', 'video/mp4')).toBe('.mkv')
    expect(videoExtFor('clip', 'video/webm')).toBe('.webm')
    expect(videoExtFor('clip', null)).toBe('.mp4')
  })
})

describe('downloadNames', () => {
  it('saves every script under the video name, keeping its axis', () => {
    const scripts = classifyPostScripts(['alcina-dimitrescu-4k-full-video-wutboi2.funscript', 'alcina-dimitrescu-4k-full-video-wutboi2.roll.funscript'])
    expect(downloadNames('Alcina', '.mp4', scripts)).toEqual({
      video: 'Alcina.mp4',
      scripts: [
        { filename: 'alcina-dimitrescu-4k-full-video-wutboi2.funscript', saveAs: 'Alcina.funscript' },
        { filename: 'alcina-dimitrescu-4k-full-video-wutboi2.roll.funscript', saveAs: 'Alcina.roll.funscript' },
      ],
    })
  })

  it('turns a second stroke script into an alternative instead of overwriting', () => {
    const scripts = classifyPostScripts(['Song 1.funscript', 'Song 2.funscript'])
    expect(downloadNames('Song', '.mp4', scripts).scripts.map(s => s.saveAs)).toEqual(['Song.funscript', 'Song (alt 2).funscript'])
  })

  const saved = (base: string, names: string[]) => downloadNames(base, '.mp4', scriptsForVideo(classifyPostScripts(names))).scripts.map(s => s.saveAs)

  it('keeps the labels the creator gave the takes', () => {
    expect(saved('Kda Akali', ['KDA Akali (Soft).funscript', 'KDA Akali (Hard).funscript', 'KDA Akali (Intense).funscript']))
      .toEqual(['Kda Akali (Soft).funscript', 'Kda Akali (Hard).funscript', 'Kda Akali (Intense).funscript'])
    // Underscores, dashes, a word after the label, a label in front.
    expect(saved('2B', ['2B_Hacking_Handy_Easy.funscript', '2B_Hacking_Handy_Hard.funscript'])).toEqual(['2B (Easy).funscript', '2B (Hard).funscript'])
    expect(saved('Mona', ['Mona Lisa - Soft Version.funscript', 'Mona Lisa - Hard Version.funscript'])).toEqual(['Mona (Soft).funscript', 'Mona (Hard).funscript'])
    expect(saved('Tifa', ['[Beginner] Tifa Lockhart.funscript', '[Advanced] Tifa Lockhart.funscript'])).toEqual(['Tifa (Beginner).funscript', 'Tifa (Advanced).funscript'])
  })

  it('gives the take without a label the bare name, and keeps each take\'s axes with it', () => {
    expect(saved('Mercy', ['Mercy.funscript', 'Mercy.roll.funscript', 'Mercy (soft).funscript', 'Mercy (soft).roll.funscript', 'Mercy (soft).twist.funscript']))
      .toEqual(['Mercy.funscript', 'Mercy (soft).funscript', 'Mercy.roll.funscript', 'Mercy (soft).roll.funscript', 'Mercy (soft).twist.funscript'])
    expect(saved('Rem', ['rem hj.funscript', 'rem hj full.funscript'])).toEqual(['Rem.funscript', 'Rem (full).funscript'])
  })

  it('takes out what a file name can\'t hold', () => {
    expect(saved('Clip', ['Clip (slow: "easy").funscript', 'Clip <hard/fast>.funscript', 'Clip (soft (v2)).funscript']))
      .toEqual(['Clip (slow easy).funscript', 'Clip (hard fast).funscript', 'Clip (soft v2).funscript'])
  })

  it('falls back to alt numbers where a label would read as something else', () => {
    // A bare number looks like another download's copy number, an axis like that axis.
    expect(saved('Song', ['Song 1.funscript', 'Song 2.funscript', 'Song 3.funscript'])).toEqual(['Song.funscript', 'Song (alt 2).funscript', 'Song (alt 3).funscript'])
    expect(saved('Clip', ['Clip.funscript', '[Twist] Clip.funscript'])).toEqual(['Clip.funscript', 'Clip (alt 2).funscript'])
    // The same label twice.
    expect(saved('Clip', ['Clip (soft).funscript', 'Clip [soft].funscript'])).toEqual(['Clip (soft).funscript', 'Clip (alt 2).funscript'])
  })

  it('saves takes the library pairs with the video, each with its own axes', () => {
    const names = downloadNames('Mercy', '.mp4', scriptsForVideo(classifyPostScripts(['Mercy (soft).funscript', 'Mercy (soft).roll.funscript', 'Mercy (hard).funscript', 'Mercy (hard).roll.funscript'])))
    const files = names.scripts.map(s => new File(['{}'], s.saveAs))
    const takes = scriptTakes(names.video, matchScripts(names.video, scriptMapOf(files)))
    expect(takes.map(t => takeLabel(t))).toEqual(['Main · hard', 'soft'])
    expect(takes.map(t => t.files.map(f => f.name))).toEqual([
      ['Mercy (hard).funscript', 'Mercy (hard).roll.funscript'],
      ['Mercy (soft).funscript', 'Mercy (soft).roll.funscript'],
    ])
  })

  it('reads the take from the file name when the caller gives none', () => {
    const scripts = [
      { filename: 'Song (soft).funscript', base: '', suffix: 'default' },
      { filename: 'Song (soft)_roll.funscript', base: '', suffix: 'roll' },
      { filename: 'Song.funscript', base: '', suffix: 'default' },
    ]
    expect(downloadNames('Name', '.mp4', scripts).scripts.map(s => s.saveAs)).toEqual(['Name (soft).funscript', 'Name (soft).roll.funscript', 'Name.funscript'])
  })

  it('numbers the whole set when the name is taken', () => {
    const names = downloadNames('Song', '.mp4', classifyPostScripts(['a.funscript', 'a.roll.funscript']))
    expect(withCopyNumber(names, 'Song', 2)).toEqual({
      video: 'Song (2).mp4',
      scripts: [{ filename: 'a.funscript', saveAs: 'Song (2).funscript' }, { filename: 'a.roll.funscript', saveAs: 'Song (2).roll.funscript' }],
    })
    const labelled = downloadNames('Song', '.mp4', classifyPostScripts(['a.funscript', 'a (soft).funscript']))
    expect(withCopyNumber(labelled, 'Song', 2).scripts.map(s => s.saveAs)).toEqual(['Song (2).funscript', 'Song (2) (soft).funscript'])
  })
})

describe('creatorToSave', () => {
  it('gives the video its poster when nothing names a creator', () => {
    expect(creatorToSave('Wutboi', undefined, [])).toBe('Wutboi')
    expect(creatorToSave(' Wutboi ', '', [null, ''])).toBe('Wutboi')
  })

  it('leaves a creator already saved, or one a script names, alone', () => {
    expect(creatorToSave('Wutboi', 'Someone', [])).toBeNull()
    expect(creatorToSave('Wutboi', undefined, [null, 'ScriptAuthor'])).toBeNull()
  })

  it('has nothing to give without a poster', () => {
    expect(creatorToSave(undefined, undefined, [])).toBeNull()
    expect(creatorToSave('  ', undefined, [])).toBeNull()
  })
})
