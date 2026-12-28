// Files and programs for plugins (ctx.fs and ctx.process, plugin API 20).
//
// Files: only inside the library's folders (as desktop/libfiles.mjs knows
// them) and a folder of the plugin's own in the app's data. A path is checked
// with its links followed, so a link in a library folder is no way out of it.
// Nothing is replaced unless asked, and a delete goes to the Recycle Bin
// unless asked otherwise.
//
// Programs: only ones the user picked for that plugin in this side's own file
// dialog; the page names them, it can't say where they are. They are started
// as they are, with a list of arguments and no shell, and stopped when the
// page goes away.
//
// No Electron import here: what it needs is passed in, so the tests load
// this as is.

import { spawn as nodeSpawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { isInside } from './libfiles.mjs'

const PLUGIN_ID = /^[a-z0-9][a-z0-9-]{0,47}$/
/** The plugin's own name for a program: 'ffmpeg'. */
const PROGRAM_NAME = /^[\w .-]{1,40}$/
/** The most one read or write moves: files go through memory. */
const MAX_BYTES = 256 * 1024 * 1024
/** Programs one plugin runs at once. */
const MAX_RUNS = 4
const MAX_ARGS = 1000
/** Output is sent on at most this often. */
const OUTPUT_MS = 100

const exists = p => fs.promises.lstat(p).then(() => true, () => false)

/** What went wrong, for the plugin's author and its user. */
function reason(err) {
  switch (err?.code) {
    case 'ENOENT': return 'There is no such file or folder'
    case 'EEXIST': return 'Something with that name is already there'
    case 'ENOTEMPTY': return 'The folder is not empty'
    case 'EBUSY': return 'The file is in use (is it playing?)'
    case 'EPERM':
    case 'EACCES': return 'The system does not allow it, or the file is in use'
    case 'ENOSPC': return 'The disk is full'
    default: return err?.message ?? String(err)
  }
}
const failure = err => ({ error: reason(err), code: typeof err?.code === 'string' ? err.code : null })

/** `p` with its links followed; for one not there yet, its nearest folder that is, plus the rest. */
async function realPath(p) {
  const rest = []
  for (let at = p; ;) {
    try {
      return path.join(await fs.promises.realpath(at), ...rest)
    }
    catch (err) {
      // A link that leads nowhere is there, but where it goes can't be told.
      if (err.code !== 'ENOENT' || await exists(at))
        throw err
      const up = path.dirname(at)
      if (up === at)
        throw err
      rest.unshift(path.basename(at))
      at = up
    }
  }
}

/**
 * @param {object} o
 * @param {Electron.IpcMain} o.ipcMain
 * @param {(event: Electron.IpcMainInvokeEvent) => boolean} o.allowed  Main window only.
 * @param {() => Electron.BrowserWindow | null} o.window
 * @param {() => string[]} o.roots  The library's folders on disk.
 * @param {string} o.dataDir  Where the plugins' own folders are kept.
 * @param {(p: string) => Promise<void>} o.trash
 * @param {Electron.Dialog} o.dialog
 * @param {{ pluginPrograms?: Record<string, Record<string, string>> }} o.state
 * @param {() => void} o.save
 * @param {typeof nodeSpawn} [o.spawn]  For the tests.
 */
export function setupPluginHost({ ipcMain, allowed, window, roots, dataDir, trash, dialog, state, save, spawn = nodeSpawn }) {
  // ── Files ──────────────────────────────────────────────────────────────────

  const ownFolder = id => path.join(dataDir, id)

  /** The path a plugin named, if it may touch it; `inside`: not a library folder itself. */
  async function checked(id, p, inside = false) {
    if (typeof p !== 'string' || !path.isAbsolute(p) || p.includes('\0'))
      throw new Error('A path must be a full one, like library.pathOf() gives')
    const full = path.resolve(p)
    const real = await realPath(full)
    for (const root of [...roots(), ownFolder(id)]) {
      if (!root || !isInside(root, full))
        continue
      const realRoot = await realPath(root)
      if (!isInside(realRoot, real))
        continue
      if (inside && path.relative(realRoot, real) === '')
        throw new Error('That is one of the library\'s folders itself')
      return full
    }
    throw new Error('Plugins can only reach files in your library folders and their own folder')
  }

  /** Whether two paths are the same file (another spelling of its name, on a disk that ignores case). */
  async function sameFile(a, b) {
    const [x, y] = await Promise.all([a, b].map(p => fs.promises.lstat(p, { bigint: true }).catch(() => null)))
    return !!x && !!y && x.ino !== 0n && x.ino === y.ino && x.dev === y.dev
  }

  /** Refuse to put something where something is, unless told to replace it (a file; never a folder). */
  async function clear(to, overwrite) {
    const st = await fs.promises.lstat(to).catch(() => null)
    if (!st)
      return
    if (!overwrite)
      throw Object.assign(new Error('exists'), { code: 'EEXIST' })
    if (st.isDirectory())
      throw new Error('A folder is in the way')
  }

  let seq = 0
  /** Make a file under another name beside `to`, then put it in place: never half a file under the real name. */
  async function inPlace(to, overwrite, make) {
    await clear(to, overwrite)
    const temp = `${to}.${process.pid}-${++seq}.ph-part`
    try {
      await make(temp)
      await clear(to, overwrite)
      await fs.promises.rename(temp, to)
    }
    catch (err) {
      await fs.promises.rm(temp, { force: true }).catch(() => {})
      throw err
    }
  }

  const describe = (p, st) => ({ path: p, name: path.basename(p), kind: st.isDirectory() ? 'folder' : 'file', size: st.isDirectory() ? 0 : st.size, modifiedAt: Math.round(st.mtimeMs) })

  const ops = {
    async folders(id) {
      await fs.promises.mkdir(ownFolder(id), { recursive: true })
      return { library: roots().filter(Boolean), own: ownFolder(id) }
    },
    async stat(id, p) {
      const full = await checked(id, p)
      const st = await fs.promises.stat(full).catch((err) => {
        if (err.code === 'ENOENT')
          return null
        throw err
      })
      return st && describe(full, st)
    },
    async list(id, p) {
      const full = await checked(id, p)
      const names = await fs.promises.readdir(full)
      const out = []
      for (let i = 0; i < names.length; i += 64) {
        out.push(...await Promise.all(names.slice(i, i + 64).map(async (n) => {
          const st = await fs.promises.stat(path.join(full, n)).catch(() => null)
          return st && (st.isFile() || st.isDirectory()) ? describe(path.join(full, n), st) : null
        })))
      }
      return out.filter(Boolean)
    },
    async read(id, p, { offset = 0, length } = {}) {
      const full = await checked(id, p)
      const file = await fs.promises.open(full, 'r')
      try {
        const st = await file.stat()
        if (!st.isFile())
          throw new Error('That is not a file')
        const from = Math.min(st.size, Math.max(0, Math.floor(Number(offset)) || 0))
        const wanted = Math.min(st.size - from, length === undefined ? Infinity : Math.max(0, Math.floor(Number(length)) || 0))
        if (wanted > MAX_BYTES)
          throw new Error('That is more than 256 MB: read it in pieces with offset and length')
        const out = new Uint8Array(wanted)
        let got = 0
        while (got < wanted) {
          const { bytesRead } = await file.read(out, got, wanted - got, from + got)
          if (!bytesRead)
            break
          got += bytesRead
        }
        return got === wanted ? out : out.slice(0, got)
      }
      finally {
        await file.close()
      }
    },
    async write(id, p, data, { overwrite = false } = {}) {
      const full = await checked(id, p, true)
      if (!(data instanceof Uint8Array))
        throw new Error('fs.write takes a string or a Uint8Array')
      if (data.byteLength > MAX_BYTES)
        throw new Error('That is more than 256 MB')
      await inPlace(full, overwrite === true, temp => fs.promises.writeFile(temp, data, { flag: 'wx' }))
    },
    async mkdir(id, p) {
      await fs.promises.mkdir(await checked(id, p), { recursive: true })
    },
    async copy(id, from, to, { overwrite = false } = {}) {
      const src = await checked(id, from, true)
      const dst = await checked(id, to, true)
      if (!(await fs.promises.stat(src)).isFile())
        throw new Error('Only files can be copied')
      if (src === dst || await sameFile(src, dst))
        throw new Error('A file can\'t be copied onto itself')
      await inPlace(dst, overwrite === true, temp => fs.promises.copyFile(src, temp, fs.constants.COPYFILE_EXCL))
    },
    async move(id, from, to, { overwrite = false } = {}) {
      const src = await checked(id, from, true)
      const dst = await checked(id, to, true)
      const st = await fs.promises.lstat(src)
      if (src === dst)
        return
      if (!await sameFile(src, dst))
        await clear(dst, overwrite === true)
      try {
        await fs.promises.rename(src, dst)
      }
      catch (err) {
        // Another drive: copied there whole, and only then removed here.
        if (err.code !== 'EXDEV' || !st.isFile())
          throw err
        await inPlace(dst, overwrite === true, temp => fs.promises.copyFile(src, temp, fs.constants.COPYFILE_EXCL))
        await fs.promises.unlink(src)
      }
    },
    async remove(id, p, { permanent = false } = {}) {
      const full = await checked(id, p, true)
      const st = await fs.promises.lstat(full)
      if (permanent !== true)
        await trash(full)
      else if (st.isDirectory())
        await fs.promises.rmdir(full)
      else
        await fs.promises.unlink(full)
    },
  }

  ipcMain.handle('ph:plugin:fs', async (event, id, op, ...args) => {
    if (!allowed(event) || typeof id !== 'string' || !PLUGIN_ID.test(id) || !Object.hasOwn(ops, op))
      return { error: 'not allowed', code: null }
    try {
      return { value: await ops[op](id, ...args) }
    }
    catch (err) {
      return failure(err)
    }
  })

  // The second argument is the point: it runs as if the user had clicked.
  ipcMain.handle('ph:plugin:gesture', async (event) => {
    if (allowed(event))
      await event.sender.executeJavaScript('void 0', true)
  })

  // ── Programs ───────────────────────────────────────────────────────────────

  const picked = id => (state.pluginPrograms && Object.hasOwn(state.pluginPrograms, id) ? state.pluginPrograms[id] : {})
  const programPath = (id, name) => (Object.hasOwn(picked(id), name) ? picked(id)[name] : null)
  const validProgram = (id, name) => typeof id === 'string' && PLUGIN_ID.test(id) && typeof name === 'string' && PROGRAM_NAME.test(name)

  /** Whether a file is a program that starts without a shell; throws saying why not. */
  function startable(p) {
    if (!fs.statSync(p).isFile())
      throw new Error('That is not a program')
    if (process.platform === 'win32') {
      if (!/\.(?:exe|com)$/i.test(p))
        throw new Error('Pick the program itself (an .exe), not a script or a shortcut')
    }
    else {
      fs.accessSync(p, fs.constants.X_OK)
    }
  }

  ipcMain.handle('ph:plugin:program', (event, id, name) => (allowed(event) && validProgram(id, name) ? programPath(id, name) : null))

  ipcMain.handle('ph:plugin:program:pick', async (event, id, name, pluginName) => {
    if (!allowed(event) || !validProgram(id, name))
      return { error: 'not allowed' }
    const who = String(pluginName ?? id).slice(0, 80)
    const title = `Pick ${name} for the plugin ${who}`
    const options = {
      title,
      message: title,
      buttonLabel: 'Let it run this',
      properties: ['openFile'],
      filters: process.platform === 'win32' ? [{ name: 'Programs', extensions: ['exe', 'com'] }] : [],
    }
    const win = window()
    const res = await (win ? dialog.showOpenDialog(win, options) : dialog.showOpenDialog(options))
    const file = res.canceled ? null : res.filePaths?.[0]
    if (!file)
      return { path: programPath(id, name) }
    try {
      startable(file)
    }
    catch (err) {
      return failure(err)
    }
    state.pluginPrograms = { ...state.pluginPrograms, [id]: { ...picked(id), [name]: file } }
    save()
    return { path: file }
  })

  ipcMain.handle('ph:plugin:program:forget', (event, id, name) => {
    if (!allowed(event) || !validProgram(id, name) || !programPath(id, name))
      return
    const { [name]: _gone, ...rest } = picked(id)
    state.pluginPrograms = { ...state.pluginPrograms, [id]: rest }
    save()
  })

  /** Run id (the page's) → { child, id }. */
  const runs = new Map()

  function send(...args) {
    const win = window()
    if (win && !win.isDestroyed())
      win.webContents.send('ph:plugin:run', ...args)
  }

  ipcMain.handle('ph:plugin:run:start', async (event, runId, id, name, args, cwd) => {
    if (!allowed(event) || typeof runId !== 'string' || !runId || runs.has(runId) || !validProgram(id, name))
      return { error: 'not allowed' }
    const program = programPath(id, name)
    if (!program)
      return { error: `No program has been picked for "${name}" yet`, code: 'not-picked' }
    if (!Array.isArray(args) || args.length > MAX_ARGS || args.some(a => typeof a !== 'string' || a.includes('\0')))
      return { error: 'The arguments must be a list of strings' }
    // Held from here on, so runs started together count too.
    const run = { child: null, id, stopped: false }
    if ([...runs.values()].filter(r => r.id === id).length >= MAX_RUNS)
      return { error: `A plugin can run ${MAX_RUNS} programs at once` }
    runs.set(runId, run)
    let child
    try {
      startable(program)
      const dir = cwd === undefined || cwd === null ? (await ops.folders(id)).own : await checked(id, cwd)
      if (run.stopped)
        throw new Error('Stopped before it started')
      child = spawn(program, args, { cwd: dir, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    }
    catch (err) {
      runs.delete(runId)
      return failure(err)
    }
    run.child = child

    // Output in small batches: a program that prints a lot must not flood the page.
    let held = []
    let timer = null
    const flush = () => {
      clearTimeout(timer)
      timer = null
      for (const [stream, text] of held)
        send(runId, 'output', text, stream)
      held = []
    }
    for (const stream of ['stdout', 'stderr']) {
      child[stream].setEncoding('utf8')
      child[stream].on('data', (text) => {
        const last = held.at(-1)
        if (last?.[0] === stream)
          last[1] += text
        else
          held.push([stream, text])
        timer ??= setTimeout(flush, OUTPUT_MS)
      })
    }
    return await new Promise((resolve) => {
      child.once('spawn', () => {
        // Out of the way of playback and the device's timing.
        try {
          os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL)
        }
        catch {}
        resolve({ ok: true })
      })
      child.once('error', (err) => {
        // Never started; one that did ends with 'close'.
        if (child.pid === undefined) {
          runs.delete(runId)
          resolve(failure(err))
        }
      })
      child.once('close', (code) => {
        flush()
        if (runs.delete(runId))
          send(runId, 'exit', code, run.stopped)
      })
    })
  })

  function stopRun(run) {
    run.stopped = true
    run.child?.kill()
  }
  ipcMain.on('ph:plugin:run:stop', (event, runId) => {
    if (allowed(event) && runs.has(runId))
      stopRun(runs.get(runId))
  })

  return {
    /** The page went away or the app is quitting: nothing it started goes on. */
    stopAll() {
      for (const run of runs.values())
        stopRun(run)
    },
  }
}
