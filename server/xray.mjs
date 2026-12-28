/**
 * Xray-core for the proxy profiles sing-box can't run: XHTTP (once
 * SplitHTTP), mKCP, TCP with an HTTP header, VLESS encryption, and Xray
 * configs pasted as they are (singboxLinks.mjs marks those engine: 'xray').
 *
 * The same shape as singbox.mjs: playhound fetches the official release from
 * GitHub only when the user asks (Settings → Network → Get Xray), checked
 * against its size and SHA-256, and keeps it beside sing-box in the app's
 * data. One Xray process runs every Xray profile at once, each behind an
 * HTTP proxy port of its own on 127.0.0.1, which the routes (routes.mjs) use
 * like any proxy. Nothing touches the system's own networking.
 */

import { execFile, spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { DOH_CANDIDATES, unzip } from './singbox.mjs'

const RELEASES_API = 'https://api.github.com/repos/XTLS/Xray-core/releases/latest'
const BIN_NAME = process.platform === 'win32' ? 'xray.exe' : 'xray'
const START_MS = 10_000
const LEFT_BEHIND_MS = 24 * 60 * 60_000
const FOLDER = /^playhound-xray-[\w-]+$/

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
}

let binDir = path.join(os.homedir(), '.playhound', 'bin')
let installing = null
/** The running Xray, and what it runs. */
let proc = null
let current = null
let lastError = null
let applying = Promise.resolve()
let swept = false

export function setBinDir(dir) {
  binDir = dir
}

/** Our own copy, in a folder of its own. */
const own = () => path.join(binDir, 'xray', BIN_NAME)

/** The release asset for this computer, or null when Xray has no build for it. */
export function assetName(platform = process.platform, arch = process.arch) {
  const osName = { win32: 'windows', darwin: 'macos', linux: 'linux' }[platform]
  const archName = { x64: '64', ia32: '32', arm64: 'arm64-v8a' }[arch]
  return osName && archName ? `Xray-${osName}-${archName}.zip` : null
}

/** Xray's last complaint as a line a person can read: no log prefix, no path to the config. */
export function readable(text, dir) {
  // eslint-disable-next-line no-control-regex -- removing terminal colour codes is the point
  let lines = String(text ?? '').replace(/\x1B\[[\d;]*m/g, '').split(/\r?\n/).map(l => l.trim()).filter(Boolean)
  const bad = lines.filter(l => /\b(?:Failed|failed|error|Error|panic)\b/.test(l))
  if (bad.length)
    lines = bad
  let line = (lines.at(-1) ?? '').replace(/^\d{4}\/\d{2}\/\d{2}\s+[\d:.]+\s+(?:\[\w+\]\s*)?/, '')
  if (dir)
    line = line.replaceAll(dir, 'the config folder')
  return line.replaceAll(os.tmpdir(), 'the temp folder').replaceAll(os.homedir(), '~')
}

function run(bin, args, timeout = 15_000) {
  return new Promise((resolve, reject) => {
    internals.execFile(bin, args, { timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const e = new Error(readable(String(stdout || stderr || err.message)))
        e.code = err.code
        reject(e)
      }
      else {
        resolve(String(stdout))
      }
    })
  })
}

/** "Xray 25.10.15 (Xray, Penetrates Everything.) …" → "25.10.15". */
export function parseVersion(text) {
  return /\bXray\s+v?(\d+\.\d+\.\d[\w.-]*)/i.exec(String(text ?? ''))?.[1] ?? null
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
    versions.set(key, run(bin, ['version']).then(parseVersion, () => null))
  return versions.get(key)
}

/** The Xray to use: our own copy, else one on PATH, else null. */
async function locate() {
  if (fs.existsSync(own()))
    return own()
  try {
    await run('xray', ['version'], 10_000)
    return 'xray'
  }
  catch {
    return null
  }
}

// ─── Install ──────────────────────────────────────────────────────────────────

