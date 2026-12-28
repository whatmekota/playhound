import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { clearLoadNotes, loadNotes } from '../src/lib/android/loadLog'
import { NativeFile } from '../src/lib/android/nativeFile'
import { packListing, saveDelay, settleListing, SNAPSHOT_PREFIX, unpackListing } from '../src/lib/android/snapshot'
import { filePath, rememberPath } from '../src/lib/browserApi'
import { useLibraryStore } from '../src/stores/libraryStore'

/**
 * The Android app's saved library listing: what is kept and brought back,
 * and how the library store shows it at start and settles it against the
 * folders read behind it. The folders here are stand-ins for a picked tree
 * (android/folders.ts AndroidTree): no phone, no plugin.
 */

const db = vi.hoisted(() => ({ meta: new Map<string, unknown>(), handles: [] as unknown[] }))

vi.mock('~/lib/idb', async (orig) => {
  const real = await orig<typeof import('~/lib/idb')>()
  const none = { get: async () => undefined, set: async () => {}, del: async () => {}, all: async () => [] }
  return {
    ...real,
    metaDb: {
      get: async (k: string) => db.meta.get(k),
      set: async (k: string, v: unknown) => void db.meta.set(k, v),
      del: async (k: string) => void db.meta.delete(k),
      range: async (prefix: string) => [...db.meta].filter(([k]) => k.startsWith(prefix)),
    },
    videoMetaDb: none,
    summaryDb: { ...none, all: async () => ({}) },
    handleDb: { get: async () => db.handles[0], set: async () => {}, getList: async () => db.handles, setList: async () => {}, del: async () => {} },
  }
})

vi.mock('~/lib/android/folders', () => ({ ensureMediaServer: async () => {}, reviveTree: (x: unknown) => x, isAndroidTree: () => false, releaseTree: async () => {} }))

interface Listed { rel: string, size: number, modified: number }

const TREE = 'content://com.android.externalstorage.documents/tree/primary%3AClips'
const docUri = (rel: string) => `${TREE}/document/primary%3AClips%2F${encodeURIComponent(rel)}`

function nativeFiles(label: string, listing: readonly Listed[]): File[] {
  return listing.map((l) => {
    const f = new NativeFile({ uri: docUri(l.rel), name: l.rel.split('/').pop()!, size: l.size, modified: l.modified, mime: l.rel.endsWith('.mp4') ? 'video/mp4' : 'application/octet-stream' })
    rememberPath(f, `${label}/${l.rel}`)
    return f
  })
}

const LISTING: Listed[] = [
  { rel: 'b/Zulu.mp4', size: 900, modified: 5000 },
  { rel: 'a/alpha.mp4', size: 300, modified: 9000 },
  { rel: 'a/sub/Charlie.mp4', size: 640, modified: 3000 },
  { rel: 'b/Charlie.mp4', size: 641, modified: 3001 },
  { rel: 'Song.m4a', size: -1, modified: 0 },
]

/** A picked folder as the library store sees one. `gate` holds a read back until it is let go. */
function fakeTree(uri = TREE, name = 'Clips') {
  const tree = {
    androidTree: true,
    uri,
    name,
    perm: 'granted' as PermissionState,
    listing: LISTING as Listed[],
    reads: 0,
    fail: false,
    gate: null as Promise<void> | null,
    queryPermission: async () => tree.perm,
    requestPermission: async () => tree.perm,
    async collectFiles(label: string) {
      tree.reads++
      await tree.gate
      if (tree.fail)
        throw new Error('The folder could not be read')
      // In whatever order the walk came back.
      return nativeFiles(label, [...tree.listing].reverse())
    },
  }
  return tree
}

function gate() {
  let open!: () => void
  const wait = new Promise<void>(r => (open = r))
  return { wait, open }
}

/** A start: a new library store over what the last one left in the database. */
function start() {
  setActivePinia(createPinia())
  return useLibraryStore()
}

const saved = () => db.meta.get(SNAPSHOT_PREFIX + TREE)
const paths = (lib: ReturnType<typeof useLibraryStore>) => lib.videos.map(v => v.path)

