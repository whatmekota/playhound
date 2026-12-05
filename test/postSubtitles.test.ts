import { describe, expect, it } from 'vitest'
import { subtitleSaveNames, subtitlesForVideo, subtitleTagOf } from '~/lib/postDownload'

describe('a post\'s subtitles', () => {
  it('keeps their language when saved beside the video', () => {
    expect(subtitleTagOf('Clip.en.srt')).toBe('en')
    expect(subtitleTagOf('Clip.eng.forced.vtt')).toBe('eng.forced')
    expect(subtitleTagOf('Some.Video.Name.srt')).toBe('')
    expect(subtitleSaveNames('My Video', ['whatever.srt', 'whatever.en.srt', 'other.SRT', 'x.de.ass']).map(s => s.saveAs))
      .toEqual(['My Video.srt', 'My Video.en.srt', 'My Video.2.srt', 'My Video.de.ass'])
  })

  it('goes to every video of a one-video post, and only to a clear match otherwise', () => {
    expect(subtitlesForVideo(['a.srt', 'b.srt'], { index: 0, titles: ['Only video'], scripts: [] })).toEqual(['a.srt', 'b.srt'])
    const titles = ['Rem night shift.mp4', 'Emilia morning.mp4']
    const subs = ['rem night shift.en.srt', 'Emilia morning.srt', 'subs.srt']
    expect(subtitlesForVideo(subs, { index: 0, titles, scripts: [] })).toEqual(['rem night shift.en.srt'])
    expect(subtitlesForVideo(subs, { index: 1, titles, scripts: [] })).toEqual(['Emilia morning.srt'])
    // Named like one of the scripts picked for this video.
    expect(subtitlesForVideo(['hj v2.srt'], { index: 1, titles, scripts: ['hj v2.funscript', 'hj v2.roll.funscript'] })).toEqual(['hj v2.srt'])
  })
})
