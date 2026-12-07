import { beforeEach, describe, expect, it, vi } from 'vitest'

// A folder that keeps what is written in memory; nothing touches the disk or the forum.
class Sink extends WritableStream<Uint8Array> {
  chunks: unknown[] = []
  constructor(into: unknown[]) {
    super({ write: (c) => { into.push(c) } })
    this.chunks = into
  }

  // The scripts are written in one go, the video through pipeTo.
  write(data: unknown) { this.chunks.push(data) }
}
const files = new Map<string, unknown[]>()
const dir = {
  name: 'Saved',
  getFileHandle: async (name: string, o?: { create?: boolean }) => {
    if (!files.has(name) && !o?.create)
      throw new Error('missing')
    if (!files.has(name))
      files.set(name, [])
    return { createWritable: async () => new Sink(files.get(name)!) }
  },
  removeEntry: async (name: string) => { files.delete(name) },
}
vi.mock('~/stores/libraryStore', () => ({ useLibraryStore: () => ({ writableFolder: async () => dir, rescan: async () => {} }) }))
vi.mock('~/lib/idb', () => ({
  handleDb: { get: async () => undefined, set: async () => {} },
  videoMetaDb: { get: async () => undefined, set: async () => {} },
}))

function video(ok: boolean) {
  return {
    ok,
    status: ok ? 200 : 500,
    body: ok ? new ReadableStream({ start(c) { c.enqueue(new Uint8Array([1, 2, 3])); c.close() } }) : null,
    headers: { get: (k: string) => (k === 'content-type' ? 'video/mp4' : null) },
  }
}
function request(key: string, extra = {}) {
  return {
    key,
    title: 'Clip',
    source: { url: 'https://example.invalid/v.mp4' } as any,
    scripts: [{ filename: 'Clip.funscript', base: '', suffix: '' }],
    fetchScripts: async () => [new File(['{}'], 'Clip.funscript')],
    topicId: 42,
    ...extra,
  }
}

let dl: typeof import('~/composables/usePostDownload')
let marks: typeof import('~/composables/useDownloaded')

beforeEach(async () => {
  localStorage.clear()
  files.clear()
  vi.resetModules()
  dl = await import('~/composables/usePostDownload')
  marks = await import('~/composables/useDownloaded')
})

describe('downloadPost marks the post', () => {
  it('a finished download marks the topic downloaded', async () => {
    vi.stubGlobal('fetch', async () => video(true))
    const job = await dl.downloadPost(request('a'))
    expect(job.phase).toBe('done')
    expect(marks.isDownloaded(42)).toBe(true)
    expect(marks.downloadedMarks.value['42'].files.sort()).toEqual([...files.keys()].sort())
  })

  it('the mark survives clearing done jobs and a restart', async () => {
    vi.stubGlobal('fetch', async () => video(true))
    await dl.downloadPost(request('a'))
    dl.downloads.clear()
    expect(marks.isDownloaded(42)).toBe(true)
    vi.resetModules()
    expect((await import('~/composables/useDownloaded')).isDownloaded(42)).toBe(true)
  })

  it('a failed or cancelled download does not mark it', async () => {
    vi.stubGlobal('fetch', async () => video(false))
    expect((await dl.downloadPost(request('a'))).phase).toBe('error')
    vi.stubGlobal('fetch', async () => { throw new DOMException('Cancelled', 'AbortError') })
    expect((await dl.downloadPost(request('b'))).error).toBe('Cancelled')
    expect(marks.isDownloaded(42)).toBe(false)
    expect(files.size).toBe(0)
  })
})

describe('downloadPost names', () => {
  const scripts = [{ filename: 'Clip.funscript', base: '', suffix: 'default' }]
  it('scripts are saved under the same base name as the video', async () => {
    vi.stubGlobal('fetch', async () => video(true))
    await dl.downloadPost(request('a', { title: 'Topic title', scripts }))
    expect([...files.keys()].sort()).toEqual(['Topic title.funscript', 'Topic title.mp4'])
  })

  it('an existing name gets a copy number', async () => {
    vi.stubGlobal('fetch', async () => video(true))
    await dl.downloadPost(request('a', { scripts }))
    await dl.downloadPost(request('b', { scripts }))
    expect([...files.keys()].sort()).toEqual(['Clip (2).funscript', 'Clip (2).mp4', 'Clip.funscript', 'Clip.mp4'])
  })
})

describe('downloadPost of an HLS source', () => {
  const source = { url: 'http://localhost:7071/media/k', kind: 'hls', save: 'http://localhost:7071/media/k/save' } as any
  const scripts = [{ filename: 'Clip.funscript', base: '', suffix: 'default' }]
  const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body })

  /** A proxy whose packaging answers with `states`, one per poll. */
  function packaging(states: unknown[]) {
    const asked: string[] = []
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      asked.push(`${init?.method ?? 'GET'} ${url}`)
      if (url.endsWith('/save/file'))
        return video(true)
      return json(init?.method === 'DELETE' ? {} : states.length > 1 ? states.shift() : states[0])
    })
    return asked
  }

  it('an HLS source can be saved', async () => {
    const asked = packaging([{ state: 'working', bytes: 5 }, { state: 'ready', bytes: 9 }])
    const job = await dl.downloadPost(request('a', { source, scripts, title: 'Topic title' }))
    expect(job.phase).toBe('done')
    expect([...files.keys()].sort()).toEqual(['Topic title.funscript', 'Topic title.mp4'])
    expect(asked).toEqual([`GET ${source.save}`, `GET ${source.save}`, `GET ${source.save}/file`])
  })

  it('cancel stops the packaging and removes the files', async () => {
    const asked = packaging([{ state: 'working', bytes: 5 }])
    const done = dl.downloadPost(request('a', { source, scripts }))
    await vi.waitFor(() => expect(dl.downloads.get('a')?.received).toBe(5))
    expect(dl.downloads.get('a')?.packaging).toBe(true)
    dl.downloads.get('a')!.cancel()
    const job = await done
    expect(job.error).toBe('Cancelled')
    // The row says so, rather than still saying it is putting the stream together.
    expect(job.packaging).toBe(false)
    expect(asked).toContain(`DELETE ${source.save}`)
    expect(files.size).toBe(0)
  })

  it('a failed download leaves nothing behind', async () => {
    packaging([{ state: 'error', error: 'Server returned 403 Forbidden' }])
    const job = await dl.downloadPost(request('a', { source, scripts }))
    expect(job.error).toBe('Server returned 403 Forbidden')
    expect(job.packaging).toBe(false)
    expect(files.size).toBe(0)
  })
})
