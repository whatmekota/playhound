import { beforeEach, describe, expect, it, vi } from 'vitest'
import { reactive } from 'vue'

// IndexedDB clones what it stores; structuredClone does the same and, like it,
// cannot clone a Proxy.
const written: Record<string, [string, unknown][]> = {}
/** What the stores hold to start with, for an export. */
const stored: Record<string, [string, unknown][]> = {}
/** The plugins store and the thumbnail cache, in memory. */
const plugins = new Map<string, unknown>()
const thumbs = new Map<string, string>()
vi.mock('~/lib/idb', () => ({
  BACKUP_STORES: ['meta', 'playlists', 'vidmeta', 'summaries'],
  PICKED_THUMB_PREFIX: 'thumbAt:',
  PICKED_IMAGE: -1,
  exportStore: vi.fn(async (name: string) => stored[name] ?? []),
  importStore: vi.fn(async (name: string, records: [string, unknown][]) => {
    written[name] = structuredClone(records)
  }),
  countStore: vi.fn(async (name: string) => (stored[name] ?? []).length),
  pluginDb: {
    keys: async (prefix: string) => [...plugins.keys()].filter(k => k.startsWith(prefix)),
    entries: async (prefix: string) => [...plugins].filter(([k]) => k.startsWith(prefix)),
    putMany: async (records: [string, unknown][]) => {
      for (const [k, v] of records)
        plugins.set(k, v)
    },
  },
  thumbDb: {
    get: async (k: string) => thumbs.get(k),
    putMany: async (records: [string, string][]) => {
      for (const [k, v] of records)
        thumbs.set(k, v)
    },
  },
}))

const { createBackup, inventory, restoreBackup, summarize } = await import('~/lib/backup')

function clearAll() {
  localStorage.clear()
  for (const o of [written, stored]) {
    for (const k of Object.keys(o))
      delete o[k]
  }
  plugins.clear()
  thumbs.clear()
}

/** A backup as it goes through the file: written as JSON, read back. */
const throughFile = async () => JSON.parse(JSON.stringify(await createBackup()))

describe('rules in a backup', () => {
  beforeEach(() => localStorage.clear())

  it('are exported with everything else and come back as they were', async () => {
    const { collectLocal } = await import('~/lib/backup')
    const { defaultRulesConfig, normaliseRulesConfig } = await import('~/lib/rules')
    const cfg = defaultRulesConfig()
    cfg.rules[0].enabled = true
    cfg.maxPerMinute = 4
    localStorage.setItem('ph:rules', JSON.stringify(cfg))
    localStorage.setItem('ph:stats.sessions', JSON.stringify({ since: 1, sessions: [] }))
    const local = collectLocal()
    expect(Object.keys(local)).toEqual(expect.arrayContaining(['ph:rules', 'ph:stats.sessions']))

    localStorage.clear()
    await restoreBackup({ _app: 'playhound', _version: 1, _exportedAt: '', _origin: 'x', local, idb: {} }, 'replace')
    expect(normaliseRulesConfig(JSON.parse(localStorage.getItem('ph:rules')!))).toEqual(cfg)
  })
})

describe('restoring a backup', () => {
  beforeEach(() => {
    localStorage.clear()
    for (const k of Object.keys(written))
      delete written[k]
  })

  it('writes video info even when the backup is held in Vue state', async () => {
    const backup = reactive({
      _app: 'playhound',
      _version: 1,
      _exportedAt: '',
      _origin: 'x',
      local: {},
      idb: { vidmeta: [['clip.mp4', { tags: ['pov'], rating: 4 }]] },
    })
    const res = await restoreBackup(backup, 'merge')
    expect(res.skipped).toEqual([])
    expect(res.idbRecords).toBe(1)
    expect(written.vidmeta).toEqual([['clip.mp4', { tags: ['pov'], rating: 4 }]])
  })
})

