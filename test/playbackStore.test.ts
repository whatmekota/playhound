import type { VideoEntry } from '../src/stores/libraryStore'
import type { PlayerControls } from '../src/stores/playbackStore'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'

// Script parsing and the director read files and IndexedDB; neither matters to
// the navigation rules under test.
const directorPick = ref<VideoEntry | null>(null)
const directorOn = ref(false)
vi.mock('~/composables/useFunscript', () => ({
  useFunscript: () => ({
    autoDetectFromFiles: vi.fn(async () => []),
    lastRawMetadata: ref(null),
  }),
}))
vi.mock('~/composables/useAutoDirector', () => ({
  useAutoDirector: () => ({
    enabled: directorOn,
    pickNext: () => directorPick.value,
    summarise: vi.fn(async () => null),
  }),
}))

const { usePlaybackStore } = await import('../src/stores/playbackStore')
const { usePlayerStore } = await import('../src/stores/playerStore')
const { useQueueStore } = await import('../src/stores/queueStore')
const { useLibraryStore } = await import('../src/stores/libraryStore')

function entry(name: string): VideoEntry {
  return {
    file: new File(['x'], name),
    name,
    basename: name.replace(/\.[^.]+$/, ''),
    hasScript: true,
    scriptCount: 1,
    altCount: 0,
    scriptFiles: [],
    scriptMatches: [],
    thumbnailUrl: null,
    duration: null,
    scriptType: 'single',
    starred: false,
  }
}

const LIB = ['a', 'b', 'c'].map(n => entry(`${n}.mp4`))

function controls(): PlayerControls & Record<string, ReturnType<typeof vi.fn>> {
  return {
    play: vi.fn(),
    pause: vi.fn(),
    togglePlay: vi.fn(),
    seek: vi.fn(),
    seekRelative: vi.fn(),
    setSpeed: vi.fn(),
    setVolume: vi.fn(),
    toggleMute: vi.fn(),
    toggleFullscreen: vi.fn(),
  } as any
}

