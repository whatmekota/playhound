import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// A folder that keeps what is written in memory; nothing touches the disk or the forum.
class Sink extends WritableStream<Uint8Array> {
  chunks: unknown[] = []
  constructor(into: unknown[]) {
    super({ write: (c) => { into.push(c) } })
    this.chunks = into
  }

  // The scripts are written in one go, the video through pipeTo.
  write(data: unknown) { this.chunks.push(data) }

  // As Chromium's: opened keeping its data, cut to where it goes on, and written from there (at its end only, here).
  async truncate(size: number) {
    const all = new Uint8Array(await new Blob(this.chunks as BlobPart[]).arrayBuffer()).slice(0, size)
    this.chunks.splice(0, this.chunks.length, all)
  }

  async seek(at: number) {
    if (at !== (await new Blob(this.chunks as BlobPart[]).arrayBuffer()).byteLength)
      throw new Error('this fake writes at the end only')
  }
}
const files = new Map<string, unknown[]>()
const handles = new Map<string, unknown>()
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
      // From empty, unless asked to keep what is there.
      createWritable: async (w?: { keepExistingData?: boolean }) => {
        if (!w?.keepExistingData)
          files.get(name)!.length = 0
        return new Sink(files.get(name)!)
      },
      getFile: async () => new Blob(files.get(name)! as BlobPart[]),
      // The finished part file is renamed to the video's own name.
      move: async (to: string) => {
        files.set(to, files.get(name)!)
        files.delete(name)
      },
    }
  },
  removeEntry: async (name: string) => { files.delete(name) },
  // Listed, for a video that is there already (lib/alreadyHave).
  async* entries() {
    for (const name of [...files.keys()])
      yield [name, { kind: 'file', getFile: async () => new Blob(files.get(name)! as BlobPart[]) }]
  },
}
/** The open library's videos, elsewhere than the folder downloads save to. */
const libVideos: { name: string, path: string, file: { size: number } }[] = []
vi.mock('~/stores/libraryStore', () => ({ useLibraryStore: () => ({ writableFolder: async () => dir, rescan: async () => {}, videos: libVideos }) }))
vi.mock('~/lib/idb', () => ({
  handleDb: {
    get: async (k: string) => handles.get(k),
    set: async (k: string, v: unknown) => { handles.set(k, v) },
    del: async (k: string) => { handles.delete(k) },
  },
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
  handles.clear()
  libVideos.length = 0
  vi.resetModules()
  dl = await import('~/composables/usePostDownload')
  marks = await import('~/composables/useDownloaded')
})

// Nothing of a test left running into the next: each module loaded afresh keeps (and writes) its own list.
afterEach(async () => {
  vi.doUnmock('~/composables/useStreams')
  dl.pauseAllDownloads()
  await vi.waitFor(() => expect([...dl.downloads.values()].filter(j => ['queued', 'scripts', 'video'].includes(j.phase))).toEqual([]))
})

/** The fake network: the proxy's route list (GET /routes) answers 404, like an older proxy; the rest as given. */
function serve(fn: (url: string, init?: RequestInit) => any) {
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => String(url).endsWith('/routes') ? Promise.resolve({ ok: false, status: 404 }) : fn(url, init))
}

describe('downloadPost marks the post', () => {
  it('a finished download marks the topic downloaded', async () => {
    serve(async () => video(true))
    const job = await dl.downloadPost(request('a'))
    expect(job.phase).toBe('done')
    expect(marks.isDownloaded(42)).toBe(true)
    expect(marks.downloadedMarks.value['42'].files.sort()).toEqual([...files.keys()].sort())
  })

  it('the mark survives clearing done jobs and a restart', async () => {
    serve(async () => video(true))
    await dl.downloadPost(request('a'))
    dl.downloads.clear()
    expect(marks.isDownloaded(42)).toBe(true)
    vi.resetModules()
    expect((await import('~/composables/useDownloaded')).isDownloaded(42)).toBe(true)
  })

  it('a failed or cancelled download does not mark it', async () => {
    serve(async () => video(false))
    expect((await dl.downloadPost(request('a'))).phase).toBe('error')
    serve(async () => { throw new DOMException('Cancelled', 'AbortError') })
    expect((await dl.downloadPost(request('b'))).error).toBe('Cancelled')
    expect(marks.isDownloaded(42)).toBe(false)
    expect(files.size).toBe(0)
  })
})