describe('plugins in a backup', () => {
  beforeEach(clearAll)

  const sound = new Uint8Array([0, 1, 2, 250, 255])
  function installThreads() {
    plugins.set('pkg:phthreads', { manifest: { id: 'phthreads', name: 'phthreads', version: '0.3.1' }, files: { 'index.js': new Blob(['export default () => {}']) }, installedAt: 1, size: 10, source: 'whatmekota/phthreads' })
    plugins.set('pkg:mine', { manifest: { id: 'mine', name: 'Mine', version: '1.0.0' }, files: {}, installedAt: 1, size: 1 })
    plugins.set('settings:phthreads', { autoMatch: true, minScore: 0.6, apiKey: 'k' })
    plugins.set('data:phthreads:matches', { 'clip.mp4': { topic: 1234, at: new Date(5000) }, '$ph': 'not a tag' })
    plugins.set('data:phsounds:sound:slap', sound.buffer.slice(0))
    plugins.set('data:phsounds:file', new File([sound], 'slap.wav', { type: 'audio/wav', lastModified: 7 }))
    // Caches: not in a backup.
    plugins.set('fp:clip.mp4|10|20', 'abc')
    plugins.set('store:releases', { app: '2.4.6', sources: {} })
  }

  it('carry their settings and data, bytes and files too, and come back as they were', async () => {
    installThreads()
    const file = await throughFile()
    expect(file.plugins.entries.map(([k]: [string]) => k).sort()).toEqual(['data:phsounds:file', 'data:phsounds:sound:slap', 'data:phthreads:matches', 'settings:phthreads'])
    expect(file.plugins.installed).toEqual([
      { id: 'phthreads', name: 'phthreads', version: '0.3.1', source: 'whatmekota/phthreads' },
      { id: 'mine', name: 'Mine', version: '1.0.0' },
    ])
    expect(summarize(file).plugins).toBe(2)

    plugins.clear()
    const res = await restoreBackup(file, 'merge')
    expect(res.plugins).toBe(2)
    expect(res.skipped).toEqual([])
    // Neither package came back, so both are to get again; the code was never in the file.
    expect(res.pluginsToGet.map(p => p.id)).toEqual(['phthreads', 'mine'])
    expect([...plugins.keys()].some(k => k.startsWith('pkg:') || k.startsWith('fp:') || k.startsWith('store:'))).toBe(false)

    expect(plugins.get('settings:phthreads')).toEqual({ autoMatch: true, minScore: 0.6, apiKey: 'k' })
    const matches = plugins.get('data:phthreads:matches') as Record<string, any>
    expect(matches.$ph).toBe('not a tag')
    expect(matches['clip.mp4'].at).toBeInstanceOf(Date)
    expect(matches['clip.mp4'].at.getTime()).toBe(5000)
    expect(new Uint8Array(plugins.get('data:phsounds:sound:slap') as ArrayBuffer)).toEqual(sound)
    const back = plugins.get('data:phsounds:file') as File
    expect([back.name, back.type, back.lastModified]).toEqual(['slap.wav', 'audio/wav', 7])
    const bytes = await new Promise<ArrayBuffer>((resolve) => {
      const r = new FileReader()
      r.onload = () => resolve(r.result as ArrayBuffer)
      r.readAsArrayBuffer(back)
    })
    expect(new Uint8Array(bytes)).toEqual(sound)
  })

  it('only ever writes plugins\' settings and data, whatever a file holds', async () => {
    const res = await restoreBackup({
      _app: 'playhound',
      _version: 1,
      _exportedAt: '',
      _origin: 'x',
      local: {},
      idb: {},
      plugins: {
        entries: [['pkg:evil', { manifest: { id: 'evil' } }], ['store:releases', {}], ['settings:fine', { a: 1 }]],
        installed: [{ id: 'evil', name: 'Evil', version: '1', source: 'not a repo' }, { id: 'Bad Id' }],
      },
    }, 'merge')
    expect([...plugins.keys()]).toEqual(['settings:fine'])
    expect(res.skipped).toEqual(['pkg:evil', 'store:releases'])
    // Listed to get again, but with no source a file made up.
    expect(res.pluginsToGet).toEqual([{ id: 'evil', name: 'Evil', version: '1' }])
  })

  it('are counted in what is stored here', async () => {
    installThreads()
    const inv = await inventory()
    expect(inv.plugins).toBe(2)
    expect(inv.idb.find(s => s.store === 'plugins')?.records).toBe(4)
  })
})

describe('a preview picked from a picture', () => {
  beforeEach(clearAll)

  it('travels with a backup; one taken from the video is taken again instead', async () => {
    stored.meta = [['thumbAt:a.mp4', -1], ['thumbAt:b.mp4', 12.5], ['dur:a.mp4', 60]]
    thumbs.set('a.mp4', 'data:image/jpeg;base64,AAAA')
    thumbs.set('b.mp4', 'data:image/jpeg;base64,BBBB')
    thumbs.set('c.mp4', 'data:image/jpeg;base64,CCCC')
    const file = await throughFile()
    expect(file.thumbs).toEqual([['a.mp4', 'data:image/jpeg;base64,AAAA']])

    thumbs.clear()
    const res = await restoreBackup(file, 'merge')
    expect([...thumbs]).toEqual([['a.mp4', 'data:image/jpeg;base64,AAAA']])
    expect(written.meta).toEqual(stored.meta)
    expect(res.idbRecords).toBe(4)
  })
})

describe('a backup from before plugins were in one', () => {
  beforeEach(clearAll)

  it('restores as it always did, and leaves the plugins here alone', async () => {
    plugins.set('settings:phthreads', { minScore: 0.9 })
    plugins.set('pkg:phthreads', { manifest: { id: 'phthreads' } })
    const old = {
      _app: 'playhound',
      _version: 1,
      _exportedAt: '2026-11-01T10:00:00.000Z',
      _origin: 'http://localhost:6969',
      local: { 'ph:library.starred': '["clip.mp4"]', 'ph:schema': '5' },
      idb: { vidmeta: [['clip.mp4', { tags: ['pov'] }]], playlists: [] },
    }
    expect(summarize(old as any)).toEqual({ keys: 2, records: 1, tagged: 1, plugins: 0 })
    const res = await restoreBackup(old, 'merge')
    expect(res).toMatchObject({ localKeys: 2, idbRecords: 1, skipped: [], plugins: 0, pluginsToGet: [] })
    expect(localStorage.getItem('ph:library.starred')).toBe('["clip.mp4"]')
    expect(written.vidmeta).toEqual([['clip.mp4', { tags: ['pov'] }]])
    expect(plugins.get('settings:phthreads')).toEqual({ minScore: 0.9 })
  })
})
