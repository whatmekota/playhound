import type { Rule, RulesConfig } from '~/lib/rules'
import type { VideoEntry } from '~/stores/libraryStore'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { filterCounts, filterEntries } from '~/lib/libraryQuery'
import { renameTagInRules, ruleNamesTag } from '~/lib/rules'
import { isUntagged, renameInTagList } from '~/lib/tags'
import { useLibraryStore } from '~/stores/libraryStore'
import { usePlaylistStore } from '~/stores/playlistStore'

// Saved info in memory: jsdom has no IndexedDB. The rest of idb is not used here.
const vidmeta = vi.hoisted(() => new Map<string, unknown>())
vi.mock('~/lib/idb', async (orig) => {
  const real = await orig<typeof import('~/lib/idb')>()
  const none = { get: async () => undefined, set: async () => {}, all: async () => ({}), del: async () => {} }
  return {
    ...real,
    videoMetaDb: { get: async (k: string) => vidmeta.get(k), set: async (k: string, v: unknown) => void vidmeta.set(k, v) },
    summaryDb: none,
    metaDb: none,
    handleDb: none,
  }
})

function fileAt(path: string) {
  const f = new File(['x'], path.split('/').pop()!)
  Object.defineProperty(f, 'webkitRelativePath', { value: path })
  return f
}

function entry(name: string, tags?: string[], over: Partial<VideoEntry> = {}): VideoEntry {
  return { name, basename: name, path: name, hasScript: true, scriptCount: 1, userMeta: tags ? { tags } : undefined, ...over } as VideoEntry
}

beforeEach(() => {
  localStorage.clear()
  vidmeta.clear()
  setActivePinia(createPinia())
})

describe('no tags', () => {
  const videos = [
    entry('a', ['pov']),
    entry('b', []),
    entry('c'),
    // Automatic tags (unscripted, multi-axis, …) don't count as tags of your own.
    entry('d', undefined, { hasScript: false }),
    entry('e', undefined, { scriptMeta: { tags: ['anime'] } }),
  ]
  const names = (q: Partial<Parameters<typeof filterEntries>[1]>) =>
    filterEntries(videos, { query: '', filters: new Set(), bands: new Set(), ...q }, () => undefined).map(v => v.name)

  it('is a video with none of your own', () => {
    expect(videos.map(isUntagged)).toEqual([false, true, true, true, false])
    expect(filterCounts(videos).untagged).toBe(3)
  })

  it('filters by the No tags chip, tag:none and -tag:none', () => {
    expect(names({ filters: new Set(['untagged']) })).toEqual(['b', 'c', 'd'])
    expect(names({ query: 'tag:none' })).toEqual(['b', 'c', 'd'])
    expect(names({ query: '-tag:none' })).toEqual(['a', 'e'])
    expect(names({ query: 'tag:none tag:unscripted' })).toEqual(['d'])
  })
})

describe('renaming a tag in a list', () => {
  it('keeps its place, and two names that meet become one', () => {
    expect(renameInTagList(['pov', 'anim', 'vr'], 'anim', 'Animation')).toEqual(['pov', 'animation', 'vr'])
    expect(renameInTagList(['anim', 'pov', 'animation'], 'anim', 'animation')).toEqual(['animation', 'pov'])
    expect(renameInTagList(['pov'], 'anim', 'animation')).toEqual(['pov'])
  })
})