/** The SHA-256 an Xray release gives for an asset: GitHub's own digest, else the .dgst file beside it. */
async function expectedDigest(asset, assets, fetchFn) {
  const given = /^sha256:([\da-f]{64})$/i.exec(asset.digest ?? '')?.[1]
  if (given)
    return given.toLowerCase()
  const dgst = assets.find(a => a.name === `${asset.name}.dgst`)
  if (!dgst)
    return null
  const res = await fetchFn(dgst.browser_download_url)
  if (!res.ok)
    return null
  return /SHA2?-?256\s*=\s*([\da-f]{64})/i.exec(await res.text())?.[1]?.toLowerCase() ?? null
}

/**
 * The latest stable Xray on GitHub with a build for this computer: its
 * version, that build (and the release's other files, for the checksum), and
 * the release's page (Settings → Updates).
 */
export async function latest() {
  const name = assetName()
  if (!name)
    throw new Error(`Xray has no build for this system (${process.platform} ${process.arch})`)
  const fetchFn = internals.fetch ?? (await import('./net.mjs')).netFetch
  const rel = await fetchFn(RELEASES_API, { headers: { Accept: 'application/vnd.github+json' } })
  if (!rel.ok)
    throw new Error(`GitHub answered ${rel.status} when asked for the latest Xray`)
  const info = await rel.json()
  const assets = info.assets ?? []
  const asset = assets.find(a => a.name === name)
  if (!asset)
    throw new Error(`The latest Xray (${info.tag_name ?? 'unknown'}) has no build for this system`)
  return { version: String(info.tag_name ?? '').replace(/^v/, ''), asset, assets, url: info.html_url ?? null, fetchFn }
}

/**
 * Download the latest stable Xray for this computer from GitHub into binDir,
 * checked against the size GitHub gives and its SHA-256. Only ever called
 * when the user asks for it (getting it, or updating it); a running one is
 * stopped and started again on the new one.
 */
export function install() {
  installing ??= (async () => {
    const { asset, assets, fetchFn } = await latest()
    const res = await fetchFn(asset.browser_download_url)
    if (!res.ok)
      throw new Error(`GitHub answered ${res.status} for ${asset.name}`)
    const bytes = new Uint8Array(await res.arrayBuffer())
    if (asset.size && bytes.byteLength !== asset.size)
      throw new Error('The Xray download came out the wrong size; try again')
    const digest = await expectedDigest(asset, assets, fetchFn)
    if (!digest)
      throw new Error('Its release gives no checksum for this Xray, so it was not installed')
    if (crypto.createHash('sha256').update(bytes).digest('hex') !== digest)
      throw new Error('The Xray download does not match the checksum its release gives; try again')
    const files = unzip(bytes, n => path.posix.basename(n) === BIN_NAME, 'Xray')
    const program = [...files].find(([n]) => path.posix.basename(n) === BIN_NAME)?.[1]
    if (!program)
      throw new Error('The Xray download has no program in it')

    // Into a folder beside the old one, then swapped in: never half a program.
    const target = path.dirname(own())
    const temp = `${target}.download`
    fs.rmSync(temp, { recursive: true, force: true })
    fs.mkdirSync(temp, { recursive: true })
    fs.writeFileSync(path.join(temp, BIN_NAME), program)
    if (process.platform !== 'win32')
      fs.chmodSync(path.join(temp, BIN_NAME), 0o755)
    const version = await run(path.join(temp, BIN_NAME), ['version']).then(parseVersion).catch(() => {
      throw new Error('The downloaded Xray would not start on this computer')
    })
    // Windows will not replace a program that is running.
    const again = proc && current ? { profiles: current.profiles, options: current.options } : null
    await stop()
    fs.rmSync(target, { recursive: true, force: true })
    fs.renameSync(temp, target)
    versions.clear()
    if (again)
      await apply(again.profiles, again.options).catch(() => {})
    return { version }
  })().finally(() => {
    installing = null
  })
  return installing
}

// ─── Config ───────────────────────────────────────────────────────────────────

const inboundTag = id => `in:${id}`