describe('playbackStore', () => {
  let c: ReturnType<typeof controls>

  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
    directorOn.value = false
    directorPick.value = null
    globalThis.URL.createObjectURL = vi.fn(() => `blob:${Math.random()}`)
    globalThis.URL.revokeObjectURL = vi.fn()
    c = controls()
    usePlaybackStore().bindPlayer(c)
    useQueueStore().setShuffle(false)
    useQueueStore().setRepeat('off')
    useLibraryStore().videos = LIB
  })

  it('playing with a context builds the queue from it', async () => {
    const pb = usePlaybackStore()
    await pb.play(LIB[1], LIB, 'Library')
    expect(useQueueStore().current?.name).toBe('b.mp4')
    expect(usePlayerStore().videoPath).toBe('b.mp4')
    expect(pb.currentEntry?.name).toBe('b.mp4')
  })

  it('autoplays once the new video reports its duration', async () => {
    const pb = usePlaybackStore()
    await pb.play(LIB[0], LIB)
    expect(c.play).not.toHaveBeenCalled()
    usePlayerStore().videoDuration = 30
    await Promise.resolve()
    expect(c.play).toHaveBeenCalledOnce()
  })

  it('next and prev move through the queue', async () => {
    const pb = usePlaybackStore()
    await pb.play(LIB[0], LIB)
    await pb.next()
    expect(usePlayerStore().videoPath).toBe('b.mp4')
    await pb.prev()
    expect(usePlayerStore().videoPath).toBe('a.mp4')
  })

  it('previous restarts the current video when a few seconds in', async () => {
    const pb = usePlaybackStore()
    await pb.play(LIB[0], LIB)
    await pb.next()
    usePlayerStore().currentTime = 12
    await pb.prev()
    expect(c.seek).toHaveBeenCalledWith(0)
    expect(usePlayerStore().videoPath).toBe('b.mp4')
  })

  it('next at the end of the queue stays put and reports it', async () => {
    const pb = usePlaybackStore()
    await pb.play(LIB[2], LIB)
    expect(await pb.next()).toBe(false)
    expect(usePlayerStore().videoPath).toBe('c.mp4')
  })

  it('repeat-one loops the video on end instead of advancing', async () => {
    const pb = usePlaybackStore()
    await pb.play(LIB[0], LIB)
    useQueueStore().setRepeat('one')
    await pb.onEnded()
    expect(c.seek).toHaveBeenCalledWith(0)
    expect(c.play).toHaveBeenCalled()
    expect(usePlayerStore().videoPath).toBe('a.mp4')
  })

  it('the director picks next when it is on, and history still works', async () => {
    const pb = usePlaybackStore()
    await pb.play(LIB[0], LIB)
    directorOn.value = true
    directorPick.value = LIB[2]
    await pb.next()
    expect(usePlayerStore().videoPath).toBe('c.mp4')
    directorOn.value = false
    await pb.prev()
    expect(usePlayerStore().videoPath).toBe('a.mp4')
  })

  it('a loose file that is in the library plays as that entry', async () => {
    const pb = usePlaybackStore()
    await pb.playFile(LIB[1].file)
    expect(pb.currentEntry?.name).toBe('b.mp4')
    expect(useQueueStore().current?.name).toBe('b.mp4')
  })

  it('random never picks what is already playing', async () => {
    const pb = usePlaybackStore()
    await pb.play(LIB[0], LIB)
    for (let i = 0; i < 20; i++) {
      const before = usePlayerStore().videoPath
      await pb.random()
      expect(usePlayerStore().videoPath).not.toBe(before)
    }
  })

  describe('opening the video that is already open', () => {
    /** Loaded, a while in, with a loop: what a reload used to throw away. */
    async function livedIn() {
      const pb = usePlaybackStore()
      const player = usePlayerStore()
      await pb.play(LIB[1], LIB, 'Library')
      player.videoDuration = 60
      player.currentTime = 21
      player.isPlaying = true
      player.setLoopStart(18)
      player.setLoopEnd(40)
      return { pb, player, url: player.videoUrl, seq: pb.trackSeq }
    }

    it('from the library leaves it playing where it is', async () => {
      const { pb, player, url, seq } = await livedIn()
      const queued = useQueueStore().order.map(q => q.uid)
      await pb.play(LIB[1], LIB, 'Library')
      expect(player.videoUrl).toBe(url)
      expect(player.currentTime).toBe(21)
      expect(player.isPlaying).toBe(true)
      expect([player.loopStart, player.loopEnd]).toEqual([18, 40])
      expect(pb.trackSeq).toBe(seq)
      expect(useQueueStore().order.map(q => q.uid)).toEqual(queued)
    })

    it('from a list with no context (recent, the palette) does not queue it twice', async () => {
      const { pb, player, url } = await livedIn()
      await pb.play(LIB[1])
      expect(player.videoUrl).toBe(url)
      expect(useQueueStore().queue.map(e => e.name)).toEqual(['a.mp4', 'b.mp4', 'c.mp4'])
    })

    it('from another list lines that list up behind it, without a reload', async () => {
      const { pb, player, url } = await livedIn()
      const list = [LIB[2], LIB[1], LIB[0]]
      await pb.play(LIB[1], list, 'Favourites')
      expect(player.videoUrl).toBe(url)
      expect(player.currentTime).toBe(21)
      expect(useQueueStore().sourceLabel).toBe('Favourites')
      expect(useQueueStore().upcoming.map(q => q.entry.name)).toEqual(['a.mp4'])
    })

    it('from the queue panel leaves it be', async () => {
      const { pb, player, url, seq } = await livedIn()
      await pb.jumpTo(useQueueStore().currentItem!.uid)
      expect(player.videoUrl).toBe(url)
      expect(pb.trackSeq).toBe(seq)
    })

    it('again while it is still opening, as a double-click does, opens it once', async () => {
      const pb = usePlaybackStore()
      const first = pb.play(LIB[0], LIB)
      await Promise.resolve()
      expect(pb.loading).toBe(true)
      await pb.play(LIB[0], LIB)
      await first
      expect(URL.createObjectURL).toHaveBeenCalledOnce()
      expect(pb.trackSeq).toBe(1)
    })

    it('a loose file opened again (Open, drag and drop) is left be', async () => {
      const pb = usePlaybackStore()
      const loose = new File(['y'], 'loose.mp4', { lastModified: 5 })
      await pb.playFile(loose)
      const url = usePlayerStore().videoUrl
      await pb.playFile(new File(['y'], 'loose.mp4', { lastModified: 5 }))
      expect(usePlayerStore().videoUrl).toBe(url)
      expect(URL.createObjectURL).toHaveBeenCalledOnce()
    })

    it('another video still opens, and Next onto the same video (repeat all) still starts it over', async () => {
      const { pb, player, url } = await livedIn()
      await pb.play(LIB[2], LIB)
      expect(player.videoPath).toBe('c.mp4')
      useQueueStore().setQueue([LIB[0]], LIB[0])
      useQueueStore().setRepeat('all')
      await pb.play(LIB[0])
      const before = player.videoUrl
      await pb.next()
      expect(player.videoUrl).not.toBe(before)
      expect(player.videoUrl).not.toBe(url)
    })
  })
})
