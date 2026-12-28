// @vitest-environment node
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setupPluginHost } from '../desktop/pluginhost.mjs'

let base: string
let lib: string
let data: string
let outside: string
let invoke: (channel: string, ...args: any[]) => Promise<any>
let invokeForeign: (channel: string, ...args: any[]) => Promise<any>
let emit: (channel: string, ...args: any[]) => void
let sent: any[][]
let trashed: string[]
let state: any
let picks: string | null
let host: { stopAll: () => void }

beforeEach(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ph-host-')))
  lib = path.join(base, 'Videos')
  data = path.join(base, 'plugin-data')
  outside = path.join(base, 'outside')
  fs.mkdirSync(lib)
  fs.mkdirSync(outside)
  fs.writeFileSync(path.join(lib, 'a.mp4'), 'video a')
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'secret')
  const handlers = new Map<string, any>()
  sent = []
  trashed = []
  state = {}
  picks = process.execPath
  host = setupPluginHost({
    ipcMain: { handle: (c: string, fn: any) => handlers.set(c, fn), on: (c: string, fn: any) => handlers.set(c, fn) } as any,
    allowed: (e: any) => e.ok,
    window: () => ({ isDestroyed: () => false, webContents: { send: (...a: any[]) => sent.push(a) } }) as any,
    roots: () => [lib],
    dataDir: data,
    trash: async (p: string) => {
      trashed.push(p)
      fs.rmSync(p, { recursive: true })
    },
    dialog: { showOpenDialog: async () => ({ canceled: !picks, filePaths: picks ? [picks] : [] }) } as any,
    state,
    save: () => {},
    // Node stands in for the program: Electron-only flags aside, it is started as any is.
    spawn: spawn as any,
  })
  invoke = async (c, ...a) => handlers.get(c)({ ok: true }, ...a)
  emit = (c, ...a) => handlers.get(c)({ ok: true }, ...a)
  expect(handlers.get('ph:plugin:fs')).toBeTypeOf('function')
  invokeForeign = async (c, ...a) => handlers.get(c)({ ok: false }, ...a)
})
afterEach(async () => {
  host.stopAll()
  await vi.waitFor(() => fs.rmSync(base, { recursive: true, force: true }), { timeout: 5000, interval: 100 })
})

const at = (...p: string[]) => path.join(lib, ...p)
const op = (name: string, ...args: any[]) => invoke('ph:plugin:fs', 'demo', name, ...args)

describe('files for plugins', () => {
  it('renames, copies, writes and reads in a library folder and the plugin\'s own', async () => {
    const own = (await op('folders')).value.own
    expect(own).toBe(path.join(data, 'demo'))
    expect(await op('move', at('a.mp4'), at('a.old.mp4'))).toEqual({ value: undefined })
    await op('write', path.join(own, 'new.mp4'), new TextEncoder().encode('new'))
    await op('move', path.join(own, 'new.mp4'), at('a.mp4'))
    await op('copy', at('a.mp4'), at('b.mp4'))
    expect((await op('list', lib)).value.map((f: any) => [f.name, f.size]).sort()).toEqual([['a.mp4', 3], ['a.old.mp4', 7], ['b.mp4', 3]])
    expect(new TextDecoder().decode((await op('read', at('a.old.mp4'), { offset: 6 })).value)).toBe('a')
    expect((await op('stat', at('none.mp4'))).value).toBeNull()
  })

  it('replaces nothing unless asked, and leaves no half file', async () => {
    fs.writeFileSync(at('b.mp4'), 'video b')
    for (const o of ['copy', 'move'])
      expect(await op(o, at('a.mp4'), at('b.mp4'))).toMatchObject({ code: 'EEXIST' })
    expect(await op('write', at('b.mp4'), new Uint8Array(1))).toMatchObject({ code: 'EEXIST' })
    expect(fs.readFileSync(at('b.mp4'), 'utf8')).toBe('video b')
    await op('copy', at('a.mp4'), at('b.mp4'), { overwrite: true })
    expect(fs.readFileSync(at('b.mp4'), 'utf8')).toBe('video a')
    expect(await op('copy', at('a.mp4'), at('a.mp4'), { overwrite: true })).toHaveProperty('error')
    expect(fs.readdirSync(lib).sort()).toEqual(['a.mp4', 'b.mp4'])
  })

  it('reaches nothing else: other folders, "..", links out, another plugin\'s folder, a library folder itself', async () => {
    fs.symlinkSync(outside, at('link'), 'junction')
    const secret = path.join(outside, 'secret.txt')
    for (const p of [secret, at('..', 'outside', 'secret.txt'), at('link', 'secret.txt'), path.join(data, 'other', 'x'), 'a.mp4', `${lib}x`, null]) {
      for (const args of [['read', p], ['write', p, new Uint8Array(1), { overwrite: true }], ['remove', p, { permanent: true }], ['copy', at('a.mp4'), p, { overwrite: true }], ['move', p, at('got')]])
        expect(await op(...args as [string]), String(p)).toHaveProperty('error')
    }
    expect(await op('remove', lib)).toHaveProperty('error')
    expect(await invoke('ph:plugin:fs', '../demo', 'folders')).toHaveProperty('error')
    expect(await op('constructor')).toMatchObject({ error: 'not allowed' })
    expect(await invokeForeign('ph:plugin:fs', 'demo', 'read', at('a.mp4'))).toMatchObject({ error: 'not allowed' })
    expect(fs.readFileSync(secret, 'utf8')).toBe('secret')
    expect(trashed).toEqual([])
  })

  it('deletes to the bin, or for good when asked; never a folder with something in it', async () => {
    await op('remove', at('a.mp4'))
    expect(trashed).toEqual([at('a.mp4')])
    fs.writeFileSync(at('c.mp4'), 'c')
    fs.mkdirSync(at('sub'))
    fs.writeFileSync(at('sub', 'd.mp4'), 'd')
    await op('remove', at('c.mp4'), { permanent: true })
    expect(await op('remove', at('sub'), { permanent: true })).toHaveProperty('error')
    expect(fs.readdirSync(lib)).toEqual(['sub'])
    expect(trashed).toHaveLength(1)
  })
})

