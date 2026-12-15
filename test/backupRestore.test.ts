import { Buffer } from 'node:buffer'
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
/** How many records each pluginDb.putMany wrote. */
const putBatches: number[] = []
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
    get: async (key: string) => plugins.get(key),
    keys: async (prefix: string) => [...plugins.keys()].filter(k => k.startsWith(prefix)).sort(),
    entries: async (prefix: string) => [...plugins].filter(([k]) => k.startsWith(prefix)),
    each: async (prefix: string, fn: (k: string, v: unknown) => void) => {
      for (const [k, v] of [...plugins].filter(([k]) => k.startsWith(prefix)))
        fn(k, v)
    },
    putMany: async (records: [string, unknown][]) => {
      putBatches.push(records.length)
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

const { backupErrorMessage, backupFileName, buildBackup, inventory, leftOutOf, openBackup, pluginSizes, restoreBackup, summarize } = await import('~/lib/backup')
const { openZip, ZipTooBig } = await import('~/lib/zip')
const { encodeValue } = await import('~/lib/backupValues')

function clearAll() {
  localStorage.clear()
  for (const o of [written, stored]) {
    for (const k of Object.keys(o))
      delete o[k]
  }
  plugins.clear()
  thumbs.clear()
  putBatches.length = 0
}

/** A backup as it goes through the file: made, then opened as a picked file would be. */
async function throughFile(opts: Parameters<typeof buildBackup>[0] = {}) {
  const made = await buildBackup(opts)
  return { made, ...await openBackup(made.blob) }
}

/** The same bytes? (A deep equal of a big array is slow.) */
function same(a: ArrayBufferLike | ArrayBufferView, b: ArrayBufferLike | ArrayBufferView) {
  const buf = (x: ArrayBufferLike | ArrayBufferView) => ArrayBuffer.isView(x) ? Buffer.from(x.buffer, x.byteOffset, x.byteLength) : Buffer.from(x)
  return buf(a).equals(buf(b))
}

/** Bytes that aren't all the same. */
function noise(n: number, seed = 1): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(n)
  let x = seed
  for (let i = 0; i < n; i++) {
    x = (x * 1103515245 + 12345) >>> 0
    out[i] = x >>> 24
  }
  return out
}

function blobBytes(b: Blob) {
  return new Promise<ArrayBuffer>((resolve) => {
    const r = new FileReader()
    r.onload = () => resolve(r.result as ArrayBuffer)
    r.readAsArrayBuffer(b)
  })
}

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
    const { data: file, files } = await throughFile()
    expect(file.plugins!.entries.map(([k]: [string, unknown]) => k).sort()).toEqual(['data:phsounds:file', 'data:phsounds:sound:slap', 'data:phthreads:matches', 'settings:phthreads'])
    expect(file.plugins!.installed).toEqual([
      { id: 'phthreads', name: 'phthreads', version: '0.3.1', source: 'whatmekota/phthreads' },
      { id: 'mine', name: 'Mine', version: '1.0.0' },
    ])
    expect(summarize(file).plugins).toBe(2)

    plugins.clear()
    const res = await restoreBackup(file, 'merge', files)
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
    expect(new Uint8Array(await blobBytes(back))).toEqual(sound)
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
    const { data: file, files } = await throughFile()
    expect(file.thumbs).toEqual([['a.mp4', 'data:image/jpeg;base64,AAAA']])

    thumbs.clear()
    const res = await restoreBackup(file, 'merge', files)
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