/** A DoH address in the form Xray sends straight out (not through a profile): https+local://. */
export function xrayDns(dns) {
  if (!dns || dns === 'local')
    return undefined
  return { servers: [dns.replace(/^https:/, 'https+local:'), 'localhost'], queryStrategy: 'UseIPv4' }
}

/**
 * The whole config: an HTTP proxy port per profile on 127.0.0.1, each routed
 * to its profile's outbound (tagged with the profile's id), a direct
 * outbound first (where anything unmatched goes), DNS over HTTPS sent
 * straight out. Warnings only in the log.
 */
export function buildConfig({ profiles, ports, dns = DOH_CANDIDATES[0] }) {
  const config = {
    log: { loglevel: 'warning' },
    inbounds: profiles.map(p => ({ tag: inboundTag(p.id), listen: '127.0.0.1', port: ports[p.id], protocol: 'http', settings: {} })),
    outbounds: [{ protocol: 'freedom', tag: 'direct' }, ...profiles.map(p => ({ ...p.outbound, tag: p.id }))],
    routing: {
      domainStrategy: 'AsIs',
      rules: profiles.map(p => ({ type: 'field', inboundTag: [inboundTag(p.id)], outboundTag: p.id })),
    },
  }
  const dnsConfig = xrayDns(dns)
  if (dnsConfig)
    config.dns = dnsConfig
  return config
}

// ─── Running it ───────────────────────────────────────────────────────────────

function freePort(preferred) {
  const tryPort = port => new Promise((resolve) => {
    const server = net.createServer()
    server.unref()
    server.once('error', () => resolve(null))
    server.listen(port, '127.0.0.1', () => {
      const got = server.address().port
      server.close(() => resolve(got))
    })
  })
  return (preferred ? tryPort(preferred) : Promise.resolve(null)).then(p => p ?? tryPort(0))
}

/** Remove config folders an earlier run left behind, once untouched for a day. */
export function sweepLeftBehind(dir = os.tmpdir(), now = Date.now()) {
  try {
    for (const name of fs.readdirSync(dir)) {
      if (!FOLDER.test(name))
        continue
      const folder = path.join(dir, name)
      try {
        if (fs.statSync(folder).isDirectory() && now - fs.statSync(folder).mtimeMs > LEFT_BEHIND_MS)
          fs.rmSync(folder, { recursive: true, force: true })
      }
      catch {}
    }
  }
  catch {}
}

let tidiesOnExit = false
function tidyOnExit() {
  if (tidiesOnExit)
    return
  tidiesOnExit = true
  process.on('exit', () => {
    proc?.kill()
    if (current?.dir) {
      try {
        fs.rmSync(current.dir, { recursive: true, force: true })
      }
      catch {}
    }
  })
}

