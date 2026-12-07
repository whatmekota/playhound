import type { MotionControl, PluginContext } from '~/plugins/types'
import { mount, shallowMount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, nextTick, ref } from 'vue'
import LatencyCalibrateModal from '~/components/device/LatencyCalibrateModal.vue'
import DeviceInspector from '~/components/inspectors/DeviceInspector.vue'
import MotionInspector from '~/components/inspectors/MotionInspector.vue'
import PluginMotionNotice from '~/components/inspectors/PluginMotionNotice.vue'
import UiButton from '~/components/ui/UiButton.vue'
import { useGamepad } from '~/composables/useGamepad'
import { useRemoteHost } from '~/composables/useRemoteHost'
import { useRules } from '~/composables/useRules'
import { useSafety } from '~/composables/useSafety'
import { axisPosition } from '~/composables/useTCode'
import { axisSettled } from '~/plugins/api13'
import { readManifest } from '~/plugins/manifest'
import { useDeviceStore } from '~/stores/deviceStore'
import { useMotionStore } from '~/stores/motionStore'
import { usePlayerStore } from '~/stores/playerStore'
// Imported here, not inside a test: the first, slow import must not count against a test's timeout.
import { usePluginStore } from '~/stores/pluginStore'
import { useSafetyStore } from '~/stores/safetyStore'
import { useScriptStore } from '~/stores/scriptStore'

vi.mock('~/lib/idb', async (orig) => {
  const real = await orig<typeof import('~/lib/idb')>()
  const none = { get: async () => undefined, set: async () => {}, del: async () => {}, keys: async () => [], all: async () => ({}), getList: async () => undefined, setList: async () => {} }
  return { ...real, pluginDb: none, summaryDb: none, metaDb: none, handleDb: none, videoMetaDb: none }
})

/** Another kind of device: connected, but not over TCode. */
const otherDevice = ref(false)
vi.mock('~/composables/useAnyDevice', async () => {
  const { computed } = await import('vue')
  const { useDeviceStore } = await import('~/stores/deviceStore')
  return {
    useAnyDevice: () => {
      const device = useDeviceStore()
      return computed(() => device.connected || otherDevice.value)
    },
  }
})

/** What the phone remote's host would receive. */
const phone = { message: (_: unknown) => {}, sent: [] as any[] }
vi.mock('~/composables/useRemoteLink', async (orig) => {
  const { ref } = await import('vue')
  return {
    ...await orig<typeof import('~/composables/useRemoteLink')>(),
    useRemoteLink: (_role: string, _room: unknown, onMessage: (m: unknown) => void) => {
      phone.message = onMessage
      return { connect() {}, disconnect() {}, send: (m: unknown) => void phone.sent.push(m), connected: ref(false), peers: ref({ remotes: 0 }) }
    },
  }
})

const stops: (() => void)[] = []

async function plugin(pid = 'demo', permissions = ['device']): Promise<PluginContext> {
  const c = usePluginStore().contextFor(readManifest({ id: pid, name: `Plugin ${pid}`, version: '1.0.0', api: 13, permissions }))
  stops.push(c.stop)
  return c.ctx
}

function setup(channels = ['R0', 'R1', 'L1']) {
  const device = useDeviceStore()
  device.netUp = true
  for (const ch of channels)
    device.axisConfigs[ch].enabled = true
  return { device, motion: useMotionStore(), safety: useSafetyStore() }
}

const take = (ctx: PluginContext, opts?: unknown) => (ctx.motion.take as (o?: unknown) => MotionControl | null)(opts)!