describe('downloadPost names', () => {
  const scripts = [{ filename: 'Clip.funscript', base: '', suffix: 'default' }]
  it('scripts are saved under the same base name as the video', async () => {
    serve(async () => video(true))
    await dl.downloadPost(request('a', { title: 'Topic title', scripts }))
    expect([...files.keys()].sort()).toEqual(['Topic title.funscript', 'Topic title.mp4'])
  })

  it('an existing name gets a copy number', async () => {
    serve(async () => video(true))
    await dl.downloadPost(request('a', { scripts }))
    await dl.downloadPost(request('b', { scripts, anyway: true }))
    expect([...files.keys()].sort()).toEqual(['Clip (2).funscript', 'Clip (2).mp4', 'Clip.funscript', 'Clip.mp4'])
  })
})

describe('a video that is there already', () => {
  const scripts = [{ filename: 'Clip.funscript', base: '', suffix: 'default' }]
  const sized = { url: 'https://example.invalid/v.mp4', size: 3 } as any

  it('in the folder, by name and size: nothing is fetched, its missing scripts go beside it, and Download anyway saves a copy', async () => {
    files.set('Clip.mp4', [new Uint8Array([1, 2, 3])])
    const asked: string[] = []
    serve(async (url: string) => {
      asked.push(url)
      return video(true)
    })
    const ended: string[] = []
    const job = await dl.downloadPost(request('a', { scripts, source: sized, onEnd: (j: any) => ended.push(j.phase) }))
    expect(job.phase).toBe('done')
    expect(job.had).toEqual({ where: 'Saved/Clip.mp4', by: 'size', scripts: 1 })
    expect(job.saved).toBe('Clip.mp4')
    expect(asked).toEqual([])
    expect(ended).toEqual(['done'])
    expect([...files.keys()].sort()).toEqual(['Clip.funscript', 'Clip.mp4'])
    expect(marks.isDownloaded(42)).toBe(true)

    await dl.downloadAnyway('a')
    expect([...files.keys()].sort()).toEqual(['Clip (2).funscript', 'Clip (2).mp4', 'Clip.funscript', 'Clip.mp4'])
    expect(dl.downloads.get('a')?.had).toBeUndefined()
  })

  it('elsewhere in the library, renamed for VR players: found by name and size, and nothing is written here', async () => {
    libVideos.push({ name: 'Clip_180_LR.mp4', path: 'Videos/VR/Clip_180_LR.mp4', file: { size: 3 } })
    serve(async () => video(true))
    const job = await dl.downloadPost(request('a', { scripts, source: sized }))
    expect(job.had).toEqual({ where: 'Videos/VR/Clip_180_LR.mp4', by: 'size', scripts: 0 })
    expect([...files.keys()]).toEqual([])
  })

  it('one of the same name and another size is another video: this one downloads, as a copy', async () => {
    libVideos.push({ name: 'Clip.mp4', path: 'Videos/Clip.mp4', file: { size: 999 } })
    serve(async () => video(true))
    const job = await dl.downloadPost(request('a', { scripts, source: sized }))
    expect(job.had).toBeUndefined()
    expect(job.phase).toBe('done')
    expect(job.note).toMatch(/Videos\/Clip\.mp4 has the same name but another size/)
    expect([...files.keys()].sort()).toEqual(['Clip.funscript', 'Clip.mp4'])
  })
})

