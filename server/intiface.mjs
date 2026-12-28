/**
 * Intiface Engine, the server inside Intiface Central, run by playhound
 * itself: toys connect without Intiface Central open (Device → Intiface →
 * Built in). Intiface Central stays the other way, for anyone who prefers it.
 *
 * The same shape as xray.mjs: the program comes from the Buttplug project's
 * own GitHub releases (tags intiface-engine-X.Y.Z, in buttplugio/buttplug),
 * the first time the user connects this way, checked against the size and
 * SHA-256 GitHub gives, and is kept in the app's data beside sing-box and
 * Xray. It listens on 127.0.0.1 (every interface only when asked, for the
 * phone app), and stops when playhound closes. One left behind by a crash is
 * stopped at the next start (its process id is kept in a file beside it), so
 * it can't hold on to the toys.
 */

import { execFile, spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { unzip } from './singbox.mjs'

const RELEASES_API = 'https://api.github.com/repos/buttplugio/buttplug/releases?per_page=50'
const TAG = /^intiface-engine-v?(\d+)\.(\d+)\.(\d+)$/
/** The first engine that speaks Buttplug's message spec 4, the one the app's client speaks. */
const MIN_MAJOR = 4
const BIN_NAME = process.platform === 'win32' ? 'intiface-engine.exe' : 'intiface-engine'
export const DEFAULT_PORT = 12345
const START_MS = 15_000

/** Seams for tests. */
export const internals = {
  spawn,
  execFile,
  /** install()'s fetch; null for net.mjs's, which goes through the user's proxy. */
  fetch: null,
  /** Whether host:port takes a TCP connection within ms. */
  reachable: (host, port, ms) => new Promise((resolve) => {
    const socket = net.connect({ host, port })
    const done = (ok) => {
      socket.destroy()
      resolve(ok)
    }
    socket.setTimeout(ms, () => done(false))
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
  }),
  /** Stop a process by id; false when there was none. */
  kill: (pid) => {
    try {
      process.kill(pid)
      return true
    }
    catch {
      return false
    }
  },
}

let binDir = path.join(os.homedir(), '.playhound', 'bin')
let installing = null
/** Bytes of the download so far, and of the whole, while installing. */
let progress = null
/** The running engine, and how it was started. */
let proc = null
let current = null
let lastError = null
let output = ''
let starting = Promise.resolve()

export function setBinDir(dir) {
  binDir = dir
}

/** Our own copy, in a folder of its own (replaced whole by an update). */
const own = () => path.join(binDir, 'intiface', BIN_NAME)
/** The id of the engine we started, kept outside its folder. */
const pidFile = () => path.join(path.dirname(binDir), 'intiface-engine.pid')

/**
 * The end of the release asset's name for this computer, or null when the
 * engine has no build for it. Windows on ARM runs the x64 build.
 */
export function assetSuffix(platform = process.platform, arch = process.arch) {
  if (platform === 'win32' && (arch === 'x64' || arch === 'arm64'))
    return 'win-x64'
  if (platform === 'darwin' && arch === 'arm64')
    return 'macos-arm64'
  if (platform === 'linux' && (arch === 'x64' || arch === 'arm64'))
    return `linux-${arch}`
  return null
}

/**
 * The newest engine release with a build for this computer, from GitHub's
 * list of the repository's releases (the Buttplug libraries release there
 * too): `{ version, asset }`, or null.
 */
export function pickRelease(releases, suffix) {
  let best = null
  for (const r of Array.isArray(releases) ? releases : []) {
    const m = TAG.exec(String(r?.tag_name ?? ''))
    if (!m || r.draft || r.prerelease || Number(m[1]) < MIN_MAJOR)
      continue
    const version = `${m[1]}.${m[2]}.${m[3]}`
    const asset = (r.assets ?? []).find(a => a?.name === `intiface-engine-v${version}-${suffix}.zip`)
    if (!asset)
      continue
    const rank = [Number(m[1]), Number(m[2]), Number(m[3])]
    if (!best || (rank[0] - best.rank[0] || rank[1] - best.rank[1] || rank[2] - best.rank[2]) > 0)
      best = { version, asset, rank }
  }
  return best && { version: best.version, asset: best.asset }
}

/** "5.0.4" (--server-version), or "Intiface CLI (Rust Edition) Version 5.0.4, Commit …" → "5.0.4". */
export function parseVersion(text) {
  return /(\d+\.\d+\.\d[\w.-]*)/.exec(String(text ?? ''))?.[1] ?? null
}

/** The engine's last complaint as a line a person can read: no colour codes, no timestamps, no paths. */
export function readable(text) {
  // eslint-disable-next-line no-control-regex -- removing terminal colour codes is the point
  let lines = String(text ?? '').replace(/\x1B\[[\d;]*m/g, '').split(/\r?\n/).map(l => l.trim()).filter(Boolean)
  const bad = lines.filter(l => /\b(?:ERROR|error|Error|panicked|failed|Failed)\b/.test(l))
  if (bad.length)
    lines = bad
  const line = (lines.at(-1) ?? '')
    .replace(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z?\s+(?:TRACE|DEBUG|INFO|WARN|ERROR)\s+(?:[\w:]+:\s*)?/, '')
  return line.replaceAll(binDir, 'the app folder').replaceAll(os.homedir(), '~')
}

function run(bin, args, timeout = 15_000) {
  return new Promise((resolve, reject) => {
    internals.execFile(bin, args, { timeout, windowsHide: true, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      if (err)
        reject(Object.assign(new Error(readable(String(stdout || stderr || err.message))), { code: err.code }))
      else
        resolve(String(stdout))
    })
  })
}

const versions = new Map()
async function versionOf(bin) {
  let stamp = ''
  try {
    stamp = String(fs.statSync(bin).mtimeMs)
  }
  catch {}
  const key = `${bin}|${stamp}`
  if (!versions.has(key))
    versions.set(key, run(bin, ['--server-version']).then(parseVersion, () => null))
  return versions.get(key)
}

/** Whether one is on PATH, asked at most every half minute: the page asks for status often while it downloads. */
let onPath = { at: Number.NEGATIVE_INFINITY, found: false }

/** The engine to use: our own copy, else one on PATH, else null. */
async function locate() {
  if (fs.existsSync(own()))
    return own()
  if (Date.now() - onPath.at > 30_000) {
    const found = await run('intiface-engine', ['--server-version'], 10_000).then(() => true, () => false)
    onPath = { at: Date.now(), found }
  }
  return onPath.found ? 'intiface-engine' : null
}

function codeError(message, code) {
  return Object.assign(new Error(message), { code })
}

// ─── Install ──────────────────────────────────────────────────────────────────

/** The whole body, counting what has arrived into `progress` as it comes. */
async function readCounting(res) {
  if (!res.body?.getReader)
    return new Uint8Array(await res.arrayBuffer())
  const reader = res.body.getReader()
  const parts = []
  for (;;) {
    const { done, value } = await reader.read()
    if (done)
      break
    parts.push(value)
    if (progress)
      progress.received += value.byteLength
  }
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.byteLength
  }
  return out
}

/**
 * Download the newest engine for this computer from GitHub into binDir,
 * checked against the size and SHA-256 GitHub gives. A running engine is
 * stopped for the swap (Windows won't replace a running program) and started
 * again after.
 */
/**
 * The newest Intiface Engine on GitHub with a build for this computer: its
 * version, that build, and the release's page (Settings → Updates).
 */
export async function latest() {
  const suffix = assetSuffix()
  if (!suffix)
    throw codeError(`Intiface Engine has no build for this system (${process.platform} ${process.arch})`, 'no-build')
  const fetchFn = internals.fetch ?? (await import('./net.mjs')).netFetch
  const rel = await fetchFn(RELEASES_API, { headers: { Accept: 'application/vnd.github+json' } })
  if (!rel.ok)
    throw new Error(`GitHub answered ${rel.status} when asked for Intiface Engine`)
  const picked = pickRelease(await rel.json(), suffix)
  if (!picked)
    throw new Error('GitHub lists no Intiface Engine for this system')
  return { ...picked, url: `https://github.com/buttplugio/buttplug/releases/tag/intiface-engine-v${picked.version}`, fetchFn }
}

export function install() {
  installing ??= (async () => {
    progress = { received: 0, total: 0 }
    const { asset, version, fetchFn } = await latest()
    progress.total = asset.size || 0
    const res = await fetchFn(asset.browser_download_url)
    if (!res.ok)
      throw new Error(`GitHub answered ${res.status} for ${asset.name}`)
    const bytes = await readCounting(res)
    if (asset.size && bytes.byteLength !== asset.size)
      throw new Error('The Intiface Engine download came out the wrong size; try again')
    const digest = /^sha256:([\da-f]{64})$/i.exec(asset.digest ?? '')?.[1]?.toLowerCase()
    if (!digest)
      throw new Error('GitHub gives no checksum for this Intiface Engine, so it was not installed')
    if (crypto.createHash('sha256').update(bytes).digest('hex') !== digest)
      throw new Error('The Intiface Engine download does not match the checksum GitHub gives; try again')
    const files = unzip(bytes, n => path.posix.basename(n) === BIN_NAME, 'Intiface Engine')
    const program = [...files.values()][0]
    if (!program)
      throw new Error('The Intiface Engine download has no program in it')

    // Into a folder beside the old one, then swapped in: never half a program.
    const target = path.dirname(own())
    const temp = `${target}.download`
    fs.rmSync(temp, { recursive: true, force: true })
    fs.mkdirSync(temp, { recursive: true })
    fs.writeFileSync(path.join(temp, BIN_NAME), program)
    if (process.platform !== 'win32')
      fs.chmodSync(path.join(temp, BIN_NAME), 0o755)
    const works = await run(path.join(temp, BIN_NAME), ['--server-version']).then(parseVersion).catch(() => null)
    if (!works) {
      fs.rmSync(temp, { recursive: true, force: true })
      throw new Error('The downloaded Intiface Engine would not start on this computer')
    }
    const again = proc && current ? current.options : null
    await stop()
    fs.rmSync(target, { recursive: true, force: true })
    fs.renameSync(temp, target)
    versions.clear()
    if (again)
      await start(again).catch(() => {})
    return { version: works || version }
  })().finally(() => {
    installing = null
    progress = null
  })
  return installing
}

// ─── Running it ───────────────────────────────────────────────────────────────

/**
 * What the engine is asked to do, from what the page sends: which kinds of
 * toys it looks for (as Intiface Central's settings), the port it prefers,
 * and whether other computers and phones may reach it.
 */
export function cleanOptions(o = {}) {
  const port = Number(o.port)
  return {
    port: Number.isInteger(port) && port > 1023 && port < 65536 ? port : DEFAULT_PORT,
    allInterfaces: o.allInterfaces === true,
    bluetooth: o.bluetooth !== false,
    serial: o.serial !== false,
    dongle: o.dongle !== false,
    lovenseConnect: o.lovenseConnect === true,
    gamepad: o.gamepad === true,
  }
}

/** The engine's command line for these options, on this port. */
export function engineArgs(options, port) {
  const o = cleanOptions(options)
  const args = ['--websocket-port', String(port), '--server-name', 'playhound']
  if (o.allInterfaces)
    args.push('--websocket-use-all-interfaces')
  if (o.bluetooth)
    args.push('--use-bluetooth-le')
  if (o.serial)
    args.push('--use-serial')
  if (o.dongle)
    args.push('--use-lovense-dongle-serial', '--use-lovense-dongle-hid')
  if (o.lovenseConnect)
    args.push('--use-lovense-connect')
  if (o.gamepad)
    args.push('--use-sdl-gamepad')
  return args
}

function canBind(port, host) {
  return new Promise((resolve) => {
    const server = net.createServer()
    server.unref()
    server.once('error', () => resolve(false))
    server.listen(port, host, () => server.close(() => resolve(true)))
  })
}

/** Whether nothing uses this port: it can be bound, and nothing answers on it. */
async function portFree(port, host) {
  return await canBind(port, host) && !await internals.reachable('127.0.0.1', port, 300)
}

/** The port to use: the one asked for when free, else one of the next nine, else any. */
async function pickPort(preferred, host) {
  for (let p = preferred; p < preferred + 10 && p < 65536; p++) {
    if (await portFree(p, host))
      return p
  }
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.once('error', reject)
    server.listen(0, host, () => {
      const got = server.address().port
      server.close(() => resolve(got))
    })
  })
}

