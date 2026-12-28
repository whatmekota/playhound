/**
 * yt-dlp, for the hosts playhound has no resolver of its own for.
 *
 * playhound keeps its own copy in `binDir` (the desktop app's data folder, or
 * ~/.playhound/bin from source), fetched from yt-dlp's official GitHub
 * releases only when the user agrees to it, and updated now and then. One
 * already on PATH is used if there is no copy of our own.
 */

import { Buffer } from 'node:buffer'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { netFetch, proxyInfo } from './net.mjs'

const RELEASE = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/'
const RELEASES_API = 'https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest'
const ASSET = { win32: 'yt-dlp.exe', darwin: 'yt-dlp_macos', linux: 'yt-dlp' }[process.platform] ?? 'yt-dlp'
const UPDATE_EVERY_MS = 7 * 24 * 60 * 60 * 1000

let binDir = path.join(os.homedir(), '.playhound', 'bin')
let installing = null

export function setBinDir(dir) {
  binDir = dir
}

const own = () => path.join(binDir, process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp')

/**
 * Run yt-dlp. `proxy`: undefined for the general way (it reads HTTP(S)_PROXY
 * by itself; a proxy set in the app is passed), '' for straight there (none,
 * the environment's included), or a proxy address: one of the routes.
 */
function run(bin, args, timeout = 60_000, proxy = undefined) {
  const { configured } = proxyInfo()
  if (proxy !== undefined)
    args = ['--proxy', proxy, ...args]
  else if (configured)
    args = ['--proxy', configured, ...args]
  // Its messages in UTF-8, not Windows' code page (which turned a ’ into �).
  args = ['--encoding', 'utf-8', ...args]
  return new Promise((resolve, reject) => {
    execFile(bin, args, { maxBuffer: 64 * 1024 * 1024, timeout, windowsHide: true }, (err, stdout, stderr) => {
      if (err)
        reject(new Error((stderr || err.message).trim().split('\n').pop()))
      else
        resolve(stdout)
    })
  })
}

/** The yt-dlp to use: our own copy, else one on PATH, else null. */
async function locate() {
  if (fs.existsSync(own()))
    return own()
  try {
    await run('yt-dlp', ['--version'], 10_000)
    return 'yt-dlp'
  }
  catch {
    return null
  }
}

export async function status() {
  const bin = await locate()
  if (!bin)
    return { installed: false, installing: !!installing }
  let version = null
  try {
    version = (await run(bin, ['--version'], 15_000)).trim()
  }
  catch {}
  return { installed: true, installing: false, version, own: bin === own() }
}

/** The latest yt-dlp release on GitHub: its version (a date, as `yt-dlp --version` says it) and its page. */
export async function latest() {
  const res = await netFetch(RELEASES_API, { headers: { Accept: 'application/vnd.github+json' } })
  if (!res.ok)
    throw new Error(`GitHub answered ${res.status} when asked for the latest yt-dlp`)
  const info = await res.json()
  return { version: String(info.tag_name ?? '').replace(/^v/, ''), url: info.html_url ?? null }
}

/** Download the official release into binDir (getting it, or updating it). */
export function install() {
  installing ??= (async () => {
    fs.mkdirSync(binDir, { recursive: true })
    const res = await netFetch(RELEASE + ASSET)
    if (!res.ok)
      throw new Error(`GitHub answered ${res.status} for ${ASSET}`)
    const tmp = `${own()}.download`
    fs.writeFileSync(tmp, Buffer.from(await res.arrayBuffer()))
    if (process.platform !== 'win32')
      fs.chmodSync(tmp, 0o755)
    fs.renameSync(tmp, own())
  })().finally(() => {
    installing = null
  })
  return installing
}

let updateChecked = false

/** Update our own copy in the background, at most once a week. */
function maybeUpdate() {
  if (updateChecked || !fs.existsSync(own()))
    return
  updateChecked = true
  if (Date.now() - fs.statSync(own()).mtimeMs < UPDATE_EVERY_MS)
    return
  run(own(), ['-U'], 120_000).then(() => fs.utimesSync(own(), new Date(), new Date())).catch(() => {})
}

/** A format <video> can play straight from its URL: one file with sound and picture. */
const progressive = f => /^https?$/.test(f.protocol) && f.vcodec !== 'none' && f.acodec !== 'none' && f.url
const hls = f => /m3u8/.test(f.protocol ?? '') && f.vcodec !== 'none' && f.url

/** One source per height, best first. */
function pick(list, kind) {
  return list
    .sort((a, b) => (b.height ?? 0) - (a.height ?? 0) || (b.tbr ?? 0) - (a.tbr ?? 0))
    .filter((f, i, all) => all.findIndex(g => (g.height ?? 0) === (f.height ?? 0)) === i)
    .map(f => ({
      label: f.height ? `${f.height}p` : (/[a-z]/i.test(f.format_note ?? '') ? f.format_note : 'Video'),
      height: f.height ?? 0,
      // The site's own figure only: filesize_approx is yt-dlp's guess from the bitrate.
      size: f.filesize ?? null,
      kind,
      target: { type: kind === 'hls' ? 'hls' : 'http', url: f.url, headers: f.http_headers ?? {}, name: `x.${f.ext ?? 'mp4'}` },
    }))
}

/**
 * What the app can play of yt-dlp's formats: single files with sound and
 * picture, else HLS (Pornhub, mostly), which the app plays with hls.js. HLS
 * whose every variant is picture only (YouTube) plays from the master
 * playlist they came from, which carries the sound too: one source, its
 * quality picked by hls.js as it plays.
 */
export function sourcesFrom(formats) {
  const files = pick(formats.filter(progressive), 'file')
  if (files.length)
    return files
  const streams = formats.filter(hls)
  const withSound = pick(streams.filter(f => f.acodec !== 'none'), 'hls')
  const master = streams.find(f => f.manifest_url)
  if (withSound.length || !master)
    return withSound
  const top = Math.max(0, ...streams.map(f => f.height ?? 0))
  return [{
    label: top ? `Auto, up to ${top}p` : 'Auto',
    height: top,
    size: null,
    kind: 'hls',
    target: { type: 'hls', url: master.manifest_url, headers: master.http_headers ?? {}, name: 'x.mp4' },
  }]
}

/**
 * Ask yt-dlp about a page. Returns { title, sources: [{ label, height, kind,
 * target }] }, best first, or throws with yt-dlp's own complaint. `proxy`
 * as for run(): one of the routes, or the general way when absent.
 */
export async function extract(url, { proxy } = {}) {
  const bin = await locate()
  if (!bin) {
    const err = new Error('This site needs yt-dlp')
    err.code = 'needs-ytdlp'
    throw err
  }
  maybeUpdate()
  const info = JSON.parse(await run(bin, ['-J', '--no-playlist', '--no-warnings', url], 60_000, proxy))
  const entry = info._type === 'playlist' ? info.entries?.find(Boolean) : info
  if (!entry)
    throw new Error('yt-dlp found nothing to play there')
  const sources = sourcesFrom(entry.formats ?? [entry])
  if (!sources.length)
    throw new Error('yt-dlp found no format a browser can play')
  return { title: entry.title ?? null, sources }
}