describe('downloadPost of an HLS source', () => {
  const source = { url: 'http://localhost:7071/media/k', kind: 'hls', save: 'http://localhost:7071/media/k/save' } as any
  // Downloads ask for the proxy as 127.0.0.1: a connection pool of their own, apart from the forum's.
  const save = 'http://127.0.0.1:7071/media/k/save'
  const scripts = [{ filename: 'Clip.funscript', base: '', suffix: 'default' }]
  const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body })

  /** A proxy whose packaging answers with `states`, one per poll. */
  function packaging(states: unknown[]) {
    const asked: string[] = []
    serve(async (url: string, init?: RequestInit) => {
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
    expect(asked).toEqual([`GET ${save}`, `GET ${save}`, `GET ${save}/file`])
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
    expect(asked).toContain(`DELETE ${save}`)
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

describe('the Downloads list', () => {
  it('keeps a finished download listed until it is cleared', async () => {
    serve(async () => video(true))
    const ended: string[] = []
    await dl.downloadPost(request('a', { title: 'Mercy 4K', topicTitle: 'Mercy - soft and hard', onEnd: (j: any) => ended.push(j.phase) }))
    const job = dl.downloads.get('a')!
    expect(job).toMatchObject({ phase: 'done', saved: 'Mercy 4K.mp4', topicTitle: 'Mercy - soft and hard', total: 3 })
    expect(job.endedAt).toBeGreaterThanOrEqual(job.startedAt)
    expect(ended).toEqual(['done'])
    dl.clearFinishedDownloads()
    expect(dl.downloads.size).toBe(0)
  })

  it('keeps a failed one with its reason, and retries it as it was asked for', async () => {
    let answers = [video(false), video(true)]
    serve(async () => answers.shift())
    const ended: string[] = []
    await dl.downloadPost(request('a', { onEnd: (j: any) => ended.push(j.phase) }))
    expect(dl.downloads.get('a')).toMatchObject({ phase: 'error', error: 'The video answered HTTP 500' })
    const again = await dl.retryDownload('a')
    expect(again?.phase).toBe('done')
    expect(dl.downloads.get('a')).toBe(again)
    expect(ended).toEqual(['error', 'done'])
    expect(files.has('Clip.mp4')).toBe(true)
    // Nothing to retry while one runs, or once it is off the list.
    answers = []
    dl.dismissDownload('a')
    expect(dl.retryDownload('a')).toBeNull()
  })

  it('drops a cancelled one at once, and leaves a running one to Cancel', async () => {
    serve(async () => { throw new DOMException('Cancelled', 'AbortError') })
    const ended: string[] = []
    await dl.downloadPost(request('a', { onEnd: (j: any) => ended.push(j.phase) }))
    expect(dl.downloads.has('a')).toBe(false)
    expect(ended).toEqual([])

    serve(() => new Promise(() => {}))
    void dl.downloadPost(request('b'))
    await vi.waitFor(() => expect(dl.downloads.get('b')?.phase).toBe('video'))
    dl.dismissDownload('b')
    dl.clearFinishedDownloads()
    expect(dl.retryDownload('b')).toBeNull()
    expect(dl.downloads.get('b')?.phase).toBe('video')
  })
})

describe('several connections, resuming and taking turns', () => {
  const KiB = 1024
  const MiB = 1024 * KiB
  function fileOf(size: number) {
    const out = new Uint8Array(size)
    for (let i = 0; i < size; i++)
      out[i] = (i * 31 + (i >> 8)) & 0xFF
    return out
  }
  function joined(parts: unknown[]) {
    const bytes = parts.filter((p): p is Uint8Array => p instanceof Uint8Array)
    const out = new Uint8Array(bytes.reduce((n, b) => n + b.byteLength, 0))
    let at = 0
    for (const b of bytes) {
      out.set(b, at)
      at += b.byteLength
    }
    return out
  }
  function same(a: Uint8Array, b: Uint8Array) {
    return a.byteLength === b.byteLength && a.every((v, i) => v === b[i])
  }

  /**
   * A host answering ranges for `data`. `breakAt` drops every connection
   * that reaches that byte, and later ones get `after` (a status) instead.
   */
  function host(data: Uint8Array, o: { breakAt?: number, after?: number, stall?: boolean, stallAt?: number } = {}) {
    let broke = false
    const asked: string[] = []
    serve(async (url: string, init?: RequestInit) => {
      asked.push(url)
      const range = /bytes=(\d+)-(\d*)/.exec((init?.headers as Record<string, string>)?.Range ?? '')
      if (broke && o.after)
        return { ok: false, status: o.after, body: null, headers: { get: () => null } }
      const from = range ? Number(range[1]) : 0
      const to = range?.[2] ? Number(range[2]) : data.length - 1
      let at = from
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          init?.signal?.addEventListener('abort', () => {
            try {
              c.error(new DOMException('Aborted', 'AbortError'))
            }
            catch {}
          })
        },
        async pull(c) {
          await new Promise(resolve => setTimeout(resolve, 0))
          if ((o.stall && at > from) || (o.stallAt !== undefined && at >= o.stallAt))
            return new Promise(() => {})
          if (at > to)
            return c.close()
          const end = Math.min(to + 1, at + 64 * KiB)
          if (o.breakAt !== undefined && at <= o.breakAt && o.breakAt < end) {
            broke = true
            c.enqueue(data.slice(at, o.breakAt))
            return c.error(new TypeError('network error'))
          }
          c.enqueue(data.slice(at, end))
          at = end
        },
      })
      const headers: Record<string, string> = { 'content-type': 'video/mp4', 'content-range': `bytes ${from}-${to}/${data.length}`, 'content-length': String(to - from + 1) }
      return { ok: true, status: 206, body, headers: { get: (k: string) => headers[k.toLowerCase()] ?? null } }
    })
    return asked
  }

  const scripts = [{ filename: 'Clip.funscript', base: '', suffix: 'default' }]
  const source = { url: 'http://localhost:7071/media/v', kind: 'file' } as any

  it('downloads over several connections from 127.0.0.1, into a part file renamed at the end', async () => {
    const data = fileOf(5 * MiB)
    const asked = host(data)
    const job = await dl.downloadPost(request('a', { source, scripts }))
    expect(job.phase).toBe('done')
    expect([...files.keys()].sort()).toEqual(['Clip.funscript', 'Clip.mp4'])
    expect(same(joined(files.get('Clip.mp4')!), data)).toBe(true)
    expect(asked.every(u => u.startsWith('http://127.0.0.1:7071/media/v'))).toBe(true)
    expect(asked.length).toBeGreaterThan(1)
    expect(job.threads.length).toBeGreaterThan(1)
  })

  it('a failure part-way keeps what came, and Resume finishes the same file', async () => {
    const data = fileOf(5 * MiB)
    host(data, { breakAt: 3 * MiB + 77, after: 410 })
    const failed = await dl.downloadPost(request('a', { source, scripts }))
    expect(failed.phase).toBe('error')
    expect(failed.resumable).toBe(true)
    expect(failed.written).toBeGreaterThan(0)
    // The scripts and the part file stay; no video under its own name yet.
    expect([...files.keys()].sort()).toEqual(['Clip.funscript', 'Clip.mp4.part'])
    expect(same(joined(files.get('Clip.mp4.part')!), data.slice(0, failed.written))).toBe(true)

    const asked = host(data)
    const done = await dl.resumeDownload('a')
    expect(done?.phase).toBe('done')
    expect(done).toBe(failed)
    // It went on from where it stopped.
    expect(asked[0]).toBeDefined()
    expect([...files.keys()].sort()).toEqual(['Clip.funscript', 'Clip.mp4'])
    expect(same(joined(files.get('Clip.mp4')!), data)).toBe(true)
  }, 20_000)

  it('pauses with what came kept, resumes, and discarding removes it all', async () => {
    const data = fileOf(5 * MiB)
    host(data, { stall: true })
    const running = dl.downloadPost(request('a', { source, scripts }))
    await vi.waitFor(() => expect(files.has('Clip.mp4.part')).toBe(true))
    dl.pauseDownload('a')
    const paused = await running
    expect(paused.phase).toBe('paused')
    expect(paused.resumable).toBe(true)
    expect(files.has('Clip.mp4.part')).toBe(true)

    dl.dismissDownload('a')
    await vi.waitFor(() => expect(files.size).toBe(0))
    expect(dl.downloads.has('a')).toBe(false)
  })

  /** playhound closes and starts again: what the page kept is written now, and the module is loaded afresh from it. */
  async function restart() {
    window.dispatchEvent(new Event('pagehide'))
    // The link, asked again after the restart, gives the video at the address the fake host answers.
    vi.doMock('~/composables/useStreams', () => ({
      resolveStream: async () => ({ items: [{ title: 'Clip', size: null, sources: [{ label: 'Original', height: 0, size: null, kind: 'file', url: 'http://localhost:7071/media/v' }] }] }),
    }))
    vi.resetModules()
    dl = await import('~/composables/usePostDownload')
    expect(dl.downloads.size).toBe(0)
    return dl.restoreBrowserJobs()
  }
  const link = { url: 'https://example.invalid/post/1', itemTitle: 'Clip', sourceLabel: 'Original', height: 0, item: 0 }

  it('after a restart the list comes back with each one\'s amount, and Resume finishes the same file', async () => {
    const data = fileOf(5 * MiB)
    host(data)
    const finished = await dl.downloadPost(request('r1b', { title: 'Other', source, scripts: [{ filename: 'Other.funscript', base: '', suffix: 'default' }], fetchScripts: async () => [new File(['{}'], 'Other.funscript')] }))
    expect(finished.phase).toBe('done')
    host(data, { breakAt: 3 * MiB + 77, after: 410 })
    const failed = await dl.downloadPost(request('r1', { source, scripts, link }))
    expect(failed.resumable).toBe(true)
    const kept = failed.written

    expect(await restart()).toBe(2)
    expect(dl.downloads.get('r1b')).toMatchObject({ phase: 'done', saved: 'Other.mp4', total: data.length, folder: 'Saved' })
    const back = dl.downloads.get('r1')!
    expect(back).toMatchObject({ phase: 'error', resumable: true, written: kept, total: data.length, folder: 'Saved' })
    const { downloadsSummary } = await import('~/lib/downloadJobs')
    expect(downloadsSummary(dl.downloads.values()).downloaded).toBe(data.length + kept)

    host(data)
    const done = await dl.resumeDownload('r1')
    expect(done?.phase).toBe('done')
    expect(done?.resumedFrom).toBe(kept)
    expect(same(joined(files.get('Clip.mp4')!), data)).toBe(true)
    expect(files.has('Clip.mp4.part')).toBe(false)
    // Its scripts, written before playhound closed, are still beside it.
    expect(files.has('Clip.funscript')).toBe(true)
  }, 20_000)

  it('a paused one comes back paused at its amount, and goes on from there', async () => {
    const data = fileOf(5 * MiB)
    host(data, { stall: true })
    const running = dl.downloadPost(request('r2', { source, scripts, link }))
    await vi.waitFor(() => expect(dl.downloads.get('r2')!.received).toBeGreaterThan(0))
    dl.pauseDownload('r2')
    const paused = await running
    const kept = paused.written
    // Into the part file at the pause, as Chromium does only when it is closed.
    expect(joined(files.get('Clip.mp4.part')!).byteLength).toBe(kept)

    await restart()
    expect(dl.downloads.get('r2')).toMatchObject({ phase: 'paused', resumable: true, written: kept })
    host(data)
    const done = await dl.resumeDownload('r2')
    expect(done?.phase).toBe('done')
    expect(same(joined(files.get('Clip.mp4')!), data)).toBe(true)
  }, 20_000)

  it('one cut off as it ran comes back paused; its expired address is asked for again from the link', async () => {
    const data = fileOf(5 * MiB)
    ;(await import('~/composables/useDownloadPrefs')).setDownloadPrefs({ threads: 1 })
    host(data, { stallAt: 3 * MiB })
    const cutOff = dl.downloadPost(request('r3', { source, scripts, link }))
    await vi.waitFor(() => expect(dl.downloads.get('r3')!.written).toBeGreaterThan(MiB), { timeout: 5000 })

    try {
      await restart()
      vi.doMock('~/composables/useStreams', () => ({
        resolveStream: async () => ({ items: [{ title: 'Clip', size: null, sources: [{ label: 'Original', height: 0, size: null, kind: 'file', url: 'http://localhost:7071/media/fresh' }] }] }),
      }))
      const back = dl.downloads.get('r3')!
      expect(back.phase).toBe('paused')
      // What reached the disk, at most: the part may hold a little more than the last count said.
      const kept = back.written
      expect(kept).toBeGreaterThan(0)
      expect(kept).toBeLessThanOrEqual(joined(files.get('Clip.mp4.part')!).byteLength)

      // The old proxy's address is gone with it; the link gives a new one.
      host(data)
      const inner = globalThis.fetch
      const asked: string[] = []
      vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
        asked.push(String(url))
        return String(url).includes('/media/v') ? Promise.resolve({ ok: false, status: 410, body: null, headers: { get: () => null } }) : inner(url, init)
      })
      const done = await dl.resumeDownload('r3')
      expect(done?.phase).toBe('done')
      expect(done?.resumedFrom).toBe(kept)
      expect(asked.some(u => u.includes('/media/fresh'))).toBe(true)
      expect(same(joined(files.get('Clip.mp4')!), data)).toBe(true)
    }
    finally {
      vi.doUnmock('~/composables/useStreams')
      // The run from before the "restart" was paused as the page went; it is over.
      expect((await cutOff).phase).toBe('paused')
    }
  }, 20_000)

  it('imports the list an earlier build exported: paused, on from what the part file holds, the not-started ones too', async () => {
    const data = fileOf(5 * MiB)
    const later = fileOf(2 * MiB).map(b => b ^ 0x5A)
    const item = (title: string, size: number, url: string) => ({ title, size, sources: [{ label: 'Original', height: 0, size, kind: 'file', url }] })
    vi.doMock('~/composables/useStreams', () => ({
      resolveStream: async (url: string) => url.includes('/abc')
        // The share's order changed: the same file is found by its size.
        ? { items: [item('Another.mp4', 999, 'http://localhost:7071/media/other'), item('Clip.mp4', data.length, 'http://localhost:7071/media/fresh')] }
        : { items: [item('First.mp4', 5, 'http://localhost:7071/media/first'), item('Later.mp4', later.length, 'http://localhost:7071/media/later')] },
    }))
    try {
      vi.resetModules()
      dl = await import('~/composables/usePostDownload')
      dl.setPostScriptFetcher(async (_topic, names) => names.map(n => new File(['{"actions":[]}'], n)))
      // One listed already.
      host(data)
      await dl.downloadPost(request('https://gofile.io/d/dup#0', { title: 'Dup', source, scripts: [], fetchScripts: async () => [] }))
      // What the earlier build left in the folder: 1 MB and 3 bytes reached the disk, though it counted 3 MB.
      files.set('Clip.mp4.part', [data.slice(0, MiB + 3)])
      files.set('Clip.funscript', ['{}'])
      const old = (key: string, title: string, size: number, context: object, phase = 'paused') => ({
        job: { key, title, topicTitle: 'Post', folder: 'Saved', phase, received: 3 * MiB, total: size, written: 3 * MiB, resumable: phase !== 'queued', startedAt: 1, endedAt: 2, activeMs: 10, ranges: true },
        request: { key, title, source: { label: 'Original', height: 0, kind: 'file', url: 'http://localhost:7071/media/dead', size }, scripts: [{ filename: `${title}.funscript`, base: '', suffix: 'default' }], tags: [], url: 'https://discuss.eroscripts.com/t/x/42', topicId: 42, topicTitle: 'Post' },
        context: { dir: { handle: 'directory', name: 'Saved' }, library: true, ...context },
      })
      const r = await dl.importDownloads({
        exportedAt: '2026-12-26T00:00:00Z',
        jobs: [
          old('https://gofile.io/d/abc#0', 'Clip', data.length, { names: { video: 'Clip.mp4', scripts: [{ filename: 'Clip.funscript', saveAs: 'Clip.funscript' }] }, part: 'Clip.mp4.part', offset: 3 * MiB }, 'error'),
          old('https://gofile.io/d/xyz#1', 'Later', later.length, { names: null, part: null, offset: 0 }, 'queued'),
          old('https://gofile.io/d/dup#0', 'Dup', data.length, { names: null, part: null, offset: 0 }),
        ],
      })
      expect(r).toEqual({ added: 2, skipped: 1 })
      expect(dl.downloads.get('https://gofile.io/d/abc#0')).toMatchObject({ phase: 'paused', resumable: true, written: MiB + 3, total: data.length, folder: 'Saved' })
      expect(dl.downloads.get('https://gofile.io/d/xyz#1')).toMatchObject({ phase: 'paused', resumable: true, written: 0 })

      // The old proxy's addresses are dead; each link gives its video a new one.
      const asked: string[] = []
      const route = (bytes: Uint8Array) => {
        host(bytes)
        const inner = globalThis.fetch
        vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
          asked.push(String(url))
          return String(url).includes('/media/dead') ? Promise.resolve({ ok: false, status: 410, body: null, headers: { get: () => null } }) : inner(url, init)
        })
      }
      route(data)
      const clip = await dl.resumeDownload('https://gofile.io/d/abc#0')
      expect(clip?.phase).toBe('done')
      expect(clip?.resumedFrom).toBe(MiB + 3)
      expect(same(joined(files.get('Clip.mp4')!), data)).toBe(true)
      route(later)
      const next = await dl.resumeDownload('https://gofile.io/d/xyz#1')
      expect(next?.phase).toBe('done')
      expect(same(joined(files.get('Later.mp4')!), later)).toBe(true)
      // Its scripts came from the post.
      expect(files.has('Later.funscript')).toBe(true)
      expect(asked.some(u => u.includes('/media/dead'))).toBe(false)
      expect(asked.filter(u => /\/media\/(?:fresh|later)/.test(u)).length).toBeGreaterThan(0)

      // And out again: the whole list, in the form import reads.
      const out = dl.exportDownloads()
      expect(out.jobs.map(j => j.key).sort()).toEqual(['https://gofile.io/d/abc#0', 'https://gofile.io/d/dup#0', 'https://gofile.io/d/xyz#1'])
      expect((await dl.importDownloads(out)).added).toBe(0)
    }
    finally {
      vi.doUnmock('~/composables/useStreams')
    }
  }, 20_000)

  it('gives a video that turned up meanwhile its own name, and the next free one to itself', async () => {
    const data = fileOf(3 * MiB)
    host(data, { stallAt: 2 * MiB })
    ;(await import('~/composables/useDownloadPrefs')).setDownloadPrefs({ threads: 1 })
    const run = dl.downloadPost(request('late', { source, scripts, link }))
    await vi.waitFor(() => expect(dl.downloads.get('late')!.written).toBeGreaterThan(MiB / 2), { timeout: 5000 })
    dl.pauseDownload('late')
    await run
    files.set('Clip.mp4', ['mine'])
    host(data)
    expect((await dl.resumeDownload('late'))?.phase).toBe('done')
    expect(files.get('Clip.mp4')).toEqual(['mine'])
    expect(same(joined(files.get('Clip (2).mp4')!), data)).toBe(true)
    expect(files.has('Clip (2).funscript')).toBe(true)
    expect(files.has('Clip.funscript')).toBe(false)
  }, 20_000)

  it('leaves out of an import what was finished since, and never removes scripts it did not write', async () => {
    files.set('Clip.mp4', ['whole'])
    files.set('Clip.funscript', ['{}'])
    files.set('Other.funscript', ['{}'])
    const kept = (key: string, name: string) => ({
      key,
      title: name,
      folder: 'Saved',
      phase: 'paused',
      written: 0,
      total: 9,
      ranges: true,
      resumable: true,
      startedAt: 1,
      activeMs: 0,
      source,
      link: null,
      scripts: [],
      library: true,
      names: { video: `${name}.mp4`, scripts: [{ filename: `${name}.funscript`, saveAs: `${name}.funscript` }] },
      part: `${name}.mp4.part`,
      files: [`${name}.funscript`, `${name}.mp4.part`],
      head: null,
    })
    expect(await dl.importDownloads([kept('one', 'Clip'), kept('two', 'Other')])).toEqual({ added: 1, skipped: 1 })
    await dl.cancelDownload('two')
    expect(files.has('Other.funscript')).toBe(true)
  })

  it('takes turns: past the number at the same time, one waits', async () => {
    const prefs = await import('~/composables/useDownloadPrefs')
    prefs.setDownloadPrefs({ maxActive: 1 })
    await new Promise(resolve => setTimeout(resolve, 0))
    serve(() => new Promise(() => {}))
    void dl.downloadPost(request('a'))
    void dl.downloadPost(request('b'))
    await vi.waitFor(() => expect(dl.downloads.get('b')?.phase).toBe('queued'))
    expect(dl.downloads.get('b')?.queuePosition).toBe(1)
    expect(dl.downloads.get('a')?.phase).toBe('video')
    dl.cancelDownload('a')
    await vi.waitFor(() => expect(dl.downloads.get('b')?.phase).toBe('video'))
    expect(dl.downloads.has('a')).toBe(false)
  })

  it('never waits on a route list that does not come: Cancel frees the turn', async () => {
    const prefs = await import('~/composables/useDownloadPrefs')
    prefs.setDownloadPrefs({ maxActive: 1, route: 'auto' })
    await new Promise(resolve => setTimeout(resolve, 0))
    const asked: string[] = []
    vi.stubGlobal('fetch', (url: string) => {
      asked.push(String(url))
      return new Promise(() => {})
    })
    void dl.downloadPost(request('a'))
    void dl.downloadPost(request('b'))
    await vi.waitFor(() => expect(asked).toContain('http://127.0.0.1:7071/routes'))
    expect(dl.downloads.get('b')?.phase).toBe('queued')
    dl.cancelDownload('a')
    await vi.waitFor(() => expect(dl.downloads.has('a')).toBe(false))
    await vi.waitFor(() => expect(dl.downloads.get('b')?.phase).toBe('video'))
  })
})
