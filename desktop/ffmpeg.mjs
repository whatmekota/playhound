/**
 * ffmpeg, to convert videos this app can't play (WMV, AVI with Xvid,
 * MPEG-2, HEVC the graphics card can't decode) to H.264 MP4, which plays
 * everywhere.
 *
 * Like yt-dlp (server/ytdlp.mjs): playhound keeps its own copy in `binDir`,
 * fetched from an official build only when the user agrees to it, and uses
 * one already installed when there is no copy of its own. Main process
 * only: the page asks through IPC (desktop/main.mjs), for files in its
 * library folders, one at a time.
 *
 * A conversion writes "<name>.playhound-converting.tmp" beside the video.
 * finish() then moves the original to the bin and gives the new file the
 * original's name with .mp4, so its scripts still pair with it.
 *
 * No Electron import here: the tests load this as is.
 */

import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { netFetch } from '../server/net.mjs'

const BTBN = 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/'
const RIEDL = 'https://ffmpeg.martin-riedl.de/redirect/latest/macos/'

/**
 * The official build to fetch for this machine, and about how many MB it
 * is: BtbN's (the ones ffmpeg.org links) for Windows and Linux, Martin
 * Riedl's signed ones for macOS. Null where there is none.
 */
export function buildFor(platform = process.platform, arch = process.arch) {
  if (platform === 'win32') {
    return arch === 'arm64'
      ? { url: `${BTBN}ffmpeg-master-latest-winarm64-gpl-shared.zip`, mb: 65 }
      : { url: `${BTBN}ffmpeg-master-latest-win64-gpl-shared.zip`, mb: 90 }
  }
  if (platform === 'darwin')
    return arch === 'arm64' ? { url: `${RIEDL}arm64/release/ffmpeg.zip`, mb: 28 } : { url: `${RIEDL}amd64/release/ffmpeg.zip`, mb: 34 }
  if (platform === 'linux' && arch === 'x64')
    return { url: `${BTBN}ffmpeg-master-latest-linux64-gpl.tar.xz`, mb: 65 }
  if (platform === 'linux' && arch === 'arm64')
    return { url: `${BTBN}ffmpeg-master-latest-linuxarm64-gpl.tar.xz`, mb: 55 }
  return null
}

let binDir = path.join(os.homedir(), '.playhound', 'bin')
let installing = null
/** The look for ffmpeg (lookUp), a promise; undefined: look again. */
let found

export function setBinDir(dir) {
  binDir = dir
  found = undefined
}

const EXE = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
const ownDir = () => path.join(binDir, 'ffmpeg')
const own = () => path.join(ownDir(), EXE)

function exec(bin, args, timeout = 15_000) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => (err ? reject(err) : resolve(String(stdout))))
  })
}

/** Its version and whether it can make H.264 (some systems' ffmpeg has no x264); null when it does not run. */
async function check(bin) {
  try {
    const [v, enc] = await Promise.all([exec(bin, ['-hide_banner', '-version']), exec(bin, ['-hide_banner', '-encoders'])])
    return { bin, version: /ffmpeg version (\S+)/.exec(v)?.[1] ?? '?', x264: /\blibx264\b/.test(enc) }
  }
  catch {
    return null
  }
}

/**
 * Our own copy, else one installed (PATH, or Homebrew's, which a Mac app's
 * PATH leaves out): `convert`, the first that makes H.264, and `remux`, the
 * first that runs at all, which is enough to repackage a stream. Looked up
 * once and shared, so callers at the same moment all wait for the one look.
 */
function lookUp() {
  found ??= (async () => {
    const candidates = [own(), 'ffmpeg']
    if (process.platform === 'darwin')
      candidates.push('/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg')
    let remux = null
    for (const bin of candidates) {
      if (path.isAbsolute(bin) && !fs.existsSync(bin))
        continue
      const f = await check(bin)
      remux ??= f
      if (f?.x264)
        return { convert: f, remux }
    }
    return { convert: null, remux }
  })()
  return found
}

