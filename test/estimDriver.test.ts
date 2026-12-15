import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'
import { ESTIM_DEFAULTS } from '~/composables/useEstim'
import { KEYS } from '~/lib/persist'

/**
 * useEstim against a pretend Web Audio and a pretend <audio>: every gain
 * keeps its schedule (setTargetAtTime and the rest) so its value can be read
 * at any moment, and the stim track's player notes each pause, jump and new
 * file with how loud the master was right then. A pop is the track moved,
 * stopped or swapped while it sounds, or a mix that jumps at full level.
 */

type AxisTap = (channel: string, position: number, intervalMs: number) => void
let axisTap: AxisTap | null = null
vi.mock('~/composables/useTCode', () => ({
  addAxisListener: (fn: AxisTap) => {
    axisTap = fn
    return () => {
      axisTap = null
    }
  },
  useTCode: () => ({ sendPosition: () => {}, homeAllAxes: () => {} }),
}))
// The script player with no devices and no frames: only what it tells e-stim is looked at.
vi.mock('~/composables/useButtplug', () => ({ useButtplug: () => ({ sendLinear: async () => {} }) }))
vi.mock('~/composables/useHandy', () => ({ useHandy: () => ({ follow: () => {}, halt: () => {}, followingPath: { value: false } }) }))
vi.mock('~/lib/frames', () => ({ DEVICE_BACKSTOP_MS: 24, requestFrame: () => 0, cancelFrame: () => {} }))

const nowSec = () => performance.now() / 1000

interface Ev { t: number, v: number, tc?: number }

/** An AudioParam that keeps its schedule: its value at any time, past ones included. */
class FakeParam {
  events: Ev[] = []
  constructor(private initial = 0) {}
  get value() {
    return this.at(nowSec())
  }

  set value(v: number) {
    this.setValueAtTime(v, nowSec())
  }

  cancelScheduledValues(t: number) {
    this.events = this.events.filter(e => e.t < t)
    return this
  }

  setValueAtTime(v: number, t: number) {
    return this.add({ t, v })
  }

  setTargetAtTime(v: number, t: number, tc: number) {
    return this.add({ t, v, tc })
  }

  private add(e: Ev) {
    this.events.push(e)
    this.events.sort((a, b) => a.t - b.t)
    return this
  }

  /** The value at `time`, s. */
  at(time: number) {
    let v = this.initial
    let seg: { t: number, from: number, to: number, tc: number } | null = null
    const read = (x: number) => (seg ? seg.to + (seg.from - seg.to) * Math.exp(-(x - seg.t) / seg.tc) : v)
    for (const e of this.events) {
      if (e.t > time)
        break
      const cur = read(e.t)
      if (e.tc === undefined) {
        v = e.v
        seg = null
      }
      else {
        seg = { t: e.t, from: cur, to: e.v, tc: e.tc }
      }
    }
    return read(time)
  }
}

class FakeNode {
  outputs: FakeNode[] = []
  channelCount = 2
  channelCountMode = 'max'
  channelInterpretation = 'speakers'
  connect(n: FakeNode) {
    this.outputs.push(n)
    return n
  }

  disconnect() {}
}
class FakeGain extends FakeNode {
  gain = new FakeParam()
}
class FakeOsc extends FakeNode {
  type = 'sine'
  frequency = new FakeParam(440)
  setPeriodicWave() {}
  start() {}
}
class FakeAnalyser extends FakeNode {
  fftSize = 2048
  getFloatTimeDomainData(buf: Float32Array) {
    buf.fill(0)
  }
}

class FakeContext {
  static last: FakeContext | null = null
  destination = new FakeNode()
  oscs: FakeOsc[] = []
  gains: FakeGain[] = []
  constructor() {
    FakeContext.last = this
  }

  get currentTime() {
    return nowSec()
  }

  createOscillator() {
    const o = new FakeOsc()
    this.oscs.push(o)
    return o
  }

  createPeriodicWave() {
    return {}
  }

  createGain() {
    const g = new FakeGain()
    this.gains.push(g)
    return g
  }

  createChannelMerger() {
    return new FakeNode()
  }

