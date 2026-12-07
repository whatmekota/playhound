/**
 * Packages an HLS source into one MP4 file, for the app to download.
 *
 * The player streams HLS as it is, but its TS segments saved end to end are not
 * something a <video> can play, so ffmpeg repackages them (nothing is
 * re-encoded) into a temporary MP4. It reads the playlist through this proxy
 * (media.mjs), which adds the host's headers and follows the proxy setting, so
 * none of that goes on ffmpeg's command line. The ffmpeg is the app's own
 * (desktop/ffmpeg.mjs): the copy it fetched for converting, else an installed
 * one. Nothing is fetched here.
 *
 * Each job gets a folder of its own in the temp folder (playhound-save-…,
 * private to the user where the system has such a thing), removed with it.
 */

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { binPath } from '../desktop/ffmpeg.mjs'

/** A job nobody has asked about for this long is dropped: the app went away. */
const IDLE_MS = 5 * 60_000
/** A folder an earlier run left behind is removed once nothing in it has changed for this long. */
const LEFT_BEHIND_MS = 24 * 60 * 60_000

/**
 * When saving gives up: the file has not grown for `stallMs` (the host
 * stopped sending), or it has passed `maxBytes` (a stream that never ends,
 * such as a live one, would otherwise fill the disk). Tests make them small.
 */
export const limits = { stallMs: 3 * 60_000, maxBytes: 30 * 1024 ** 3 }

/** How long ffmpeg waits on one read from the proxy before giving up on it, in microseconds. */
const READ_TIMEOUT_US = '30000000'

const NAME = /^playhound-save-[\w-]+$/
const jobs = new Map()

export async function hasFfmpeg() {
  return !!(await binPath())
}

const remove = dir => fs.rm(dir, { recursive: true, force: true }, () => {})

/** When anything in `dir` last changed: the folder itself, or the file ffmpeg is writing. */
function lastChange(dir) {
  let latest = fs.statSync(dir).mtimeMs
  for (const name of fs.readdirSync(dir)) {
    try {
      latest = Math.max(latest, fs.statSync(path.join(dir, name)).mtimeMs)
    }
    catch {}
  }
  return latest
}

/**
 * Remove what an earlier run left in the temp folder: it quit or crashed
 * mid-save. Only once it has sat untouched for a day, so a save another copy
 * of the proxy is making right now (`pnpm dev:proxy` beside the app) stays.
 */
export function sweepSaved(dir = os.tmpdir(), now = Date.now()) {
  try {
    for (const name of fs.readdirSync(dir)) {
      if (!NAME.test(name))
        continue
      const folder = path.join(dir, name)
      try {
        if (fs.statSync(folder).isDirectory() && now - lastChange(folder) > LEFT_BEHIND_MS)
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
    for (const job of jobs.values()) {
      job.proc.kill()
      // Windows may still see the file as open here; the next start's sweep has it then.
      try {
        fs.rmSync(job.dir, { recursive: true, force: true })
      }
      catch {}
    }
  })
}

/** Stop a job, or forget a finished one; its folder goes either way. */
export function dropSave(key) {
  const job = jobs.get(key)
  if (!job)
    return
  jobs.delete(key)
  clearTimeout(job.idle)
  // A running ffmpeg still holds the file: it is removed once that has exited.
  if (job.state === 'working')
    job.proc.kill()
  else
    remove(job.dir)
}

/**
 * ffmpeg's surroundings. Proxy settings from the environment go: the input
 * is this proxy, which no outgoing proxy can reach. In their place, an
 * http_proxy where nothing listens, for every address but this proxy's: a
 * playlist line ffmpeg reads differently from media.mjs (and so was not
 * rewritten) then goes nowhere, rather than straight to the host, around
 * the proxy the user set.
 */
function ffmpegEnv() {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(?:(?:https?|all)_proxy|no_proxy)$/i.test(k)))
  return { ...env, http_proxy: 'http://127.0.0.1:9', no_proxy: '127.0.0.1' }
}

/** ffmpeg's arguments: the playlist from `input`, repackaged into an MP4 at `file`. */
export function saveArgs(input, file) {
  return [
    '-hide_banner',
    '-nostdin',
    '-loglevel',
    'error',
    '-nostats',
    '-progress',
    'pipe:1',
    '-rw_timeout',
    READ_TIMEOUT_US,
    // The playlist comes from the video host: read it as HLS only, and let it
    // open nothing but the proxy's own kind of address.
    '-protocol_whitelist',
    'http,tcp,crypto,data',
    '-f',
    'hls',
    '-i',
    input,
    '-c',
    'copy',
    // No +faststart: it rewrites the whole file at the end without a word of
    // progress, which would look like a stall, and a file on disk plays without it.
    '-f',
    'mp4',
    '-y',
    file,
  ]
}