/** The ffmpeg for converting, with its version; null when none. */
async function locate() {
  return (await lookUp()).convert
}

/** The ffmpeg to run for the proxy's stream saving (nothing is encoded, so any will do); null when none. */
export async function binPath() {
  return (await lookUp()).remux?.bin ?? null
}

export async function status() {
  const f = await locate()
  const build = buildFor()
  return {
    installed: !!f,
    installing: !!installing,
    version: f?.version ?? null,
    own: f?.bin === own(),
    /** Whether there is a build to fetch, and about how big (MB). */
    canFetch: !!build,
    mb: build?.mb ?? null,
  }
}

/** The first file called `name` under `dir`, a few folders deep at most. */
function findFile(dir, name, depth = 4) {
  let entries = []
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  }
  catch {
    return null
  }
  const hit = entries.find(e => e.isFile() && e.name === name)
  if (hit)
    return path.join(dir, hit.name)
  if (depth <= 0)
    return null
  for (const e of entries) {
    if (e.isDirectory()) {
      const deeper = findFile(path.join(dir, e.name), name, depth - 1)
      if (deeper)
        return deeper
    }
  }
  return null
}

function unpack(archive, dir) {
  // Windows' own tar (bsdtar) reads zip; Git's GNU tar, often first on PATH, takes "C:" for a host.
  // macOS's tar is bsdtar too; Linux gets a .tar.xz.
  const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar'
  return exec(tar, [archive.endsWith('.tar.xz') ? '-xJf' : '-xf', archive, '-C', dir], 300_000)
    .catch((err) => {
      throw new Error(`Could not unpack ffmpeg: ${err.message}`)
    })
}

/** Download the official build into binDir: ffmpeg, and the libraries beside it in the Windows build. */
export function install() {
  installing ??= (async () => {
    const build = buildFor()
    if (!build)
      throw new Error('There is no ffmpeg build to fetch for this system. Install ffmpeg, and playhound will use it.')
    fs.mkdirSync(binDir, { recursive: true })
    const archive = path.join(binDir, build.url.endsWith('.tar.xz') ? 'ffmpeg-download.tar.xz' : 'ffmpeg-download.zip')
    const scratch = path.join(binDir, 'ffmpeg-unpack')
    try {
      const res = await netFetch(build.url)
      if (!res.ok || !res.body)
        throw new Error(`The download answered ${res.status}`)
      await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(archive))
      fs.rmSync(scratch, { recursive: true, force: true })
      fs.mkdirSync(scratch, { recursive: true })
      await unpack(archive, scratch)
      const exe = findFile(scratch, EXE)
      if (!exe)
        throw new Error('The download had no ffmpeg in it')
      const from = path.dirname(exe)
      fs.rmSync(ownDir(), { recursive: true, force: true })
      fs.mkdirSync(ownDir(), { recursive: true })
      for (const name of fs.readdirSync(from)) {
        if (name === EXE || /\.(?:dll|dylib|so(?:\.\d+)*)$/i.test(name))
          fs.renameSync(path.join(from, name), path.join(ownDir(), name))
      }
      if (process.platform !== 'win32')
        fs.chmodSync(own(), 0o755)
    }
    finally {
      fs.rmSync(scratch, { recursive: true, force: true })
      fs.rmSync(archive, { force: true })
      found = undefined
    }
    if (!await check(own()))
      throw new Error('The ffmpeg that came down does not run here')
  })().finally(() => {
    installing = null
  })
  return installing
}

// ── Converting ────────────────────────────────────────────────────────────────

/** The longest side a converted video keeps: past 4096, H.264 plays badly in Chromium, or not at all. */
export const MAX_SIDE = 4096