/** A first start (no saved listing yet), and the listing it leaves. */
async function firstStart(tree: ReturnType<typeof fakeTree>) {
  db.handles = [tree]
  const lib = start()
  expect(await lib.restoreFolder()).toBe(true)
  await vi.waitFor(() => expect(saved()).toBeTruthy(), { timeout: 4000 })
  return lib
}

beforeEach(() => {
  localStorage.clear()
  db.meta.clear()
  db.handles = []
  clearLoadNotes()
  saveDelay.ms = 20
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  globalThis.URL.createObjectURL = vi.fn(() => `blob:${Math.random()}`)
  globalThis.URL.revokeObjectURL = vi.fn()
})

describe('a saved listing', () => {
  it('comes back as the same files: path, address, size, date and name', () => {
    const files = nativeFiles('Clips (2)', LISTING)
    const text = packListing('Clips (2)', files, 123)!
    const back = unpackListing(text, 'Clips (2)')!
    expect(back.map(f => [filePath(f), (f as NativeFile).nativeUri, f.size, f.lastModified, f.name, f.type]))
      .toEqual(files.map(f => [filePath(f), (f as NativeFile).nativeUri, f.size, f.lastModified, f.name, f.type]))
    expect(back.every(f => f instanceof NativeFile)).toBe(true)
    // The shared start of the addresses is kept once.
    expect(text.split(TREE).length).toBe(2)
  })

  it('is not used under another label, from another version, or when damaged', () => {
    const text = packListing('Clips', nativeFiles('Clips', LISTING))!
    expect(unpackListing(text, 'Clips (2)')).toBeNull()
    expect(unpackListing(text.replace('"v":1', '"v":2'), 'Clips')).toBeNull()
    expect(unpackListing(text.slice(0, -20), 'Clips')).toBeNull()
    expect(unpackListing(JSON.stringify({ v: 1, label: 'Clips', at: 1, base: '', files: [['a.mp4', 'x', '12', 0, '']] }), 'Clips')).toBeNull()
    expect(unpackListing(undefined, 'Clips')).toBeNull()
    expect(unpackListing(packListing('Clips', [])!, 'Clips')).toEqual([])
  })

  it('is not made of files that are not the app\'s own, or that sit under another label', () => {
    expect(packListing('Clips', [new File(['x'], 'a.mp4')])).toBeNull()
    expect(packListing('Other', nativeFiles('Clips', LISTING))).toBeNull()
  })
})

describe('a folder read again, settled against what it had', () => {
  const f = (path: string, size = 1, lastModified = 1) => ({ path, size, lastModified })
  const pathOf = (x: { path: string }) => x.path

  it('is the very list it had when nothing came, went or changed, whatever order it was read in', () => {
    const had = [f('a'), f('b'), f('c')]
    expect(settleListing(had, [f('c'), f('a'), f('b')], pathOf)).toBe(had)
  })

  it('keeps what stayed, in its old order, with what is new after it and nothing twice', () => {
    const had = [f('a'), f('b'), f('c'), f('d')]
    const next = settleListing(had, [f('e'), f('d'), f('c', 2), f('a')], pathOf)
    expect(next.map(pathOf)).toEqual(['a', 'd', 'e', 'c'])
    expect(next[0]).toBe(had[0])
    expect(next[1]).toBe(had[3])
    expect(next[3]).not.toBe(had[2])
  })
})

