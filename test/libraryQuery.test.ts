import type { ScriptSummary } from '../src/lib/idb'
import type { VideoEntry } from '../src/stores/libraryStore'
import { describe, expect, it } from 'vitest'
import {
  bandCounts,
  creatorCounts,
  filterCounts,
  filterEntries,
  matchesQuery,
  nextSort,
  parseCreatorSearch,
  playMarks,
  queryLibrary,
  shuffleKey,
  sortEntries,
  toggleBand,
  toggleCreator,
  toggleFilter,
  usesSummaries,
} from '../src/lib/libraryQuery'

function entry(name: string, over: Partial<VideoEntry> = {}): VideoEntry {
  return {
    file: { size: 100, lastModified: 0 } as File,
    name: `${name}.mp4`,
    basename: name,
    path: `${name}.mp4`,
    folder: '',
    hasScript: true,
    scriptCount: 1,
    altCount: 0,
    scriptFiles: [],
    scriptMatches: [],
    thumbnailUrl: null,
    duration: null,
    scriptType: 'single',
    starred: false,
    ...over,
  }
}

function summary(meanSpeed: number, peakSpeed = meanSpeed * 2): ScriptSummary {
  return { meanSpeed, peakSpeed, meanSpm: 100, durationMs: 60_000, actionCount: 100 }
}

const names = (l: VideoEntry[]) => l.map(v => v.basename)
const none = new Set<never>()

describe('nextSort', () => {
  it('flips the current key and picks a natural direction for a new one', () => {
    expect(nextSort({ key: 'name', asc: true }, 'name')).toEqual({ key: 'name', asc: false })
    expect(nextSort({ key: 'name', asc: true }, 'date')).toEqual({ key: 'date', asc: false })
    expect(nextSort({ key: 'date', asc: false }, 'name')).toEqual({ key: 'name', asc: true })
    expect(nextSort({ key: 'date', asc: false }, 'intensity', true)).toEqual({ key: 'intensity', asc: true })
  })
})

describe('toggleFilter', () => {
  it('drops contradicting chips', () => {
    let f = toggleFilter(new Set(), 'scripted')
    f = toggleFilter(f, 'unscripted')
    expect([...f]).toEqual(['unscripted'])
    f = toggleFilter(f, 'multi')
    expect([...f]).toEqual(['multi'])
    f = toggleFilter(f, 'starred')
    f = toggleFilter(f, 'multi')
    expect([...f]).toEqual(['starred'])
  })

  it('does not mutate its input', () => {
    const f = new Set(['starred'] as const)
    toggleFilter(f, 'starred')
    expect(f.has('starred')).toBe(true)
  })

  it('bands toggle independently', () => {
    const b = toggleBand(toggleBand(new Set(), 'gentle'), 'intense')
    expect([...b].sort()).toEqual(['gentle', 'intense'])
    expect([...toggleBand(b, 'gentle')]).toEqual(['intense'])
  })
})