async function listening(port, child, ms) {
  const until = Date.now() + ms
  while (Date.now() < until) {
    if (child.exitCode !== null || child.signalCode)
      return false
    if (await internals.reachable('127.0.0.1', port, 500))
      return true
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  return false
}

/** Stop Xray, if it runs, and remove its config. Resolves once the process has gone. */
export async function stop() {
  const child = proc
  const was = current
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
  if (was?.dir)
    fs.rm(was.dir, { recursive: true, force: true }, () => {})
}

const urls = ports => Object.fromEntries(Object.entries(ports).map(([id, port]) => [id, `http://127.0.0.1:${port}`]))

function checkProfiles(list) {
  const seen = new Set()
  return (Array.isArray(list) ? list : []).map((p, i) => {
    if (!p || typeof p.id !== 'string' || !p.id)
      throw new Error(`Profile ${i + 1} has no id`)
    if (seen.has(p.id))
      throw new Error(`Two profiles have the id ${p.id}`)
    seen.add(p.id)
    if (!p.outbound || typeof p.outbound.protocol !== 'string')
      throw new Error(`Profile ${p.id} has no Xray outbound`)
    return { id: p.id, outbound: p.outbound }
  })
}

function codeError(message, code) {
  const e = new Error(message)
  e.code = code
  return e
}

async function doApply(list, options) {
  const profiles = checkProfiles(list)
  if (!profiles.length) {
    await stop()
    lastError = null
    return {}
  }
  const signature = JSON.stringify({ profiles, dns: options.dns ?? null })
  if (proc && current?.signature === signature)
    return urls(current.ports)

  const bin = await locate()
  if (!bin)
    throw codeError('These proxies need Xray, which is not installed', 'needs-xray')
  const dns = options.dns?.[0] ?? DOH_CANDIDATES[0]
  if (!swept) {
    swept = true
    sweepLeftBehind()
  }
  tidyOnExit()

  // Checked before the running one is stopped: a profile Xray refuses leaves the others running.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'playhound-xray-'))
  const configPath = path.join(dir, 'config.json')
  const write = ports => fs.writeFileSync(configPath, JSON.stringify(buildConfig({ profiles, ports, dns }), null, 2), { mode: 0o600 })
  try {
    const provisional = {}
    for (const p of profiles)
      provisional[p.id] = await freePort()
    write(provisional)
    await run(bin, ['run', '-test', '-c', configPath], 20_000).catch((err) => {
      throw codeError(`Xray refused the profiles: ${readable(err.message, dir)}`, 'xray-config')
    })
  }
  catch (err) {
    fs.rmSync(dir, { recursive: true, force: true })
    lastError = err.message
    throw err
  }

  const before = current?.ports ?? {}
  await stop()
  const ports = {}
  for (const p of profiles)
    ports[p.id] = await freePort(before[p.id])
  write(ports)

  let output = ''
  const child = internals.spawn(bin, ['run', '-c', configPath], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    // Our own copy looks for its data files beside it; one on PATH knows where its are.
    env: bin === own() ? { ...process.env, XRAY_LOCATION_ASSET: path.dirname(bin) } : process.env,
  })
  const keep = (chunk) => {
    output = (output + chunk).slice(-4000)
  }
  child.stdout?.on('data', keep)
  child.stderr?.on('data', keep)
  child.once('error', (err) => {
    keep(`Failed: Xray would not start (${err.code ?? 'error'})\n`)
  })
  let closed = false
  const gone = new Promise((resolve) => {
    child.once('close', (code) => {
      closed = true
      resolve()
      if (proc !== child)
        return
      proc = null
      lastError = readable(output, dir) || `Xray stopped (exit code ${code})`
      if (current?.dir)
        fs.rm(current.dir, { recursive: true, force: true }, () => {})
      current = null
    })
  })
  proc = child
  current = { signature, profiles, options, ports, dir }

  for (const id of Object.keys(ports)) {
    if (!await listening(ports[id], child, START_MS)) {
      if (!closed && (child.exitCode !== null || child.signalCode))
        await Promise.race([gone, new Promise(resolve => setTimeout(resolve, 1000))])
      const why = readable(output, dir) || 'it did not open its ports in time'
      await stop()
      lastError = `Xray did not start: ${why}`
      throw codeError(lastError, 'xray-start')
    }
  }
  lastError = null
  return urls(ports)
}

/**
 * Run these profiles, all at once: `[{ id, outbound }]` (Xray outbounds) →
 * `{ [id]: 'http://127.0.0.1:<port>' }`. Restarts Xray only when they
 * changed; an empty list stops it. Calls run one after another. Rejects with
 * err.code 'needs-xray', 'xray-config' or 'xray-start'.
 */
export function apply(profiles, options = {}) {
  const next = applying.then(() => doApply(profiles, options))
  applying = next.catch(() => {})
  return next
}

/** Whether there is an Xray, which version, whether it runs, and what went wrong last. */
export async function status() {
  const supported = !!assetName()
  const bin = await locate()
  return {
    supported,
    installed: !!bin,
    installing: !!installing,
    own: bin === own(),
    version: bin ? await versionOf(bin) : null,
    path: bin,
    running: !!proc,
    ports: proc && current ? { ...current.ports } : {},
    error: supported || bin ? lastError : `Xray has no build for this system (${process.platform} ${process.arch})`,
  }
}