/** ffmpeg's arguments to make an H.264 MP4 of `src` at `out`. */
export function convertArgs(src, out) {
  return [
    '-hide_banner',
    '-nostdin',
    '-y',
    '-i',
    src,
    // The picture (not a cover image) and the first sound track, if there is one.
    '-map',
    '0:V:0',
    '-map',
    '0:a:0?',
    '-c:v',
    'libx264',
    '-preset',
    'fast',
    '-crf',
    '18',
    // 8-bit 4:2:0, which every H.264 decoder takes (10-bit HEVC would make 10-bit H.264).
    '-pix_fmt',
    'yuv420p',
    // The longer side at most MAX_SIDE, both even (4:2:0 needs it). Spelt out
    // rather than with force_divisible_by, which an ffmpeg before 4.3 lacks.
    '-vf',
    `scale=w='if(gte(iw,ih),trunc(min(iw,${MAX_SIDE})/2)*2,-2)':h='if(gte(iw,ih),-2,trunc(min(ih,${MAX_SIDE})/2)*2)'`,
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-movflags',
    '+faststart',
    '-progress',
    'pipe:1',
    '-nostats',
    '-f',
    'mp4',
    out,
  ]
}

/** The input's length in seconds, from ffmpeg's log ("Duration: 00:12:34.56"); null when it did not say. */
export function durationIn(log) {
  const m = /Duration: (\d+):(\d\d):(\d\d(?:\.\d+)?)/.exec(log)
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : null
}

/**
 * How far the output is, in seconds, from one line of `-progress`: out_time_us
 * (ffmpeg 4.3 on), out_time_ms (microseconds too, despite its name, in older
 * ones) or out_time ("00:01:02.500000"). Null for any other line.
 */
export function progressTime(key, value) {
  if ((key === 'out_time_us' || key === 'out_time_ms') && /^\d+$/.test(value ?? ''))
    return Number(value) / 1e6
  const m = key === 'out_time' && /^(\d+):(\d\d):(\d\d(?:\.\d+)?)$/.exec(value ?? '')
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : null
}

/** Where a conversion of `src` writes, and the name it ends up with. */
export function outNames(src) {
  const dir = path.dirname(src)
  const base = path.basename(src).replace(/\.[^.]+$/, '') || 'video'
  return { dir, base, final: path.join(dir, `${base}.mp4`), tmp: path.join(dir, `${base}.playhound-converting.tmp`) }
}

function samePath(a, b) {
  const x = path.resolve(a)
  const y = path.resolve(b)
  return process.platform === 'linux' ? x === y : x.toLowerCase() === y.toLowerCase()
}

/** "<base> (H.264).mp4", or with a number after it, whichever is free in `dir`. */
export function freeName(dir, base, exists = p => fs.existsSync(p)) {
  for (let i = 1; ; i++) {
    const p = path.join(dir, i === 1 ? `${base} (H.264).mp4` : `${base} (H.264) ${i}.mp4`)
    if (!exists(p))
      return p
  }
}

/** What ffmpeg said last that says anything: not its closing "Conversion failed!". */
export function lastWords(log) {
  const lines = String(log).split(/\r?\n/).map(l => l.trim()).filter(l => l && !/^Conversion failed!?$/i.test(l))
  return lines.pop() ?? ''
}

function coded(code, message) {
  const err = new Error(message)
  err.code = code
  return err
}

/** The conversion running: { src, tmp, child, cancelled }. */
let job = null
/** Originals whose conversion finished and waits for finish() or discard(). */
const converted = new Set()

/**
 * Convert `src` to H.264, into its temporary file beside it.
 * `onProgress(fraction, speed)` as it goes: 0–1 (null when the length is
 * not known) and how many times real time. Throws with ffmpeg's complaint,
 * or with code 'cancelled', 'busy', 'needs-ffmpeg' or 'taken'.
 */