describe('matching and filtering', () => {
  const vids = [
    entry('Alpha', { starred: true }),
    entry('Beta', { hasScript: false, scriptCount: 0, scriptType: 'none' }),
    entry('Gamma', { scriptCount: 3, scriptType: 'multi', scriptMeta: { creator: 'Zed', tags: ['pmv'] } }),
    entry('Delta', { scriptType: 'merged', userMeta: { tags: ['hmv'] } }),
  ]
  const sums: Record<string, ScriptSummary> = {
    'Alpha.mp4': summary(1.5),
    'Gamma.mp4': summary(2.5),
    'Delta.mp4': summary(4),
  }
  const of = (n: string) => sums[n]

  it('searches names, creators and tags', () => {
    expect(matchesQuery(vids[0], 'alp')).toBe(true)
    expect(matchesQuery(vids[2], 'zed')).toBe(true)
    expect(matchesQuery(vids[3], 'hmv')).toBe(true)
    expect(matchesQuery(vids[1], 'zed')).toBe(false)
  })

  it('searches who made the video, apart from who made the script', () => {
    const v = entry('Clip', { scriptMeta: { creator: 'Zed' }, userMeta: { artist: 'Night Studio' } })
    expect(matchesQuery(v, 'night')).toBe(true)
    expect(matchesQuery(v, 'zed')).toBe(true)
    expect(names(filterEntries([v, vids[0]], { query: 'studio', filters: new Set(), bands: none }, of))).toEqual(['Clip'])
    // creator: is the script's maker only.
    expect(names(filterEntries([v], { query: 'creator:night', filters: new Set(), bands: none }, of))).toEqual([])
  })

  it('applies chips', () => {
    const q = (filters: string[]) => names(filterEntries(vids, { query: '', filters: new Set(filters as any), bands: none }, of))
    expect(q(['scripted'])).toEqual(['Alpha', 'Gamma', 'Delta'])
    expect(q(['unscripted'])).toEqual(['Beta'])
    expect(q(['multi'])).toEqual(['Gamma', 'Delta'])
    expect(q(['starred'])).toEqual(['Alpha'])
  })

  it('filters by intensity band and leaves out unanalysed videos', () => {
    const q = (bands: string[]) => names(filterEntries(vids, { query: '', filters: none, bands: new Set(bands as any) }, of))
    expect(q(['gentle'])).toEqual(['Alpha'])
    expect(q(['medium', 'intense'])).toEqual(['Gamma', 'Delta'])
    expect(bandCounts(vids, of)).toEqual({ gentle: 1, medium: 1, intense: 1 })
  })

  it('counts chips', () => {
    expect(filterCounts(vids)).toEqual({ scripted: 3, multi: 2, starred: 1, unscripted: 1, audio: 0, untagged: 2 })
  })
})

describe('sortEntries', () => {
  it('sorts names naturally', () => {
    const l = [entry('clip 10'), entry('Clip 2'), entry('clip 1')]
    expect(names(sortEntries(l, { key: 'name', asc: true }, () => undefined))).toEqual(['clip 1', 'Clip 2', 'clip 10'])
    expect(names(sortEntries(l, { key: 'name', asc: false }, () => undefined))).toEqual(['clip 10', 'Clip 2', 'clip 1'])
  })

  it('breaks ties by name', () => {
    const l = [entry('b', { duration: 5 }), entry('a', { duration: 5 }), entry('c', { duration: 1 })]
    expect(names(sortEntries(l, { key: 'duration', asc: false }, () => undefined))).toEqual(['a', 'b', 'c'])
  })

  it('puts unanalysed videos last in both directions', () => {
    const sums: Record<string, ScriptSummary> = { 'a.mp4': summary(1, 5), 'b.mp4': summary(3, 4) }
    const of = (n: string) => sums[n]
    const l = () => [entry('z'), entry('a'), entry('b'), entry('y')]
    expect(names(sortEntries(l(), { key: 'intensity', asc: false }, of))).toEqual(['b', 'a', 'y', 'z'])
    expect(names(sortEntries(l(), { key: 'intensity', asc: true }, of))).toEqual(['a', 'b', 'y', 'z'])
    expect(names(sortEntries(l(), { key: 'peak', asc: false }, of))).toEqual(['a', 'b', 'y', 'z'])
  })

  it('queryLibrary leaves the source alone', () => {
    const src = [entry('b'), entry('a')]
    const out = queryLibrary(src, { query: '', filters: none, bands: none, sort: { key: 'name', asc: true } }, () => undefined)
    expect(names(out)).toEqual(['a', 'b'])
    expect(names(src)).toEqual(['b', 'a'])
  })

  it('knows when analyses matter', () => {
    expect(usesSummaries({ bands: none, sort: { key: 'name', asc: true } })).toBe(false)
    expect(usesSummaries({ bands: none, sort: { key: 'peak', asc: true } })).toBe(true)
    expect(usesSummaries({ bands: new Set(['gentle'] as const), sort: { key: 'name', asc: true } })).toBe(true)
  })
})

