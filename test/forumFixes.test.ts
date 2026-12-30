import type { VideoEntry } from '~/stores/libraryStore'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'
import { postUrlOf } from '~/composables/usePostDownload'
import { sortEntries } from '~/lib/libraryQuery'
import { matchScripts, pairingBase, scriptMapOf } from '~/lib/mediaFiles'
import { autoTags } from '~/lib/tags'
import { evaluateSmartPlaylist, foldersOf } from '~/stores/playlistStore'

const file = (name: string) => new File([''], name)
function pair(video: string, videos: string[], scripts: string[]) {
  const others = new Set(videos.filter(v => v !== video).map(pairingBase))
  return matchScripts(video, scriptMapOf(scripts.map(file)), others).map(m => [m.file.name, m.isAlt])
}
function entry(name: string, path: string, scripts: string[] = []): VideoEntry {
  const matches = matchScripts(name, scriptMapOf(scripts.map(file)))
  return {
    file: file(name),
    name,
    basename: name.replace(/\.[^.]+$/, ''),
    path,
    folder: path.split('/')[0],
    hasScript: matches.length > 0,
    scriptCount: matches.filter(m => !m.isAlt).length,
    altCount: 0,
    scriptFiles: [],
    scriptMatches: matches,
    thumbnailUrl: null,
    duration: null,
    scriptType: matches.length > 1 ? 'multi' : matches.length ? 'single' : 'none',
    starred: false,
  }
}

describe('a script named after another video is that video\'s alone', () => {
  const videos = ['VideoName.mp4', 'VideoNameXrayVersion.mp4']
  const scripts = ['VideoName.funscript', 'VideoNameXrayVersion.funscript', 'VideoNameXrayVersion.roll.funscript', 'VideoName (soft).funscript']

  it('each video gets its own, and keeps its takes', () => {
    expect(pair(videos[0], videos, scripts)).toEqual([['VideoName.funscript', false], ['VideoName (soft).funscript', true]])
    expect(pair(videos[1], videos, scripts)).toEqual([['VideoNameXrayVersion.funscript', false], ['VideoNameXrayVersion.roll.funscript', false]])
  })

  it('without the other video there, it stays a take', () => {
    expect(pair(videos[0], [videos[0]], scripts)).toHaveLength(4)
  })

  it('a longer number is not the shorter one\'s', () => {
    expect(pair('Clip.mp4', ['Clip.mp4', 'Clip 2.mp4'], ['Clip.funscript', 'Clip 2.funscript', 'Clip 20.funscript'])).toEqual([['Clip.funscript', false], ['Clip 20.funscript', true]])
  })
})

describe('axes', () => {
  const twist = entry('a.mp4', 'V/a.mp4', ['a.funscript', 'a.twist.funscript'])
  const vibe = entry('b.mp4', 'V/b.mp4', ['b.funscript', 'b.vib.funscript'])
  const both = entry('c.mp4', 'V/c.mp4', ['c.funscript', 'c.twist.funscript', 'c.vibe.funscript'])
  const plain = entry('d.mp4', 'V/d.mp4', ['d.funscript'])
  const none = entry('e.mp4', 'V/e.mp4')

  it('are tags', () => {
    expect(autoTags(both)).toEqual(['multi-axis', 'twist', 'vibe'])
    expect(autoTags(plain)).toEqual([])
  })

  it('sort the most axes first, the same ones together, no script last', () => {
    const list = [none, plain, vibe, twist, both]
    expect(sortEntries([...list], { key: 'axes', asc: false }, () => undefined).map(v => v.name[0]).join('')).toBe('cabde')
    expect(sortEntries([...list], { key: 'axes', asc: true }, () => undefined).map(v => v.name[0]).join('')).toBe('dbace')
  })
})

describe('the In folder rule', () => {
  beforeEach(() => setActivePinia(createPinia()))
  const videos = [entry('a.mp4', 'Videos/a.mp4'), entry('b.mp4', 'Videos/New/b.mp4'), entry('c.mp4', 'Videos/Newer/x/c.mp4'), entry('d.mp4', 'Other/d.mp4')]
  const names = (folder: string) => evaluateSmartPlaylist({ id: 'x', name: '', createdAt: 0, rules: [{ type: 'in_folder', folder }] }, videos).map(v => v.name[0]).join('')

  it('takes a folder and what is inside it', () => {
    expect(names('Videos')).toBe('abc')
    expect(names('videos\\new\\')).toBe('b')
    expect(names('')).toBe('abcd')
  })

  it('lists every folder', () => {
    expect(foldersOf(videos)).toEqual(['Other', 'Videos', 'Videos/New', 'Videos/Newer', 'Videos/Newer/x'])
  })
})

it('a download leads back to its post', () => {
  expect(postUrlOf({ url: 'https://x.y/t/a/1', topicId: 1 })).toBe('https://x.y/t/a/1')
  expect(postUrlOf({ topicId: 5 })).toBe('https://discuss.eroscripts.com/t/5')
  expect(postUrlOf({ url: 'javascript:alert(1)' })).toBeUndefined()
})
