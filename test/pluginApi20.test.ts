import type { PluginContext } from '~/plugins/types'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useToast } from '~/composables/useToast'
import { PLUGIN_API, readManifest } from '~/plugins/manifest'
import { usePlaybackStore } from '~/stores/playbackStore'
import { usePluginStore } from '~/stores/pluginStore'
import { useSafetyStore } from '~/stores/safetyStore'

const host = vi.hoisted(() => {
  const h = {
    claims: 0,
    asked: [] as unknown[][],
    listeners: new Set<(...a: any[]) => void>(),
    startError: null as null | { error: string, code: string },
  }
  ;(globalThis as any).playhoundDesktop = {
    pluginHost: {
      claim: () => {
        h.claims++
        return {
          fs: async (...a: unknown[]) => {
            h.asked.push(a)
            return a[1] === 'move' ? { error: 'Something with that name is already there', code: 'EEXIST' } : { value: a[1] === 'read' ? new TextEncoder().encode('text') : null }
          },
          program: async () => 'C:/ffmpeg.exe',
          pickProgram: async () => ({ path: 'C:/ffmpeg.exe' }),
          forgetProgram: async () => {},
          startRun: async (...a: unknown[]) => {
            h.asked.push(['start', ...a])
            return h.startError ?? { ok: true }
          },
          stopRun: (id: string) => h.asked.push(['stop', id]),
          onRun: (cb: (...a: any[]) => void) => {
            h.listeners.add(cb)
            return () => h.listeners.delete(cb)
          },
        }
      },
    },
  }
  return h
})

vi.mock('~/lib/idb', async (orig) => {
  const real = await orig<typeof import('~/lib/idb')>()
  const none = { get: async () => undefined, set: async () => {}, del: async () => {}, keys: async () => [], all: async () => ({}), getList: async () => undefined, setList: async () => {} }
  return { ...real, pluginDb: none, summaryDb: none, metaDb: none, handleDb: none, videoMetaDb: none }
})

const stops: (() => void)[] = []
function plugin(permissions: string[]) {
  const c = usePluginStore().contextFor(readManifest({ id: 'demo', name: 'Demo', version: '1.0.0', api: 20, permissions }))
  stops.push(c.stop)
  return c.ctx as PluginContext
}
const { toasts, dismiss } = useToast()
const call = async (fn: () => unknown) => fn()

beforeEach(() => {
  localStorage.clear()
  setActivePinia(createPinia())
  host.asked = []
  host.startError = null
  for (const t of [...toasts])
    dismiss(t.id)
})
afterEach(() => stops.splice(0).forEach(s => s()))

describe('plugin API 20', () => {
  it('puts the video back in fullscreen for a plugin that may drive the player, never over the panic cover', async () => {
    const setFullscreen = vi.fn(async (_on: boolean) => true)
    usePlaybackStore().bindPlayer({ setFullscreen } as any)
    await expect(call(() => plugin(['player']).player.setFullscreen(true))).rejects.toThrow(/"playback" permission/)
    const ctx = plugin(['player', 'playback'])
    expect(ctx.player.isFullscreen()).toBe(false)
    expect(await ctx.player.setFullscreen(true)).toBe(true)
    expect(setFullscreen).toHaveBeenCalledWith(true)
    useSafetyStore().panicked = true
    expect(await ctx.player.setFullscreen(true)).toBe(false)
    expect(setFullscreen).toHaveBeenCalledOnce()
    useSafetyStore().panicked = false
  })

  it('takes the desktop\'s side once, as the app starts', () => {
    expect(PLUGIN_API).toBe(20)
    expect(host.claims).toBe(1)
  })

  it('opens files, programs and rescan only to a plugin that asked for each', async () => {
    const bare = plugin(['library'])
    await expect(call(() => bare.fs.read('C:/x'))).rejects.toThrow(/"filesystem" permission/)
    await expect(call(() => bare.process.run('ffmpeg'))).rejects.toThrow(/"process-exec" permission/)
    await expect(call(() => bare.library.pathOf('x'))).rejects.toThrow(/"filesystem" or the "process-exec"/)
    expect(host.asked).toEqual([])
    const files = plugin(['filesystem'])
    await expect(call(() => files.library.rescan())).rejects.toThrow(/"library" permission/)
    await expect(call(() => files.process.run('ffmpeg'))).rejects.toThrow(/"process-exec"/)
    expect(await files.library.pathOf('not there')).toBeNull()
  })

  it('names the plugin itself, and passes a refusal on with its code', async () => {
    const { fs } = plugin(['filesystem'])
    expect(fs.available).toBe(true)
    expect(await fs.readText('C:/a.txt')).toBe('text')
    expect(host.asked[0].slice(0, 2)).toEqual(['demo', 'read'])
    await expect(fs.move('C:/a', 'C:/b')).rejects.toMatchObject({ code: 'EEXIST', message: 'Something with that name is already there' })
    await fs.remove('C:/a')
    expect(host.asked.at(-1)).toEqual(['demo', 'remove', ['C:/a', { permanent: false }]])
  })

  it('runs a program, with its output and exit code; switching the plugin off stops it', async () => {
    const ctx = plugin(['process-exec'])
    const seen: string[] = []
    const run = await ctx.process.run('ffmpeg', ['-i', 'a b.mp4'], { onOutput: t => seen.push(t) })
    const [, runId, id, name, args] = host.asked[0]
    expect([id, name, args]).toEqual(['demo', 'ffmpeg', ['-i', 'a b.mp4']])
    const tell = (...a: unknown[]) => [...host.listeners].forEach(l => l(...a))
    tell('other:1', 'output', 'not mine', 'stderr')
    tell(runId, 'output', 'frame=1', 'stderr')
    tell(runId, 'exit', 0, false)
    expect(await run.done).toEqual({ code: 0, stopped: false, output: 'frame=1' })
    expect(seen).toEqual(['frame=1'])
    expect(host.listeners.size).toBe(0)

    await ctx.process.run('ffmpeg')
    const second = host.asked.at(-1)![1]
    stops.splice(0).forEach(s => s())
    expect(host.asked.at(-1)).toEqual(['stop', second])
    host.listeners.clear()

    host.startError = { error: 'No program has been picked', code: 'not-picked' }
    await expect(plugin(['process-exec']).process.run('ffmpeg')).rejects.toMatchObject({ code: 'not-picked' })
    expect(host.listeners.size).toBe(0)
  })

  it('puts a button on a toast; one that fails says so', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const ctx = plugin([])
    const run = vi.fn(() => { throw new Error('in use') })
    ctx.ui.toast('Converted', { action: { label: 'Delete the original', run } })
    expect(toasts.at(-1)!.action!.label).toBe('Delete the original')
    toasts.at(-1)!.action!.run()
    await vi.waitFor(() => expect(toasts.some(t => t.message === 'Demo: in use')).toBe(true))
    expect(run).toHaveBeenCalledOnce()
    err.mockRestore()
  })
})
