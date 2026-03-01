import type { HeldAxis } from '~/plugins/api13'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

// The engine's own wiring is under test, not the axis maths (test/pluginApi13):
// a stand-in that swings while running and eases home when still.
vi.mock('~/plugins/api13', () => ({
  HOME_MS: 600,
  stepAxis: vi.fn((run: any, limits: any, _strokeStep: number, dt: number) => {
    run.pos ??= limits.home
    run.cycles += dt
    run.pos = run.mode === 'run' ? 0.5 + 0.3 * Math.sin(run.cycles * 6) : run.pos + (limits.home - run.pos) * 0.5
    return run.pos
  }),
  stillAxisRun: vi.fn((run: any) => {
    run.mode = 'still'
  }),
  parkAxisRun: vi.fn((run: any, home: number) => {
    Object.assign(run, { mode: 'still', pos: home })
  }),
  axisSettled: vi.fn((run: any, home: number) => run.mode === 'still' && Math.abs((run.pos ?? home) - home) < 0.01),
}))

const predicted = new Map<string, number>()
const sent: [string, number][] = []
const homed: (ReadonlySet<string> | undefined)[] = []
const lastSent = await vi.hoisted(async () => ({}) as Record<string, number>)
vi.mock('~/composables/useTCode', () => ({
  addAxisListener: () => () => {},
  axisPosition: lastSent,
  useTCode: () => ({
    sendPosition: (ch: string, pos: number, _interval: number, opts?: { ahead?: (ms: number) => number }) => {
      sent.push([ch, pos])
      if (opts?.ahead)
        predicted.set(ch, opts.ahead(192))
      else
        predicted.delete(ch)
    },
    homeAllAxes: (_ms: number, skip?: ReadonlySet<string>) => void homed.push(skip),
  }),
}))

// Frames by hand: each step() runs the one queued callback.
let queued = new Map<number, (ts: number) => void>()
let nextId = 0
let clock = 0
vi.mock('~/lib/frames', () => ({
  DEVICE_BACKSTOP_MS: 24,
  requestFrame: (cb: (ts: number) => void) => {
    queued.set(++nextId, cb)
    return nextId
  },
  cancelFrame: (id: number | null) => void (id !== null && queued.delete(id)),
}))
function frames(n: number) {
  for (let i = 0; i < n; i++) {
    clock += 16
    for (const [id, cb] of [...queued]) {
      queued.delete(id)
      cb(clock)
    }
  }
}

// The real script store parses what it is given; only "is one active" matters here.
const activeScripts = await vi.hoisted(async () => (await import('vue')).reactive<object[]>([]))
vi.mock('~/stores/scriptStore', () => ({ useScriptStore: () => ({ activeScripts }) }))
vi.mock('~/composables/useBinauralBeats', () => ({ useBinauralBeats: () => ({ getPulseClock: () => null }) }))
vi.mock('~/composables/useHandy', () => ({ useHandy: () => ({ connected: { value: false }, followPath: () => {} }) }))
vi.mock('~/composables/useButtplug', () => ({ useButtplug: () => ({ connected: { value: false } }) }))
vi.mock('~/composables/useVideoBeat', () => ({
  getBeatGrid: () => null,
  hasFreeTapTempo: () => false,
  isBeatReady: () => false,
  isPageBeatReady: () => false,
}))
vi.mock('~/composables/useVideoSync', () => ({ useDeviceLatency: () => ({ value: 0 }) }))

const { useMotionEngine } = await import('~/composables/useMotionEngine')
const { stepAxis } = await import('~/plugins/api13')
const { useMotionStore } = await import('~/stores/motionStore')
const { useSafetyStore } = await import('~/stores/safetyStore')
const { usePlayerStore } = await import('~/stores/playerStore')

function held(owner = 'p', releasing = false, mode: 'run' | 'still' = 'run'): HeldAxis {
  return { owner, ownerName: owner, releasing, run: { goal: {} as any, mode, spm: 0, depth: 0, center: 0.5, cycles: 0, offset: 0, pos: null } }
}
const to = (ch: string) => sent.filter(([c]) => c === ch)

