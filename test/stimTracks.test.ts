import type { FollowInput } from '../src/lib/stimTracks'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { followStep, pairStimTracks, pickStimTrack, TRACK_NUDGE_MAX } from '../src/lib/stimTracks'
import { useLibraryStore } from '../src/stores/libraryStore'
import { useStimTrackStore } from '../src/stores/stimTrackStore'

vi.mock('~/lib/idb', async (orig) => {
  const real = await orig<typeof import('~/lib/idb')>()
  const none = { get: async () => undefined, set: async () => {}, all: async () => ({}), del: async () => {} }
  return { ...real, videoMetaDb: none, summaryDb: none, metaDb: none, handleDb: none }
})

const named = (name: string) => ({ name })

function fileAt(path: string, body = 'x') {
  const f = new File([body], path.split('/').pop()!)
  Object.defineProperty(f, 'webkitRelativePath', { value: path })
  return f
}

beforeEach(() => {
  localStorage.clear()
  setActivePinia(createPinia())
  globalThis.URL.createObjectURL = vi.fn(() => `blob:${Math.random()}`)
  globalThis.URL.revokeObjectURL = vi.fn()
})

describe('finding stim tracks', () => {
  const pairs = (videos: string[], audios: string[]) =>
    pairStimTracks(videos, audios.map(named)).map(p => [videos[p.video], p.file.name, p.kind])

  it('takes files with the video\'s name and a stim word', () => {
    const names = ['Clip.estim.mp3', 'Clip (e-stim).wav', 'clip_stim.flac', 'Clip [restim].ogg', 'Clip - Stereostim 2.mp3']
    const found = pairs(['Clip.mp4'], names)
    expect(found.map(p => p[1]).sort()).toEqual([...names].sort())
    expect(found.every(p => p[0] === 'Clip.mp4' && p[2] === 'stim')).toBe(true)
  })

  it('offers a file only named like the video, and leaves other audio alone', () => {
    expect(pairs(['Clip.mp4'], ['Clip.mp3', 'Clip (music).mp3', 'Clipper.estim.mp3', 'Clip.stimulation.mp3', 'Clip.srt'])).toEqual([
      ['Clip.mp4', 'Clip.mp3', 'same'],
    ])
  })

  it('takes a same-named file when the video\'s own name says stim', () => {
    expect(pairs(['Estim Hero 7.mp4'], ['Estim Hero 7.mp3'])).toEqual([['Estim Hero 7.mp4', 'Estim Hero 7.mp3', 'stim']])
  })

  it('gives a file to the video with the longest name it starts with', () => {
    expect(pairs(['Clip.mp4', 'Clip 2.mp4'], ['Clip 2.estim.mp3', 'Clip.estim.mp3'])).toEqual([
      ['Clip 2.mp4', 'Clip 2.estim.mp3', 'stim'],
      ['Clip.mp4', 'Clip.estim.mp3', 'stim'],
    ])
  })

  it('plays the chosen one, none, or the first stim-named one', () => {
    const tracks = [
      { file: named('Clip.estim.mp3'), kind: 'stim' as const },
      { file: named('Clip.mp3'), kind: 'same' as const },
    ]
    expect(pickStimTrack(tracks, undefined)?.file.name).toBe('Clip.estim.mp3')
    expect(pickStimTrack(tracks, 'Clip.mp3')?.file.name).toBe('Clip.mp3')
    expect(pickStimTrack(tracks, '')).toBeNull()
    expect(pickStimTrack(tracks, 'Gone.mp3')?.file.name).toBe('Clip.estim.mp3')
    expect(pickStimTrack(tracks.slice(1), undefined)).toBeNull()
  })
})

