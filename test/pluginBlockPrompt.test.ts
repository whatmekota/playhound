import type { PluginContext } from '~/plugins/types'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, nextTick } from 'vue'
import PluginBlockPrompt from '~/components/inspectors/PluginBlockPrompt.vue'
import { useSafety } from '~/composables/useSafety'
import { readManifest } from '~/plugins/manifest'
import { useMotionStore } from '~/stores/motionStore'
import { usePluginStore } from '~/stores/pluginStore'
import { useSafetyStore } from '~/stores/safetyStore'

vi.mock('~/lib/idb', async (orig) => {
  const real = await orig<typeof import('~/lib/idb')>()
  const none = { get: async () => undefined, set: async () => {}, del: async () => {}, keys: async () => [], all: async () => ({}), getList: async () => undefined, setList: async () => {} }
  return { ...real, pluginDb: none, summaryDb: none, metaDb: none, handleDb: none, videoMetaDb: none }
})

const stops: (() => void)[] = []
const mounted: { unmount: () => void }[] = []

function plugin(pid = 'demo') {
  const c = usePluginStore().contextFor(readManifest({ id: pid, name: `Plugin ${pid}`, version: '1.0.0', api: 9, permissions: ['device'] }))
  stops.push(c.stop)
  return c.ctx as PluginContext
}

const click = () => ({ type: 'click', isTrusted: true })

/** Run `fn` as the browser does while it dispatches `event`. */
function during<T>(event: object, fn: () => T): T {
  vi.stubGlobal('event', event)
  try {
    return fn()
  }
  finally {
    vi.stubGlobal('event', undefined)
  }
}

async function settle() {
  await nextTick()
  await new Promise(r => setTimeout(r, 0))
}

const dialog = () => document.body.querySelector<HTMLElement>('[role="dialog"]')
const button = (text: string) => [...dialog()!.querySelectorAll('button')].find(b => b.textContent?.trim() === text)!
const text = () => dialog()?.textContent?.replace(/\s+/g, ' ') ?? ''

/** The prompt as the shell has it, and a plugin the user's click is refused for. */
async function refused(how: 'take' | 'direct' = 'take') {
  const ctx = plugin()
  expect(during(click(), () => ctx.motion[how]())).toBeNull()
  await settle()
  return ctx
}

beforeEach(() => {
  localStorage.clear()
  document.body.innerHTML = ''
  setActivePinia(createPinia())
  mounted.push(mount(PluginBlockPrompt, { attachTo: document.body }))
})
afterEach(() => {
  mounted.splice(0).forEach(w => w.unmount())
  stops.splice(0).forEach(s => s())
  vi.unstubAllGlobals()
})

