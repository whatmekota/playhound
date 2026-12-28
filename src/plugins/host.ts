import type { PluginFs, PluginProcess, ProgramRun } from './types'
import type { DesktopPluginHost } from '~/lib/browserApi'
import { desktop } from '~/lib/browserApi'

/**
 * Plugins' files and programs (ctx.fs and ctx.process, API 20), on this side.
 * The desktop app's main process does the work and holds the limits
 * (desktop/pluginhost.mjs).
 *
 * The desktop hands its side out once. It is taken here, as the app starts
 * and before any plugin runs, so a plugin only gets to it through its ctx,
 * where its permissions are checked.
 */
const host: DesktopPluginHost | null = desktop?.pluginHost?.claim() ?? null

export const HOST_NEEDS_DESKTOP = 'Files and programs need the playhound desktop app'

export const hostAvailable = () => !!host

/** Count as a click for the browser's own rules (fullscreen), where the desktop app can. */
export const hostGesture = async () => host?.gesture?.().catch(() => {})

type Gate = <A extends unknown[], R>(call: string, fn: (...a: A) => R) => (...a: A) => R

async function ask<T>(id: string, op: string, ...args: unknown[]): Promise<T> {
  if (!host)
    throw new Error(HOST_NEEDS_DESKTOP)
  const res = await host.fs(id, op, args)
  if (res.error !== undefined)
    throw Object.assign(new Error(res.error), { code: res.code ?? null })
  return res.value as T
}

/** ctx.fs for one plugin. */
export function pluginFs(id: string, gate: Gate): PluginFs {
  return {
    available: hostAvailable(),
    folders: gate('fs.folders', () => ask(id, 'folders')),
    stat: gate('fs.stat', path => ask(id, 'stat', path)),
    list: gate('fs.list', path => ask(id, 'list', path)),
    read: gate('fs.read', (path, o = {}) => ask(id, 'read', path, { offset: o.offset, length: o.length })),
    readText: gate('fs.readText', async path => new TextDecoder().decode(await ask<Uint8Array>(id, 'read', path))),
    write: gate('fs.write', (path, data, o = {}) => ask(id, 'write', path, typeof data === 'string' ? new TextEncoder().encode(data) : data, { overwrite: o.overwrite === true })),
    mkdir: gate('fs.mkdir', path => ask(id, 'mkdir', path)),
    copy: gate('fs.copy', (from, to, o = {}) => ask(id, 'copy', from, to, { overwrite: o.overwrite === true })),
    move: gate('fs.move', (from, to, o = {}) => ask(id, 'move', from, to, { overwrite: o.overwrite === true })),
    remove: gate('fs.remove', (path, o = {}) => ask(id, 'remove', path, { permanent: o.permanent === true })),
  }
}

/** The end of a program's output kept for its result. */
const TAIL = 16_000
let runSeq = 0

/** ctx.process for one plugin; `later` stops what still runs when it is switched off. */
export function pluginProcess(id: string, name: string, gate: Gate, later: (fn: () => void) => () => void): PluginProcess {
  const need = () => {
    if (!host)
      throw new Error(HOST_NEEDS_DESKTOP)
    return host
  }
  return {
    available: hostAvailable(),
    program: gate('process.program', async program => await need().program(id, program)),
    pick: gate('process.pick', async (program) => {
      const res = await need().pickProgram(id, program, name)
      if (res.error !== undefined)
        throw new Error(res.error)
      return res.path
    }),
    forget: gate('process.forget', async program => await need().forgetProgram(id, program)),
    run: gate('process.run', async (program, args = [], o = {}) => {
      const h = need()
      const runId = `${id}:${++runSeq}`
      let output = ''
      let settle: (r: { code: number | null, stopped: boolean, output: string }) => void = () => {}
      const done = new Promise<{ code: number | null, stopped: boolean, output: string }>(resolve => (settle = resolve))
      const off = h.onRun((run, kind, value, extra) => {
        if (run !== runId)
          return
        if (kind === 'output') {
          output = (output + String(value)).slice(-TAIL)
          try {
            o.onOutput?.(String(value), extra as 'stdout' | 'stderr')
          }
          catch (err) {
            console.error(`[plugin ${id}] process.run's onOutput failed`, err)
          }
          return
        }
        off()
        settle({ code: typeof value === 'number' ? value : null, stopped: extra === true, output })
      })
      // Before the first wait: a plugin switched off while it starts stops it too.
      const stop = later(() => h.stopRun(runId))
      const res = await h.startRun(runId, id, program, [...args], o.cwd ?? null).catch(err => ({ error: String(err?.message ?? err), code: null }))
      if (res.error !== undefined) {
        off()
        stop()
        throw Object.assign(new Error(res.error), { code: res.code ?? null })
      }
      void done.then(stop)
      return { done, stop: () => h.stopRun(runId) } satisfies ProgramRun
    }),
  }
}
