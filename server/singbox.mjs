/**
 * sing-box, for proxies that aren't plain HTTP: VLESS, VMess, Trojan,
 * Shadowsocks, Hysteria, TUIC, WireGuard and the rest.
 *
 * The rest of playhound speaks HTTP proxies only (net.mjs). sing-box
 * (https://sing-box.sagernet.org) turns every saved profile into one: each
 * gets a `mixed` (HTTP and SOCKS) port of its own on 127.0.0.1, routed to its
 * own outbound, all in one sing-box process, so every profile is up at once
 * and the caller can send each request through whichever it likes.
 *
 * playhound keeps its own copy in `binDir` (the desktop app's data folder, or
 * ~/.playhound/bin from source), fetched from sing-box's official GitHub
 * releases only by install(), which runs when the user asks for it; one on
 * PATH is used if there is no copy of our own. Desktop and source only.
 *
 * The config holds the proxies' passwords and keys, so it lives in a temp
 * folder of its own (private to the user where the system has such a thing)
 * and is removed when sing-box stops or the app quits.
 *
 * DNS: what goes through a proxy is resolved by the proxy's server, so
 * nothing leaks and nothing is poisoned on the way. sing-box itself only
 * looks up the proxies' own server names, over DNS-over-HTTPS to whichever
 * of a few public resolvers this network lets through, rather than the
 * system's resolver, which is where blocking by DNS happens.
 */