  createChannelSplitter() {
    return new FakeNode()
  }

  createAnalyser() {
    return new FakeAnalyser()
  }

  createMediaElementSource() {
    return new FakeNode()
  }

  async resume() {}
  async suspend() {}
  async setSinkId() {}
}

/** The master gain: the one that feeds the output. */
function master() {
  const c = FakeContext.last!
  return c.gains.find(g => g.outputs.includes(c.destination))!.gain
}
/** The carrier's four gains: cosine and sine into left (first) and right (second). */
function carrier() {
  const [sin, cos] = FakeContext.last!.oscs
  const g = (o: FakeOsc | undefined, i: number) => (o!.outputs[i] as FakeGain).gain
  return { lc: g(cos, 0), ls: g(sin, 0), rc: g(cos, 1), rs: g(sin, 1) }
}

/** The stim track's swap: its channels straight through, then crossed over (each left's, then right's). */
function matrix() {
  const c = FakeContext.last!
  const masterNode = c.gains.find(g => g.outputs.includes(c.destination))!
  // The track's own gain into the master, and the merger into it.
  const trk = c.gains.find(g => g.outputs.includes(masterNode))!
  const merge = c.gains.find(g => g.outputs.some(o => o.outputs.includes(trk)))!.outputs[0]!
  const [s0, s1, x0, x1] = c.gains.filter(g => g.outputs.includes(merge)).map(g => g.gain)
  return { straight: [s0!, s1!], crossed: [x0!, x1!] }
}

interface Op { op: 'src' | 'load' | 'seek' | 'pause' | 'play', at: number, master: number, file: string }
let ops: Op[] = []

class FakeAudio {
  static last: FakeAudio | null = null
  preload = ''
  preservesPitch = true
  playbackRate = 1
  readyState = 0
  duration = Number.NaN
  seeking = false
  paused = true
  private t = 0
  private url = ''
  constructor() {
    FakeAudio.last = this
  }

  private note(op: Op['op']) {
    ops.push({ op, at: performance.now(), master: master().value, file: this.url })
  }

  get currentTime() {
    return this.t
  }

  set currentTime(v: number) {
    this.note('seek')
    this.t = v
  }

  get src() {
    return this.url
  }

  set src(v: string) {
    this.note('src')
    this.url = v
  }

  removeAttribute(name: string) {
    if (name === 'src') {
      this.note('src')
      this.url = ''
    }
  }

  load() {
    this.note('load')
    this.paused = true
    this.t = 0
    this.readyState = this.url ? 4 : 0
    this.duration = this.url ? 600 : Number.NaN
  }

  play() {
    this.note('play')
    this.paused = false
    return Promise.resolve()
  }

  pause() {
    this.note('pause')
    this.paused = true
  }

  addEventListener() {}

  /** Plays on by `sec`. */
  run(sec: number) {
    if (!this.paused)
      this.t += sec * this.playbackRate
  }
}

/** The video as the script player sees it: where, whether it plays, and whether it is followed at all. */
const video = { ms: 0, playing: false, followed: false }

async function load() {
  vi.resetModules()
  const mod = await import('~/composables/useEstim')
  const quiet = await import('~/composables/stimQuiet')
  const { useStimTrackStore } = await import('~/stores/stimTrackStore')
  return { ...mod, ...quiet, tracks: useStimTrackStore() }
}
type Loaded = Awaited<ReturnType<typeof load>>
let m: Loaded

/** `ms` of time going by, a frame every 20 ms: the video's clock read (when followed), the stroke sent (when given). */
async function run(ms: number, stroke?: number) {
  for (let t = 0; t < ms; t += 20) {
    if (video.followed) {
      if (video.playing)
        video.ms += 20
      m.stimClock(video.ms, 1, video.playing)
    }
    if (stroke !== undefined)
      axisTap?.('L0', stroke, 20)
    FakeAudio.last?.run(0.02)
    await vi.advanceTimersByTimeAsync(20)
  }
}

const LEVEL = ESTIM_DEFAULTS.volume
/** Silent: well under a hundredth of the level. */
const HUSHED = LEVEL / 200

