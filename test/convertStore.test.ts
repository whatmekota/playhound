import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// The desktop app's side (desktop/ffmpeg.mjs through IPC), the library and
// playback, all stand-ins: this checks the order things happen in.
const calls: string[] = []
const runResult = vi.fn(async (_p: string): Promise<any> => ({ ok: true }))
const convert = {
  status: async () => ({ installed: true, installing: false, version: 'x', own: true, canFetch: true, mb: 90 }),
  install: async () => ({ error: 'no' }),
  run: async (p: string) => {
    calls.push(`run ${p}`)
    return runResult(p)
  },
  finish: async (p: string) => {
    calls.push(`finish ${p}`)
    return { name: 'Clip.mp4', keptOriginal: false, error: '' }
  },
  discard: async () => {},
  cancel: () => {},
  onProgress: () => () => {},
}
vi.mock('~/lib/browserApi', () => ({ desktop: { convert }, rememberPath: () => {} }))

const newFile = new File(['new'], 'Clip.mp4')
const dir = { getFileHandle: async (name: string) => ({ getFile: async () => (name === 'Clip.mp4' ? newFile : null) }) }
const library = {
  videos: [] as any[],
  canChangeFiles: () => true,
  diskPathOfFile: (f: File) => `D:/lib/${f.name}`,
  handleOf: async () => ({ dir, path: 'lib/Clip.wmv' }),
  filesChanged: vi.fn(async (changes: Map<File, File>) => {
    calls.push(`library ${[...changes.values()].map(f => f.name)}`)
  }),
}
vi.mock('~/stores/libraryStore', () => ({ useLibraryStore: () => library }))
const playing = { current: null as any }
vi.mock('~/stores/playbackStore', () => ({
  usePlaybackStore: () => ({
    get currentEntry() { return playing.current },
    releaseCurrent: () => {
      calls.push('release')
      return { entry: playing.current }
    },
    reopen: async () => { calls.push('reopen') },
  }),
}))
vi.mock('~/stores/videoRename', () => ({ carryVideoData: async (a: string, b: string) => { calls.push(`carry ${a} > ${b}`) } }))
vi.mock('~/lib/leaveGuard', () => ({ mayLeave: async () => true }))
vi.mock('~/lib/thumbs', () => ({ thumbFailed: new Set() }))
vi.mock('~/lib/codecNotes', () => ({ codecNotes: new Map(), noteFor: async () => null }))

const entry = () => ({ name: 'Clip.wmv', file: new File(['old'], 'Clip.wmv'), folder: 'lib', thumbnailUrl: null })

describe('converting from the library', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    calls.length = 0
    playing.current = null
    runResult.mockImplementation(async () => ({ ok: true }))
  })

  it('converts, swaps the new file in, lets go of a playing one and picks it up again', async () => {
    const { useConvertStore } = await import('~/stores/convertStore')
    const store = useConvertStore()
    const e = entry()
    playing.current = e
    store.openFor([e as any])
    await store.start()
    expect(calls).toEqual(['run D:/lib/Clip.wmv', 'release', 'finish D:/lib/Clip.wmv', 'carry Clip.wmv > Clip.mp4', 'library Clip.mp4', 'reopen'])
    expect(store.jobs[0]).toMatchObject({ state: 'done', newName: 'Clip.mp4' })
  })

  it('says why one failed, and leaves the file alone', async () => {
    runResult.mockImplementation(async () => ({ error: 'Invalid data found when processing input', code: null }))
    const { useConvertStore } = await import('~/stores/convertStore')
    const store = useConvertStore()
    store.openFor([entry() as any])
    await store.start()
    expect(calls).toEqual(['run D:/lib/Clip.wmv'])
    expect(store.jobs[0]).toMatchObject({ state: 'failed', note: 'Invalid data found when processing input' })
  })
})
