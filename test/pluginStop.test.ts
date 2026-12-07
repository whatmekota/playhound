import type { PluginContext } from '~/plugins/types'
import { mount, shallowMount } from '@vue/test-utils'
import { createPinia, getActivePinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, nextTick } from 'vue'
import LatencyCalibrateModal from '~/components/device/LatencyCalibrateModal.vue'
import DeviceInspector from '~/components/inspectors/DeviceInspector.vue'
import MotionInspector from '~/components/inspectors/MotionInspector.vue'
import PluginMotionNotice from '~/components/inspectors/PluginMotionNotice.vue'
import UiButton from '~/components/ui/UiButton.vue'
import { useGamepad } from '~/composables/useGamepad'
import { startPrivacyLock } from '~/composables/usePrivacyLock'
import { useRemoteHost } from '~/composables/useRemoteHost'
import { useRules } from '~/composables/useRules'
import { useSafety } from '~/composables/useSafety'
import { useSessionMood } from '~/composables/useSessionMood'
import { dismissToast, useToast } from '~/composables/useToast'
import { directDrive } from '~/lib/directPath'
import { KEYS } from '~/lib/persist'
import { hashPin } from '~/lib/privacyLock'
import { readManifest } from '~/plugins/manifest'
import { useDeviceStore } from '~/stores/deviceStore'
import { useMotionStore } from '~/stores/motionStore'
import { usePluginStore } from '~/stores/pluginStore'
import { usePrivacyStore } from '~/stores/privacyStore'
import { useSafetyStore } from '~/stores/safetyStore'

vi.mock('~/lib/idb', async (orig) => {
  const real = await orig<typeof import('~/lib/idb')>()
  const none = { get: async () => undefined, set: async () => {}, del: async () => {}, keys: async () => [], all: async () => ({}), getList: async () => undefined, setList: async () => {} }
  return { ...real, pluginDb: none, summaryDb: none, metaDb: none, handleDb: none, videoMetaDb: none }
})

/** What the phone remote's host would receive. */
const phone = { message: (_: unknown) => {} }
vi.mock('~/composables/useRemoteLink', async (orig) => {
  const { ref } = await import('vue')
  return {
    ...await orig<typeof import('~/composables/useRemoteLink')>(),
    useRemoteLink: (_role: string, _room: unknown, onMessage: (m: unknown) => void) => {
      phone.message = onMessage
      return { connect() {}, disconnect() {}, send() {}, connected: ref(false), peers: ref({ remotes: 0 }) }
    },
  }
})

function nothing() {}
const stops: (() => void)[] = []
const mounted: { unmount: () => void }[] = []

function plugin(pid = 'demo') {
  const c = usePluginStore().contextFor(readManifest({ id: pid, name: `Plugin ${pid}`, version: '1.0.0', api: 9, permissions: ['device'] }))
  stops.push(c.stop)
  return { ctx: c.ctx as PluginContext, off: c.stop }
}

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

/** The user's own manual settings, then a plugin stroking through take(). */
function stroking(pid = 'demo') {
  const motion = useMotionStore()
  motion.source = 'manual'
  motion.manualSpm = 20
  motion.source = 'funscript'
  const p = plugin(pid)
  const control = p.ctx.motion.take()!
  control.set({ spm: 100, depth: 1 })
  return { ...p, motion, control }
}

/** Stopped: the control is gone, nothing runs, and nothing the plugin does starts it. */
function expectHeld({ ctx, motion, control }: ReturnType<typeof stroking>) {
  expect(control.active).toBe(false)
  expect(motion.enabled).toBe(false)
  control.set({ spm: 100, depth: 1 })
  expect(ctx.motion.take()).toBeNull()
  expect(ctx.motion.direct()).toBeNull()
  expect(plugin('other').ctx.motion.take()).toBeNull()
  expect(motion.enabled).toBe(false)
  expect(directDrive.feed).toBeNull()
  // The plugin's settings went with it: the user's own are back for their Start.
  expect(motion.manualSpm).toBe(20)
}

