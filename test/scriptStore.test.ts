import type { ParsedAxis } from '../src/lib/funscriptParser'
import type { ScriptFile } from '../src/stores/scriptStore'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

// Saved video info, in memory.
const vidmeta = new Map<string, any>()
vi.mock('~/lib/idb', () => ({
  videoMetaDb: {
    get: async (k: string) => vidmeta.get(k),
    set: async (k: string, v: unknown) => void vidmeta.set(k, structuredClone(v)),
  },
}))

const { useScriptStore, sourceOf } = await import('../src/stores/scriptStore')
const { usePlayerStore } = await import('../src/stores/playerStore')
const { useMotionStore } = await import('../src/stores/motionStore')
const { DEFAULT_TWEAKS } = await import('../src/lib/scriptTweaks')
const { segmentSpeed } = await import('../src/lib/scriptEdit')
const { snapshotOf } = await import('../src/plugins/scripts')
const { analysisKey, scriptAnalysisKey } = await import('../src/composables/useScriptAnalysis')

function axis(actions: { at: number, pos: number }[], channel = 'L0'): ParsedAxis {
  return {
    channel,
    axisKey: channel === 'L0' ? 'default' : channel,
    label: channel,
    axisDef: { channel, label: channel, defaultPos: 0.5, isLinear: true },
    actions,
    filePath: 'clip.funscript',
    duration: actions.at(-1)?.at ?? 0,
  }
}

function file(actions: { at: number, pos: number }[], opts: Partial<ScriptFile> = {}): ScriptFile {
  const parsed = axis(actions, opts.channel)
  return {
    path: 'clip.funscript',
    filename: 'clip.funscript',
    channel: parsed.channel,
    axisKey: parsed.axisKey,
    label: parsed.label,
    enabled: true,
    isAlt: false,
    altName: '',
    offsetMs: 0,
    parsed,
    ...opts,
  }
}

const STROKES = [{ at: 0, pos: 0 }, { at: 500, pos: 1 }, { at: 1000, pos: 0 }]
async function flush() {
  await vi.runAllTimersAsync()
  await nextTick()
}