describe('folders', () => {
  const lib = [
    entry('b', { path: 'Videos/b.mp4', folder: 'Videos' }),
    entry('a', { path: 'Videos/sub/a.mp4', folder: 'Videos' }),
    entry('c', { path: 'Videos/c.mp4', folder: 'Videos' }),
    entry('d', { path: 'Archive/x/d.mp4', folder: 'Archive' }),
    entry('e', { path: 'Videos/sub/e.mp4', folder: 'Videos' }),
  ]
  const q = { query: '', filters: none, bands: none }

  it('sorts by path: each folder together, sub-folders before the files beside them', () => {
    expect(names(sortEntries([...lib], { key: 'path', asc: true }, () => undefined))).toEqual(['d', 'a', 'e', 'b', 'c'])
    expect(names(sortEntries([...lib], { key: 'path', asc: false }, () => undefined))).toEqual(['e', 'a', 'c', 'b', 'd'])
  })

  it('does not slot a sub-folder in among the root files by its name', () => {
    const root = ['a', 'b', 'p', 'q', 'u', 'z'].map(n => entry(`root-${n}`, { path: `Main/${n} root file.mp4`, folder: 'Main' }))
    const one = ['b', 'a'].map(n => entry(`one-${n}`, { path: `Main/one/file ${n}.mp4`, folder: 'Main' }))
    const two = ['c', 'a', 'b'].map(n => entry(`two-${n}`, { path: `Main/two/file ${n}.mp4`, folder: 'Main' }))
    const deep = entry('deep', { path: 'Main/one/inner/x.mp4', folder: 'Main' })
    expect(names(sortEntries([...root, ...two, deep, ...one], { key: 'path', asc: true }, () => undefined))).toEqual([
      'deep',
      'one-a',
      'one-b',
      'two-a',
      'two-b',
      'two-c',
      'root-a',
      'root-b',
      'root-p',
      'root-q',
      'root-u',
      'root-z',
    ])
  })

  it('starts the path sort A→Z', () => {
    expect(nextSort({ key: 'size', asc: false }, 'path')).toEqual({ key: 'path', asc: true })
  })

  it('shows one folder, or all', () => {
    expect(names(filterEntries(lib, { ...q, folder: 'Archive' }, () => undefined))).toEqual(['d'])
    expect(filterEntries(lib, { ...q, folder: null }, () => undefined)).toHaveLength(5)
  })
})

describe('creators', () => {
  const lib = [
    entry('a', { scriptMeta: { creator: 'HalfBaked' } }),
    entry('b', { userMeta: { creator: 'halfbaked ' } }),
    // Saved info wins over what the script says.
    entry('c', { scriptMeta: { creator: 'HalfBaked' }, userMeta: { creator: 'Night Owl' } }),
    entry('d', { userMeta: { creator: 'Night  Owl' } }),
    entry('e', { userMeta: { creator: 'HalfBaked' } }),
    entry('f'),
  ]
  const q = { query: '', filters: none, bands: none }
  const run = (over: Partial<Parameters<typeof filterEntries>[1]>) => names(filterEntries(lib, { ...q, ...over }, () => undefined))

  it('counts each creator once however they are spelled, most videos first', () => {
    expect(creatorCounts(lib)).toEqual([
      { key: 'halfbaked', name: 'HalfBaked', count: 3 },
      { key: 'night owl', name: 'Night Owl', count: 2 },
    ])
  })

  it('shows the videos of any picked creator', () => {
    expect(run({ creators: new Set(['night owl']) })).toEqual(['c', 'd'])
    expect(run({ creators: new Set(['night owl', 'halfbaked']) })).toEqual(['a', 'b', 'c', 'd', 'e'])
    expect(run({ creators: new Set() })).toHaveLength(6)
    const t = toggleCreator(toggleCreator(new Set(), 'halfbaked'), 'night owl')
    expect([...toggleCreator(t, 'halfbaked')]).toEqual(['night owl'])
  })

  it('takes creator: and -creator: in the search, quoted for a name with a space', () => {
    expect(run({ query: 'creator:half' })).toEqual(['a', 'b', 'e'])
    expect(run({ query: 'creator:"night owl"' })).toEqual(['c', 'd'])
    expect(run({ query: '-creator:half' })).toEqual(['c', 'd', 'f'])
    expect(run({ query: 'creator:night d' })).toEqual(['d'])
    expect(parseCreatorSearch('x creator: y')).toEqual({ rest: 'x y', include: [], exclude: [] })
  })
})