describe('keeping to the video', () => {
  const base: FollowInput = { at: 10, paused: false, duration: 600, target: 10, rate: 1, playing: true, silent: false, now: 1000, seekWaitUntil: 0 }
  const step = (o: Partial<FollowInput>) => followStep({ ...base, ...o })

  it('plays at the video\'s rate when close', () => {
    expect(step({ at: 10.01 })).toEqual({ do: 'rate', rate: 1 })
    expect(step({ rate: 1.5 })).toEqual({ do: 'rate', rate: 1.5 })
  })

  it('closes a small gap by playing a little slower or faster, never more than 3%', () => {
    const ahead = step({ at: 10.1 })
    const behind = step({ at: 9.9 })
    expect(ahead.do === 'rate' && ahead.rate).toBeLessThan(1)
    expect(behind.do === 'rate' && behind.rate).toBeGreaterThan(1)
    const far = step({ at: 10.24 })
    expect(far.do === 'rate' && far.rate).toBeCloseTo(1 - TRACK_NUDGE_MAX)
  })

  it('jumps over a big gap, then waits for the jump to land', () => {
    expect(step({ at: 0, paused: true, target: 95, silent: true })).toEqual({ do: 'seek', to: 95, rate: 1 })
    expect(step({ at: 0, target: 95, now: 1000, seekWaitUntil: 1300 })).toEqual({ do: 'none' })
  })

  it('jumps only in silence: sounding, it asks for a quiet first (a jump played out loud is a pop)', () => {
    expect(step({ at: 10, target: 95 })).toEqual({ do: 'quiet' })
    expect(step({ at: 10, target: 95, silent: true })).toEqual({ do: 'seek', to: 95, rate: 1 })
    // A seek back is a jump too.
    expect(step({ at: 95, target: 10 })).toEqual({ do: 'quiet' })
  })

  it('starts a paused track that is in place, in silence', () => {
    expect(step({ paused: true, silent: true })).toEqual({ do: 'play', rate: 1 })
    expect(step({ paused: true })).toEqual({ do: 'quiet' })
  })

  it('plays on through the fade when the video stops, then pauses', () => {
    expect(step({ playing: false })).toEqual({ do: 'none' })
    expect(step({ playing: false, silent: true })).toEqual({ do: 'pause' })
    expect(step({ playing: false, silent: true, paused: true })).toEqual({ do: 'none' })
  })

  it('rests past its end', () => {
    expect(step({ target: 700, silent: true })).toEqual({ do: 'pause' })
    expect(step({ target: 700, paused: true })).toEqual({ do: 'none' })
    // Length not known yet: it plays.
    expect(step({ duration: Number.NaN, target: 700, at: 700 })).toEqual({ do: 'rate', rate: 1 })
  })
})

describe('the playing video\'s stim track', () => {
  const estim = new File(['x'], 'Clip.estim.mp3')
  const same = new File(['x'], 'Clip.mp3')

  it('plays the stim-named one, offers a same-named one, and remembers the choice per video', () => {
    const tracks = useStimTrackStore()
    tracks.load('Clip.mp4', [{ file: same, kind: 'same' }])
    expect(tracks.current).toBeNull()
    expect(tracks.offered.map(t => t.file)).toEqual([same])
    tracks.choose('Clip.mp3')
    expect(tracks.current).toBe(same)
    expect(tracks.offered).toEqual([])

    tracks.load('Other.mp4', [{ file: estim, kind: 'stim' }])
    expect(tracks.current).toBe(estim)
    tracks.choose('')
    expect(tracks.current).toBeNull()

    // A new session reads the choices back.
    setActivePinia(createPinia())
    const again = useStimTrackStore()
    again.load('Clip.mp4', [{ file: same, kind: 'same' }])
    expect(again.current).toBe(same)
    again.load('Other.mp4', [{ file: estim, kind: 'stim' }])
    expect(again.current).toBeNull()
  })

  it('plays a file picked by hand until the next video', () => {
    const tracks = useStimTrackStore()
    tracks.load('Stream', [])
    const mine = new File(['x'], 'mine.mp3')
    tracks.pick(mine)
    expect(tracks.current).toBe(mine)
    tracks.load('Next.mp4', [])
    expect(tracks.current).toBeNull()
  })
})

describe('library scan with stim tracks', () => {
  it('pairs them within the folder and does not list them on their own', async () => {
    const lib = useLibraryStore()
    await lib.setFiles([
      fileAt('Lib/a/Clip.mp4'),
      fileAt('Lib/a/Clip.funscript'),
      fileAt('Lib/a/Clip.mp3'),
      fileAt('Lib/a/Clip.estim.mp3'),
      fileAt('Lib/b/Clip.estim.mp3'),
      fileAt('Lib/asmr/Track.mp3'),
      fileAt('Lib/asmr/Track.funscript'),
    ])
    // Clip.mp3 has a script of its name, but it is the video's track.
    expect(lib.videos.map(v => v.name)).toEqual(['Clip.mp4', 'Track.mp3'])
    const clip = lib.videos.find(v => v.name === 'Clip.mp4')!
    expect(clip.stimTracks?.map(t => [t.file.webkitRelativePath, t.kind])).toEqual([
      ['Lib/a/Clip.estim.mp3', 'stim'],
      ['Lib/a/Clip.mp3', 'same'],
    ])
    expect(lib.videos.find(v => v.name === 'Track.mp3')!.stimTracks).toBeUndefined()
  })
})
