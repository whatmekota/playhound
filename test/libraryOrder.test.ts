import type { SortKey } from '../src/lib/libraryQuery'
import type { VideoEntry } from '../src/stores/libraryStore'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cachesNow } from '../src/lib/libraryCache'
import { sortEntries } from '../src/lib/libraryQuery'
import { storeChanged } from '../src/lib/storeChanges'
import { hydrateLibrary } from '../src/lib/thumbs'
import { useLibraryStore } from '../src/stores/libraryStore'

/**
 * The ordering guard for the library's cache reads: for one fixed folder and
 * fixed caches, what the library lists, what it knows of each entry, and the
 * order under every sort must stay exactly as recorded (the snapshot file
 * beside this test was written by the code before the reads were batched).
 */

const db = vi.hoisted(() => ({
  meta: new Map<string, unknown>(),
  vidmeta: new Map<string, unknown>(),
  /** Single-key reads, counted by store. */
  gets: { meta: 0, vidmeta: 0 },
}))

vi.mock('~/lib/idb', async (orig) => {
  const real = await orig<typeof import('~/lib/idb')>()
  const range = (map: Map<string, unknown>, prefix: string) => [...map].filter(([k]) => k.startsWith(prefix))
  return {
    ...real,
    metaDb: {
      get: async (k: string) => {
        db.gets.meta++
        return db.meta.get(k)
      },
      set: async (k: string, v: unknown) => void db.meta.set(k, v),
      del: async (k: string) => void db.meta.delete(k),
      range: async (prefix: string) => range(db.meta, prefix),
    },
    videoMetaDb: {
      get: async (k: string) => {
        db.gets.vidmeta++
        return db.vidmeta.get(k)
      },
      set: async (k: string, v: unknown) => void db.vidmeta.set(k, v),
      del: async (k: string) => void db.vidmeta.delete(k),
      all: async () => [...db.vidmeta],
    },
    thumbDb: { get: async () => undefined, set: async () => {}, del: async () => {}, putMany: async () => {} },
  }
})

const MERGED = JSON.stringify({ actions: [{ at: 0, pos: 0 }], axes: [{ id: 'R1', actions: [{ at: 0, pos: 50 }] }, { id: 'R2', actions: [{ at: 0, pos: 50 }] }] })
const PLAIN = JSON.stringify({ actions: [{ at: 0, pos: 0 }, { at: 500, pos: 100 }] })

function fileAt(path: string, bytes: number, modified: number, body?: string) {
  const f = new File([body ?? 'x'.repeat(bytes)], path.split('/').pop()!, { lastModified: modified })
  Object.defineProperty(f, 'webkitRelativePath', { value: path })
  return f
}

/** One folder: videos with and without scripts, scripted and loose audio, a merged script, same names in two folders. */
function fixture() {
  return [
    fileAt('Lib/b/Zulu.mp4', 900, 5000),
    fileAt('Lib/b/Zulu.funscript', 0, 5000, PLAIN),
    fileAt('Lib/a/alpha 10.mp4', 300, 9000),
    fileAt('Lib/a/alpha 2.mp4', 310, 1000),
    fileAt('Lib/a/alpha 2.funscript', 0, 1000, MERGED),
    fileAt('Lib/a/alpha 2.roll.funscript', 0, 1000, PLAIN),
    fileAt('Lib/Bravo.mkv', 120, 7000),
    fileAt('Lib/Bravo.funscript', 0, 7000, MERGED),
    fileAt('Lib/Bravo (soft).funscript', 0, 7000, PLAIN),
    fileAt('Lib/a/sub/Charlie.webm', 640, 3000),
    fileAt('Lib/a/sub/Charlie.funscript', 0, 3000, MERGED),
    fileAt('Lib/b/Charlie.mp4', 641, 3001),
    fileAt('Lib/audio/Whisper.m4a', 55, 8000),
    fileAt('Lib/audio/Whisper.funscript', 0, 8000, PLAIN),
    fileAt('Lib/audio/Song.flac', 77, 8500),
    fileAt('Lib/Delta.mp4', 500, 2000),
    fileAt('Lib/Delta.estim.mp3', 20, 2000),
    fileAt('Lib/Echo.mp4', 500, 2000),
    fileAt('Lib/Echo.en.srt', 10, 2000),
    fileAt('Lib/notes.txt', 5, 1),
  ]
}