describe('script tweaks', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vidmeta.clear()
    vi.useFakeTimers()
  })

  it('applies a video\'s saved tweaks to scripts as they load, keeping the source', async () => {
    vidmeta.set('clip.mp4', { tags: ['x'], scriptTweaks: { L0: { invert: true, offsetMs: 120 } } })
    const store = useScriptStore()
    await store.useTweaksFor('clip.mp4', false)
    store.setAutoDetected([file(STROKES)])
    const s = store.scripts[0]
    expect(s.parsed.actions.map(a => a.pos)).toEqual([1, 0, 1])
    expect(sourceOf(s).actions.map(a => a.pos)).toEqual([0, 1, 0])
    expect(s.offsetMs).toBe(120)
    expect(s.parsed.rev).toBeGreaterThan(0)
    expect(store.isTweaked('L0')).toBe(true)
    // Plugins see what plays.
    expect(snapshotOf(store.scripts, 'clip.mp4').axes[0].actions.map(a => a.pos)).toEqual([100, 0, 100])
  })

  it('saves tweaks with the video, next to what else is saved there', async () => {
    vidmeta.set('clip.mp4', { tags: ['x'] })
    const store = useScriptStore()
    await store.useTweaksFor('clip.mp4', false)
    store.setScripts([file(STROKES)])
    store.setTweaks('L0', { min: 20, max: 80 })
    expect(store.scripts[0].parsed.actions.map(a => a.pos)).toEqual([0.2, 0.8, 0.2])
    await flush()
    expect(vidmeta.get('clip.mp4')).toEqual({ tags: ['x'], scriptTweaks: { L0: {
      min: 20,
      max: 80,
      invert: false,
      speedCap: 0,
      smooth: 'off',
      smoothAbove: 0,
      strokes: 'as-is',
      humanise: 'off',
      repeatFromMs: 0,
      repeatToMs: 0,
      plays: '',
      offsetMs: 0,
      // Filler and Rebound: off, with their numbers at the defaults.
      filler: false,
      fillBelow: 0,
      fillAfterMs: 2000,
      fillSpm: 40,
      fillDepth: 30,
      fillLongestSec: 120,
      rebound: false,
      reboundMin: 60,
      reboundHeight: 20,
      reboundMs: 200,
    } } })

    store.resetTweaks()
    expect(store.scripts[0].parsed).toStrictEqual(sourceOf(store.scripts[0]))
    expect(store.anyTweaked).toBe(false)
    await flush()
    expect(vidmeta.get('clip.mp4')).toEqual({ tags: ['x'] })
  })

  it('treats the offset as a tweak, and keeps every take of an axis on it', async () => {
    const store = useScriptStore()
    await store.useTweaksFor('clip.mp4', false)
    store.setScripts([file(STROKES), file(STROKES, { path: 'alt.funscript', isAlt: true, enabled: false })])
    store.scripts[0].offsetMs = 250
    await nextTick()
    expect(store.tweaksFor('L0').offsetMs).toBe(250)
    expect(store.scripts[1].offsetMs).toBe(250)
    // The shape is untouched: only the offset is set.
    expect(store.scripts[0].parsed).toStrictEqual(sourceOf(store.scripts[0]))
    await flush()
    expect(vidmeta.get('clip.mp4').scriptTweaks.L0.offsetMs).toBe(250)
  })

  it('switching videos brings that video\'s tweaks, not the last one\'s', async () => {
    vidmeta.set('a.mp4', { scriptTweaks: { L0: { invert: true } } })
    const store = useScriptStore()
    await store.useTweaksFor('a.mp4', false)
    store.setScripts([file(STROKES)])
    expect(store.isTweaked('L0')).toBe(true)
    await store.useTweaksFor('b.mp4', false)
    store.setScripts([file(STROKES)])
    expect(store.isTweaked('L0')).toBe(false)
    expect(store.scripts[0].parsed.actions[0].pos).toBe(0)
  })

  it('an axis can play another loaded axis\'s script, with its own tweaks on top', async () => {
    const ROLL = [{ at: 0, pos: 0.2 }, { at: 400, pos: 0.6 }, { at: 800, pos: 0.2 }]
    const store = useScriptStore()
    await store.useTweaksFor('clip.mp4', false)
    store.setScripts([file(STROKES), file(ROLL, { channel: 'R1' })])
    store.setTweaks('L0', { plays: 'R1', invert: true })
    expect(store.scripts[0].parsed.actions.map(a => a.pos)).toEqual([0.8, 0.4, 0.8])
    // Its own file is untouched, and the other axis plays as before.
    expect(sourceOf(store.scripts[0]).actions).toEqual(STROKES)
    expect(store.scripts[1].parsed.actions).toEqual(ROLL)
    // Playing each other's scripts swaps them: each takes the other's as written.
    store.setTweaks('R1', { plays: 'L0' })
    expect(store.scripts[1].parsed.actions).toEqual(STROKES)
    expect(store.scripts[0].parsed.actions.map(a => a.pos)).toEqual([0.8, 0.4, 0.8])
    // An edit of the other axis reaches this one.
    store.setSourceActions(store.scripts[1], [{ at: 0, pos: 0.5 }, { at: 400, pos: 1 }])
    expect(store.scripts[0].parsed.actions.map(a => a.pos)).toEqual([0.5, 0])
    // Itself: nothing to play. Not loaded on another video: its own script.
    store.setTweaks('L0', { plays: 'L0', invert: false })
    expect(store.isTweaked('L0')).toBe(false)
    store.setTweaks('L0', { plays: 'R2' })
    expect(store.scripts[0].parsed.actions).toEqual(STROKES)
  })

  it('a repeated stretch reaches the video\'s end once its length is known', async () => {
    const store = useScriptStore()
    const player = usePlayerStore()
    await store.useTweaksFor('clip.mp4', false)
    store.setScripts([file([...STROKES, { at: 1500, pos: 1 }, { at: 2000, pos: 0 }])])
    store.setTweaks('L0', { repeatFromMs: 0, repeatToMs: 1000 })
    expect(store.scripts[0].parsed.duration).toBe(2000)
    expect(store.awaitingLength).toBe(true)
    player.videoDuration = 5
    await nextTick()
    expect(store.scripts[0].parsed.duration).toBe(5000)
    expect(store.awaitingLength).toBe(false)
    expect(store.scripts[0].parsed.actions.filter(a => a.at % 1000 === 0).every(a => a.pos === 0)).toBe(true)
  })

  it('humanises the same way every time for a video and axis, differently for another video', async () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ at: i * 400, pos: i % 2 ? 0.9 : 0.1 }))
    const store = useScriptStore()
    const playedOn = async (video: string) => {
      await store.useTweaksFor(video, false)
      store.setScripts([file(many)])
      store.setTweaks('L0', { humanise: 'medium' })
      return store.scripts[0].parsed.actions.map(a => ({ ...a }))
    }
    const a = await playedOn('a.mp4')
    expect(a).not.toEqual(many)
    expect(await playedOn('a.mp4')).toEqual(a)
    expect(await playedOn('b.mp4')).not.toEqual(a)
  })

  // A downstroke onto a six-second pause, then strokes again.
  const PAUSE = [{ at: 0, pos: 1 }, { at: 300, pos: 0.1 }, { at: 6300, pos: 0.1 }, { at: 6600, pos: 1 }, { at: 6900, pos: 0 }]
  const fastestIn = (actions: { at: number, pos: number }[], from: number, to: number) =>
    Math.max(0, ...actions.slice(1).map((b, i) => (actions[i].at >= from && b.at <= to ? segmentSpeed(actions[i], b) : 0)))

  it('filler and Rebound are off until switched on, reshape what plays, and are saved with the video', async () => {
    const store = useScriptStore()
    await store.useTweaksFor('clip.mp4', false)
    store.setScripts([file(PAUSE)])
    const s = () => store.scripts[0]
    // Nothing set: what plays is the script itself, not a copy of it.
    expect(store.tweaksFor('L0')).toMatchObject({ filler: false, rebound: false })
    expect(s().parsed).toStrictEqual(sourceOf(s()))
    const before = scriptAnalysisKey(s())

    store.setTweaks('L0', { filler: true })
    expect(store.isTweaked('L0')).toBe(true)
    expect(scriptAnalysisKey(s())).not.toBe(before)
    expect(s().parsed.actions.length).toBeGreaterThan(PAUSE.length)
    // The file's own points are untouched, and the fill joins the pause's own ends.
    expect(sourceOf(s()).actions).toEqual(PAUSE)
    expect(s().parsed.actions.filter(a => a.at <= 300 || a.at >= 6300)).toEqual(PAUSE.filter(a => a.at <= 300 || a.at >= 6300))
    const filled = s().parsed.rev

    store.setTweaks('L0', { rebound: true })
    expect(s().parsed.rev).not.toBe(filled)
    expect(s().parsed.actions.slice(1, 4).map(a => a.at)).toEqual([300, 400, 500])
    await flush()
    expect(vidmeta.get('clip.mp4').scriptTweaks.L0).toMatchObject({ filler: true, fillSpm: 40, rebound: true, reboundMs: 200 })

    // Opened again: on from the first moment.
    setActivePinia(createPinia())
    const again = useScriptStore()
    await again.useTweaksFor('clip.mp4', false)
    again.setScripts([file(PAUSE)])
    expect(again.scripts[0].parsed.actions.length).toBeGreaterThan(PAUSE.length)

    // Both off again: the script as written, and nothing left in the video's info.
    again.setTweaks('L0', { filler: false, rebound: false })
    expect(again.tweaksFor('L0')).toEqual(DEFAULT_TWEAKS)
    expect(again.scripts[0].parsed).toStrictEqual(sourceOf(again.scripts[0]))
    await flush()
    expect(vidmeta.get('clip.mp4')).toEqual({})
  })

  it('what they add is held to the speed ceiling as it is when the tweak is set, and a ceiling moved later sends nothing new', async () => {
    const store = useScriptStore()
    const motion = useMotionStore()
    await store.useTweaksFor('clip.mp4', false)
    store.setScripts([file(PAUSE), file(STROKES, { channel: 'R1', path: 'clip.roll.funscript' })])
    motion.maxSpm = 30
    store.setTweaks('L0', { filler: true, fillSpm: 120, fillDepth: 100 })
    store.setTweaks('R1', { invert: true })
    // 30 a minute: 100 units a second at most, three strokes in the pause.
    const at30 = store.scripts[0].parsed
    expect(fastestIn(at30.actions, 300, 6300)).toBeLessThanOrEqual(100 + 1e-6)
    expect(at30.actions.filter(a => a.at >= 300 && a.at <= 6300).length).toBe(7)
    const roll = store.scripts[1].parsed

    // A programme phase moves the ceiling: the script that is playing stays as it is (a Handy is not sent it again).
    motion.maxSpm = 150
    await nextTick()
    await flush()
    expect(store.scripts[0].parsed).toBe(at30)
    expect(store.scripts[1].parsed).toBe(roll)
    motion.maxSpm = 20
    await nextTick()
    expect(store.scripts[0].parsed).toBe(at30)

    // The next change of a tweak reads the ceiling as it is then.
    store.setTweaks('L0', { fillDepth: 90 })
    expect(store.scripts[0].parsed).not.toBe(at30)
    expect(fastestIn(store.scripts[0].parsed.actions, 300, 6300)).toBeLessThanOrEqual(2 * 20 / 60000 * 100 * 1000 + 1e-6)
    // And so does the script loading again.
    motion.maxSpm = 60
    store.setScripts([file(PAUSE)])
    const at60 = fastestIn(store.scripts[0].parsed.actions, 300, 6300)
    expect(at60).toBeLessThanOrEqual(200 + 1e-6)
    expect(at60).toBeGreaterThan(2 * 20 / 60000 * 100 * 1000)
  })

  it('plays edits through the tweaks, and caches see a new version', async () => {
    const store = useScriptStore()
    await store.useTweaksFor('clip.mp4', false)
    store.setScripts([file(STROKES)])
    store.setTweaks('L0', { invert: true })
    const before = scriptAnalysisKey(store.scripts[0])
    store.setSourceActions(store.scripts[0], [{ at: 0, pos: 0.25 }, { at: 500, pos: 0.75 }, { at: 1000, pos: 0.25 }])
    const s = store.scripts[0]
    expect(s.edited).toBe(true)
    expect(s.parsed.actions.map(a => a.pos)).toEqual([0.75, 0.25, 0.75])
    // Same file, same point count: only the version tells the caches apart.
    expect(scriptAnalysisKey(s)).not.toBe(before)
    expect(analysisKey('a', 'L0', 3)).toBe(analysisKey('a', 'L0', 3, 0))
  })
})