describe('starting from the saved listing', () => {
  it('saves the listing after the folders are read, and shows it at the next start before they are read again', async () => {
    const tree = fakeTree()
    const first = await firstStart(tree)
    expect(tree.reads).toBe(1)
    expect(first.refreshing).toBe(false)
    expect(loadNotes().at(-1)).toMatchObject({ kind: 'start', snapshot: 'none' })
    const listed = paths(first)
    expect(listed).toEqual(['Clips/a/alpha.mp4', 'Clips/b/Charlie.mp4', 'Clips/a/sub/Charlie.mp4', 'Clips/b/Zulu.mp4'])

    // The next start: the folder takes its time, the library does not wait for it.
    const g = gate()
    tree.gate = g.wait
    const lib = start()
    expect(await lib.restoreFolder()).toBe(true)
    expect(lib.restoring).toBe(false)
    expect(lib.refreshing).toBe(true)
    expect(paths(lib)).toEqual(listed)
    expect(lib.videos.every(v => v.file instanceof NativeFile)).toBe(true)
    expect(lib.needsReconnect).toBe(false)

    // Things get selected, queued and played meanwhile.
    const stamp = lib.loadedAt
    const entries = [...lib.videos]
    const kept = saved()
    g.open()
    await vi.waitFor(() => expect(lib.refreshing).toBe(false))
    expect(tree.reads).toBe(2)
    // Nothing changed: the library was not built again, and every entry is the one it was.
    expect(lib.loadedAt).toBe(stamp)
    expect(lib.videos.every((v, i) => v === entries[i])).toBe(true)
    expect(loadNotes().map(n => n.kind).slice(-2)).toEqual(['snapshot', 'refresh'])
    expect(loadNotes().at(-1)).toMatchObject({ same: true })
    // And the same listing is not written a second time.
    await new Promise(r => setTimeout(r, 120))
    expect(saved()).toBe(kept)
  })

  it('takes what came and went once the folders are read, without doubles and keeping the entries that stayed', async () => {
    const tree = fakeTree()
    await firstStart(tree)

    // Outside the app: one file deleted, one added, one replaced by a bigger one.
    tree.listing = [
      ...LISTING.filter(l => l.rel !== 'b/Zulu.mp4' && l.rel !== 'a/alpha.mp4'),
      { rel: 'a/alpha.mp4', size: 999, modified: 9999 },
      { rel: 'New.mp4', size: 5, modified: 1 },
    ]
    const g = gate()
    tree.gate = g.wait
    const lib = start()
    await lib.restoreFolder()
    expect(paths(lib)).toContain('Clips/b/Zulu.mp4')
    const charlie = lib.videos.find(v => v.path === 'Clips/a/sub/Charlie.mp4')!
    const other = lib.videos.find(v => v.path === 'Clips/b/Charlie.mp4')!
    const alpha = lib.videos.find(v => v.path === 'Clips/a/alpha.mp4')!

    g.open()
    await vi.waitFor(() => expect(lib.refreshing).toBe(false))
    expect(paths(lib)).toEqual(['Clips/a/alpha.mp4', 'Clips/b/Charlie.mp4', 'Clips/a/sub/Charlie.mp4', 'Clips/New.mp4'])
    expect(new Set(paths(lib)).size).toBe(lib.videos.length)
    // What did not change is the very entry it was, in the place it was (the two of one name do not swap).
    expect(lib.videos.find(v => v.path === 'Clips/a/sub/Charlie.mp4')).toBe(charlie)
    expect(lib.videos.find(v => v.path === 'Clips/b/Charlie.mp4')).toBe(other)
    // A file that changed is read as new.
    expect(lib.videos.find(v => v.path === 'Clips/a/alpha.mp4')).not.toBe(alpha)
    expect(lib.videos.find(v => v.path === 'Clips/a/alpha.mp4')!.file.size).toBe(999)
    expect(loadNotes().at(-1)).toMatchObject({ kind: 'refresh', same: false, added: 2, removed: 2 })

    // The listing kept for next time is the new one.
    await vi.waitFor(() => expect(String(saved())).toContain('New.mp4'), { timeout: 4000 })
    expect(String(saved())).not.toContain('Zulu')
  })

  it('shows nothing of a folder whose grant is gone, drops its listing, and asks to reconnect as before', async () => {
    const tree = fakeTree()
    await firstStart(tree)
    tree.perm = 'denied'
    const lib = start()
    expect(await lib.restoreFolder()).toBe(false)
    expect(lib.videos).toEqual([])
    expect(lib.needsReconnect).toBe(true)
    expect(lib.refreshing).toBe(false)
    expect(saved()).toBeUndefined()
    expect(tree.reads).toBe(1)
    expect(loadNotes().at(-1)).toMatchObject({ kind: 'start', snapshot: 'no grant' })
  })

  it('takes the list away again when the folders cannot be read behind it', async () => {
    const tree = fakeTree()
    await firstStart(tree)
    const g = gate()
    tree.gate = g.wait
    tree.fail = true
    const lib = start()
    await lib.restoreFolder()
    expect(lib.videos.length).toBe(4)
    g.open()
    await vi.waitFor(() => expect(lib.refreshing).toBe(false))
    expect(lib.videos).toEqual([])
    expect(lib.needsReconnect).toBe(true)
    expect(saved()).toBeUndefined()
  })

  it('reads the folders as before when the listing does not fit, and with the setting off, where it is dropped', async () => {
    const tree = fakeTree()
    await firstStart(tree)

    // Damaged: read the folders, as if there were none.
    db.meta.set(SNAPSHOT_PREFIX + TREE, '{"v":1,')
    let lib = start()
    expect(await lib.restoreFolder()).toBe(true)
    expect(lib.refreshing).toBe(false)
    expect(tree.reads).toBe(2)
    expect(lib.videos.length).toBe(4)
    await vi.waitFor(() => expect(String(saved())).toContain('Zulu'), { timeout: 4000 })

    // Off: not used, and what was kept goes.
    lib.setSnapshot(false)
    await vi.waitFor(() => expect(saved()).toBeUndefined())
    lib = start()
    expect(lib.snapshotOn).toBe(false)
    expect(await lib.restoreFolder()).toBe(true)
    expect(lib.refreshing).toBe(false)
    expect(tree.reads).toBe(3)
    expect(loadNotes().at(-1)).toMatchObject({ kind: 'start', snapshot: 'off' })
    await new Promise(r => setTimeout(r, 120))
    expect(saved()).toBeUndefined()
  })

  it('leaves what was read alone when the library got other folders meanwhile', async () => {
    const tree = fakeTree()
    await firstStart(tree)
    const g = gate()
    tree.gate = g.wait
    const lib = start()
    await lib.restoreFolder()
    await vi.waitFor(() => expect(tree.reads).toBe(2))
    await lib.forgetFolder()
    g.open()
    await vi.waitFor(() => expect(lib.refreshing).toBe(false))
    expect(lib.videos).toEqual([])
    expect(lib.folders).toEqual([])
    await new Promise(r => setTimeout(r, 120))
    expect(saved()).toBeUndefined()
  })
})