/** Whether the program with this id is an Intiface Engine (so a reused id is never stopped). */
async function isEngine(pid) {
  try {
    if (process.platform === 'win32') {
      const out = await run('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], 10_000)
      return out.toLowerCase().includes(BIN_NAME.toLowerCase())
    }
    const out = await run('ps', ['-p', String(pid), '-o', 'comm='], 10_000)
    return out.includes('intiface-engine')
  }
  catch {
    return false
  }
}

/** Stop the engine an earlier run left behind (playhound crashed or was killed), if it still runs. */
async function stopLeftBehind() {
  let pid = 0
  try {
    pid = Number(fs.readFileSync(pidFile(), 'utf8').trim())
  }
  catch {
    return
  }
  try {
    fs.rmSync(pidFile(), { force: true })
  }
  catch {}
  if (!Number.isInteger(pid) || pid <= 0 || pid === proc?.pid)
    return
  if (await isEngine(pid) && internals.kill(pid))
    await new Promise(resolve => setTimeout(resolve, 500))
}

let tidiesOnExit = false
function tidyOnExit() {
  if (tidiesOnExit)
    return
  tidiesOnExit = true
  process.on('exit', () => {
    if (!proc)
      return
    proc.kill()
    try {
      fs.rmSync(pidFile(), { force: true })
    }
    catch {}
  })
}

async function listening(port, child, ms) {
  const until = Date.now() + ms
  while (Date.now() < until) {
    if (child.exitCode !== null || child.signalCode)
      return false
    if (await internals.reachable('127.0.0.1', port, 500))
      return true
    await new Promise(resolve => setTimeout(resolve, 150))
  }
  return false
}

/** Stop the engine, if it runs. Resolves once the process has gone. */
export async function stop() {
  const child = proc
  proc = null
  current = null
  if (child && child.exitCode === null && !child.signalCode) {
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 3000)
      child.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
      child.kill()
    })
  }
  if (child) {
    try {
      fs.rmSync(pidFile(), { force: true })
    }
    catch {}
  }
}