describe('a backup file', () => {
  beforeEach(clearAll)

  /** playmate, as a user with models has it: big bytes, a File, long texts and many small records. */
  function installPlaymate() {
    plugins.set('pkg:playmate', { manifest: { id: 'playmate', name: 'playmate', version: '0.5.0' }, files: {}, installedAt: 1, size: 1, source: 'whatmekota/playmate' })
    plugins.set('settings:playmate', { voice: 'fish', key: 'k' })
    plugins.set('data:playmate:vrm.model.a', noise(3 * 1024 * 1024, 1).buffer)
    plugins.set('data:playmate:vrm.model.b', new File([noise(1024 * 1024, 2)], 'b.vrm', { type: 'model/gltf-binary', lastModified: 9 }))
    plugins.set('data:playmate:wave', { name: 'w', samples: new Float32Array([0.5, -0.25, 1]), pcm: noise(40_000, 3) })
    plugins.set('data:playmate:vrm.clip.long', `HIERARCHY\n${'ROOT hips 0 0 0\n'.repeat(20_000)}`)
    plugins.set('data:playmate:vrm.models', [{ id: 'a', size: 3 * 1024 * 1024 }, { id: 'b', size: 1024 * 1024 }])
    for (let i = 0; i < 1500; i++)
      plugins.set(`data:playmate:award.${String(i).padStart(4, '0')}`, i)
  }

  it('is a zip named for the day, with backup.json and the plugins\' bigger values as files of their own', async () => {
    installPlaymate()
    const made = await buildBackup()
    expect(made.name).toBe(backupFileName())
    expect(made.name).toMatch(/^playhound-backup-\d{4}-\d{2}-\d{2}\.zip$/)
    expect(made.blob.type).toBe('application/zip')
    expect(made.leftOut).toEqual([])
    const zip = await openZip(made.blob)
    const paths = [...zip.items.keys()].sort()
    expect(paths).toContain('backup.json')
    // The model, the File and the PCM as raw bytes; the long text written out; nothing else.
    expect(paths.filter(p => p.endsWith('.bin')).length).toBe(3)
    expect(paths.filter(p => p.endsWith('.json') && p !== 'backup.json')).toHaveLength(1)
    expect(paths.every(p => p === 'backup.json' || p.startsWith('plugins/playmate/'))).toBe(true)
    // Raw bytes, not base64: the file is about the size of what's in it.
    expect(made.blob.size).toBeGreaterThan(4 * 1024 * 1024)
    expect(made.blob.size).toBeLessThan(4.7 * 1024 * 1024)
    const json = await zip.text('backup.json')
    expect(json.length).toBeLessThan(150_000)
    // Only a few bytes stay in it as base64 (the wave's three samples).
    expect(json).not.toMatch(/"b64":"[^"]{100}/)
    const data = JSON.parse(json)
    expect(data).toMatchObject({ _app: 'playhound', _version: 1 })
    expect(data.plugins.entries).toHaveLength(1500 + 6)
    const model = data.plugins.entries.find(([k]: [string]) => k === 'data:playmate:vrm.model.a')[1]
    expect(model).toMatchObject({ $ph: 'file', of: 'ArrayBuffer', size: 3 * 1024 * 1024 })
    expect(same(await zip.bytes(model.path), noise(3 * 1024 * 1024, 1))).toBe(true)
  })

  it('comes back as it was: bytes, files, typed arrays, long texts and every small record', async () => {
    installPlaymate()
    const before = new Map(plugins)
    const { data, files } = await throughFile()
    plugins.clear()
    const res = await restoreBackup(data, 'merge', files)
    expect(res.skipped).toEqual([])
    expect(res.plugins).toBe(1)
    expect(res.pluginsToGet.map(p => p.id)).toEqual(['playmate'])
    for (const [k, v] of before) {
      if (k.startsWith('pkg:'))
        continue
      const back = plugins.get(k)
      if (v instanceof ArrayBuffer)
        expect(back instanceof ArrayBuffer && same(back, v), k).toBe(true)
      else if (!(v instanceof Blob) && !(typeof v === 'object' && v && 'samples' in v))
        expect(back, k).toEqual(v)
    }
    const file = plugins.get('data:playmate:vrm.model.b') as File
    expect([file.name, file.type, file.lastModified, file.size]).toEqual(['b.vrm', 'model/gltf-binary', 9, 1024 * 1024])
    expect(same(await blobBytes(file), noise(1024 * 1024, 2))).toBe(true)
    const wave = plugins.get('data:playmate:wave') as { samples: Float32Array, pcm: Uint8Array }
    expect(wave.samples).toBeInstanceOf(Float32Array)
    expect([...wave.samples]).toEqual([0.5, -0.25, 1])
    expect(same(wave.pcm, noise(40_000, 3))).toBe(true)
  })

  it('is never one JSON text: each record is written on its own', async () => {
    installPlaymate()
    const longest: number[] = []
    const real = JSON.stringify
    const spy = vi.spyOn(JSON, 'stringify').mockImplementation(((v: unknown, ...rest: any[]) => {
      if (v && typeof v === 'object' && '_app' in v)
        throw new Error('stringified the whole backup')
      const out = real(v, ...rest)
      longest.push(out?.length ?? 0)
      return out
    }) as typeof JSON.stringify)
    try {
      const made = await buildBackup()
      expect(made.blob.size).toBeGreaterThan(4 * 1024 * 1024)
    }
    finally {
      spy.mockRestore()
    }
    // The longest is the clip's text, a record of its own; the model never goes through JSON at all.
    expect(Math.max(...longest)).toBeLessThan(400_000)
  })

  it('can leave out large plugin files, and says so', async () => {
    installPlaymate()
    plugins.set('data:playmate:vrm.model.c', noise(6 * 1024 * 1024, 5).buffer)
    plugins.set('data:phsounds:sound:boom', noise(5 * 1024 * 1024 + 1, 6))
    plugins.set('pkg:phsounds', { manifest: { id: 'phsounds', name: 'phsounds', version: '0.2.2' } })

    const sizes = await pluginSizes()
    expect(sizes.map(p => [p.id, p.large])).toEqual([['playmate', 1], ['phsounds', 1]])
    expect(sizes[0].bytes).toBeGreaterThan(10 * 1024 * 1024)
    expect(sizes[0].largeBytes).toBe(6 * 1024 * 1024)

    // Included unless asked.
    expect((await buildBackup()).leftOut).toEqual([])

    const { made, data, files } = await throughFile({ leaveOutLarge: true })
    expect(made.leftOut.map(([k]) => k).sort()).toEqual(['data:phsounds:sound:boom', 'data:playmate:vrm.model.c'])
    expect(made.blob.size).toBeLessThan(5 * 1024 * 1024)
    expect(leftOutOf(data)).toEqual([
      { id: 'phsounds', name: 'phsounds', files: 1, bytes: 5 * 1024 * 1024 + 1 },
      { id: 'playmate', name: 'playmate', files: 1, bytes: 6 * 1024 * 1024 },
    ])
    plugins.clear()
    const res = await restoreBackup(data, 'merge', files)
    expect(res.skipped).toEqual([])
    expect(plugins.has('data:playmate:vrm.model.c')).toBe(false)
    expect(plugins.has('data:phsounds:sound:boom')).toBe(false)
    // The 3 MB model is under the line, so it stays.
    expect(plugins.has('data:playmate:vrm.model.a')).toBe(true)
  })

  it('stops short of 4 GB with a message that says what to do', async () => {
    installPlaymate()
    const err = await buildBackup({ limit: 2 * 1024 * 1024 }).catch(e => e)
    expect(err).toBeInstanceOf(ZipTooBig)
    expect(backupErrorMessage(err, 'export')).toMatch(/over 4 GB.*Leave out large plugin files/)
  })

  it('writes plugin data back in batches, not all at once', async () => {
    for (let i = 0; i < 12; i++)
      plugins.set(`data:playmate:vrm.model.${i}`, noise(4 * 1024 * 1024, i).buffer)
    const { data, files } = await throughFile()
    plugins.clear()
    putBatches.length = 0
    const res = await restoreBackup(data, 'merge', files)
    expect(res.skipped).toEqual([])
    expect(plugins.size).toBe(12)
    expect(putBatches.length).toBeGreaterThan(1)
  })

  it('still restores what it can when one of its files is damaged', async () => {
    plugins.set('data:playmate:vrm.model.a', noise(100_000, 1).buffer)
    plugins.set('data:playmate:vrm.model.b', noise(100_000, 2).buffer)
    plugins.set('settings:playmate', { a: 1 })
    const made = await buildBackup()
    const bytes = new Uint8Array(await blobBytes(made.blob))
    // The first file's data starts after its 30-byte header and name.
    bytes[30 + 'plugins/playmate/0.bin'.length + 10] ^= 0xFF
    const { data, files } = await openBackup(new Blob([bytes]))
    plugins.clear()
    const res = await restoreBackup(data, 'merge', files)
    expect(res.skipped).toEqual(['data:playmate:vrm.model.a (its file is damaged)'])
    expect(plugins.has('data:playmate:vrm.model.b')).toBe(true)
    expect(plugins.get('settings:playmate')).toEqual({ a: 1 })
  })

  it('opens when it was unpacked and packed again inside a folder', async () => {
    plugins.set('data:playmate:vrm.model.a', noise(50_000, 1).buffer)
    const made = await buildBackup()
    const zip = await openZip(made.blob)
    const { ZipWriter } = await import('~/lib/zip')
    const again = new ZipWriter()
    for (const path of zip.items.keys())
      await again.add(`playhound-backup/${path}`, await zip.bytes(path))
    const { data, files } = await openBackup(again.finish())
    plugins.clear()
    await restoreBackup(data, 'merge', files)
    expect(same(plugins.get('data:playmate:vrm.model.a') as ArrayBuffer, noise(50_000, 1))).toBe(true)
  })
})