import { Buffer } from 'node:buffer'
import { execFile, spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import zlib from 'node:zlib'

export { decodeBase64, fetchSubscription, parseProfileInput, subscriptionUsage } from './singboxLinks.mjs'

const RELEASES_API = 'https://api.github.com/repos/SagerNet/sing-box/releases/latest'
const BIN_NAME = process.platform === 'win32' ? 'sing-box.exe' : 'sing-box'
/** How long sing-box gets to open every port before starting counts as failed. */
const START_MS = 10_000
/** A config folder an earlier run left behind is removed once it has sat untouched this long. */
const LEFT_BEHIND_MS = 24 * 60 * 60_000
const FOLDER = /^playhound-singbox-[\w-]+$/

/**
 * Public DNS-over-HTTPS resolvers by address (no name to look up first), in
 * the order they are preferred. The first this network can reach is used.
 */
export const DOH_CANDIDATES = ['https://1.1.1.1/dns-query', 'https://8.8.8.8/dns-query', 'https://9.9.9.9/dns-query']

/**
 * What the module runs and fetches with, replaceable by tests (and by a
 * caller that wants its own fetch for install()).
 */
export const internals = {
  spawn,
  execFile,
  /** install()'s fetch; null for net.mjs's, which goes through the user's proxy. */
  fetch: null,
  /** Whether a TCP port on a host answers, within `ms`. */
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

/** The running process, or null. */
let proc = null
/** What it runs: { signature, profiles, options, ports, dir }. */
let current = null
let lastError = null
let applying = Promise.resolve()
let swept = false

export function setBinDir(dir) {
  binDir = dir
}

/** Our own copy: a folder of its own, as a release may bring libraries along with the program. */
const own = () => path.join(binDir, 'sing-box', BIN_NAME)

/** The release asset for this computer, as a pattern, or null when sing-box has no build for it. */
export function assetPattern(platform = process.platform, arch = process.arch) {
  const osName = { win32: 'windows', darwin: 'darwin', linux: 'linux' }[platform]
  const archName = { x64: 'amd64', arm64: 'arm64', ia32: '386', arm: 'armv7' }[arch]
  if (!osName || !archName)
    return null
  // Exactly this: no -legacy-, -glibc or -musl variants.
  return new RegExp(`^sing-box-\\d+\\.\\d+\\.\\d+-${osName}-${archName}\\.(?:zip|tar\\.gz)$`)
}

function run(bin, args, timeout = 15_000) {
  return new Promise((resolve, reject) => {
    internals.execFile(bin, args, { timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const e = new Error(readable(String(stderr || stdout || err.message)))
        e.code = err.code
        reject(e)
      }
      else {
        resolve(String(stdout))
      }
    })
  })
}

/** "sing-box version 1.12.4 …" → "1.12.4". */
export function parseVersion(text) {
  return /version\s+v?(\d+\.\d+\.\d[\w.-]*)/i.exec(String(text ?? ''))?.[1] ?? null
}

/** Whether `version` is at least major.minor (null, an unknown version, counts as the newest). */
export function versionAtLeast(version, major, minor) {
  const m = /^(\d+)\.(\d+)/.exec(String(version ?? ''))
  if (!m)
    return true
  return Number(m[1]) > major || (Number(m[1]) === major && Number(m[2]) >= minor)
}

const versions = new Map()

/** The version a sing-box says it is, asked once per program file (and again when it changes). */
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

/** The sing-box to use: our own copy, else one on PATH, else null. */
async function locate() {
  if (fs.existsSync(own()))
    return own()
  try {
    await run('sing-box', ['version'], 10_000)
    return 'sing-box'
  }
  catch {
    return null
  }
}

/**
 * sing-box's last complaint, as a line a person can read: no colours, no log
 * prefix, and no path to the config (it holds the user's name).
 */
function readable(text, dir) {
  // eslint-disable-next-line no-control-regex -- removing terminal colour codes is the point
  let lines = String(text ?? '').replace(/\x1B\[[\d;]*m/g, '').split(/\r?\n/).map(l => l.trim()).filter(Boolean)
  // The fatal line says why; the warnings before it rarely do.
  const fatal = lines.filter(l => /\b(?:FATAL|ERROR)\b/.test(l))
  if (fatal.length)
    lines = fatal
  let line = (lines.at(-1) ?? '').replace(/^(?:[+-]\d{4}\s+)?(?:\d{4}-\d{2}-\d{2}\s+)?(?:[\d:.]+\s+)?(?:FATAL|ERROR|WARN|INFO)(?:\[\d+\])?\s*/, '')
  if (dir)
    line = line.replaceAll(dir, 'the config folder')
  return line.replaceAll(os.tmpdir(), 'the temp folder').replaceAll(os.homedir(), '~')
}

// ─── Install ──────────────────────────────────────────────────────────────────

/** A minimal tar reader: regular files by name, GNU long names and PAX headers skipped over correctly. */
export function untar(bytes) {
  const files = new Map()
  const text = (from, len) => {
    let end = from
    while (end < from + len && bytes[end])
      end++
    return new TextDecoder().decode(bytes.subarray(from, end))
  }
  let longName = null
  for (let at = 0; at + 512 <= bytes.length;) {
    const header = bytes.subarray(at, at + 512)
    if (header.every(b => b === 0))
      break
    const size = Number.parseInt(text(at + 124, 12).trim() || '0', 8)
    const type = String.fromCharCode(header[156] || 48)
    const prefix = text(at + 345, 155)
    let name = longName ?? (prefix ? `${prefix}/${text(at, 100)}` : text(at, 100))
    const body = bytes.subarray(at + 512, at + 512 + size)
    longName = null
    if (type === 'L') {
      longName = new TextDecoder().decode(body).replace(/\0+$/, '')
    }
    else if (type === 'x') {
      const pax = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(new TextDecoder().decode(body))
      if (pax)
        longName = pax[1]
    }
    else if (type === '0' || type === '7') {
      name = name.replace(/^\.\//, '')
      files.set(name, body.slice())
    }
    at += 512 + Math.ceil(size / 512) * 512
  }
  return files
}

/**
 * A minimal zip reader: the files whose names `keep` accepts, by name, from
 * the central directory (stored or deflated; release archives are far below
 * the sizes that need ZIP64).
 */
export function unzip(bytes, keep = () => true, what = 'sing-box') {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (buf.readUInt32LE(i) === 0x06054B50) {
      eocd = i
      break
    }
  }
  if (eocd < 0)
    throw new Error(`The ${what} download is not a zip file`)
  const files = new Map()
  const count = buf.readUInt16LE(eocd + 10)
  let at = buf.readUInt32LE(eocd + 16)
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(at) !== 0x02014B50)
      throw new Error(`The ${what} download is a damaged zip file`)
    const method = buf.readUInt16LE(at + 10)
    const compressed = buf.readUInt32LE(at + 20)
    const nameLen = buf.readUInt16LE(at + 28)
    const extraLen = buf.readUInt16LE(at + 30)
    const commentLen = buf.readUInt16LE(at + 32)
    const local = buf.readUInt32LE(at + 42)
    const name = buf.toString('utf8', at + 46, at + 46 + nameLen)
    at += 46 + nameLen + extraLen + commentLen
    if (name.endsWith('/') || !keep(name))
      continue
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
    const data = buf.subarray(start, start + compressed)
    if (method === 0)
      files.set(name, new Uint8Array(data))
    else if (method === 8)
      files.set(name, new Uint8Array(zlib.inflateRawSync(data)))
    else
      throw new Error(`The ${what} download uses a zip compression playhound can't read (${method})`)
  }
  return files
}