export async function convert(src, onProgress = () => {}) {
  if (job)
    throw coded('busy', 'Another video is converting')
  const f = await locate()
  if (!f)
    throw coded('needs-ffmpeg', 'Converting needs ffmpeg')
  const { final, tmp } = outNames(src)
  if (!samePath(final, src) && fs.existsSync(final))
    throw coded('taken', `“${path.basename(final)}” is already in that folder`)
  const me = { src, tmp, child: null, cancelled: false }
  job = me
  converted.delete(src)
  try {
    await new Promise((resolve, reject) => {
      const child = spawn(f.bin, convertArgs(src, tmp), { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
      me.child = child
      // Below normal, so the PC stays usable while it works.
      try {
        os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL)
      }
      catch {}
      let head = ''
      let tail = ''
      let duration = null
      let reached = 0
      let frames = 0
      let speed = null
      let pending = ''
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (s) => {
        if (duration === null && head.length < 64_000) {
          head += s
          duration = durationIn(head)
        }
        tail = (tail + s).slice(-4000)
      })
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (s) => {
        const lines = (pending + s).split('\n')
        pending = lines.pop() ?? ''
        for (const line of lines) {
          const [k, v] = line.trim().split('=')
          const at = progressTime(k, v)
          if (at !== null)
            reached = Math.max(reached, at)
          else if (k === 'frame')
            frames = Number.parseInt(v) || frames
          else if (k === 'speed')
            speed = Number.parseFloat(v) || null
          else if (k === 'progress')
            onProgress(duration ? Math.min(1, reached / duration) : null, speed)
        }
      })
      child.on('error', reject)
      child.on('close', (code) => {
        if (me.cancelled)
          reject(coded('cancelled', 'Stopped'))
        else if (code !== 0)
          reject(new Error(lastWords(tail) || `ffmpeg stopped (${code})`))
        // A damaged file can give nothing at all, or end early, without ffmpeg
        // saying so. (Its time is too coarse to judge a clip of a few seconds.)
        else if (!frames)
          reject(new Error('ffmpeg could not read any of the video: the file may be damaged'))
        else if (duration && duration >= 10 && reached < duration * 0.95)
          reject(new Error(`ffmpeg stopped at ${Math.round(reached)} of ${Math.round(duration)} seconds: the file may be damaged there`))
        else
          resolve()
      })
    })
    converted.add(src)
  }
  catch (err) {
    fs.rmSync(tmp, { force: true })
    throw err
  }
  finally {
    job = null
  }
}

/** Stop the conversion running, if any; its convert() throws 'cancelled'. */
export function cancel() {
  if (!job)
    return
  job.cancelled = true
  job.child?.kill()
}

/** Throw away a finished conversion of `src` that won't be used. */
export function discard(src) {
  if (!converted.delete(src))
    return
  fs.rmSync(outNames(src).tmp, { force: true })
}

const sleep = ms => new Promise(r => setTimeout(r, ms))

/**
 * Put the converted file in the original's place: the original into the
 * bin (`trash`), the new one under its name with .mp4. When the bin won't
 * take it (still in use, say), the original stays, and the new one is
 * "<name> (H.264).mp4" beside it. Resolves { name, keptOriginal, error }.
 */
export async function finish(src, trash, retryMs = 400) {
  if (!converted.has(src))
    throw new Error('That video was not converted')
  const { dir, base, final, tmp } = outNames(src)
  if (!fs.existsSync(tmp)) {
    converted.delete(src)
    throw new Error('The converted file is gone')
  }
  let trashed = false
  let error = ''
  // A player that just let go of the file can hold it a moment longer.
  for (let i = 0; i < 4 && !trashed; i++) {
    try {
      await trash(src)
      trashed = true
    }
    catch (err) {
      error = err?.message ?? String(err)
      if (!fs.existsSync(src))
        break
      await sleep(retryMs)
    }
  }
  converted.delete(src)
  // Gone anyway (someone else moved it): its place is free.
  trashed ||= !fs.existsSync(src)
  const to = trashed && (samePath(final, src) || !fs.existsSync(final)) ? final : freeName(dir, base)
  fs.renameSync(tmp, to)
  return { name: path.basename(to), keptOriginal: !trashed, error: trashed ? '' : error }
}