async function doStart(raw) {
  const options = cleanOptions(raw)
  const signature = JSON.stringify(options)
  if (proc && current?.signature === signature)
    return status()

  let bin = await locate()
  if (!bin && raw?.install) {
    await install()
    bin = await locate()
  }
  if (!bin)
    throw codeError('Intiface Engine is not downloaded yet', 'needs-engine')
  tidyOnExit()
  await stop()
  await stopLeftBehind()

  const host = options.allInterfaces ? '0.0.0.0' : '127.0.0.1'
  const port = await pickPort(options.port, host)
  output = ''
  const child = internals.spawn(bin, engineArgs(options, port), {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    ...(bin === own() ? { cwd: path.dirname(bin) } : {}),
  })
  const keep = (chunk) => {
    output = (output + chunk).slice(-6000)
  }
  child.stdout?.on('data', keep)
  child.stderr?.on('data', keep)
  child.once('error', (err) => {
    keep(`\nERROR Intiface Engine would not start (${err.code ?? 'error'})\n`)
  })
  child.once('close', (code) => {
    if (proc !== child)
      return
    proc = null
    current = null
    lastError = readable(output) || `Intiface Engine stopped (exit code ${code})`
    try {
      fs.rmSync(pidFile(), { force: true })
    }
    catch {}
  })
  proc = child
  current = { signature, options, port, portTaken: port !== options.port }
  if (child.pid) {
    try {
      fs.mkdirSync(path.dirname(pidFile()), { recursive: true })
      fs.writeFileSync(pidFile(), String(child.pid))
    }
    catch {}
  }

  if (!await listening(port, child, START_MS)) {
    if (child.exitCode !== null || child.signalCode)
      await new Promise(resolve => setTimeout(resolve, 300))
    const why = readable(output) || 'it did not open its port in time'
    await stop()
    lastError = `Intiface Engine did not start: ${why}`
    throw codeError(lastError, 'engine-start')
  }
  lastError = null
  return status()
}

