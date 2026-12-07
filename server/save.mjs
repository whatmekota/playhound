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
 */

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { binPath } from '../desktop/ffmpeg.mjs'

/** A job nobody has asked about for this long is dropped: the app went away. */
const IDLE_MS = 5 * 60_000
const jobs = new Map()

export async function hasFfmpeg() {
  return !!(await binPath())
}

const remove = file => fs.rm(file, { force: true }, () => {})

/** Remove videos an earlier run left in the temp folder: it quit or crashed mid-save. */
export function sweepSaved(dir = os.tmpdir()) {
  try {
    for (const name of fs.readdirSync(dir)) {
      if (!/^playhound-save-[\w-]+\.mp4$/.test(name))
        continue
      // One still open (another copy of the app is saving it) stays.
      try {
        fs.rmSync(path.join(dir, name), { force: true })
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
      try {
        fs.rmSync(job.file, { force: true })
      }
      catch {}
    }
  })
}

/** Stop a job, or forget a finished one; its file goes either way. */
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
    remove(job.file)
}

function start(bin, key, input) {
  tidyOnExit()
  const file = path.join(os.tmpdir(), `playhound-save-${key}.mp4`)
  // The input is this proxy, which no outgoing proxy can reach.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(?:https?|all)_proxy$/i.test(k)))
  // The playlist comes from the video host: read it as HLS only, and let it open nothing but the proxy's own kind of address.
  const proc = spawn(bin, ['-hide_banner', '-nostdin', '-loglevel', 'error', '-nostats', '-progress', 'pipe:1', '-protocol_whitelist', 'http,tcp,crypto,data', '-f', 'hls', '-i', input, '-c', 'copy', '-movflags', '+faststart', '-f', 'mp4', '-y', file], { env, windowsHide: true })
  const job = { file, proc, state: 'working', bytes: 0, error: null, idle: null }
  let errors = ''
  proc.stdout.on('data', (chunk) => {
    const size = [...String(chunk).matchAll(/^total_size=(\d+)/gm)].at(-1)
    if (size)
      job.bytes = Number(size[1])
  })
  proc.stderr.on('data', (chunk) => {
    errors = (errors + chunk).slice(-4000)
  })
  const end = (ok, why) => {
    // Dropped meanwhile: clear up after it.
    if (jobs.get(key) !== job)
      return remove(file)
    if (job.state !== 'working')
      return
    job.state = ok ? 'ready' : 'error'
    if (!ok) {
      // Shown in the app and pasted into bug reports: no temp path (it holds the user's name), no stream key.
      job.error = (why || errors.trim().split(/\r?\n/).pop() || 'ffmpeg failed')
        .replaceAll(file, 'the temporary file')
        .replaceAll(os.tmpdir(), 'the temp folder')
        .replaceAll(input, 'the stream')
        .replace(/\/media\/[\w-]+/g, '/media/…')
      remove(file)
    }
  }
  proc.on('error', err => end(false, err.message))
  proc.on('close', code => end(code === 0))
  jobs.set(key, job)
  return job
}

/** Start packaging if it has not started, and say how it is going. */
export async function saveStatus(key, input) {
  const bin = await binPath()
  // Looked up and started without a pause between, so two questions at once start one ffmpeg.
  const job = jobs.get(key) ?? start(bin ?? 'ffmpeg', key, input)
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
  const stream = fs.createReadStream(job.file)
  res.writeHead(200, { ...headers, 'Content-Type': 'video/mp4', 'Content-Length': fs.statSync(job.file).size })
  stream.on('error', () => res.destroy())
  // Once the file is closed: Windows will not remove an open one.
  stream.on('close', () => dropSave(key))
  res.on('close', () => stream.destroy())
  stream.pipe(res)
  return true
}