beforeEach(() => {
  localStorage.clear()
  setActivePinia(createPinia())
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as any
})
afterEach(() => {
  mounted.splice(0).forEach(w => w.unmount())
  stops.splice(0).forEach(s => s())
  useToast().toasts.map(t => t.id).forEach(dismissToast)
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('a plugin that is switched off, or whose motion was turned off', () => {
  it('a switched-off plugin cannot take the stroke with take()', () => {
    const motion = useMotionStore()
    const p = plugin()
    p.off()
    expect(p.ctx.motion.take()).toBeNull()
    expect(motion.enabled).toBe(false)
  })

  it('a switched-off plugin cannot take the stroke with direct()', () => {
    const motion = useMotionStore()
    const p = plugin()
    p.off()
    expect(p.ctx.motion.direct()).toBeNull()
    expect(motion.enabled).toBe(false)
    expect(directDrive.feed).toBeNull()
  })

  it('a direct() control cannot start the motion again after it was turned off', async () => {
    const motion = useMotionStore()
    const d = plugin().ctx.motion.direct()!
    motion.enabled = false
    expect(await d.move(1, 200)).toBe('released')
    expect(await d.play([{ at: 0, pos: 0 }, { at: 100, pos: 100 }])).toBe('released')
    expect(motion.enabled).toBe(false)
    expect(d.active).toBe(false)
  })

  it('a take() control cannot start the motion again after it was turned off', () => {
    const motion = useMotionStore()
    const t = plugin().ctx.motion.take()!
    motion.enabled = false
    t.set({ spm: 60, depth: 1 })
    expect(motion.enabled).toBe(false)
    expect(t.active).toBe(false)
  })
})

describe('a Stop holds plugins until the user starts again', () => {
  it('without a stop, a plugin starts the motion as before', () => {
    const motion = useMotionStore()
    const { ctx } = plugin()
    ctx.motion.take()!.set({ spm: 60 })
    expect(motion.enabled).toBe(true)
    ctx.motion.take()!.release()
    expect(ctx.motion.direct()).not.toBeNull()
    expect(motion.enabled).toBe(true)
  })

  it('the Stop and Start control: held after Stop, free after Start', () => {
    const s = stroking()
    s.motion.toggleMotion()
    expectHeld(s)
    s.motion.toggleMotion()
    expect(s.motion.enabled).toBe(true)
    expect(s.motion.manualSpm).toBe(20)
    expect(s.ctx.motion.take()).not.toBeNull()
  })

  it('resolves a pending direct() move as released', async () => {
    const motion = useMotionStore()
    const d = plugin().ctx.motion.direct()!
    const move = d.move(1, 10_000)
    motion.stopMotion()
    expect(await move).toBe('released')
    expect(d.active).toBe(false)
    expect(directDrive.feed).toBeNull()
  })

  it('gamepad B', () => {
    const s = stroking()
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => frames.push(f))
    vi.stubGlobal('cancelAnimationFrame', nothing)
    const buttons = Array.from({ length: 16 }, (_, i) => ({ pressed: i === 1 }))
    Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: () => [{ connected: true, id: 'pad', mapping: 'standard', axes: [0, 0, 0, 0], buttons }] })
    s.motion.gamepadEnabled = true
    host(() => useGamepad({ next: nothing, prev: nothing, random: nothing, togglePlay: nothing, panic: nothing }))
    frames.shift()!(0)
    expectHeld(s)
  })

  it('the phone remote', () => {
    const s = stroking()
    host(() => useRemoteHost({ togglePlay: nothing, next: nothing, prev: nothing, random: nothing, panic: nothing }))
    phone.message({ type: 'cmd', action: 'motionToggle' })
    expectHeld(s)
    phone.message({ type: 'cmd', action: 'motionToggle' })
    expect(s.ctx.motion.take()).not.toBeNull()
  })

  it('a rule\'s cool-down, also after the pause it ends with', () => {
    const s = stroking()
    const rules = useRules()
    const before = rules.config.value
    // Switched off and with a real trigger: the rules' own timer must leave it alone.
    rules.config.value = { ...before, rules: [{ id: 'c', name: 'Cool', enabled: false, trigger: { kind: 'video-end' }, conditions: [], actions: [{ kind: 'cool-down', value: 0 }] } as any] }
    rules.tryRule('c')
    rules.config.value = before
    expectHeld(s)
  })

  it('sending the device to rest', async () => {
    const s = stroking()
    const w = shallowMount(DeviceInspector)
    mounted.push(w)
    await (w.vm as any).home()
    expectHeld(s)
  })

  it('sending the device to rest holds plugins and leaves the user\'s own generator on', async () => {
    const motion = useMotionStore()
    motion.source = 'manual'
    motion.enabled = true
    const w = shallowMount(DeviceInspector)
    mounted.push(w)
    await (w.vm as any).home()
    expect(motion.enabled).toBe(true)
    expect(plugin().ctx.motion.take()).toBeNull()
  })

  it('the latency test holds plugins while it runs; a plugin\'s motion is not restored after it', () => {
    const s = stroking()
    const w = shallowMount(LatencyCalibrateModal)
    mounted.push(w)
    vi.useFakeTimers()
    ;(w.vm as any).begin()
    expectHeld(s)
    ;(w.vm as any).finish()
    expect(s.control.active).toBe(false)
    expect(s.motion.enabled).toBe(false)
    expect(s.motion.manualSpm).toBe(20)
    expect(s.motion.pluginsHeld).toBe(false)
    expect(s.ctx.motion.take()).not.toBeNull()
  })

  it('the latency test restores the user\'s own generator, and the hold as it was', () => {
    const motion = useMotionStore()
    motion.source = 'manual'
    motion.enabled = true
    const w = shallowMount(LatencyCalibrateModal)
    mounted.push(w)
    vi.useFakeTimers()
    ;(w.vm as any).begin()
    expect(motion.enabled).toBe(false)
    expect(plugin().ctx.motion.take()).toBeNull()
    ;(w.vm as any).abort()
    expect(motion.enabled).toBe(true)
    expect(plugin().ctx.motion.direct()).not.toBeNull()
    // Held before it: still held after.
    motion.stopMotion()
    ;(w.vm as any).begin()
    ;(w.vm as any).finish()
    expect(motion.pluginsHeld).toBe(true)
    expect(plugin().ctx.motion.take()).toBeNull()
  })

  it('the idle stop; touching the app does not lift it', () => {
    const s = stroking()
    vi.useFakeTimers()
    useSafetyStore().idleStopMinutes = 1
    host(() => useSafety({ pauseVideo: nothing, playVideo: nothing, isVideoPlaying: () => false }))
    vi.advanceTimersByTime(60_000)
    expectHeld(s)
    window.dispatchEvent(new Event('pointerdown'))
    window.dispatchEvent(new Event('keydown'))
    expectHeld(s)
  })

  it('stopping a mood holds plugins; starting one is a Start and lifts it', () => {
    const motion = useMotionStore()
    const mood = useSessionMood()
    mood.start()
    mood.stop()
    const { ctx } = plugin()
    expect(ctx.motion.take()).toBeNull()
    mood.start()
    expect(motion.pluginsHeld).toBe(false)
    expect(motion.source).toBe('session')
    mood.stop()
    // Not through a panic: the mood refuses to start, and the hold stays.
    useSafetyStore().panicked = true
    mood.start()
    expect(motion.pluginsHeld).toBe(true)
    useSafetyStore().panicked = false
  })

  it('stays through a panic and the resume after it', async () => {
    const motion = useMotionStore()
    const safety = useSafetyStore()
    const { ctx } = plugin()
    motion.stopMotion()
    safety.panicked = true
    safety.panicked = false
    await nextTick()
    expect(ctx.motion.take()).toBeNull()
  })

  it('panic releases a plugin control and puts the user settings back, as before', () => {
    const s = stroking()
    const safety = host(() => useSafety({ pauseVideo: nothing, playVideo: nothing, isVideoPlaying: () => false }))
    safety.panic()
    expect(s.control.active).toBe(false)
    expect(s.motion.enabled).toBe(false)
    expect(s.motion.manualSpm).toBe(20)
    expect(s.motion.source).toBe('funscript')
  })

  it('panic holds plugins while it lasts, and resuming puts the hold back as it was', () => {
    const motion = useMotionStore()
    const s = stroking()
    const safety = host(() => useSafety({ pauseVideo: nothing, playVideo: nothing, isVideoPlaying: () => false }))
    safety.panic()
    expect(motion.pluginsHeld).toBe(true)
    expect(motion.heldPlugins).toEqual(['demo'])
    safety.resume()
    expect(motion.pluginsHeld).toBe(false)
    expect(s.ctx.motion.take()).not.toBeNull()
    // Held by a Stop before the panic: still held after it.
    motion.stopMotion()
    safety.panic()
    safety.resume()
    expect(motion.pluginsHeld).toBe(true)
    expect(s.ctx.motion.take()).toBeNull()
  })

  it('lifting the app lock keeps plugins held until the user starts again', () => {
    const motion = useMotionStore()
    const { ctx } = plugin()
    const safety = host(() => useSafety({ pauseVideo: nothing, playVideo: nothing, isVideoPlaying: () => false }))
    ctx.motion.take()
    safety.panic('lock')
    safety.release()
    expect(motion.pluginsHeld).toBe(true)
    expect(ctx.motion.take()).toBeNull()
    motion.toggleMotion()
    expect(ctx.motion.take()).not.toBeNull()
  })

  it('panic alone holds nothing: after resume a plugin takes the stroke as before', () => {
    const safety = useSafetyStore()
    const { ctx } = plugin()
    safety.panicked = true
    safety.panicked = false
    expect(ctx.motion.take()).not.toBeNull()
  })

  it('taking the stroke back stops that plugin until it is allowed; Start does not allow it', () => {
    const motion = useMotionStore()
    const first = plugin()
    const other = plugin('other')
    const control = first.ctx.motion.take()!
    usePluginStore().stopPlugin('demo')
    expect(control.active).toBe(false)
    expect(motion.enabled).toBe(false)
    expect(first.ctx.motion.take()).toBeNull()
    expect(first.ctx.motion.direct()).toBeNull()
    motion.toggleMotion()
    expect(first.ctx.motion.take()).toBeNull()
    expect(other.ctx.motion.take()).not.toBeNull()
    // Switching it off is not an Allow either.
    first.off()
    expect(plugin().ctx.motion.take()).toBeNull()
    motion.allowPlugin('demo')
    expect(plugin().ctx.motion.take()).not.toBeNull()
  })
})