describe('a rescan a plugin asks for', () => {
  it('reads again after one already under way, and calls made meanwhile share it', async () => {
    const tree = fakeTree()
    await firstStart(tree)
    const g = gate()
    tree.gate = g.wait
    const lib = start()
    await lib.restoreFolder()
    await vi.waitFor(() => expect(tree.reads).toBe(2))
    const asked = [lib.rescanFresh(), lib.rescanFresh()]
    await new Promise(r => setTimeout(r, 20))
    expect(tree.reads).toBe(2)
    tree.listing = [...LISTING, { rel: 'New.mp4', size: 5, modified: 1 }]
    g.open()
    await Promise.all(asked)
    expect(tree.reads).toBe(3)
    expect(lib.videos.some(v => v.name.includes('New.mp4'))).toBe(true)
  })
})

describe('a rescan that finds nothing new', () => {
  it('does not build the library again', async () => {
    const tree = fakeTree()
    const lib = await firstStart(tree)
    const stamp = lib.loadedAt
    const entries = [...lib.videos]
    await lib.rescan()
    expect(tree.reads).toBe(2)
    expect(lib.loadedAt).toBe(stamp)
    expect(lib.videos.every((v, i) => v === entries[i])).toBe(true)

    tree.listing = [...LISTING, { rel: 'New.mp4', size: 5, modified: 1 }]
    await lib.rescan()
    expect(lib.loadedAt).toBeGreaterThanOrEqual(stamp)
    expect(paths(lib)).toContain('Clips/New.mp4')
    expect(lib.videos.find(v => v.path === entries[0].path)).toBe(entries[0])
  })
})