describe('the prompt for a plugin refused on the user\'s own click', () => {
  it.each(['take', 'direct'] as const)('a click refused at %s() asks on the spot: which plugin, why, Allow or Not now', async (how) => {
    useMotionStore().stopMotion()
    await refused(how)
    expect(text()).toContain('Plugin demo can\'t move your device')
    expect(text()).toContain('Motion was stopped, and plugins stay stopped until you allow them.')
    expect(text()).toContain('Allow lets plugins move your device again. Nothing moves until Plugin demo asks.')
    expect(button('Allow')).toBeTruthy()
    expect(button('Not now')).toBeTruthy()
  })

  it('a click that is not refused asks nothing', async () => {
    expect(during(click(), () => plugin().motion.take())).not.toBeNull()
    await settle()
    expect(dialog()).toBeNull()
  })

  it.each([
    ['a timer or polling', undefined],
    ['a click made by script', { type: 'click', isTrusted: false }],
    ['a message', { type: 'message', isTrusted: true }],
    ['a change', { type: 'change', isTrusted: true }],
    ['the Esc key', { type: 'keydown', isTrusted: true, key: 'Escape' }],
    ['a held-down key', { type: 'keydown', isTrusted: true, key: 'a', repeat: true }],
  ])('a refusal from %s shows nothing', async (_, event) => {
    useMotionStore().stopMotion()
    const ctx = plugin()
    expect(during(event as object, () => ctx.motion.take())).toBeNull()
    await settle()
    expect(dialog()).toBeNull()
  })

  it('a key pressed by the user asks too', async () => {
    useMotionStore().stopMotion()
    const ctx = plugin()
    during({ type: 'keydown', isTrusted: true, key: 'Enter' }, () => ctx.motion.take())
    await settle()
    expect(dialog()).not.toBeNull()
  })

  it('allows from the prompt after a Stop, and starts no motion by itself', async () => {
    const motion = useMotionStore()
    motion.stopMotion()
    const ctx = await refused()
    button('Allow').click()
    await settle()
    expect(dialog()).toBeNull()
    expect(motion.pluginsHeld).toBe(false)
    expect(motion.enabled).toBe(false)
    expect(ctx.motion.take()).not.toBeNull()
  })

  it('allowing a plugin the user stopped lifts that and no other block', async () => {
    const motion = useMotionStore()
    plugin()
    usePluginStore().stopPlugin('demo')
    motion.stopMotion()
    await refused()
    expect(text()).toContain('You stopped Plugin demo, and it stays stopped until you allow it.')
    expect(text()).toContain('Allow lets Plugin demo move your device again.')
    button('Allow').click()
    await settle()
    expect(motion.stoppedPlugins).toEqual([])
    expect(motion.pluginsHeld).toBe(true)
  })

  it('names the app lock when that is what holds plugins, and a Stop once the user stopped since', async () => {
    const motion = useMotionStore()
    let safety!: ReturnType<typeof useSafety>
    mounted.push(mount(defineComponent({
      setup() {
        safety = useSafety({ pauseVideo: () => {}, playVideo: () => {}, isVideoPlaying: () => false })
        return () => null
      },
    })))
    plugin().motion.take()
    safety.panic('lock')
    safety.release()
    await refused()
    expect(text()).toContain('The app lock stopped a plugin while it was in control of your device, and plugins stay stopped until you allow them.')
    button('Not now').click()
    motion.stopMotion()
    await refused()
    expect(text()).toContain('Motion was stopped')
  })

  it('answering Not now changes nothing, and that same click cannot ask again', async () => {
    const motion = useMotionStore()
    motion.stopMotion()
    const ctx = await refused()
    const answer = click()
    // A plugin listening to every click hears the one on Not now too.
    during(answer, () => {
      button('Not now').click()
      ctx.motion.take()
    })
    await settle()
    expect(dialog()).toBeNull()
    expect(motion.pluginsHeld).toBe(true)
    during(click(), () => ctx.motion.take())
    await settle()
    expect(dialog()).not.toBeNull()
  })

  it('shows one prompt at a time', async () => {
    useMotionStore().stopMotion()
    await refused()
    const other = plugin('other')
    during(click(), () => other.motion.take())
    await settle()
    expect(document.body.querySelectorAll('[role="dialog"]')).toHaveLength(1)
    expect(text()).toContain('Plugin demo can\'t')
    expect(text()).not.toContain('Plugin other')
  })

  it('puts the focus on Not now, so Enter or Space cannot allow by accident', async () => {
    useMotionStore().stopMotion()
    await refused()
    expect(document.activeElement).toBe(button('Not now'))
  })

  it('keeps its keys from the app\'s shortcuts; Esc still reaches panic and allows nothing', async () => {
    const motion = useMotionStore()
    motion.stopMotion()
    await refused()
    const app = vi.fn()
    window.addEventListener('keydown', app)
    const press = (key: string, code: string) => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, code, bubbles: true }))
    press(' ', 'Space')
    press('Enter', 'Enter')
    expect(app).not.toHaveBeenCalled()
    press('Escape', 'Escape')
    window.removeEventListener('keydown', app)
    expect(app).toHaveBeenCalledOnce()
    expect(app.mock.calls[0][0].defaultPrevented).toBe(false)
    await settle()
    expect(dialog()).toBeNull()
    expect(motion.pluginsHeld).toBe(true)
  })

  it('shows no prompt while panicked, and panic closes an open one', async () => {
    const motion = useMotionStore()
    const safety = useSafetyStore()
    motion.stopMotion()
    const ctx = await refused()
    safety.panicked = true
    await settle()
    expect(dialog()).toBeNull()
    during(click(), () => ctx.motion.take())
    await settle()
    expect(dialog()).toBeNull()
    safety.panicked = false
    await settle()
    expect(dialog()).toBeNull()
  })

  it.each(['stop', 'stopped'])('a Stop pressed while the prompt is open wins (%s)', async (block) => {
    const motion = useMotionStore()
    plugin()
    if (block === 'stop')
      motion.stopMotion()
    else
      usePluginStore().stopPlugin('demo')
    await refused()
    motion.stopMotion()
    await settle()
    expect(dialog()).toBeNull()
    expect(motion.pluginsHeld).toBe(true)
  })

  it('the click that stops plugins never asks to allow them again', async () => {
    const motion = useMotionStore()
    const ctx = plugin()
    ctx.motion.take()
    during(click(), () => {
      motion.stopMotion()
      // A plugin that tries again the moment it loses the stroke.
      ctx.motion.take()
    })
    await settle()
    expect(dialog()).toBeNull()
  })

  it('closes when the block is lifted somewhere else', async () => {
    const motion = useMotionStore()
    motion.stopMotion()
    await refused()
    motion.allowPlugins()
    await settle()
    expect(dialog()).toBeNull()
  })
})