describe('sorts by what was played, and the random order', () => {
  const list = () => [entry('b'), entry('d'), entry('a'), entry('c')]
  const marks = playMarks({
    'a.mp4': { totalPlays: 3, finishEvents: [{}], lastPlayedAt: 100 },
    'b.mp4': { totalPlays: 3, finishEvents: [], lastPlayedAt: 300 },
    'c.mp4': { totalPlays: 1, finishEvents: [], lastPlayedAt: 200 },
    'never.mp4': { totalPlays: 0, finishEvents: [], lastPlayedAt: 0 },
  })
  const playsOf = (n: string) => marks.get(n)
  const peek = () => undefined

  it('keeps only videos with something to say in the marks', () => {
    expect(marks.has('never.mp4')).toBe(false)
    expect(marks.get('a.mp4')).toEqual({ plays: 3, finishes: 1, lastPlayedAt: 100 })
  })

  it('most played first, equal counts by name, the same on every re-sort', () => {
    const once = names(sortEntries(list(), { key: 'plays', asc: false }, peek, undefined, { playsOf }))
    expect(once).toEqual(['a', 'b', 'c', 'd'])
    expect(names(sortEntries(list().reverse(), { key: 'plays', asc: false }, peek, undefined, { playsOf }))).toEqual(once)
    expect(names(sortEntries(list(), { key: 'plays', asc: true }, peek, undefined, { playsOf }))).toEqual(['d', 'c', 'a', 'b'])
  })

  it('last played first, and never played last whichever way round', () => {
    expect(names(sortEntries(list(), { key: 'lastPlayed', asc: false }, peek, undefined, { playsOf }))).toEqual(['b', 'c', 'a', 'd'])
    expect(names(sortEntries(list(), { key: 'lastPlayed', asc: true }, peek, undefined, { playsOf }))).toEqual(['a', 'c', 'b', 'd'])
  })

  it('starts the new sorts latest and most first', () => {
    expect(nextSort({ key: 'name', asc: true }, 'lastPlayed').asc).toBe(false)
    expect(nextSort({ key: 'name', asc: true }, 'plays').asc).toBe(false)
  })

  it('random: one seed is one order, kept when the list is filtered; another seed is another', () => {
    const many = () => Array.from({ length: 40 }, (_, i) => entry(`v${i}`))
    const a = names(sortEntries(many(), { key: 'random', asc: true }, peek, undefined, { seed: 7 }))
    expect(names(sortEntries(many().reverse(), { key: 'random', asc: true }, peek, undefined, { seed: 7 }))).toEqual(a)
    expect(a).not.toEqual(names(many()))
    expect(names(sortEntries(many(), { key: 'random', asc: true }, peek, undefined, { seed: 8 }))).not.toEqual(a)
    const some = many().filter((_, i) => i % 3 === 0)
    const kept = new Set(names(some))
    expect(names(sortEntries(some, { key: 'random', asc: true }, peek, undefined, { seed: 7 }))).toEqual(a.filter(n => kept.has(n)))
    expect(shuffleKey('x', 1)).toBe(shuffleKey('x', 1))
  })
})