describe('a .json backup from before 2.4.7', () => {
  beforeEach(clearAll)

  it('opens and restores as it always did, base64 bytes and all', async () => {
    const sound = noise(30_000, 4)
    const old = {
      _app: 'playhound',
      _version: 1,
      _exportedAt: '2026-12-10T10:00:00.000Z',
      _origin: 'http://localhost:6969',
      local: { 'ph:library.starred': '["clip.mp4"]', 'ph:schema': '5' },
      idb: { vidmeta: [['clip.mp4', { tags: ['pov'] }]] },
      plugins: {
        entries: [
          ['settings:phsounds', { volume: 0.5 }],
          ['data:phsounds:sound:slap', await encodeValue(sound.buffer)],
          ['data:phsounds:file', await encodeValue(new File([sound], 's.wav', { type: 'audio/wav', lastModified: 3 }))],
        ],
        installed: [{ id: 'phsounds', name: 'phsounds', version: '0.2.2', source: 'whatmekota/phsounds' }],
      },
      thumbs: [],
    }
    const { data, files } = await openBackup(new Blob([JSON.stringify(old, null, 2)], { type: 'application/json' }))
    expect(files).toBeNull()
    expect(summarize(data)).toEqual({ keys: 2, records: 1, tagged: 1, plugins: 1 })
    expect(leftOutOf(data)).toEqual([])
    const res = await restoreBackup(data, 'merge', files)
    expect(res).toMatchObject({ localKeys: 2, idbRecords: 1, skipped: [], plugins: 1 })
    expect(localStorage.getItem('ph:library.starred')).toBe('["clip.mp4"]')
    expect(same(plugins.get('data:phsounds:sound:slap') as ArrayBuffer, sound)).toBe(true)
    const file = plugins.get('data:phsounds:file') as File
    expect([file.name, file.type, file.lastModified]).toEqual(['s.wav', 'audio/wav', 3])
    expect(plugins.get('settings:phsounds')).toEqual({ volume: 0.5 })
  })

  it('skips a value whose file it doesn\'t have (a backup.json taken out of its zip)', async () => {
    plugins.set('data:playmate:vrm.model.a', noise(50_000, 1).buffer)
    plugins.set('settings:playmate', { a: 1 })
    const zip = await openZip((await buildBackup()).blob)
    const { data, files } = await openBackup(new Blob([await zip.text('backup.json')]))
    expect(files).toBeNull()
    plugins.clear()
    const res = await restoreBackup(data, 'merge', files)
    expect(res.skipped).toEqual(['data:playmate:vrm.model.a (its file is missing)'])
    expect(plugins.get('settings:playmate')).toEqual({ a: 1 })
  })
})