describe('programs for plugins', () => {
  const start = (run: string, args: string[], cwd: string | null = null, id = 'demo') => invoke('ph:plugin:run:start', run, id, 'node', args, cwd)
  const exit = (run: string) => vi.waitFor(() => {
    const e = sent.find(s => s[1] === run && s[2] === 'exit')
    expect(e).toBeTruthy()
    return e!
  }, { timeout: 10_000 })

  it('runs only what the user picked, for that plugin alone, with its arguments untouched', async () => {
    expect(await start('r0', ['-v'])).toMatchObject({ code: 'not-picked' })
    expect(await invoke('ph:plugin:program:pick', 'demo', 'node', 'Demo')).toEqual({ path: process.execPath })
    expect(await start('r0', ['-v'], null, 'other')).toMatchObject({ code: 'not-picked' })
    const odd = 'a "b" & echo %PATH% $(x)'
    expect(await start('r1', ['-e', 'console.log(process.argv[1]); console.log(process.cwd()); process.exitCode = 3', odd], lib)).toEqual({ ok: true })
    expect(await exit('r1')).toEqual(['ph:plugin:run', 'r1', 'exit', 3, false])
    const text = sent.filter(s => s[1] === 'r1' && s[2] === 'output').map(s => s[3]).join('')
    expect(text.split(/\r?\n/).slice(0, 2)).toEqual([odd, lib])
    expect(await start('r2', ['-v'], outside)).toHaveProperty('error')
    await invoke('ph:plugin:program:forget', 'demo', 'node')
    expect(await start('r3', ['-v'])).toMatchObject({ code: 'not-picked' })
  })

  it('keeps the pick from before when the dialog is cancelled, and refuses what is no program', async () => {
    const script = path.join(outside, 'run.bat')
    fs.writeFileSync(script, 'echo hi', { mode: 0o600 })
    picks = script
    expect(await invoke('ph:plugin:program:pick', 'demo', 'node', 'Demo')).toHaveProperty('error')
    expect(await invoke('ph:plugin:program', 'demo', 'node')).toBeNull()
    picks = process.execPath
    await invoke('ph:plugin:program:pick', 'demo', 'node', 'Demo')
    picks = null
    expect(await invoke('ph:plugin:program:pick', 'demo', 'node', 'Demo')).toEqual({ path: process.execPath })
  })

  it('stops one when asked and all when the page goes, four at once at most', async () => {
    await invoke('ph:plugin:program:pick', 'demo', 'node', 'Demo')
    const forever = ['-e', 'setInterval(() => {}, 1000)']
    for (const r of ['a', 'b', 'c', 'd'])
      expect(await start(r, forever)).toEqual({ ok: true })
    expect(await start('e', forever)).toHaveProperty('error')
    emit('ph:plugin:run:stop', 'a')
    expect((await exit('a'))[4]).toBe(true)
    expect(sent.some(s => s[1] === 'b' && s[2] === 'exit')).toBe(false)
    host.stopAll()
    for (const r of ['b', 'c', 'd'])
      expect((await exit(r))[4]).toBe(true)
  }, 20_000)
})