describe('the app lock and plugins', () => {
  const PIN = '2580'

  /** The shell with a PIN set, wired as pages/index.vue does: it starts locked. */
  async function lockedApp() {
    // The rules' timer, started by an earlier test and never stopped, makes its
    // own pinia the active one when it runs: ours goes back after every wait.
    const pinia = getActivePinia()!
    localStorage.setItem(KEYS.privacyPin.key, JSON.stringify(await hashPin(PIN, 1000)))
    setActivePinia(pinia)
    const safety = host(() => {
      const s = useSafety({ pauseVideo: nothing, playVideo: nothing, isVideoPlaying: () => false })
      startPrivacyLock({ panic: () => s.panic('lock'), release: s.release })
      return s
    })
    const privacy = usePrivacyStore()
    expect(privacy.locked).toBe(true)
    const unlock = async () => {
      expect(await privacy.unlock(PIN)).toBe('ok')
      await nextTick()
      setActivePinia(pinia)
    }
    return { safety, privacy, unlock, motion: useMotionStore() }
  }

  /** Unlocked once, as in the middle of a session. */
  async function openApp() {
    const app = await lockedApp()
    await app.unlock()
    return app
  }

  const allowOffer = () => useToast().toasts.find(t => t.action?.label === 'Allow')?.action

  /** A plugin driving one extra axis and not the stroke. */
  function onAxis() {
    const device = useDeviceStore()
    device.netUp = true
    device.axisConfigs.R0.enabled = true
    const p = plugin()
    const { axes } = p.ctx.motion.take({ stroke: false })!
    axes.set('R0', { spm: 30, depth: 0.5 })
    expect(useMotionStore().heldAxes.R0.owner).toBe('demo')
    return { ...p, axes }
  }

  it('starting locked leaves plugins free after unlocking, as without a PIN', async () => {
    const { motion, unlock } = await lockedApp()
    const notice = mount(PluginMotionNotice)
    mounted.push(notice)
    // Switched on while locked: refused for as long as it lasts.
    const { ctx } = plugin()
    expect(ctx.motion.take()).toBeNull()
    expect(ctx.motion.direct()).toBeNull()
    await unlock()
    expect(motion.pluginsHeld).toBe(false)
    expect(motion.heldPlugins).toEqual([])
    expect(motion.enabled).toBe(false)
    expect(notice.text()).toBe('')
    expect(allowOffer()).toBeUndefined()
    expect(ctx.motion.take()).not.toBeNull()
  })

  it('a re-lock with no plugin in control leaves plugins free', async () => {
    const { motion, privacy, unlock } = await openApp()
    const { ctx } = plugin()
    ctx.motion.take()!.release()
    privacy.lockNow()
    expect(ctx.motion.take()).toBeNull()
    await unlock()
    expect(motion.enabled).toBe(false)
    expect(allowOffer()).toBeUndefined()
    expect(ctx.motion.take()).not.toBeNull()
  })

  it('a lock that cuts a plugin off the stroke keeps plugins held and names it', async () => {
    const { privacy, unlock } = await openApp()
    const s = stroking()
    privacy.lockNow()
    expectHeld(s)
    await unlock()
    const notice = mount(PluginMotionNotice)
    mounted.push(notice)
    expect(notice.text()).toContain('Stopped: Plugin demo')
    expectHeld(s)
  })

  it.each(['moving', 'at rest'])('a lock that cuts a plugin off an extra axis %s keeps plugins held', async (how) => {
    const { privacy, unlock } = await openApp()
    const { ctx, axes } = onAxis()
    if (how === 'at rest')
      axes.still('R0')
    privacy.lockNow()
    await unlock()
    expect(ctx.motion.take()).toBeNull()
    axes.set('R0', { spm: 30, depth: 0.5 })
    expect(useMotionStore().movingAxes).toEqual([])
  })

  it('a lock after a plugin gave its axis back leaves plugins free', async () => {
    const { privacy, unlock } = await openApp()
    const { ctx, axes } = onAxis()
    axes.release('R0')
    privacy.lockNow()
    await unlock()
    expect(ctx.motion.take()).not.toBeNull()
  })

  it('offers Allow right after unlocking a lock that cut a plugin off, which starts nothing by itself', async () => {
    const { motion, privacy, unlock } = await openApp()
    const s = stroking()
    privacy.lockNow()
    await unlock()
    allowOffer()!.run()
    expect(motion.pluginsHeld).toBe(false)
    expect(motion.enabled).toBe(false)
    expect(s.control.active).toBe(false)
    expect(s.ctx.motion.take()).not.toBeNull()
  })

  it('an Allow offer left over from before does nothing once locked again', async () => {
    const { motion, privacy, unlock } = await openApp()
    stroking()
    privacy.lockNow()
    await unlock()
    const offer = allowOffer()!
    privacy.lockNow()
    offer.run()
    expect(motion.pluginsHeld).toBe(true)
  })

  // The lock held nothing, so the press itself has to.
  it.each(['panic', 'toggle'] as const)('a %s pressed while locked holds plugins after unlocking', async (how) => {
    const { safety, motion, unlock } = await lockedApp()
    const { ctx } = plugin()
    safety[how]()
    await unlock()
    expect(useSafetyStore().panicked).toBe(false)
    expect(motion.pluginsHeld).toBe(true)
    expect(ctx.motion.take()).toBeNull()
  })

  it('a Stop before the app lock stays after unlocking', async () => {
    const { privacy, unlock } = await openApp()
    const s = stroking()
    s.motion.stopMotion()
    privacy.lockNow()
    await unlock()
    expect(allowOffer()).toBeUndefined()
    expectHeld(s)
  })

  it('a panic before the app lock stays after unlocking, and resumes as before', async () => {
    const { safety, privacy, unlock } = await openApp()
    const s = stroking()
    safety.panic()
    privacy.lockNow()
    await unlock()
    expect(useSafetyStore().panicked).toBe(true)
    expectHeld(s)
    safety.resume()
    expect(s.ctx.motion.take()).not.toBeNull()
  })

  it('a plugin the user stopped one by one stays stopped through the app lock', async () => {
    const { motion, privacy, unlock } = await openApp()
    const { ctx } = stroking()
    usePluginStore().stopPlugin('demo')
    privacy.lockNow()
    await unlock()
    expect(motion.stoppedPlugins).toEqual(['demo'])
    expect(ctx.motion.take()).toBeNull()
    expect(plugin('other').ctx.motion.take()).not.toBeNull()
  })

  it('an idle stop while locked holds plugins after unlocking', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    useSafetyStore().idleStopMinutes = 1
    const { unlock } = await lockedApp()
    const { ctx } = plugin()
    vi.advanceTimersByTime(60_000)
    await unlock()
    expect(ctx.motion.take()).toBeNull()
  })

  it('while locked neither Esc, the notification, the gamepad nor the phone remote lets a plugin move', async () => {
    const { motion } = await lockedApp()
    const { ctx } = plugin()
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => frames.push(f))
    vi.stubGlobal('cancelAnimationFrame', nothing)
    const buttons = Array.from({ length: 16 }, (_, i) => ({ pressed: i === 1 || i === 9 }))
    Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: () => [{ connected: true, id: 'pad', mapping: 'standard', axes: [0, 0, 0, 0], buttons }] })
    const toggle = () => useSafetyStore().toggle()
    const transport = { next: nothing, prev: nothing, random: nothing, togglePlay: nothing, panic: toggle }
    motion.gamepadEnabled = true
    host(() => useGamepad(transport))
    host(() => useRemoteHost(transport))
    // Esc and the notification.
    toggle()
    // The gamepad's Start and B.
    frames.shift()!(0)
    phone.message({ type: 'cmd', action: 'panic' })
    phone.message({ type: 'cmd', action: 'motionToggle' })
    expect(useSafetyStore().panicked).toBe(true)
    expect(motion.enabled).toBe(false)
    expect(ctx.motion.take()).toBeNull()
    expect(ctx.motion.direct()).toBeNull()
  })
})