/** The files of a release archive worth keeping: the program and any library beside it. */
const wanted = name => /(?:^|\/)sing-box(?:\.exe)?$|\.(?:dll|so|dylib)$/i.test(name)

/** The program and its libraries from a release archive (zip or tar.gz), by file name. */
export function extract(assetName, bytes) {
  const all = assetName.endsWith('.zip') ? unzip(bytes, wanted) : untar(new Uint8Array(zlib.gunzipSync(bytes)))
  const out = new Map()
  for (const [name, data] of all) {
    if (wanted(name))
      out.set(path.posix.basename(name), data)
  }
  if (!out.has(BIN_NAME))
    throw new Error('The sing-box download has no program in it')
  return out
}

/**
 * The latest stable sing-box on GitHub with a build for this computer: its
 * version, that build, and the release's page (Settings → Updates).
 */
export async function latest() {
  const pattern = assetPattern()
  if (!pattern)
    throw new Error(`sing-box has no build for this system (${process.platform} ${process.arch})`)
  const fetchFn = internals.fetch ?? (await import('./net.mjs')).netFetch
  const rel = await fetchFn(RELEASES_API, { headers: { Accept: 'application/vnd.github+json' } })
  if (!rel.ok)
    throw new Error(`GitHub answered ${rel.status} when asked for the latest sing-box`)
  const info = await rel.json()
  const asset = (info.assets ?? []).find(a => pattern.test(a.name))
  if (!asset)
    throw new Error(`The latest sing-box (${info.tag_name ?? 'unknown'}) has no build for this system`)
  return { version: String(info.tag_name ?? '').replace(/^v/, ''), asset, url: info.html_url ?? null, fetchFn }
}

/**
 * Download the latest stable sing-box for this computer from GitHub into
 * binDir, checked against the size and SHA-256 GitHub gives. Only ever called when the user asks for it (getting it, or
 * updating it); a running one is stopped and started again on the new one.
 */