/**
 * Start the engine with these options (cleanOptions), or leave it running
 * when it already runs with them; `install: true` downloads it first when
 * it's missing. Resolves with status() (its address in `url`). Calls run one
 * after another. Rejects with err.code 'needs-engine', 'no-build' or
 * 'engine-start'.
 */
export function start(options = {}) {
  const next = starting.then(() => doStart(options))
  starting = next.catch(() => {})
  return next
}

function lanAddresses() {
  const out = []
  for (const list of Object.values(os.networkInterfaces())) {
    for (const ni of list ?? []) {
      if (ni.family === 'IPv4' && !ni.internal)
        out.push(ni.address)
    }
  }
  return out
}

/** Whether there is an engine, which version, whether it runs and where, and what went wrong last. */
export async function status() {
  const supported = !!assetSuffix()
  const bin = await locate()
  const running = !!proc && !!current
  return {
    supported,
    installed: !!bin,
    installing: !!installing,
    progress: progress ? { ...progress } : null,
    own: bin === own(),
    version: bin ? await versionOf(bin) : null,
    running,
    port: running ? current.port : null,
    url: running ? `ws://127.0.0.1:${current.port}` : null,
    portTaken: running ? current.portTaken : false,
    allInterfaces: running ? current.options.allInterfaces : false,
    lan: running && current.options.allInterfaces ? lanAddresses() : [],
    error: supported || bin ? lastError : `Intiface Engine has no build for this system (${process.platform} ${process.arch})`,
  }
}