function start(bin, key, input) {
  tidyOnExit()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'playhound-save-'))
  const file = path.join(dir, 'video.mp4')
  const proc = spawn(bin, saveArgs(input, file), { env: ffmpegEnv(), windowsHide: true })
  const job = { dir, file, proc, state: 'working', bytes: 0, error: null, idle: null }
  let errors = ''
  let stopped = null
  let grewAt = Date.now()
  const stop = (why) => {
    stopped ??= why
    proc.kill()
  }
  proc.stdout.on('data', (chunk) => {
    const size = [...String(chunk).matchAll(/^total_size=(\d+)/gm)].at(-1)
    if (size && Number(size[1]) > job.bytes) {
      job.bytes = Number(size[1])
      grewAt = Date.now()
    }
    if (job.bytes > limits.maxBytes)
      stop(`Saving stopped at ${Math.round(limits.maxBytes / 1024 ** 3)} GB: this stream doesn't seem to end (a live stream?)`)
  })
  proc.stderr.on('data', (chunk) => {
    errors = (errors + chunk).slice(-4000)
  })
  const watch = setInterval(() => {
    if (Date.now() - grewAt > limits.stallMs)
      stop(`The host stopped sending the stream (nothing new for ${Math.max(1, Math.round(limits.stallMs / 60_000))} min)`)
  }, Math.min(10_000, limits.stallMs / 2))
  watch.unref?.()
  const end = (ok, why) => {
    clearInterval(watch)
    // Dropped meanwhile: clear up after it.
    if (jobs.get(key) !== job)
      return remove(dir)
    if (job.state !== 'working')
      return
    job.state = ok ? 'ready' : 'error'
    if (!ok) {
      // Shown in the app and pasted into bug reports: no temp path (it holds the user's name), no stream key.
      job.error = (why || errors.trim().split(/\r?\n/).pop() || 'ffmpeg failed')
        .replaceAll(file, 'the temporary file')
        .replaceAll(dir, 'the temporary folder')
        .replaceAll(os.tmpdir(), 'the temp folder')
        .replaceAll(input, 'the stream')
        .replace(/\/media\/[\w-]+/g, '/media/…')
      remove(dir)
    }
  }
  // Its message names the program's path, which can hold the user's name.
  proc.on('error', err => end(false, `ffmpeg would not start (${err.code ?? 'error'})`))
  proc.on('close', code => end(code === 0 && !stopped, stopped))
  jobs.set(key, job)
  return job
}

/** Start packaging if it has not started, and say how it is going. */
export async function saveStatus(key, input) {
  let job = jobs.get(key)
  if (!job) {
    const bin = await binPath()
    // Looked at again after that wait and started without one, so two questions at once start one ffmpeg.
    job = jobs.get(key)
    if (!job && !bin)
      return { state: 'error', bytes: 0, error: 'Saving a stream in pieces needs ffmpeg, and this PC has none' }
    try {
      job ??= start(bin, key, input)
    }
    catch {
      return { state: 'error', bytes: 0, error: 'Could not make a temporary file to put the stream together in' }
    }
  }
  clearTimeout(job.idle)
  job.idle = setTimeout(dropSave, IDLE_MS, key)
  job.idle.unref?.()
  const status = { state: job.state, bytes: job.bytes, error: job.error }
  // A failure is told once; asking again tries again.
  if (job.state === 'error')
    dropSave(key)
  return status
}

/** Send the finished file, then remove it. False when there is none. */
export function sendSaved(key, res, headers) {
  const job = jobs.get(key)
  if (job?.state !== 'ready')
    return false
  clearTimeout(job.idle)
  let size
  try {
    size = fs.statSync(job.file).size
  }
  catch {
    // Gone meanwhile (a temp cleaner, say): there is nothing to send or keep.
    dropSave(key)
    return false
  }
  const stream = fs.createReadStream(job.file)
  // Before anything else, so a file that cannot be read ends this answer, not the app.
  stream.on('error', () => res.destroy())
  // Once the file is closed: Windows will not remove an open one.
  stream.on('close', () => dropSave(key))
  res.on('close', () => stream.destroy())
  res.writeHead(200, { ...headers, 'Content-Type': 'video/mp4', 'Content-Length': size })
  stream.pipe(res)
  return true
}