describe('held axes in the motion engine', () => {
  let motion: ReturnType<typeof useMotionStore>
  let engine: ReturnType<typeof useMotionEngine>
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
    sent.length = 0
    homed.length = 0
    activeScripts.length = 0
    for (const k of Object.keys(lastSent))
      delete lastSent[k]
    queued = new Map()
    motion = useMotionStore()
    motion.source = 'manual'
    engine = useMotionEngine()
  })
  afterEach(() => {
    engine.stop()
    motion.heldAxes = {}
    frames(2)
  })

  it('predicts a steady stroke and rotations without advancing local output', async () => {
    motion.secondaryAxes = true
    motion.enabled = true
    await nextTick()
    frames(400)
    const future = new Map(predicted)
    expect(to('L0').at(-1)?.[1]).toBe(motion.currentPos)
    frames(12)
    for (const ch of ['L0', 'R0', 'R1'])
      expect(future.get(ch)).toBeCloseTo(to(ch).at(-1)![1], 6)
    motion.manualMode = 'direct'
    frames(1)
    expect(predicted.has('L0')).toBe(false)
  })

  it('moves a held axis with no stroke running, sending no L0 and leaving the user\'s settings alone', async () => {
    expect(motion.enabled).toBe(false)
    motion.heldAxes = { R2: held() }
    await nextTick()
    frames(5)
    expect(to('R2').length).toBe(5)
    expect(to('L0')).toHaveLength(0)
    expect(motion.enabled).toBe(false)
    expect(motion.source).toBe('manual')
    expect(motion.currentPos).toBe(0.5)
  })

  it('sends nothing and keeps no loop while no axis is held', async () => {
    await nextTick()
    expect(queued.size).toBe(0)
    motion.heldAxes = { R2: held() }
    await nextTick()
    expect(queued.size).toBe(1)
    motion.heldAxes = {}
    await nextTick()
    expect(queued.size).toBe(0)
    frames(3)
    expect(sent).toHaveLength(0)
  })

  it('lets the generator drive a held axis once, and skips it in the secondary axes', async () => {
    motion.secondaryAxes = true
    motion.enabled = true
    motion.heldAxes = { R0: held() }
    await nextTick()
    frames(4)
    expect(to('L0')).toHaveLength(4)
    expect(to('R0')).toHaveLength(4)
    expect(to('R1')).toHaveLength(4)
    expect(queued.size).toBe(1)
  })

  it('skips a held channel in the links too', async () => {
    motion.axisLinks = [{ channel: 'R1', on: true, source: 'L0', delayMs: 0 } as any]
    motion.enabled = true
    motion.heldAxes = { R1: held() }
    await nextTick()
    frames(3)
    expect(to('R1')).toHaveLength(3)
    const fromHeld = to('R1').map(([, p]) => p)
    expect(fromHeld.every(p => Math.abs(p - 0.5) <= 0.3 + 1e-9)).toBe(true)
  })

  it('hands back to the standalone loop when the generator stops, without homing the held axis', async () => {
    motion.enabled = true
    motion.heldAxes = { L2: held() }
    await nextTick()
    frames(2)
    motion.enabled = false
    await nextTick()
    expect(homed.at(-1)?.has('L2')).toBe(true)
    sent.length = 0
    frames(3)
    expect(to('L2')).toHaveLength(3)
    expect(to('L0')).toHaveLength(0)
    expect(motion.heldAxes.L2).toBeDefined()
  })

  it('eases a held axis home while a script plays, then stops sending and resumes nothing', async () => {
    const entry = held()
    motion.heldAxes = { R2: entry }
    await nextTick()
    frames(3)
    activeScripts.push({})
    usePlayerStore().isPlaying = true
    frames(40)
    expect(entry.run.mode).toBe('still')
    const settledAt = sent.length
    frames(10)
    expect(sent).toHaveLength(settledAt)
    expect(motion.heldAxes.R2).toBeDefined()
  })

  it('eases a set that arrives while a script plays home again', async () => {
    const entry = held('p', false, 'still')
    motion.heldAxes = { R2: entry }
    activeScripts.push({})
    usePlayerStore().isPlaying = true
    await nextTick()
    frames(1)
    // As a set does: through the store, which wakes the loop that had settled.
    motion.heldAxes.R2.run.mode = 'run'
    await nextTick()
    frames(3)
    expect(entry.run.mode).toBe('still')
  })

  it('sends nothing on a channel a script drives, not even the ease home', async () => {
    const scripted = held()
    const free = held()
    motion.heldAxes = { R2: scripted, R0: free }
    await nextTick()
    frames(3)
    activeScripts.push({ channel: 'R2' })
    usePlayerStore().isPlaying = true
    sent.length = 0
    frames(40)
    expect(to('R2')).toHaveLength(0)
    expect(scripted.run.mode).toBe('still')
    expect(to('R0').length).toBeGreaterThan(0)
    expect(free.run.mode).toBe('still')
  })

  it('sends nothing on a channel linked to a script, or filled from it', async () => {
    motion.axisLinks = [{ channel: 'R1', on: true, source: 'L0', delayMs: 0, amount: 1, invert: false } as any]
    motion.synthEnabled = true
    motion.synthTwist = true
    motion.synthSurge = false
    motion.heldAxes = { R1: held(), R0: held(), L1: held() }
    await nextTick()
    frames(3)
    activeScripts.push({ channel: 'L0' })
    usePlayerStore().isPlaying = true
    sent.length = 0
    frames(40)
    expect(to('R1')).toHaveLength(0)
    expect(to('R0')).toHaveLength(0)
    expect(to('L1').length).toBeGreaterThan(0)
  })

  it('removes a releasing entry on a scripted channel without sending', async () => {
    activeScripts.push({ channel: 'R2' })
    usePlayerStore().isPlaying = true
    motion.heldAxes = { R2: held('p', true, 'still') }
    await nextTick()
    frames(1)
    expect(motion.heldAxes).toEqual({})
    expect(to('R2')).toHaveLength(0)
  })

  it('eases home on panic without the plugin', async () => {
    const entry = held()
    motion.heldAxes = { R2: entry }
    await nextTick()
    frames(2)
    useSafetyStore().panicked = true
    frames(1)
    expect(entry.run.mode).toBe('still')
  })

  it('removes a releasing entry once it has settled, not before', async () => {
    const entry = held('p', false)
    motion.heldAxes = { R2: entry, L1: held('p', true, 'still') }
    await nextTick()
    frames(1)
    expect(Object.keys(motion.heldAxes)).toEqual(['R2'])
    entry.releasing = true
    entry.run.mode = 'still'
    entry.run.pos = 0.9
    frames(1)
    expect(motion.heldAxes.R2).toBeDefined()
    frames(30)
    expect(motion.heldAxes).toEqual({})
    await nextTick()
    expect(queued.size).toBe(0)
  })

  it('leaves a just-stilled axis to a move home sent meanwhile (panic, idle stop, send to rest)', async () => {
    const entry = held()
    motion.heldAxes = { R2: entry }
    await nextTick()
    frames(3)
    sent.length = 0
    motion.heldAxes.R2.run.mode = 'still'
    lastSent.R2 = 0.5
    frames(5)
    expect(to('R2')).toHaveLength(0)
    expect(entry.run.pos).toBe(0.5)
  })

  it('stops its loop once every held axis has settled, and a set through the store wakes it', async () => {
    const entry = held()
    motion.heldAxes = { R2: entry }
    await nextTick()
    frames(2)
    motion.heldAxes.R2.run.mode = 'still'
    await nextTick()
    frames(30)
    expect(queued.size).toBe(0)
    const settledAt = sent.length
    frames(5)
    expect(sent).toHaveLength(settledAt)
    expect(motion.heldAxes.R2).toBeDefined()
    motion.heldAxes.R2.run.mode = 'run'
    await nextTick()
    expect(queued.size).toBe(1)
    frames(2)
    expect(sent.length).toBe(settledAt + 2)
  })

  it('wakes to remove a settled axis that is given back', async () => {
    motion.heldAxes = { R2: held('p', false, 'still') }
    await nextTick()
    frames(2)
    expect(queued.size).toBe(0)
    motion.heldAxes.R2.releasing = true
    await nextTick()
    frames(1)
    expect(motion.heldAxes).toEqual({})
  })

  it('keeps the stroke going when driving a plugin axis throws', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(stepAxis).mockImplementationOnce(() => {
      throw new Error('broken')
    })
    motion.enabled = true
    motion.heldAxes = { R2: held() }
    await nextTick()
    frames(4)
    expect(to('L0')).toHaveLength(4)
    expect(to('R2')).toHaveLength(3)
    expect(error).toHaveBeenCalledTimes(1)
    error.mockRestore()
  })

  it('a link given back eases in from where the channel was, instead of jumping', async () => {
    motion.axisLinks = [{ channel: 'R1', on: true, source: 'L0', delayMs: 0, amount: 1, invert: false } as any]
    motion.enabled = true
    await nextTick()
    frames(3)
    const own = to('R1').at(-1)![1]
    // The plugin held R1 and left it far from where the link has it.
    lastSent.R1 = own > 0.5 ? 0.05 : 0.95
    motion.heldAxes = { R1: held('p', true, 'still') }
    await nextTick()
    sent.length = 0
    frames(1)
    expect(motion.heldAxes).toEqual({})
    frames(1)
    expect(Math.abs(to('R1')[0][1] - lastSent.R1)).toBeLessThan(0.05)
    frames(40)
    // Then it follows the stroke again, as the link has it.
    expect(to('R1').at(-1)![1]).toBeCloseTo(to('L0').at(-1)![1], 6)
  })
})
