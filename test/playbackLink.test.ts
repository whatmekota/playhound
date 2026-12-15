import type { VideoEntry } from '../src/stores/libraryStore'
import type { PlayerControls } from '../src/stores/playbackStore'
import type { ScriptFile } from '../src/stores/scriptStore'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'

// A video with a script beside it gets that script, as the real parse would;
// one without gets none.
vi.mock('~/composables/useFunscript', () => ({
  useFunscript: () => ({
    autoDetectFromFiles: vi.fn(async (_file: File, matches: unknown[]) => {
      const list = matches.length ? [stroke()] : []
      const scripts = await import('../src/stores/scriptStore')
      scripts.useScriptStore().setAutoDetected(list)
      return list
    }),
    lastRawMetadata: ref(null),
  }),
}))
vi.mock('~/composables/useAutoDirector', () => ({
  useAutoDirector: () => ({ enabled: ref(false), pickNext: () => null, summarise: vi.fn(async () => null) }),
}))
// The motion engine with no device and no frames: only whether its generator may run is read.
vi.mock('~/composables/useTCode', () => ({
  addAxisListener: () => () => {},
  axisPosition: {},
  useTCode: () => ({ sendPosition: () => {}, homeAllAxes: () => {} }),
}))
vi.mock('~/lib/frames', () => ({ DEVICE_BACKSTOP_MS: 24, requestFrame: () => 0, cancelFrame: () => {} }))
vi.mock('~/composables/useBinauralBeats', () => ({ useBinauralBeats: () => ({ getPulseClock: () => null }) }))
vi.mock('~/composables/useHandy', () => ({ useHandy: () => ({ connected: { value: false }, followPath: () => {} }) }))
vi.mock('~/composables/useButtplug', () => ({ useButtplug: () => ({ connected: { value: false } }) }))
// The soundtrack's beat is heard, so the Music source has what it needs.
vi.mock('~/composables/useVideoBeat', () => ({
  getBeatGrid: () => null,
  hasFreeTapTempo: () => false,
  isBeatReady: () => true,
  isPageBeatReady: () => false,
}))
vi.mock('~/composables/useVideoSync', () => ({ useDeviceLatency: () => ({ value: 0 }) }))

const { usePlaybackStore } = await import('../src/stores/playbackStore')
const { usePlayerStore } = await import('../src/stores/playerStore')
const { useLibraryStore } = await import('../src/stores/libraryStore')
const { useScriptStore } = await import('../src/stores/scriptStore')
const { useMotionStore } = await import('../src/stores/motionStore')
const { useMotionEngine } = await import('../src/composables/useMotionEngine')

function stroke(): ScriptFile {
  const axisDef = { channel: 'L0', label: 'Stroke', defaultPos: 0.5, isLinear: true }
  return {
    path: 'scripted.funscript',
    filename: 'scripted.funscript',
    channel: 'L0',
    axisKey: 'default',
    label: 'Stroke',
    enabled: true,
    isAlt: false,
    altName: '',
    offsetMs: 0,
    parsed: { channel: 'L0', axisKey: 'default', label: 'Stroke', axisDef, actions: [{ at: 0, pos: 0 }, { at: 500, pos: 1 }], filePath: 'scripted.funscript', duration: 500 },
  } as ScriptFile
}

const scripted: VideoEntry = {
  file: new File(['x'], 'scripted.mp4'),
  name: 'scripted.mp4',
  basename: 'scripted',
  hasScript: true,
  scriptCount: 1,
  altCount: 0,
  scriptFiles: [],
  scriptMatches: [{ file: new File(['{}'], 'scripted.funscript'), isAlt: false, altName: '' }],
  thumbnailUrl: null,
  duration: null,
  scriptType: 'single',
  starred: false,
}

function controls(): PlayerControls {
  return {
    play: vi.fn(),
    pause: vi.fn(() => void (usePlayerStore().isPlaying = false)),
    togglePlay: vi.fn(),
    seek: vi.fn(),
    seekRelative: vi.fn(),
    setSpeed: vi.fn(),
    setVolume: vi.fn(),
    toggleMute: vi.fn(),
    toggleFullscreen: vi.fn(),
    togglePopout: vi.fn(),
  }
}

describe('a video played from a link after a scripted one', () => {
  let engine: ReturnType<typeof useMotionEngine>

  beforeEach(async () => {
    localStorage.clear()
    setActivePinia(createPinia())
    globalThis.URL.createObjectURL = vi.fn(() => `blob:${Math.random()}`)
    globalThis.URL.revokeObjectURL = vi.fn()
    usePlaybackStore().bindPlayer(controls())
    useLibraryStore().videos = [scripted]
    // Generated motion on, from the music: what should take over a video with no script.
    const motion = useMotionStore()
    motion.source = 'music'
    motion.enabled = true
    engine = useMotionEngine()

    // Watched with its script, then paused.
    const pb = usePlaybackStore()
    await pb.play(scripted)
    const player = usePlayerStore()
    player.videoDuration = 60
    player.isPlaying = true
    expect(useScriptStore().activeScripts).toHaveLength(1)
    expect(engine.funscriptBusy.value).toBe(true)
    pb.pause()
  })
  afterEach(() => engine.stop())

  it('plays unscripted: the last video\'s script is gone and the Music source takes over', async () => {
    const pb = usePlaybackStore()
    const player = usePlayerStore()
    await pb.playStream('Some video', 'https://example.com/video.mp4')
    player.videoDuration = 120
    player.isPlaying = true
    const scripts = useScriptStore()
    expect(scripts.hasScripts).toBe(false)
    expect(scripts.activeScripts).toHaveLength(0)
    expect(pb.scriptMetadata).toBeNull()
    expect(engine.funscriptBusy.value).toBe(false)
    expect(engine.shouldRun.value).toBe(true)
  })

  it('is a break for e-stim, as any other video or none is: it goes quiet until the new one plays', async () => {
    const { lastStimBreak } = await import('../src/composables/stimQuiet')
    const pb = usePlaybackStore()
    const seq = () => lastStimBreak().seq
    let before = seq()
    await pb.playStream('Some video', 'https://example.com/video.mp4')
    expect(seq()).toBeGreaterThan(before)
    before = seq()
    await pb.play(scripted)
    expect(seq()).toBeGreaterThan(before)
    // Closed, with nothing after it.
    before = seq()
    expect(pb.releaseCurrent()).not.toBeNull()
    expect(seq()).toBeGreaterThan(before)
  })

  it('keeps the scripts its caller loaded for it (an EroScripts post played with its scripts)', async () => {
    const pb = usePlaybackStore()
    useScriptStore().setScripts([stroke()])
    await pb.playStream('A post', 'https://example.com/post.mp4', 'file', { keepScripts: true })
    usePlayerStore().isPlaying = true
    expect(useScriptStore().activeScripts).toHaveLength(1)
    expect(engine.funscriptBusy.value).toBe(true)
  })
})