/** Silent within tens of milliseconds of a break at `at`: an update (25 ms) and the fade. */
function silentSoon(at: number) {
  expect(master().at((at + 100) / 1000), 'silent 100 ms after the break').toBeLessThan(HUSHED)
}

/**
 * From `at` until `to`, `level(t)` (the master unless given) never above what
 * a start from silence at `at` allows: the level over START_SEC, five seconds.
 */
function startsFromSilence(at: number, to: number, level = (t: number) => master().at(t / 1000)) {
  for (let t = at + 100; t <= to; t++)
    expect(level(t), `${t - at} ms after`).toBeLessThanOrEqual(LEVEL * (t - at) / 5000 + HUSHED)
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'] })
  localStorage.clear()
  localStorage.setItem(KEYS.estim.key, JSON.stringify({ ...ESTIM_DEFAULTS, sinkId: 'box', sinkLabel: 'Stim box', mapping: 'balance', stillSec: 0 }))
  setActivePinia(createPinia())
  ops = []
  Object.assign(video, { ms: 0, playing: false, followed: false })
  FakeContext.last = null
  FakeAudio.last = null
  vi.stubGlobal('AudioContext', FakeContext)
  vi.stubGlobal('Audio', FakeAudio)
  globalThis.URL.createObjectURL = vi.fn((f: File) => `blob:${f.name}`)
  globalThis.URL.revokeObjectURL = vi.fn()
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      enumerateDevices: async () => [
        { deviceId: 'default', kind: 'audiooutput', label: 'Default', groupId: 'speakers' },
        { deviceId: 'box', kind: 'audiooutput', label: 'Stim box', groupId: 'usb' },
      ],
      addEventListener: () => {},
    },
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  // @ts-expect-error test cleanup
  delete navigator.mediaDevices
})

const track = (name: string) => [{ file: new File(['x'], name), kind: 'stim' as const }]

/** Started on a playing video with a stim track, faded all the way in. */
async function playingTrack() {
  m = await load()
  const estim = m.useEstim()
  m.tracks.load('Clip.mp4', track('Clip.estim.mp3'))
  Object.assign(video, { ms: 0, playing: true, followed: true })
  expect(await estim.start()).toBe(true)
  await run(8000)
  expect(master().value).toBeCloseTo(LEVEL, 3)
  expect(FakeAudio.last!.paused).toBe(false)
  return estim
}

/** Nothing about the track moved while it sounded. */
function noPops() {
  for (const o of ops)
    expect(o.master, `${o.op} at ${o.at} ms`).toBeLessThan(HUSHED)
}