const SUMMARIES: Record<string, { meanSpeed: number, peakSpeed: number }> = {
  'Zulu.mp4': { meanSpeed: 0.4, peakSpeed: 2 },
  'Bravo.mkv': { meanSpeed: 1.2, peakSpeed: 1.5 },
  'Charlie.webm': { meanSpeed: 0.4, peakSpeed: 3 },
  'Whisper.m4a': { meanSpeed: 0.1, peakSpeed: 0.2 },
}
const TASTE: Record<string, number> = { 'Delta.mp4': 0.9, 'Echo.mp4': 0.9, 'Zulu.mp4': 0.2, 'alpha 2.mp4': 0.5 }

/** The caches as a visit before this one left them. */
function warmCaches(files: File[]) {
  const key = (f: File) => `${f.name}|${f.size}|${f.lastModified}`
  const by = (path: string) => files.find(f => f.webkitRelativePath === path)!
  const durations: Record<string, number> = {
    'Lib/b/Zulu.mp4': 610.5,
    'Lib/a/alpha 10.mp4': 45,
    'Lib/a/alpha 2.mp4': 45,
    'Lib/Bravo.mkv': 1800,
    'Lib/a/sub/Charlie.webm': 90,
    'Lib/b/Charlie.mp4': 12,
    'Lib/audio/Whisper.m4a': 300,
    'Lib/audio/Song.flac': 200,
    'Lib/Delta.mp4': 0.5,
    'Lib/Echo.mp4': 3600,
  }
  for (const [path, secs] of Object.entries(durations))
    db.meta.set(`dur:${key(by(path))}`, secs)
  db.meta.set(`dim:${key(by('Lib/b/Zulu.mp4'))}`, [1920, 1080])
  db.meta.set(`dim:${key(by('Lib/Bravo.mkv'))}`, [3840, 1920])
  // Known scripts: one merged, one plain. Bravo's and Charlie's have never been read.
  db.meta.set(`sniff:${key(by('Lib/b/Zulu.funscript'))}`, { merged: false, channels: ['L0'] })
  db.meta.set(`sniff:${key(by('Lib/audio/Whisper.funscript'))}`, { merged: true, channels: ['L0', 'R1', 'R2'] })
  // Other things kept in the same store must not get in the way.
  db.meta.set('thumbAt:Zulu.mp4', 12)
  db.meta.set('durable', 1)
  db.vidmeta.set('Zulu.mp4', { tags: ['pov'], rating: 4 })
  db.vidmeta.set('Charlie.webm', { tags: ['vr'], creator: 'someone' })
  db.vidmeta.set('Whisper.m4a', { notes: 'quiet' })
  db.vidmeta.set('Gone.mp4', { tags: ['old'] })
}

let stamp = 0
const SORTS: SortKey[] = ['name', 'path', 'size', 'date', 'duration', 'intensity', 'peak', 'type']

/** Picture sizes are left out: they used to be read only when asked for, and now come with the lengths. */
function describeEntry(v: VideoEntry) {
  return {
    path: v.path,
    kind: v.kind ?? 'video',
    duration: v.duration,
    scriptType: v.scriptType,
    scriptCount: v.scriptCount,
    altCount: v.altCount,
    channels: v.channels ?? null,
    scripts: v.scriptFiles.map(f => f.name),
    userMeta: v.userMeta ?? null,
    subtitles: v.subtitles?.map(s => s.file.name) ?? null,
    stim: v.stimTracks?.map(s => s.file.name) ?? null,
  }
}

async function load() {
  const files = fixture()
  warmCaches(files)
  const lib = useLibraryStore()
  await lib.setFiles(files)
  const shownFirst = lib.videos.map(v => v.path)
  await hydrateLibrary(lib.videos, ++stamp)
  // Scripts never read before are checked in the background; lengths fill in after the saved info.
  await vi.waitFor(() => {
    expect(lib.videos.find(v => v.name === 'Bravo.mkv')!.channels).toBeTruthy()
    expect(lib.videos.find(v => v.path === 'Lib/a/sub/Charlie.webm')!.channels).toBeTruthy()
    expect(lib.videos.filter(v => v.duration === null).map(v => v.path)).toEqual([])
  }, { timeout: 4000 })
  return { lib, shownFirst }
}

beforeEach(() => {
  localStorage.clear()
  db.meta.clear()
  db.vidmeta.clear()
  db.gets.meta = 0
  db.gets.vidmeta = 0
  setActivePinia(createPinia())
  globalThis.URL.createObjectURL = vi.fn(() => `blob:${Math.random()}`)
  globalThis.URL.revokeObjectURL = vi.fn()
})