describe('the Motion panel and plugins', () => {
  const button = (w: ReturnType<typeof mount>, text: string) => w.findAll('button').find(b => b.text() === text)

  it('shows nothing while no plugin moves and none was refused', () => {
    useMotionStore().stopMotion()
    const w = mount(PluginMotionNotice)
    mounted.push(w)
    expect(w.text()).toBe('')
  })

  it('one notice: who moves the device, stopping that plugin, and allowing it again', async () => {
    const w = mount(PluginMotionNotice)
    mounted.push(w)
    const { ctx } = plugin()
    ctx.motion.take()
    await nextTick()
    expect(w.text()).toContain('Plugin demo is moving your device')
    await button(w, 'Stop Plugin demo')!.trigger('click')
    expect(w.text()).toContain('Plugin demo is stopped')
    expect(w.text()).not.toContain('is moving')
    expect(ctx.motion.take()).toBeNull()
    await button(w, 'Allow')!.trigger('click')
    expect(w.text()).toBe('')
    expect(ctx.motion.take()).not.toBeNull()
  })

  it('names the plugins a stop reached or refused, and Allow lifts the stop', async () => {
    const motion = useMotionStore()
    const w = mount(PluginMotionNotice)
    mounted.push(w)
    const { ctx } = plugin()
    const other = plugin('other')
    ctx.motion.take()
    motion.stopMotion()
    other.ctx.motion.direct()
    await nextTick()
    expect(w.text()).toContain('Stopped: Plugin demo, Plugin other can\'t move your device')
    await button(w, 'Allow')!.trigger('click')
    expect(w.text()).toBe('')
    expect(motion.enabled).toBe(false)
    expect(ctx.motion.take()).not.toBeNull()
  })

  it('the Start/Stop button stops a plugin and holds it; Start lets it move again', async () => {
    const motion = useMotionStore()
    const { ctx } = plugin()
    ctx.motion.take()
    const w = shallowMount(MotionInspector, { global: { stubs: { UiPanel: false, UiButton: false, Transition: false }, directives: { tip: {} } } })
    mounted.push(w)
    expect(w.findComponent(PluginMotionNotice).exists()).toBe(true)
    const main = w.findAllComponents(UiButton).find(b => b.text() === 'Stop')!
    await main.trigger('click')
    expect(motion.enabled).toBe(false)
    expect(ctx.motion.take()).toBeNull()
  })

  it('the Start button lifts a stop for the session source too', async () => {
    const motion = useMotionStore()
    motion.source = 'session'
    motion.stopMotion()
    const w = shallowMount(MotionInspector, { global: { stubs: { UiPanel: false, UiButton: false, Transition: false }, directives: { tip: {} } } })
    mounted.push(w)
    // The mood card has a Start of its own; the main button is the last one.
    const main = w.findAllComponents(UiButton).filter(b => b.text() === 'Start').at(-1)!
    await main.trigger('click')
    expect(motion.pluginsHeld).toBe(false)
    await main.trigger('click')
    expect(motion.pluginsHeld).toBe(true)
  })
})