describe('plugin axes', () => {
  beforeEach(() => setActivePinia(createPinia()))
  afterEach(() => {
    stops.splice(0).forEach(s => s())
  })

  it('lists only the enabled channels, and none without a device', async () => {
    const { device } = setup()
    const ctx = await plugin()
    const c = take(ctx)
    expect(c.axes!.channels).toEqual(['R0', 'R1', 'L1'])
    expect(ctx.motion.readout().axes).toEqual(['R0', 'R1', 'L1'])
    device.netUp = false
    expect(c.axes!.channels).toEqual([])
    expect('axes' in ctx.motion.readout()).toBe(false)
  })

  it('leaves axes out of the readout when nothing is enabled', async () => {
    const { device } = setup([])
    device.axisConfigs.R0.enabled = false
    expect('axes' in (await plugin()).motion.readout()).toBe(false)
  })

  it('creates a held entry with a cleaned goal, owned by the plugin', async () => {
    const { motion } = setup()
    const a = take(await plugin()).axes!
    a.set('R0', { spm: 30, depth: 5, center: -2, shape: 'ease', phase: 1.25 })
    const h = motion.heldAxes.R0
    expect(h.owner).toBe('demo')
    expect(h.ownerName).toBe('Plugin demo')
    expect(h.run.goal).toMatchObject({ spm: 30, depth: 1, center: 0, shape: 'ease', phase: 0.25 })
    expect(h.run.mode).toBe('run')
  })

  it('ignores unknown channels and bad input without throwing or corrupting state', async () => {
    const { motion } = setup()
    const a = take(await plugin()).axes!
    expect(() => {
      a.set('X9', { spm: 10 })
      a.set('V0', { spm: 10 })
      a.set('R2', { spm: 10 }) // not enabled
      a.set(undefined as any, { spm: 10 })
      a.set(42 as any, {})
      a.set('R0', null as any)
      a.set('R0', 'x' as any)
      a.set('R0', { spm: Number.NaN, depth: -3, center: Infinity, shape: 'zig' as any, phase: Number.NaN })
      a.set('R1', { spm: 1e12, ratio: 99, depth: 1e9 })
      a.still('nope')
      a.still(undefined as any)
      a.release(7 as any)
    }).not.toThrow()
    expect(Object.keys(motion.heldAxes).sort()).toEqual(['R0', 'R1'])
    for (const h of Object.values(motion.heldAxes)) {
      for (const v of [h.run.goal.spm, h.run.goal.depth, h.run.goal.center, h.run.goal.phase, h.run.spm, h.run.depth, h.run.center])
        expect(Number.isFinite(v)).toBe(true)
      expect(h.run.goal.depth).toBeGreaterThanOrEqual(0)
      expect(h.run.goal.depth).toBeLessThanOrEqual(1)
    }
    expect(motion.heldAxes.R1.run.goal.ratio).toBeLessThanOrEqual(4)
  })

  it('still, stopAll and release are idempotent', async () => {
    const { motion } = setup()
    const a = take(await plugin()).axes!
    a.set('R0', { spm: 30, depth: 0.5 })
    a.set('R1', { spm: 30, depth: 0.5 })
    a.still('R0')
    a.still('R0')
    expect(motion.heldAxes.R0.run.mode).toBe('still')
    expect(motion.heldAxes.R1.run.mode).toBe('run')
    a.stopAll()
    a.stopAll()
    expect(motion.heldAxes.R1.run.mode).toBe('still')
    a.release('R0')
    a.release('R0')
    expect(motion.heldAxes.R0.releasing).toBe(true)
    expect(motion.heldAxes.R1.releasing).toBeUndefined()
    a.release()
    a.release()
    expect(motion.heldAxes.R1.releasing).toBe(true)
  })

  it('does nothing after release', async () => {
    const { motion } = setup()
    const c = take(await plugin())
    const a = c.axes!
    a.set('R0', { spm: 30, depth: 0.5 })
    a.release('R0')
    a.set('R0', { spm: 60 })
    expect(motion.heldAxes.R0.run.mode).toBe('still')
    a.release()
    a.set('R1', { spm: 60 })
    expect(motion.heldAxes.R1).toBeUndefined()
    expect(a.channels).toEqual([])
    expect(() => a.stopAll()).not.toThrow()
  })

  it('refuses set while panicked, stills every held axis on its own, and resume restarts nothing', async () => {
    const { motion, safety } = setup()
    const other = await plugin('other')
    const a = take(await plugin()).axes!
    const b = take(other).axes!
    a.set('R0', { spm: 30, depth: 0.5 })
    b.set('R1', { spm: 30, depth: 0.5 })
    safety.panicked = true
    expect(motion.heldAxes.R0.run.mode).toBe('still')
    expect(motion.heldAxes.R1.run.mode).toBe('still')
    // Parked at home and given back: nothing more is sent, panic's own move home stands.
    for (const ch of ['R0', 'R1']) {
      expect(axisSettled(motion.heldAxes[ch].run, 0.5)).toBe(true)
      expect(motion.heldAxes[ch].releasing).toBe(true)
    }
    a.set('R0', { spm: 60 })
    a.set('L1', { spm: 60 })
    expect(motion.heldAxes.R0.run.mode).toBe('still')
    expect(motion.heldAxes.L1).toBeUndefined()
    expect(() => {
      a.stopAll()
      a.release()
    }).not.toThrow()
    expect(take(await plugin('third'))).toBeNull()
    safety.panicked = false
    expect(motion.heldAxes.R1.run.mode).toBe('still')
  })

  it('a later set takes the channel, and the earlier plugin then does nothing there', async () => {
    const { motion } = setup()
    const a = take(await plugin('a')).axes!
    const b = take(await plugin('b')).axes!
    a.set('R0', { spm: 30, depth: 0.5 })
    b.set('R0', { spm: 60, depth: 0.2 })
    expect(motion.heldAxes.R0.owner).toBe('b')
    a.set('R0', { spm: 10 })
    a.still('R0')
    a.release('R0')
    expect(motion.heldAxes.R0.owner).toBe('b')
    expect(motion.heldAxes.R0.run.mode).toBe('run')
    expect(motion.heldAxes.R0.run.goal.spm).toBe(60)
    expect(motion.heldAxes.R0.releasing).toBeUndefined()
  })

  it('a plugin switched off releases its channels', async () => {
    const { motion } = setup()
    const ctx = await plugin('gone')
    const a = take(ctx).axes!
    a.set('R0', { spm: 30, depth: 0.5 })
    stops.splice(0).forEach(s => s())
    expect(motion.heldAxes.R0.run.mode).toBe('still')
    expect(motion.heldAxes.R0.releasing).toBe(true)
    a.set('R0', { spm: 30 })
    expect(motion.heldAxes.R0.run.mode).toBe('still')
  })

  it('starts a channel from where it was last sent, a new hold and one that starts again', async () => {
    const { motion } = setup()
    const a = take(await plugin()).axes!
    axisPosition.R0 = 0.9
    a.set('R0', { spm: 30, depth: 0.5 })
    expect(motion.heldAxes.R0.run).toMatchObject({ pos: 0.9, center: 0.9, depth: 0 })
    a.still('R0')
    axisPosition.R0 = 0.2
    a.set('R0', { spm: 30 })
    expect(motion.heldAxes.R0.run).toMatchObject({ mode: 'run', pos: 0.2, center: 0.2 })
    delete axisPosition.R0
  })

  it('one axes control per plugin: every take hands out the same one, and taking again re-opens a channel it gave back', async () => {
    const { motion } = setup()
    const ctx = await plugin()
    const first = take(ctx, { stroke: false })
    expect(take(ctx, { stroke: false }).axes).toBe(first.axes)
    expect(take(ctx).axes).toBe(first.axes)
    first.axes!.set('R0', { spm: 30, depth: 0.5 })
    first.axes!.release('R0')
    first.axes!.set('R0', { spm: 30, depth: 0.5 })
    expect(motion.heldAxes.R0.releasing).toBe(true)
    take(ctx, { stroke: false })
    first.axes!.set('R0', { spm: 30, depth: 0.5 })
    expect(motion.heldAxes.R0.run.mode).toBe('run')
    // Ended, the next take gives a fresh one.
    first.release()
    const next = take(ctx, { stroke: false })
    expect(next.axes).not.toBe(first.axes)
    expect(next.active).toBe(true)
  })

  it('shares held channels between a take() and a take({ stroke: false }) of one plugin', async () => {
    const { motion } = setup()
    const ctx = await plugin()
    const full = take(ctx)
    const only = take(ctx, { stroke: false })
    full.axes!.set('R0', { spm: 30, depth: 0.5 })
    only.axes!.still('R0')
    expect(motion.heldAxes.R0.run.mode).toBe('still')
  })

  it('releasing the stroke control stops the extra axes too, also those set through another control', async () => {
    const { motion } = setup()
    const ctx = await plugin()
    const other = take(await plugin('other'), { stroke: false })
    other.axes!.set('L1', { spm: 30, depth: 0.5 })
    const only = take(ctx, { stroke: false })
    only.axes!.set('R1', { spm: 30, depth: 0.5 })
    const c = take(ctx)
    c.axes!.set('R0', { spm: 30, depth: 0.5 })
    c.release()
    expect(c.active).toBe(false)
    for (const ch of ['R0', 'R1']) {
      expect(motion.heldAxes[ch].run.mode).toBe('still')
      expect(motion.heldAxes[ch].releasing).toBe(true)
    }
    c.axes!.set('R0', { spm: 30, depth: 0.5 })
    expect(motion.heldAxes.R0.run.mode).toBe('still')
    // Another plugin's axes are not its to stop.
    expect(motion.heldAxes.L1.run.mode).toBe('run')
  })

  it('releasing a direct() control stops the extra axes too', async () => {
    const { motion } = setup()
    const ctx = await plugin()
    take(ctx, { stroke: false }).axes!.set('R0', { spm: 30, depth: 0.5 })
    ctx.motion.direct()!.release()
    expect(motion.heldAxes.R0.run.mode).toBe('still')
    expect(motion.heldAxes.R0.releasing).toBe(true)
  })

  it('another plugin taking the stroke does not stop the first one\'s axes; its own release still does', async () => {
    const { motion } = setup()
    const first = take(await plugin('first'))
    first.axes!.set('R0', { spm: 30, depth: 0.5 })
    take(await plugin('second'))
    expect(first.active).toBe(false)
    expect(motion.heldAxes.R0.run.mode).toBe('run')
    first.release()
    expect(motion.heldAxes.R0.run.mode).toBe('still')
  })

  it('another source or a lost device ends the axes', async () => {
    const { motion, device } = setup()
    const ctx = await plugin()
    const d = take(ctx)
    d.axes!.set('R0', { spm: 30 })
    motion.source = 'script'
    await nextTick()
    expect(d.axes!.channels).toEqual([])
    expect(motion.heldAxes.R0.releasing).toBe(true)

    const e = take(await plugin('late'), { stroke: false })
    e.axes!.set('L1', { spm: 30 })
    device.netUp = false
    expect(e.active).toBe(false)
    expect(motion.heldAxes.L1.releasing).toBe(true)
  })

  it('take({ stroke: false }) leaves the generator, source and settings alone', async () => {
    const { motion } = setup()
    motion.source = 'script'
    motion.enabled = false
    motion.manualSpm = 33
    motion.manualDepth = 0.4
    motion.center = 0.6
    motion.shape = 'saw'
    const before = { source: motion.source, enabled: motion.enabled, spm: motion.manualSpm, depth: motion.manualDepth, center: motion.center, shape: motion.shape }
    const ctx = await plugin()
    const c = take(ctx, { stroke: false })
    expect(c.active).toBe(true)
    c.set({ spm: 99, depth: 1, center: 0, shape: 'sine' })
    c.hold()
    c.axes!.set('R0', { spm: 30, depth: 0.5 })
    const now = () => ({ source: motion.source, enabled: motion.enabled, spm: motion.manualSpm, depth: motion.manualDepth, center: motion.center, shape: motion.shape })
    expect(now()).toEqual(before)
    c.release()
    expect(now()).toEqual(before)
    expect(c.active).toBe(false)
  })

  it('take({ stroke: false }) does not release the stroke holder', async () => {
    const { motion } = setup()
    const holder = take(await plugin('holder'))
    expect(holder.active).toBe(true)
    const axesOnly = take(await plugin('axes'), { stroke: false })
    axesOnly.axes!.set('R0', { spm: 30 })
    axesOnly.release()
    expect(holder.active).toBe(true)
    expect(motion.source).toBe('manual')
    expect(motion.enabled).toBe(true)
  })

  it('plain take() behaves as before, with garbage options too', async () => {
    const { motion } = setup()
    motion.source = 'script'
    motion.enabled = false
    const ctx = await plugin()
    for (const opts of [undefined, null, 'x', 5, {}, { stroke: 'no' }]) {
      const c = take(ctx, opts)
      expect(motion.source).toBe('manual')
      expect(motion.enabled).toBe(true)
      c.release()
      expect(motion.source).toBe('script')
      expect(motion.enabled).toBe(false)
    }
  })

  it('a plugin that never touches axes leaves no held entries', async () => {
    const { motion } = setup()
    const c = take(await plugin())
    c.set({ spm: 20, depth: 0.5 })
    c.release()
    expect(motion.heldAxes).toEqual({})
  })
})