export function install() {
  installing ??= (async () => {
    const { asset, fetchFn } = await latest()
    const res = await fetchFn(asset.browser_download_url)
    if (!res.ok)
      throw new Error(`GitHub answered ${res.status} for ${asset.name}`)
    const bytes = new Uint8Array(await res.arrayBuffer())
    if (asset.size && bytes.byteLength !== asset.size)
      throw new Error('The sing-box download came out the wrong size; try again')
    const digest = /^sha256:([\da-f]{64})$/i.exec(asset.digest ?? '')?.[1]
    if (!digest)
      throw new Error('GitHub gives no checksum for this sing-box, so it was not installed')
    if (crypto.createHash('sha256').update(bytes).digest('hex') !== digest.toLowerCase())
      throw new Error('The sing-box download does not match the checksum GitHub gives for it; try again')
    const files = extract(asset.name, bytes)

    // Into a folder beside the old one, then swapped in: never half a program.
    const target = path.dirname(own())
    const temp = `${target}.download`
    fs.rmSync(temp, { recursive: true, force: true })
    fs.mkdirSync(temp, { recursive: true })
    for (const [name, data] of files) {
      fs.writeFileSync(path.join(temp, name), data)
      if (process.platform !== 'win32')
        fs.chmodSync(path.join(temp, name), 0o755)
    }
    const version = await run(path.join(temp, BIN_NAME), ['version']).then(parseVersion).catch(() => {
      throw new Error('The downloaded sing-box would not start on this computer')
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

/** A DoH address as host, port and path. */
function dohParts(address) {
  const u = new URL(address)
  return { host: u.hostname.replace(/^\[|\]$/g, ''), port: u.port ? Number(u.port) : 443, path: u.pathname || '/dns-query' }
}

const isIp = host => net.isIP(host) !== 0

/**
 * sing-box's DNS section and the route settings that go with it, in the form
 * this version reads: 1.12 brought a new form for DNS servers (and asks for
 * a resolver for outbounds' server names), and the old one is gone in 1.14.
 * `dns` is a DoH address, or 'local' for the system's resolver when no DoH
 * resolver can be reached.
 */
export function dnsSection(dns, version) {
  const modern = versionAtLeast(version, 1, 12)
  if (dns === 'local') {
    return modern
      ? { dns: { servers: [{ type: 'local', tag: 'dns-local' }], final: 'dns-local' }, route: { default_domain_resolver: 'dns-local' } }
      : { dns: { servers: [{ tag: 'dns-local', address: 'local' }], final: 'dns-local' }, route: {} }
  }
  const { host, port, path: dohPath } = dohParts(dns)
  const servers = []
  // A resolver known by name needs the system's resolver to find it first.
  const bootstrap = !isIp(host)
  if (modern) {
    if (bootstrap)
      servers.push({ type: 'local', tag: 'dns-bootstrap' })
    servers.push({
      type: 'https',
      tag: 'dns-doh',
      server: host,
      ...(port !== 443 ? { server_port: port } : {}),
      ...(dohPath !== '/dns-query' ? { path: dohPath } : {}),
      ...(bootstrap ? { domain_resolver: 'dns-bootstrap' } : {}),
    })
    return { dns: { servers, final: 'dns-doh', strategy: 'prefer_ipv4' }, route: { default_domain_resolver: 'dns-doh' } }
  }
  if (bootstrap)
    servers.push({ tag: 'dns-bootstrap', address: 'local' })
  servers.push({ tag: 'dns-doh', address: dns, ...(bootstrap ? { address_resolver: 'dns-bootstrap' } : {}) })
  return { dns: { servers, final: 'dns-doh', strategy: 'prefer_ipv4' }, route: {} }
}

/** A WireGuard endpoint (1.11 and later) as the outbound an older sing-box reads. */
export function wireguardOutbound(e) {
  const [peer, ...more] = e.peers ?? []
  const { peers: _peers, address, ...rest } = e
  const out = { ...rest, local_address: address, server: peer?.address, server_port: peer?.port, peer_public_key: peer?.public_key }
  if (peer?.pre_shared_key)
    out.pre_shared_key = peer.pre_shared_key
  if (peer?.reserved)
    out.reserved = peer.reserved
  if (more.length)
    out.peers = e.peers.map(({ address: server, port: server_port, ...p }) => ({ server, server_port, ...p }))
  return out
}

/**
 * The whole config: a mixed port per profile on 127.0.0.1, each routed to its
 * profile's outbound (tagged with the profile's id), plus a direct outbound,
 * DNS as dnsSection() says, warnings only. No TUN, nothing that touches the
 * system's own networking.
 */
export function buildConfig({ profiles, ports, version = null, dns = DOH_CANDIDATES[0] }) {
  const endpointsOk = versionAtLeast(version, 1, 11)
  const outbounds = []
  const endpoints = []
  for (const p of profiles) {
    const o = { ...p.outbound, tag: p.id }
    const endpoint = o.type === 'wireguard' && Array.isArray(o.peers)
    if (endpoint && endpointsOk)
      endpoints.push(o)
    else if (endpoint)
      outbounds.push(wireguardOutbound(o))
    else
      outbounds.push(o)
  }
  outbounds.push({ type: 'direct', tag: 'direct' })
  const { dns: dnsConfig, route: routeExtra } = dnsSection(dns, version)
  const config = {
    log: { level: 'warn', timestamp: false },
    dns: dnsConfig,
    inbounds: profiles.map(p => ({ type: 'mixed', tag: inboundTag(p.id), listen: '127.0.0.1', listen_port: ports[p.id] })),
    outbounds,
    route: {
      rules: profiles.map(p => ({ inbound: [inboundTag(p.id)], outbound: p.id })),
      final: 'direct',
      ...routeExtra,
    },
  }
  if (endpoints.length)
    config.endpoints = endpoints
  return config
}

/**
 * The DoH resolver to use: the first of `candidates` whose port 443 answers
 * on this network, else 'local' (the system's resolver), so a network that
 * blocks them all still gets somewhere.
 */
export async function chooseDns(candidates = DOH_CANDIDATES, ms = 1500) {
  const answers = await Promise.all(candidates.map((c) => {
    const { host, port } = dohParts(c)
    return internals.reachable(host, port, ms)
  }))
  const i = answers.indexOf(true)
  return i >= 0 ? candidates[i] : 'local'
}

// ─── Running it ───────────────────────────────────────────────────────────────

/** A free port on 127.0.0.1: `preferred` if it is free, else one the system picks. */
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

/** Remove config folders an earlier run left behind (it quit or crashed), once untouched for a day. */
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

/** Wait until something listens on 127.0.0.1:`port`, or the process has gone, or `ms` has passed. */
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

/** Stop sing-box, if it runs, and remove its config. Resolves once the process has gone. */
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

/** Profiles as given, checked: each an id and an outbound with a type, ids unique. */
function checkProfiles(list) {
  const seen = new Set()
  return (Array.isArray(list) ? list : []).map((p, i) => {
    if (!p || typeof p.id !== 'string' || !p.id)
      throw new Error(`Profile ${i + 1} has no id`)
    if (seen.has(p.id))
      throw new Error(`Two profiles have the id ${p.id}`)
    seen.add(p.id)
    if (!p.outbound || typeof p.outbound.type !== 'string')
      throw new Error(`Profile ${p.id} has no outbound`)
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
    throw codeError('These proxies need sing-box, which is not installed', 'needs-singbox')
  const version = await versionOf(bin)
  const dns = options.dns?.[0] ?? await chooseDns()
  if (!swept) {
    swept = true
    sweepLeftBehind()
  }
  tidyOnExit()

  // Checked before the running one is stopped: a profile sing-box refuses leaves the others running.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'playhound-singbox-'))
  const configPath = path.join(dir, 'config.json')
  const write = ports => fs.writeFileSync(configPath, JSON.stringify(buildConfig({ profiles, ports, version, dns }), null, 2), { mode: 0o600 })
  try {
    const provisional = {}
    for (const p of profiles)
      provisional[p.id] = await freePort()
    write(provisional)
    await run(bin, ['check', '-c', configPath, '-D', dir], 20_000).catch((err) => {
      // An old sing-box without `check` just carries on to running it.
      if (!/unknown command/i.test(err.message))
        throw codeError(`sing-box refused the profiles: ${readable(err.message, dir)}`, 'singbox-config')
    })
  }
  catch (err) {
    fs.rmSync(dir, { recursive: true, force: true })
    lastError = err.message
    throw err
  }

  // Each profile keeps its port where it can, so what the caller holds stays right.
  const before = current?.ports ?? {}
  await stop()
  const ports = {}
  for (const p of profiles)
    ports[p.id] = await freePort(before[p.id])
  write(ports)

  let stderr = ''
  const child = internals.spawn(bin, ['run', '-c', configPath, '-D', dir, '--disable-color'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  const keep = (chunk) => {
    stderr = (stderr + chunk).slice(-4000)
  }
  child.stdout?.on('data', keep)
  child.stderr?.on('data', keep)
  child.once('error', (err) => {
    keep(`ERROR sing-box would not start (${err.code ?? 'error'})\n`)
  })
  // 'close' comes once its output has all been read too ('exit' can come before), so the reason is there.
  let closed = false
  const gone = new Promise((resolve) => {
    child.once('close', (code) => {
      closed = true
      resolve()
      if (proc !== child)
        return
      // Stopped by itself: say why, and let the next apply() start it again.
      proc = null
      lastError = readable(stderr, dir) || `sing-box stopped (exit code ${code})`
      if (current?.dir)
        fs.rm(current.dir, { recursive: true, force: true }, () => {})
      current = null
    })
  })
  proc = child
  current = { signature, profiles, options, ports, dir }

  for (const id of Object.keys(ports)) {
    if (!await listening(ports[id], child, START_MS)) {
      // It died: wait (briefly) for the last of what it said.
      if (!closed && (child.exitCode !== null || child.signalCode))
        await Promise.race([gone, new Promise(resolve => setTimeout(resolve, 1000))])
      const why = readable(stderr, dir) || 'it did not open its ports in time'
      await stop()
      lastError = `sing-box did not start: ${why}`
      throw codeError(lastError, 'singbox-start')
    }
  }
  lastError = null
  return urls(ports)
}

/**
 * Run these profiles, all at once: `[{ id, outbound }]` → `{ [id]:
 * 'http://127.0.0.1:<port>' }`, an HTTP (and SOCKS) proxy address per
 * profile. Restarts sing-box only when the profiles changed; an empty list
 * stops it. `options.dns`: DoH addresses to use instead of the first public
 * one that answers (the first is used). Calls run one after another.
 * Rejects with err.code 'needs-singbox' when there is no sing-box,
 * 'singbox-config' when sing-box refuses a profile, 'singbox-start' when it
 * would not start.
 */
export function apply(profiles, options = {}) {
  const next = applying.then(() => doApply(profiles, options))
  applying = next.catch(() => {})
  return next
}

/**
 * Whether there is a sing-box, which version, where, whether it runs and on
 * which ports, and what went wrong last. `supported` is false where sing-box
 * has no build, and `error` then says so.
 */
export async function status() {
  const supported = !!assetPattern()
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
    error: supported || bin ? lastError : `sing-box has no build for this system (${process.platform} ${process.arch})`,
  }
}