describe('library order and contents with warm caches (guard)', () => {
  it('lists the same entries, knowing the same of each', async () => {
    const { lib, shownFirst } = await load()
    expect(shownFirst).toMatchSnapshot('published order')
    expect(lib.videos.map(v => v.path)).toEqual(shownFirst)
    expect(lib.videos.map(describeEntry)).toMatchSnapshot('entries')
  })

  it('sorts the same under every sort key, both ways', async () => {
    const { lib } = await load()
    const summaryOf = (name: string) => SUMMARIES[name] as any
    const tasteOf = (v: VideoEntry) => TASTE[v.name]
    const orders: Record<string, string[]> = {}
    for (const key of SORTS) {
      for (const asc of [true, false])
        orders[`${key} ${asc ? 'asc' : 'desc'}`] = sortEntries([...lib.videos], { key, asc }, summaryOf, tasteOf).map(v => v.path)
    }
    expect(orders).toMatchSnapshot('orders')
  })
})

describe('reading the caches whole', () => {
  it('has lengths, sizes, saved info and known scripts on the entries when the list shows, with no lookup per entry', async () => {
    const files = fixture()
    warmCaches(files)
    const lib = useLibraryStore()
    await lib.setFiles(files)
    const zulu = lib.videos.find(v => v.name === 'Zulu.mp4')!
    expect(zulu.duration).toBe(610.5)
    expect([zulu.width, zulu.height]).toEqual([1920, 1080])
    expect(zulu.userMeta).toEqual({ tags: ['pov'], rating: 4 })
    expect(zulu.channels).toEqual(['L0'])
    expect(lib.videos.find(v => v.name === 'Whisper.m4a')!.scriptType).toBe('merged')
    expect(lib.videos.every(v => v.duration !== null)).toBe(true)
    // Scripts never read are not waited for.
    expect(lib.videos.find(v => v.name === 'Bravo.mkv')!.channels).toBeUndefined()

    await hydrateLibrary(lib.videos, ++stamp)
    await vi.waitFor(() => expect(lib.videos.find(v => v.name === 'Bravo.mkv')!.scriptType).toBe('merged'))
    expect(db.gets).toEqual({ meta: 0, vidmeta: 0 })
    // What was read from the two new scripts is remembered under the old key format.
    const bravo = files.find(f => f.name === 'Bravo.funscript')!
    expect(db.meta.get(`sniff:Bravo.funscript|${bravo.size}|7000`)).toMatchObject({ merged: true })
  })

  it('keeps its copy in step with what is written, and reads again after a restore', async () => {
    const files = fixture()
    warmCaches(files)
    const lib = useLibraryStore()
    await lib.setFiles(files)
    const caches = cachesNow()!
    expect(caches.userMeta.get('Gone.mp4')).toEqual({ tags: ['old'] })
    expect(caches.dur.size).toBe(10)

    // Saved info written anywhere in the app (lib/idb tells lib/storeChanges).
    storeChanged('vidmeta', 'Delta.mp4', { tags: ['new'] })
    storeChanged('vidmeta', 'Gone.mp4', undefined)
    expect(caches.userMeta.get('Delta.mp4')).toEqual({ tags: ['new'] })
    expect(caches.userMeta.has('Gone.mp4')).toBe(false)

    // A file that changed is a new entry: it gets what was just written.
    const delta = fixture().find(f => f.name === 'Delta.mp4')!
    await lib.setFiles(files.map(f => (f.name === 'Delta.mp4' ? delta : f)))
    expect(lib.videos.find(v => v.name === 'Delta.mp4')!.userMeta).toEqual({ tags: ['new'] })
    expect(lib.videos.find(v => v.name === 'Zulu.mp4')!.duration).toBe(610.5)

    // A backup restored over the store: the copy is dropped and read again.
    db.vidmeta.set('Echo.mp4', { rating: 5 })
    storeChanged('vidmeta', null)
    expect(cachesNow()).toBeNull()
    const echo = fixture().find(f => f.name === 'Echo.mp4')!
    await lib.setFiles(files.map(f => (f.name === 'Echo.mp4' ? echo : f)))
    expect(lib.videos.find(v => v.name === 'Echo.mp4')!.userMeta).toEqual({ rating: 5 })
    expect(db.gets).toEqual({ meta: 0, vidmeta: 0 })
  })
})