describe('renaming and deleting a tag everywhere', () => {
  async function library() {
    const lib = useLibraryStore()
    await lib.setFiles([fileAt('Lib/one.mp4'), fileAt('Lib/two.mp4'), fileAt('Lib/three.mp4')])
    // Its script's own metadata, as playing it reads it.
    lib.videos.find(v => v.name === 'three.mp4')!.scriptMeta = { tags: ['Anim', 'pov'] }
    await lib.editTags(lib.videos.filter(v => v.name !== 'three.mp4'), ['anim'])
    await lib.editTags(lib.videos.filter(v => v.name === 'two.mp4'), ['animation'])
    return lib
  }
  const tagsOf = (lib: ReturnType<typeof useLibraryStore>) =>
    Object.fromEntries(lib.videos.map(v => [v.name, v.userMeta?.tags ?? v.scriptMeta?.tags]))

  it('renames it on every video, its script\'s own tags too', async () => {
    const lib = await library()
    expect(lib.videosTagged('ANIM').map(v => v.name).sort()).toEqual(['one.mp4', 'three.mp4', 'two.mp4'])
    const changed = await lib.renameTag('anim', 'cartoon')
    expect(changed).toHaveLength(3)
    expect(tagsOf(lib)).toEqual({ 'one.mp4': ['cartoon'], 'two.mp4': ['cartoon', 'animation'], 'three.mp4': ['cartoon', 'pov'] })
  })

  it('merges into a tag that is there already', async () => {
    const lib = await library()
    await lib.renameTag('anim', 'animation')
    expect(tagsOf(lib)).toEqual({ 'one.mp4': ['animation'], 'two.mp4': ['animation'], 'three.mp4': ['animation', 'pov'] })
    expect(lib.videosTagged('anim')).toEqual([])
  })

  it('deletes it from every video, and only it', async () => {
    const lib = await library()
    const changed = await lib.deleteTag('anim')
    expect(changed.map(v => v.name).sort()).toEqual(['one.mp4', 'three.mp4', 'two.mp4'])
    expect(tagsOf(lib)).toEqual({ 'one.mp4': [], 'two.mp4': ['animation'], 'three.mp4': ['pov'] })
    expect(await lib.renameTag('anim', 'x')).toEqual([])
  })

  it('smart playlists that name it follow a rename', () => {
    const pl = usePlaylistStore()
    const anime = pl.createSmartPlaylist('Anime', [{ type: 'has_tag', tag: 'anim' }, { type: 'starred' }])
    const other = pl.createSmartPlaylist('Not anime', [{ type: 'lacks_tag', tag: 'Anim' }])
    pl.createSmartPlaylist('PoV', [{ type: 'has_tag', tag: 'pov' }])
    expect(pl.smartNaming('anim').map(p => p.name)).toEqual(['Anime', 'Not anime'])
    expect(pl.renameTagInSmart('anim', 'Animation')).toHaveLength(2)
    expect(anime.rules).toEqual([{ type: 'has_tag', tag: 'animation' }, { type: 'starred' }])
    expect(other.rules).toEqual([{ type: 'lacks_tag', tag: 'animation' }])
    expect(pl.smartNaming('anim')).toEqual([])
  })

  it('rules that name it follow a rename', () => {
    const rule = (over: Partial<Rule>): Rule => ({ id: 'r', name: 'R', enabled: true, trigger: { kind: 'edge' }, conditions: [], actions: [], cooldownSec: 30, ...over })
    const cfg: RulesConfig = {
      enabled: true,
      maxPerMinute: 6,
      rules: [
        rule({ id: 'a', trigger: { kind: 'tag', tag: 'anim' }, actions: [{ kind: 'random-tag', tag: 'anim' }] }),
        rule({ id: 'b', conditions: [{ kind: 'not-tag', tag: 'anim' }] }),
        rule({ id: 'c', conditions: [{ kind: 'tag', tag: 'pov' }] }),
      ],
    }
    expect(cfg.rules.filter(r => ruleNamesTag(r, 'Anim')).map(r => r.id)).toEqual(['a', 'b'])
    expect(renameTagInRules(cfg, 'anim', 'animation').map(r => r.id)).toEqual(['a', 'b'])
    expect(cfg.rules[0].trigger.tag).toBe('animation')
    expect(cfg.rules[0].actions[0].tag).toBe('animation')
    expect(cfg.rules[1].conditions[0].tag).toBe('animation')
    expect(cfg.rules[2].conditions[0].tag).toBe('pov')
  })
})