describe('a video\'s main take and take names', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vidmeta.clear()
  })

  /** A script found next to clip.mp4. */
  const own = (filename: string, channel: string, isAlt: boolean) =>
    file(STROKES, { path: filename, filename, channel, isAlt, enabled: !isAlt, file: new File(['{}'], filename) })
  const opened = () => [own('Clip.funscript', 'L0', false), own('Clip.roll.funscript', 'R1', false), own('Clip (soft).funscript', 'L0', true)]
  const playing = (store: ReturnType<typeof useScriptStore>) => store.scripts.filter(s => s.enabled).map(s => s.filename)

  it('plays the picked take whenever the video opens, and keeps the pick with its info', async () => {
    vidmeta.set('Clip.mp4', { tags: ['pov'] })
    let store = useScriptStore()
    await store.useTweaksFor('Clip.mp4', false)
    store.setAutoDetected(opened())
    const soft = store.scripts.find(s => s.filename === 'Clip (soft).funscript')!
    await store.setMainTake(soft)
    expect(playing(store)).toEqual(['Clip.roll.funscript', 'Clip (soft).funscript'])
    expect(store.isMainTake(soft)).toBe(true)
    expect(store.isMainTake(store.scripts[0])).toBe(false)
    expect(vidmeta.get('Clip.mp4')).toEqual({ tags: ['pov'], mainTake: ' (soft)' })

    // Opened again later: the soft take plays from the start.
    setActivePinia(createPinia())
    store = useScriptStore()
    await store.useTweaksFor('Clip.mp4', false)
    store.setAutoDetected(opened())
    expect(playing(store)).toEqual(['Clip.roll.funscript', 'Clip (soft).funscript'])

    // The usual one picked again is no choice at all.
    await store.setMainTake(store.scripts[0])
    expect(playing(store)).toEqual(['Clip.funscript', 'Clip.roll.funscript'])
    expect(vidmeta.get('Clip.mp4')).toEqual({ tags: ['pov'] })
  })

  it('names a take for this video only, beside its tweaks, and an empty name gives the file\'s back', async () => {
    vi.useFakeTimers()
    const store = useScriptStore()
    await store.useTweaksFor('Clip.mp4', false)
    store.setAutoDetected(opened())
    const soft = store.scripts[2]
    store.setTweaks('L0', { invert: true })
    await store.setTakeName(soft, '  Gentle  ')
    await vi.runAllTimersAsync()
    expect(store.takeNameOf(soft)).toBe('Gentle')
    expect(vidmeta.get('Clip.mp4').takeNames).toEqual({ ' (soft)': 'Gentle' })
    expect(vidmeta.get('Clip.mp4').scriptTweaks.L0.invert).toBe(true)

    await store.useTweaksFor('Other.mp4', false)
    expect(store.takeChoice.names).toEqual({})
    await store.useTweaksFor('Clip.mp4', false)
    store.setAutoDetected(opened())
    await store.setTakeName(store.scripts[2], '')
    expect('takeNames' in vidmeta.get('Clip.mp4')).toBe(false)
    vi.useRealTimers()
  })

  it('keeps no choice for scripts loaded by hand', async () => {
    const store = useScriptStore()
    await store.useTweaksFor('Clip.mp4', false)
    store.setScripts(opened())
    await store.setMainTake(store.scripts[2])
    expect(store.takeIdOfScript(store.scripts[2])).toBeNull()
    expect(vidmeta.has('Clip.mp4')).toBe(false)
  })
})