describe('a break in the video: e-stim goes quiet first', () => {
  it('a seek: the stim track fades out in tens of milliseconds before it jumps, and comes back with the fade-in', async () => {
    await playingTrack()
    // useVideoSync's onSeeking: the video jumps, and seeks for a moment.
    const at = performance.now()
    m.quietStim()
    Object.assign(video, { ms: 120_000, playing: false })
    await run(60)
    video.playing = true
    await run(3000)

    const jump = ops.find(o => o.op === 'seek')!
    expect(jump).toBeDefined()
    expect(FakeAudio.last!.currentTime).toBeGreaterThan(120)
    noPops()
    // Silent within a tick and the fade (tens of milliseconds), and never
    // back at the level it left at: a start from silence.
    silentSoon(at)
    startsFromSilence(at, at + 3000)
    expect(master().value).toBeGreaterThan(0)
    await run(6000)
    expect(master().value).toBeCloseTo(LEVEL, 3)
  })

  it('the end: silent before the track pauses, and silent until another video plays', async () => {
    await playingTrack()
    // useVideoSync's stop(): one last reading, a break, and no more readings.
    m.stimClock(video.ms, 1, false)
    m.quietStim()
    video.followed = false
    await run(1500)
    expect(ops.map(o => o.op)).toContain('pause')
    noPops()
    expect(master().value).toBeLessThan(HUSHED)

    // The next video (the playback store: another video is a break), loading for a while.
    m.tracks.load('Next.mp4', track('Next.estim.mp3'))
    m.quietStim()
    Object.assign(video, { ms: 0, playing: false, followed: true })
    await run(1000)
    expect(FakeAudio.last!.src).toBe('blob:Next.estim.mp3')
    expect(master().value).toBeLessThan(HUSHED)
    // It plays: from silence.
    const at = performance.now()
    video.playing = true
    await run(2000)
    noPops()
    startsFromSilence(at, at + 2000)
    expect(master().value).toBeGreaterThan(0)
  })

  it('another video while one plays: the old track goes silent before its file changes, and the new one fades in', async () => {
    await playingTrack()
    const at = performance.now()
    m.tracks.load('Next.mp4', track('Next.estim.mp3'))
    m.quietStim()
    // The new video loads (read, not playing), then plays.
    Object.assign(video, { ms: 0, playing: false })
    await run(400)
    video.playing = true
    await run(2000)
    const swap = ops.find(o => o.op === 'src' && o.file === '')
    expect(swap ?? ops.find(o => o.op === 'src'), 'the file changed').toBeDefined()
    expect(FakeAudio.last!.src).toBe('blob:Next.estim.mp3')
    noPops()
    silentSoon(at)
    startsFromSilence(at, at + 2400)
    expect(master().value).toBeGreaterThan(0)
  })

  it('a jump it finds by itself (no break said) still waits for silence', async () => {
    await playingTrack()
    // A video playing in another app that jumped without saying so.
    video.ms += 60_000
    await run(1500)
    expect(ops.some(o => o.op === 'seek')).toBe(true)
    noPops()
  })

  it('the signal made from the stroke: the old mix holds until the master is silent, then fades in from silence', async () => {
    m = await load()
    const estim = m.useEstim()
    m.tracks.load('Clip.mp4', [])
    Object.assign(video, { ms: 0, playing: true, followed: true })
    expect(await estim.start()).toBe(true)
    // Two channels: the stroke at the bottom is all left.
    await run(8000, 0)
    const { lc, rc } = carrier()
    expect(lc.value).toBeCloseTo(1, 3)
    expect(rc.value).toBeCloseTo(0, 3)
    expect(master().value).toBeCloseTo(LEVEL, 3)

    // A seek to where the stroke is at the top (all right).
    const at = performance.now()
    m.quietStim()
    Object.assign(video, { ms: 90_000, playing: false })
    await run(60, 1)
    video.playing = true
    await run(3000, 1)
    expect(rc.value).toBeCloseTo(1, 3)
    silentSoon(at)
    startsFromSilence(at, at + 3000)
    // The right channel came in only in silence, and with the fade-in after it.
    const right = (t: number) => master().at(t / 1000) * Math.hypot(rc.at(t / 1000), carrier().rs.at(t / 1000))
    expect(Math.max(...Array.from({ length: 100 }, (_, i) => right(at + i)))).toBeLessThan(HUSHED)
    startsFromSilence(at, at + 3000, right)
  })

  it('a pause: silent within tens of milliseconds, and the stroke that goes on afterwards (the generator) starts from silence', async () => {
    m = await load()
    const estim = m.useEstim()
    m.tracks.load('Clip.mp4', [])
    Object.assign(video, { ms: 0, playing: true, followed: true })
    await estim.start()
    await run(8000, 0.5)
    const at = performance.now()
    m.stimClock(video.ms, 1, false)
    m.quietStim()
    video.followed = false
    // Something else moves the stroke now.
    await run(2000, 0.5)
    silentSoon(at)
    startsFromSilence(at, at + 2000)
    expect(master().value).toBeGreaterThan(0)
  })
})

