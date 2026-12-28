import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The page's side of downloads saved by the backend (the desktop app): a stand-in backend answers here,
// and the library folder is a map in memory. Nothing touches the disk, the proxy or the forum.

const files = new Map<string, unknown[]>()
const dir = {
  name: 'Saved',
  queryPermission: async () => 'granted',
  requestPermission: async () => 'granted',
  getFileHandle: async (name: string, o?: { create?: boolean }) => {
    if (!files.has(name) && !o?.create)
      throw new DOMException('missing', 'NotFoundError')
    if (!files.has(name))
      files.set(name, [])
    return {
      // The scripts are written in one go: write, then close.
      createWritable: async () => ({ write: async (c: unknown) => { files.get(name)!.push(c) }, close: async () => {}, abort: async () => {} }),
      getFile: async () => new Blob(files.get(name)! as BlobPart[]),
    }
  },
  removeEntry: async (name: string) => { files.delete(name) },
  async* entries() {
    for (const name of [...files.keys()])
      yield [name, { kind: 'file', getFile: async () => new Blob(files.get(name)! as BlobPart[]) }]
  },
}
vi.mock('~/stores/libraryStore', () => ({
  useLibraryStore: () => ({ writableFolder: async () => dir, rescan: async () => {}, videos: [], folders: ['Saved'], rootPaths: ['Y:\\o'] }),
}))
vi.mock('~/lib/idb', () => ({
  handleDb: { get: async () => undefined, set: async () => {}, del: async () => {} },
  videoMetaDb: { get: async () => undefined, set: async () => {} },
}))

const BACKEND = 'http://127.0.0.1:7071/downloads'

/** A backend job as GET /downloads lists it. */
function backendJob(id: string, o: Record<string, unknown>) {
  return { id, name: 'Clip.mp4', phase: 'queued', received: 0, total: null, written: 0, resumedFrom: 0, speed: 0, threads: [], pieces: [], ranges: false, route: null, resumable: false, startedAt: 1, activeMs: 0, handled: false, meta: null, ...o }
}

/** The stand-in backend: its list, what it was asked, and how it answers a new download. */
let listed: any[] = []
let asked: { method: string, url: string, body: any }[] = []
let onAdd: (body: any) => { status: number, body: any }

function request(key: string) {
  return {
    key,
    title: 'Clip',
    source: { url: 'http://127.0.0.1:7071/media/abc', kind: 'file', label: 'Original', height: 0, size: 1000 } as any,
    scripts: [{ filename: 'Clip.funscript', base: 'Clip', suffix: 'default' }],
    fetchScripts: async () => [new File(['{}'], 'Clip.funscript')],
    topicId: 42,
    link: { url: 'https://pixeldrain.com/u/x' },
  } as any
}

let dl: typeof import('~/composables/usePostDownload')

beforeEach(async () => {
  localStorage.clear()
  files.clear()
  listed = []
  asked = []
  onAdd = () => ({ status: 500, body: { error: 'not set' } })
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    asked.push({ method, url, body })
    const json = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } })
    if (url.endsWith('/routes'))
      return new Response('', { status: 404 })
    if (url.startsWith('http://127.0.0.1:7071/media/'))
      return new Response(new Uint8Array([0]), { status: 206, headers: { 'content-type': 'video/mp4', 'content-range': 'bytes 0-0/1000' } })
    if (url === BACKEND && method === 'GET')
      return json(200, { jobs: listed, prefs: {}, quotas: [] })
    if (url === BACKEND && method === 'POST') {
      const a = onAdd(body)
      return json(a.status, a.body)
    }
    if (url.startsWith(`${BACKEND}/prefs`))
      return json(200, { prefs: {} })
    const m = /\/downloads\/([\w-]+)\/\w+$/.exec(url)
    if (m && method === 'POST')
      return json(200, listed.find(j => j.id === m[1]) ?? {})
    return json(404, { error: 'no' })
  })
  vi.resetModules()
  dl = await import('~/composables/usePostDownload')
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('downloads the backend saves', () => {
  it('follows the one already saved when the backend refuses a second copy, and leaves no stray script behind', async () => {
    const saved = backendJob('B1', { phase: 'done', saved: 'Clip.mp4', total: 1000, meta: { clientKey: 'k', topicId: 42, files: ['Clip.funscript'], library: true } })
    onAdd = (body) => {
      // The page says which video this is and asks for no copy.
      expect(body.meta.clientKey).toBe('k')
      expect(body.anyway).toBe(false)
      listed = [saved]
      return { status: 409, body: { error: 'Already downloaded as Clip.mp4', duplicate: true, job: saved } }
    }
    const job = await dl.downloadPost(request('k'))
    expect(job.phase).toBe('done')
    expect(job.had?.where).toBe('Clip.mp4 in Saved')
    expect(job.error).toBeUndefined()
    // The script written for the second copy went again.
    expect([...files.keys()]).toEqual([])
    expect(asked.filter(a => a.method === 'POST' && a.url === BACKEND)).toHaveLength(1)
  })

  it('never brings back a cancelled one the backend still lists for a moment', async () => {
    onAdd = (body) => {
      const j = backendJob('J1', { meta: body.meta, queuePosition: 1 })
      listed = [j]
      return { status: 200, body: j }
    }
    const going = dl.downloadPost(request('k'))
    await vi.waitFor(() => expect(dl.downloads.get('k')?.phase).toBe('queued'))
    dl.cancelDownload('k')
    expect(dl.downloads.has('k')).toBe(false)
    expect(asked.some(a => a.url === `${BACKEND}/J1/cancel` && a.method === 'POST')).toBe(true)
    // The backend's next list still has it: it stays off this one.
    const polls = asked.filter(a => a.method === 'GET' && a.url === BACKEND).length
    await vi.waitFor(() => expect(asked.filter(a => a.method === 'GET' && a.url === BACKEND).length).toBeGreaterThan(polls + 1), { timeout: 3000 })
    expect(dl.downloads.has('k')).toBe(false)
    listed = []
    await going.catch(() => {})
  })
})
