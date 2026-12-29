import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ analyses: {} as Record<string, any>, onAnalyse: null as null | (() => void) }))
vi.mock('~/lib/soundtrack', async original => ({
  ...await original<object>(),
  cachedAnalysis: async (key: string) => {
    h.onAnalyse?.()
    return h.analyses[key.split('|')[0]] ?? h.analyses[Object.keys(h.analyses).find(k => key.includes(k)) ?? ''] ?? null
  },
  decodeSoundtrack: async () => {
    const { SoundtrackError, FAILURE_TEXT } = await import('~/lib/soundtrack')
    throw new SoundtrackError('no-audio', FAILURE_TEXT['no-audio'])
  },
}))

function track(beats: number) {
  const b = Array.from({ length: beats }, (_, i) => 0.5 + i * 0.5)
  return { version: 1, duration: beats / 2 + 1, bpm: 120, beats: b, energy: b.map(() => -15), centroid: b.map(() => 10), strength: b.map(() => 1), barPos: b.map((_, i) => i % 4), confidence: 0.9, gaps: [] }
}

/** A folder in memory, as the browser's handles have it. */
function folder(have: string[] = []) {
  const files = new Map<string, string>(have.map(n => [n, 'kept']))
  const dir = {
    async getFileHandle(name: string, o?: { create?: boolean }) {
      if (!files.has(name) && !o?.create)
        throw new DOMException('none', 'NotFoundError')
      return {
        kind: 'file',
        name,
        getFile: async () => new File([files.get(name) ?? ''], name),
        createWritable: async () => ({ write: async (t: any) => void files.set(name, typeof t === 'string' ? t : await t.text()), close: async () => {}, abort: async () => {} }),
      }
    },
  }
  return { files, dir }
}

const entry = (name: string, hasScript = false) => ({ name, basename: name.replace(/\.\w+$/, ''), file: new File(['x'], name), folder: 'v', hasScript, scriptMatches: [] }) as any

describe('scripts from the music, many at once', () => {
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
    h.analyses = {}
    h.onAnalyse = null
  })

  async function setup(have: string[] = []) {
    const { useLibraryStore } = await import('~/stores/libraryStore')
    const { useMusicScriptStore } = await import('~/stores/musicScriptStore')
    const library = useLibraryStore()
    const disk = folder(have)
    vi.spyOn(library, 'canChangeFiles').mockReturnValue(true)
    vi.spyOn(library, 'writableDirOf').mockResolvedValue(disk.dir as any)
    const rescan = vi.spyOn(library, 'rescanFresh').mockResolvedValue()
    return { batch: useMusicScriptStore(), disk, rescan }
  }

  it('writes one beside each video with a beat, and leaves the rest and what is there alone', async () => {
    h.analyses = { 'beat.mp4': track(60), 'short.mp4': track(5), 'taken.mp4': track(60) }
    const { batch, disk, rescan } = await setup(['taken.funscript'])
    batch.openFor([entry('beat.mp4'), entry('short.mp4'), entry('taken.mp4'), entry('mute.mp4'), entry('has.mp4', true)])
    expect(batch.jobs).toHaveLength(4)
    await batch.start()
    expect(batch.jobs.map(j => j.state)).toEqual(['done', 'skipped', 'skipped', 'failed'])
    expect(batch.jobs[3].note).toContain('no soundtrack')
    expect([...disk.files.keys()].sort()).toEqual(['beat.funscript', 'taken.funscript'])
    expect(disk.files.get('taken.funscript')).toBe('kept')
    expect(JSON.parse(disk.files.get('beat.funscript')!).actions.length).toBeGreaterThan(20)
    expect(rescan).toHaveBeenCalledTimes(1)
  })

  it('saves nothing more once stopped', async () => {
    h.analyses = { 'a.mp4': track(60), 'b.mp4': track(60) }
    const { batch, disk, rescan } = await setup()
    batch.openFor([entry('a.mp4'), entry('b.mp4')])
    h.onAnalyse = () => batch.stop()
    await batch.start()
    expect(batch.jobs.map(j => j.state)).toEqual(['stopped', 'stopped'])
    expect(disk.files.size).toBe(0)
    expect(rescan).not.toHaveBeenCalled()
  })
})