describe('left and right swapped', () => {
  /** In no millisecond from `from` to `to` does `p` move by more than `most`. */
  function smooth(p: { at: (t: number) => number }, from: number, to: number, most: number) {
    for (let t = from; t < to; t++)
      expect(Math.abs(p.at((t + 1) / 1000) - p.at(t / 1000)), `${t - from} ms in`).toBeLessThan(most)
  }

  it('mid-track: the track\'s channels crossfade over, with no jump and no silence, and nothing stops', async () => {
    const estim = await playingTrack()
    const { straight, crossed } = matrix()
    expect(straight.map(g => g.value)).toEqual([1, 1])
    expect(crossed.map(g => g.value)).toEqual([0, 0])
    ops = []
    const at = performance.now()
    estim.setSwap(true)
    await run(1000)
    for (const g of straight)
      expect(g.value).toBeLessThan(0.01)
    for (const g of crossed)
      expect(g.value).toBeGreaterThan(0.99)
    // A crossfade, not a switch: smooth, and halfway only after a good part of SWAP_SEC.
    smooth(crossed[0]!, at, at + 1000, 0.01)
    smooth(straight[0]!, at, at + 1000, 0.01)
    expect(crossed[0]!.at((at + 150) / 1000)).toBeLessThan(0.5)
    // The volume never moved, and the track played on untouched.
    for (let t = at; t <= at + 1000; t += 5)
      expect(master().at(t / 1000)).toBeCloseTo(LEVEL, 3)
    expect(ops).toEqual([])

    // And back.
    estim.setSwap(false)
    await run(1000)
    expect(straight[0]!.value).toBeGreaterThan(0.99)
    expect(crossed[0]!.value).toBeLessThan(0.01)
  })

  it('the signal made from the stroke swaps sides the same way', async () => {
    m = await load()
    const estim = m.useEstim()
    m.tracks.load('Clip.mp4', [])
    Object.assign(video, { ms: 0, playing: true, followed: true })
    await estim.start()
    // Two channels, the stroke at the bottom: all left.
    await run(8000, 0)
    const { lc, rc } = carrier()
    expect(lc.value).toBeCloseTo(1, 3)
    expect(rc.value).toBeCloseTo(0, 3)
    const at = performance.now()
    estim.setSwap(true)
    await run(1000, 0)
    expect(lc.value).toBeCloseTo(0, 2)
    expect(rc.value).toBeCloseTo(1, 2)
    smooth(rc, at, at + 1000, 0.01)
    expect(master().value).toBeCloseTo(LEVEL, 3)
    // The meter shows it as it goes out.
    expect(estim.meter.right).toBeGreaterThan(estim.meter.left)
  })

  it('is remembered, and a later start plays swapped from the first moment', async () => {
    m = await load()
    const estim = m.useEstim()
    expect(estim.settings.value.swapLR).toBe(false)
    estim.setSwap(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(JSON.parse(localStorage.getItem(KEYS.estim.key)!).swapLR).toBe(true)

    // The next launch.
    m = await load()
    const again = m.useEstim()
    expect(again.settings.value.swapLR).toBe(true)
    m.tracks.load('Clip.mp4', track('Clip.estim.mp3'))
    Object.assign(video, { ms: 0, playing: true, followed: true })
    const from = performance.now()
    await again.start()
    await run(100)
    const { straight, crossed } = matrix()
    for (let t = from; t <= performance.now(); t += 10) {
      expect(crossed[0]!.at(t / 1000)).toBe(1)
      expect(straight[0]!.at(t / 1000)).toBe(0)
    }
  })
})

describe('who says there is a break', () => {
  it('the script player: a seek as it begins and as it lands, and a pause or the end', async () => {
    m = await load()
    const { useVideoSync } = await import('~/composables/useVideoSync')
    let sync!: ReturnType<typeof useVideoSync>
    const w = mount(defineComponent({
      setup() {
        sync = useVideoSync()
        return () => null
      },
    }))
    const el = { currentTime: 12, playbackRate: 1, paused: false, seeking: false, ended: false, readyState: 4 }
    sync.attach(el)
    sync.start()
    const seq = () => m.lastStimBreak().seq
    const before = seq()
    sync.onSeeking()
    expect(seq()).toBe(before + 1)
    sync.onSeeked()
    expect(seq()).toBe(before + 2)
    sync.stop()
    expect(seq()).toBe(before + 3)
    // Stopping says where the video stopped, not playing, so a stim track stops with it.
    expect(m.stimVideo()).toMatchObject({ ms: 12_000, playing: false })
    w.unmount()
  })
})