function nothing() {}
const mounted: { unmount: () => void }[] = []

/** Run a composable inside a component, as the app does. */
function host<T>(use: () => T): T {
  let out!: T
  mounted.push(mount(defineComponent({
    setup() {
      out = use()
      return () => null
    },
  })))
  return out
}

/** An axes-only plugin swinging R0, the generator off. */
async function swinging(pid = 'demo') {
  const base = setup()
  const ctx = await plugin(pid)
  const control = take(ctx, { stroke: false })
  control.axes!.set('R0', { spm: 30, depth: 0.5 })
  return { ...base, ctx, control, axes: control.axes! }
}

describe('plugin axes safety', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
    otherDevice.value = false
    phone.sent = []
    globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as any
  })
  afterEach(() => {
    mounted.splice(0).forEach(w => w.unmount())
    stops.splice(0).forEach(s => s())
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  // ─── Stop actions ────────────────────────────────────────────────────────
  it('idle cut-off stills a held axis and ends the control', async () => {
    const { motion, safety, control } = await swinging()
    vi.useFakeTimers()
    safety.idleStopMinutes = 1
    host(() => useSafety({ pauseVideo: nothing, playVideo: nothing, isVideoPlaying: () => false }))
    expect(motion.heldAxes.R0.run.mode).toBe('run')
    vi.advanceTimersByTime(60_000)
    expect(motion.heldAxes.R0.run.mode).toBe('still')
    expect(control.active).toBe(false)
  })

  it('after a stop nothing a plugin does moves an axis, until the user starts again', async () => {
    const { motion, ctx, axes } = await swinging()
    motion.stopMotion()
    axes.set('R0', { spm: 60 })
    axes.set('R1', { spm: 60, depth: 1 })
    expect(take(ctx, { stroke: false })).toBeNull()
    expect(take(ctx)).toBeNull()
    expect(take(await plugin('other'), { stroke: false })).toBeNull()
    window.dispatchEvent(new Event('pointerdown'))
    expect(take(ctx, { stroke: false })).toBeNull()
    expect(motion.movingAxes).toEqual([])
    motion.toggleMotion()
    // Starting again restarts nothing by itself, and the old control stays ended.
    expect(motion.movingAxes).toEqual([])
    axes.set('R0', { spm: 60 })
    expect(motion.movingAxes).toEqual([])
    take(await plugin(), { stroke: false }).axes!.set('R0', { spm: 60, depth: 1 })
    expect(motion.movingAxes).toEqual(['R0'])
  })

  it('the stop control stops while only axes move, and the next press starts', async () => {
    const { motion } = await swinging()
    expect(motion.enabled).toBe(false)
    motion.toggleMotion()
    expect(motion.heldAxes.R0.run.mode).toBe('still')
    expect(motion.enabled).toBe(false)
    expect(motion.pluginsHeld).toBe(true)
    motion.toggleMotion()
    expect(motion.enabled).toBe(true)
    expect(motion.pluginsHeld).toBe(false)
  })

  it('gamepad B stills held axes with the generator off', async () => {
    const { motion } = await swinging()
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => frames.push(f))
    vi.stubGlobal('cancelAnimationFrame', nothing)
    const buttons = Array.from({ length: 16 }, (_, i) => ({ pressed: i === 1 }))
    Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: () => [{ connected: true, id: 'pad', mapping: 'standard', axes: [0, 0, 0, 0], buttons }] })
    motion.gamepadEnabled = true
    host(() => useGamepad({ next: nothing, prev: nothing, random: nothing, togglePlay: nothing, panic: nothing }))
    frames.shift()!(0)
    expect(motion.heldAxes.R0.run.mode).toBe('still')
    expect(motion.enabled).toBe(false)
  })

  it('the phone remote shows moving axes as motion, and its stop stills them', async () => {
    const { motion } = await swinging()
    host(() => useRemoteHost({ togglePlay: nothing, next: nothing, prev: nothing, random: nothing, panic: nothing }))
    phone.message({ type: 'hello' })
    expect(phone.sent.at(-1).state.motion).toBe(true)
    phone.message({ type: 'cmd', action: 'motionToggle' })
    expect(motion.heldAxes.R0.run.mode).toBe('still')
    expect(motion.enabled).toBe(false)
    expect(phone.sent.at(-1).state.motion).toBe(false)
  })

  it('cool-down stills held axes', async () => {
    const { motion } = await swinging()
    const rules = useRules()
    const before = rules.config.value
    // Switched off and with a real trigger: the rules' own timer must leave it alone.
    rules.config.value = { ...before, rules: [{ id: 'c', name: 'Cool', enabled: false, trigger: { kind: 'video-end' }, conditions: [], actions: [{ kind: 'cool-down', value: 0 }] } as any] }
    rules.tryRule('c')
    rules.config.value = before
    expect(motion.heldAxes.R0.run.mode).toBe('still')
  })

  it('send every axis to rest stills held axes', async () => {
    const { motion } = await swinging()
    const w = shallowMount(DeviceInspector)
    mounted.push(w)
    await (w.vm as any).home()
    expect(motion.heldAxes.R0.run.mode).toBe('still')
  })

  it('starting the latency test stills held axes', async () => {
    const { motion } = await swinging()
    const w = shallowMount(LatencyCalibrateModal)
    mounted.push(w)
    vi.useFakeTimers()
    ;(w.vm as any).begin()
    expect(motion.heldAxes.R0.run.mode).toBe('still')
  })

  it('the notice names who moves which axes; taking it back holds until the user allows it again', async () => {
    const { motion, axes } = await swinging()
    axes.set('R1', { spm: 30, depth: 0.5 })
    const other = take(await plugin('other'), { stroke: false }).axes!
    other.set('L1', { spm: 30, depth: 0.5 })
    const w = mount(PluginMotionNotice)
    mounted.push(w)
    expect(w.text()).toContain('Plugin demo is moving Twist, Roll')
    expect(w.text()).toContain('Plugin other is moving Surge')
    await w.get('button[aria-label="Take it back from Plugin demo"]').trigger('click')
    expect(motion.heldAxes.R0.run.mode).toBe('still')
    expect(motion.heldAxes.R1.run.mode).toBe('still')
    expect(motion.heldAxes.L1.run.mode).toBe('run')
    axes.set('R0', { spm: 60, depth: 1 })
    expect(take(await plugin(), { stroke: false })).toBeNull()
    expect(motion.heldAxes.R0.run.mode).toBe('still')
    await w.get('button[aria-label="Allow Plugin demo to move your device again"]').trigger('click')
    expect(w.text()).not.toContain('Allow')
    take(await plugin(), { stroke: false }).axes!.set('R0', { spm: 60, depth: 1 })
    expect(motion.heldAxes.R0.run.mode).toBe('run')
  })

  it('the notice has one row for a plugin moving the stroke and axes', async () => {
    setup()
    const c = take(await plugin())
    c.axes!.set('R0', { spm: 30, depth: 0.5 })
    const w = mount(PluginMotionNotice)
    mounted.push(w)
    expect(w.text()).toContain('Plugin demo is moving your device, with Twist')
    expect(w.findAll('button')).toHaveLength(1)
  })

  it('the main button of the motion panel says Stop while only axes move, and stills them', async () => {
    const { motion } = await swinging()
    motion.source = 'manual'
    const w = shallowMount(MotionInspector, { global: { stubs: { UiPanel: false, UiButton: false, Transition: false }, directives: { tip: {} } } })
    mounted.push(w)
    expect(w.findComponent(PluginMotionNotice).exists()).toBe(true)
    const button = w.findAllComponents(UiButton).find(b => b.text() === 'Stop')!
    await button.trigger('click')
    expect(motion.heldAxes.R0.run.mode).toBe('still')
    expect(motion.enabled).toBe(false)
    expect(button.text()).toBe('Start')
  })

  it('the notice also names an axis a plugin holds at rest, which keeps the links and secondary axes off it', async () => {
    const { motion, axes } = await swinging()
    axes.still('R0')
    const w = mount(PluginMotionNotice)
    mounted.push(w)
    expect(w.text()).toContain('Plugin demo is holding Twist at rest')
    axes.set('R1', { spm: 30, depth: 0.5 })
    await nextTick()
    expect(w.text()).toContain('Plugin demo is moving Roll, and holding Twist at rest')
    await w.get('button[aria-label="Take it back from Plugin demo"]').trigger('click')
    expect(motion.heldAxes.R0.releasing).toBe(true)
    expect(w.text()).not.toContain('holding')
  })

  it('the notice shows nothing while no axis moves', async () => {
    setup()
    const w = mount(PluginMotionNotice)
    mounted.push(w)
    expect(w.find('button').exists()).toBe(false)
    expect(w.text()).toBe('')
  })

  it('switching a stopped plugin off is not an allow; switching it on again is, and removing it forgets it', async () => {
    const { motion } = await swinging()
    const plugins = usePluginStore()
    plugins.stopPlugin('demo')
    await plugins.setEnabled('demo', false)
    expect(motion.stoppedPlugins).toEqual(['demo'])
    expect(take(await plugin(), { stroke: false })).toBeNull()
    await plugins.setEnabled('demo', true)
    expect(motion.stoppedPlugins).toEqual([])
    expect(take(await plugin(), { stroke: false })).not.toBeNull()
    plugins.stopPlugin('demo')
    motion.stopMotion()
    motion.noteHeld('demo')
    await plugins.remove('demo')
    expect(motion.stoppedPlugins).toEqual([])
    expect(motion.heldPlugins).toEqual([])
  })

  // ─── Who may move ────────────────────────────────────────────────────────
  it('set is ignored while a script drives, and works under the hand on the stroke pad', async () => {
    const { motion, axes } = await swinging()
    axes.still('R0')
    useScriptStore().scripts = [{ enabled: true, channel: 'L0', filename: 'a.funscript', offsetMs: 0, parsed: { actions: [] } } as any]
    usePlayerStore().isPlaying = true
    axes.set('R0', { spm: 60 })
    axes.set('R1', { spm: 60, depth: 1 })
    expect(motion.heldAxes.R0.run.mode).toBe('still')
    expect(motion.heldAxes.R1).toBeUndefined()
    motion.handHeld = true
    axes.set('R1', { spm: 60, depth: 1 })
    expect(motion.heldAxes.R1).toBeDefined()
  })

  it('a set with nothing valid does not restart a still axis, also after panic and resume', async () => {
    const { motion, safety, ctx, axes } = await swinging()
    const junk = [null, {}, Number.NaN, 'x', [], { depth: Number.NaN }, { shape: 'zig' }]
    axes.still('R0')
    for (const t of junk)
      axes.set('R0', t as any)
    expect(motion.heldAxes.R0.run.mode).toBe('still')
    safety.panicked = true
    safety.panicked = false
    const again = take(ctx, { stroke: false }).axes!
    for (const t of junk) {
      again.set('R0', t as any)
      again.set('R1', t as any)
    }
    expect(motion.heldAxes.R0.run.mode).toBe('still')
    expect(motion.heldAxes.R1).toBeUndefined()
  })

  it('a set with nothing valid does not take a channel from another plugin', async () => {
    const { motion } = await swinging()
    take(await plugin('b'), { stroke: false }).axes!.set('R0', {})
    expect(motion.heldAxes.R0.owner).toBe('demo')
  })

  it('a switched-off plugin cannot take', async () => {
    const { motion, ctx, control } = await swinging()
    stops.splice(0).forEach(s => s())
    expect(take(ctx)).toBeNull()
    expect(take(ctx, { stroke: false })).toBeNull()
    expect(control.active).toBe(false)
    expect(motion.enabled).toBe(false)
  })

  it('panic ends the axes control; a new take is needed', async () => {
    const { motion, safety, ctx, control, axes } = await swinging()
    safety.panicked = true
    expect(motion.heldAxes.R0.releasing).toBe(true)
    safety.panicked = false
    expect(control.active).toBe(false)
    expect(axes.channels).toEqual([])
    axes.set('R0', { spm: 60, depth: 1 })
    axes.set('R1', { spm: 60, depth: 1 })
    expect(motion.heldAxes.R0.run.mode).toBe('still')
    expect(motion.heldAxes.R1).toBeUndefined()
    take(ctx, { stroke: false }).axes!.set('R0', { spm: 60, depth: 1 })
    expect(motion.heldAxes.R0.run.mode).toBe('run')
  })

  it('panic also ends a control taken while nothing was connected', async () => {
    const { device, motion, safety } = setup()
    device.netUp = false
    const control = take(await plugin(), { stroke: false })
    safety.panicked = true
    safety.panicked = false
    device.netUp = true
    control.axes!.set('R0', { spm: 60, depth: 1 })
    expect(motion.heldAxes.R0).toBeUndefined()
  })

  it('losing the TCode link releases the axes even with another kind of device connected', async () => {
    otherDevice.value = true
    const { device, motion, control, axes, ctx } = await swinging()
    device.netUp = false
    expect(motion.heldAxes.R0.releasing).toBe(true)
    expect(control.active).toBe(false)
    expect(axes.channels).toEqual([])
    expect('axes' in ctx.motion.readout()).toBe(false)
    device.netUp = true
    axes.set('R0', { spm: 60, depth: 1 })
    expect(motion.heldAxes.R0.run.mode).toBe('still')
  })

  it('switching an axis back on restarts nothing', async () => {
    const { device, motion, axes } = await swinging()
    axes.set('R1', { spm: 30, depth: 0.5 })
    device.axisConfigs.R0.enabled = false
    expect(motion.heldAxes.R0.run.mode).toBe('still')
    expect(motion.heldAxes.R1.run.mode).toBe('run')
    axes.set('R0', { spm: 60 })
    device.axisConfigs.R0.enabled = true
    expect(motion.heldAxes.R0.run.mode).toBe('still')
  })

  it('switching all device output off stills held axes, and set is ignored meanwhile', async () => {
    const { device, motion, axes } = await swinging()
    device.deviceEnabled = false
    expect(motion.heldAxes.R0.run.mode).toBe('still')
    expect(axes.channels).toEqual([])
    axes.set('R0', { spm: 60 })
    device.deviceEnabled = true
    expect(motion.heldAxes.R0.run.mode).toBe('still')
  })

  it('a take-over does not inherit speed, depth or ratio', async () => {
    const { motion, axes } = await swinging()
    axes.set('R0', { ratio: 2 })
    // As if it had ramped up.
    motion.heldAxes.R0.run.spm = 120
    take(await plugin('b'), { stroke: false }).axes!.set('R0', { center: 0.8 })
    expect(motion.heldAxes.R0.owner).toBe('b')
    expect(motion.heldAxes.R0.run.spm).toBe(0)
    expect(motion.heldAxes.R0.run.goal).toMatchObject({ spm: 0, ratio: null, depth: 0, center: 0.8 })
  })

  it('a new control does not inherit speed or depth from a released one', async () => {
    const { motion, ctx, control } = await swinging()
    control.release()
    take(ctx, { stroke: false }).axes!.set('R0', { center: 0.8 })
    expect(motion.heldAxes.R0.run.goal).toMatchObject({ spm: 0, ratio: null, depth: 0 })
  })
})
