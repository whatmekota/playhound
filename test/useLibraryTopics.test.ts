import { describe, expect, it } from 'vitest'
import { topicsInLibrary } from '../src/composables/useLibraryTopics'

function video(name: string, url?: string, scriptUrl?: string) {
  return {
    name,
    ...(url !== undefined && { userMeta: { url } }),
    ...(scriptUrl !== undefined && { scriptMeta: { url: scriptUrl } }),
  }
}

describe('topicsInLibrary', () => {
  it('reads the thread from every form a saved link takes', () => {
    const videos = [
      video('a.mp4', 'https://discuss.eroscripts.com/t/some-title/1234'),
      video('b.mp4', 'https://discuss.eroscripts.com/t/some-title/1234/7'),
      video('c.mp4', 'https://discuss.eroscripts.com/t/5678'),
      video('d.mp4', ' https://www.discuss.eroscripts.com/t/other/42/ '),
    ]
    const map = topicsInLibrary(videos)
    expect(map.get(1234)?.map(v => v.name)).toEqual(['a.mp4', 'b.mp4'])
    expect(map.get(5678)?.map(v => v.name)).toEqual(['c.mp4'])
    expect(map.get(42)?.map(v => v.name)).toEqual(['d.mp4'])
  })

  it('takes the script\'s own link when no link was saved, and the saved one over it', () => {
    const map = topicsInLibrary([
      video('played.mp4', undefined, 'https://discuss.eroscripts.com/t/from-script/10'),
      video('both.mp4', 'https://discuss.eroscripts.com/t/saved/20', 'https://discuss.eroscripts.com/t/from-script/10'),
    ])
    expect(map.get(10)?.map(v => v.name)).toEqual(['played.mp4'])
    expect(map.get(20)?.map(v => v.name)).toEqual(['both.mp4'])
  })

  it('falls back to the names a download saved, whatever their case', () => {
    const videos = [video('My Clip.MP4'), video('linked elsewhere.mp4', 'https://example.com/page')]
    const map = topicsInLibrary(videos, {
      77: { at: 1, files: ['my clip.mp4', 'my clip.funscript'] },
      78: { at: 2, files: ['Linked Elsewhere.mp4'] },
    })
    expect(map.get(77)?.map(v => v.name)).toEqual(['My Clip.MP4'])
    expect(map.get(78)?.map(v => v.name)).toEqual(['linked elsewhere.mp4'])
  })

  it('lists a video once when both its link and its name say the same thread', () => {
    const map = topicsInLibrary([video('clip.mp4', 'https://discuss.eroscripts.com/t/x/5')], { 5: { at: 1, files: ['clip.mp4'] } })
    expect(map.get(5)).toHaveLength(1)
  })

  it('marks nothing for links elsewhere, no link, or a download whose files are gone', () => {
    const map = topicsInLibrary(
      [video('a.mp4', 'https://example.com/t/title/1234'), video('b.mp4'), video('c.mp4', 'not a link'), video('d.mp4', 'https://discuss.eroscripts.com/u/someone')],
      { 9: { at: 1, files: ['deleted.mp4'] } },
    )
    expect(map.size).toBe(0)
  })
})