describe('what a backup says when it goes wrong', () => {
  it('in plain words, never "Invalid string length"', async () => {
    expect(backupErrorMessage(new RangeError('Invalid string length'), 'export')).toBe('This backup is too big to make on this device. Leave out large plugin files and try again.')
    expect(backupErrorMessage(new RangeError('Array buffer allocation failed'), 'import')).toBe('This backup is too big to open on this device.')
    expect(backupErrorMessage(new DOMException('full', 'QuotaExceededError'), 'export')).toMatch(/room on this device/)
    expect(backupErrorMessage(null, 'import')).toBe('Import failed')
  })

  it('tells a file that isn\'t a backup, of either kind', async () => {
    const msg = (b: Blob) => openBackup(b).then(() => 'opened', e => backupErrorMessage(e, 'import'))
    expect(await msg(new Blob(['not json at all']))).toBe('That file is not valid JSON')
    expect(await msg(new Blob(['{"some":"json"}']))).toBe('That file is not a playhound backup')
    const { ZipWriter } = await import('~/lib/zip')
    const other = new ZipWriter()
    await other.add('manifest.json', new TextEncoder().encode('{}'))
    expect(await msg(other.finish())).toBe('That file is not a playhound backup')
    expect(await msg(new Blob([new Uint8Array([0x50, 0x4B, 0x03, 0x04, 1, 2, 3])]))).toBe('That zip is damaged or not a playhound backup')
  })
})
